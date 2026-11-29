#!/usr/bin/env python3
"""悬浮助手 · 离线会话回放驱动器（M0 · 0-1，2026-09-14）。

用途
----
把「已采集的实机帧序列」变成可复现的**回放判据**：一条命令跑通
`识别（Python） → 会话推进（Rust Core）`，产出 session / turn / event 序列文件，
作为 M0 之后所有改动的回归基线。

两段式形态（本文件不复制回合推进逻辑）
--------------------------------------
1. 本脚本（Python，批量 / 可断言，L1-015 离线不阻塞）：
   - 消费 `recog_log_*.jsonl`（session_start + frame 序列）→ 产出回放输入产物
     `<out>/<session_id>.replay.ndjson`（框架级识别结果，喂给 Rust）。
   - 消费 `banner_instances_aggregated.json`（**此前全仓零引用**）→ 产出
     `<out>/<session_id>.banner_instances.ndjson`（横幅实例台账，真实消费入口）。
   - 跑「识别侧」断言（scene_type / pet_name 覆盖），失败即非 0 退出。
2. Rust Core（`core/battle-core/tests/session_replay.rs`，cargo test 单跑）：
   - 读回放输入产物 → 驱动 `BattleEngine` 会话推进 →
     产出 `<out>/<session_id>.sequence.ndjson`（session / turn / event 序列）
   - 断言回合号单调递增、序列长度与帧数一致、状态快照自洽。
   本脚本通过 `cargo test` 调用它，并复核其输出文件（回合推进逻辑**只在 Rust 侧**，L1-003 / L2-004）。

当前实际实现效果（务必按此理解，勿过度解读）
--------------------------------------------
- 回放输入仅 **1 份 session / 58 帧**，样本量极小 → M0 只承诺「跑通 + 可断言」，
  **本产物不具备统计意义**，不得据此宣称指标；M1 统一采集后持续扩样本。
- 断言基线口径（M0 收窄）：识别产物 `form_id` 恒 0（ADR-030）、`events[].event` 多为
  `"Unknown"` → 本阶段只锚定 **scene_type + pet_name + turn 计数**；
  事件**种类**断言留到 M3（`kind_map.json` confirmed 之后）再收紧。
- `pet_name` 取值优先级：`region_texts.{my,enemy}_pet_name`（逐帧最稳定）
  → 回退 `{my,enemy}_team[0].pet_name`；逐帧 `pet_name` 抖动属已知噪声，不作断言对象。
- 回放输入资产位于 `temp_references/`（**被 .gitignore 整体屏蔽**）→ 本脚本不假设资产随
  仓库分发，输入缺失时给出明确错误并退出，不静默降级（L1-019）。

用法
----
    python tools/replay_session.py                       # 默认输入 / 默认输出目录
    python tools/replay_session.py --skip-rust           # 只跑识别侧（不调 cargo）
    python tools/replay_session.py --recog-log X.jsonl --banner-aggregate Y.json
    python tools/replay_session.py --out-dir Z

退出码
------
    0 = 全绿   1 = 断言失败   2 = 输入错误   3 = Rust 侧会话推进失败

✅ 符合 L1-003（业务下沉 Rust Core）、L1-015（离线批量）、L2-004（可脱离平台单测）、
   L2-014（已知限制显式标注）、L1-019（近似/缺口不静默）
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import subprocess
import sys
from pathlib import Path

SCHEMA_VERSION = 1

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RECOG_LOG = REPO_ROOT / "temp_references" / "docs" / "recog_log_1788152125329.jsonl"
DEFAULT_BANNER_AGG = REPO_ROOT / "temp_references" / "docs" / "banner_instances_aggregated.json"
DEFAULT_OUT_DIR = REPO_ROOT / "temp_references" / "docs" / "replay_out"

EXIT_OK, EXIT_ASSERT, EXIT_INPUT, EXIT_RUST = 0, 1, 2, 3


# ── 输入加载 ──────────────────────────────────────────────────

def load_recog_log(path: Path) -> tuple[dict, list[dict]]:
    """读 recog_log NDJSON，返回 (session_start 头, frame 列表)。输入非法直接抛异常。"""
    if not path.is_file():
        raise FileNotFoundError(f"回放输入缺失：{path}")
    header: dict | None = None
    frames: list[dict] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as e:
            raise ValueError(f"{path.name}:{lineno} 非法 JSON：{e}") from e
        if not isinstance(obj, dict):
            raise ValueError(f"{path.name}:{lineno} 非 JSON 对象")
        kind = obj.get("type")
        if kind == "session_start":
            if header is not None:
                raise ValueError(f"{path.name} 出现多条 session_start")
            header = obj
        elif kind == "frame":
            frames.append(obj)
    if header is None:
        raise ValueError(f"{path.name} 缺少 session_start 头记录")
    if not frames:
        raise ValueError(f"{path.name} 无 frame 记录")
    return header, frames


def frame_pet_names(frame: dict) -> tuple[str, str]:
    """逐帧取我方 / 敌方精灵名。优先 region_texts（最稳定），回退 team[0].pet_name。"""
    region = frame.get("region_texts") or {}

    def pick(region_key: str, team_key: str) -> str:
        value = (region.get(region_key) or "").strip()
        if value:
            return value
        team = frame.get(team_key) or []
        if team and isinstance(team[0], dict):
            return (team[0].get("pet_name") or "").strip()
        return ""

    return pick("my_pet_name", "my_team"), pick("enemy_pet_name", "enemy_team")


def load_banner_instances(path: Path) -> tuple[list[dict], list[dict]]:
    """消费 banner_instances_aggregated.json（新消费入口），返回 (实例扁平记录, files 原头)。"""
    if not path.is_file():
        raise FileNotFoundError(f"横幅聚合产物缺失：{path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    files = data.get("files") or []
    records: list[dict] = []
    for file_entry in files:
        for inst in file_entry.get("bannerInstances") or []:
            best = inst.get("bestEvent") or {}
            records.append({
                "kind": "banner_instance",
                "schema_version": SCHEMA_VERSION,
                "source_file": file_entry.get("file"),
                "video": file_entry.get("video"),
                "side": inst.get("side"),
                "event": best.get("event"),
                "raw": best.get("raw"),
                "raw_variants": inst.get("rawVariants") or [],
                "sample_count": inst.get("sampleCount"),
                "valid_count": inst.get("validCount"),
                "unknown_count": inst.get("unknownCount"),
                "first_ms": inst.get("firstMs"),
                "last_ms": inst.get("lastMs"),
                "duration_ms": inst.get("durationMs"),
                "best_confidence": inst.get("bestConfidence"),
            })
    return records, files


# ── 产物写出 ──────────────────────────────────────────────────

def write_ndjson(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    body = "\n".join(json.dumps(r, ensure_ascii=False) for r in records)
    path.write_text(body + "\n", encoding="utf-8")


def write_replay(out_dir: Path, header: dict, frames: list[dict], session_id: str) -> Path:
    """产出回放输入产物（Rust 侧消费）：session_header + 逐帧识别结果。"""
    records = [{
        "kind": "session_header",
        "schema_version": SCHEMA_VERSION,
        "session_id": session_id,
        "device": header.get("device"),
        "app_version": header.get("app_version"),
        "timestamp": header.get("timestamp"),
        "frame_count": len(frames),
    }]
    for index, frame in enumerate(frames):
        my_name, enemy_name = frame_pet_names(frame)
        records.append({
            "kind": "frame",
            "schema_version": SCHEMA_VERSION,
            "session_id": session_id,
            "frame_index": index,
            "t_ms": frame.get("tMs"),
            "trigger": frame.get("trigger"),
            "scene_type": frame.get("scene_type"),
            "my_pet_name": my_name,
            "enemy_pet_name": enemy_name,
            "recognition_event_kinds": [(e or {}).get("event") for e in (frame.get("events") or [])],
        })
    path = out_dir / f"{session_id}.replay.ndjson"
    write_ndjson(path, records)
    return path


# ── 识别侧断言（M0 收窄口径）──────────────────────────────────

def assert_recognition(frames: list[dict]) -> tuple[list[str], dict]:
    problems: list[str] = []
    scenes: collections.Counter = collections.Counter()
    my_hits = enemy_hits = 0
    for index, frame in enumerate(frames):
        scene = (frame.get("scene_type") or "").strip()
        if not scene:
            problems.append(f"frame {index}: scene_type 为空")
        else:
            scenes[scene] += 1
        my_name, enemy_name = frame_pet_names(frame)
        my_hits += 1 if my_name else 0
        enemy_hits += 1 if enemy_name else 0
    if my_hits == 0:
        problems.append("全部帧 my_pet_name 为空（region_texts.my_pet_name / my_team 均无值）")
    if enemy_hits == 0:
        problems.append("全部帧 enemy_pet_name 为空（region_texts.enemy_pet_name / enemy_team 均无值）")
    stats = {
        "scenes": dict(scenes),
        "my_pet_name_frames": my_hits,
        "enemy_pet_name_frames": enemy_hits,
    }
    return problems, stats


def assert_banner_instances(records: list[dict], files: list[dict]) -> list[str]:
    problems: list[str] = []
    if not files:
        problems.append("banner_instances_aggregated.json 无 files 条目")
    if not records:
        problems.append("banner_instances_aggregated.json 无 bannerInstances 实例")
    return problems


# ── Rust 侧会话推进 ──────────────────────────────────────────

def run_rust_session(replay_path: Path, out_dir: Path) -> int:
    """调 cargo test 跑 Rust 侧会话推进断言（回合推进逻辑只在 Rust Core）。"""
    cmd = [
        "cargo", "test", "-p", "battle-core", "--test", "session_replay",
        "--offline", "--", "--nocapture",
    ]
    env = os.environ.copy()
    env["LOY_REPLAY_INPUT"] = str(replay_path)
    env["LOY_REPLAY_OUT"] = str(out_dir)
    print(f"[信息] Rust 侧会话推进断言：{' '.join(cmd)}（cwd={REPO_ROOT / 'core'}）")
    try:
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT / "core"), env=env)
    except FileNotFoundError:
        print("[错误] 未找到 cargo 可执行文件，无法跑 Rust 侧会话推进断言", file=sys.stderr)
        return EXIT_RUST
    return EXIT_OK if proc.returncode == 0 else EXIT_RUST


def verify_sequence(seq_path: Path) -> list[str]:
    """复核 Rust 侧产物：session / turn / event 序列文件自洽（独立再验一遍）。"""
    problems: list[str] = []
    if not seq_path.is_file():
        return [f"Rust 侧会话推进产物缺失：{seq_path}"]
    sequence_rows = 0
    summary_rows = 0
    prev_turn: int | None = None
    for lineno, raw in enumerate(seq_path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as e:
            problems.append(f"{seq_path.name}:{lineno} 非法 JSON：{e}")
            continue
        kind = obj.get("kind")
        if kind == "sequence":
            sequence_rows += 1
            turn = obj.get("turn")
            if not isinstance(turn, int):
                problems.append(f"{seq_path.name}:{lineno} turn 非整数")
            elif prev_turn is not None and turn < prev_turn:
                problems.append(f"{seq_path.name}:{lineno} turn 回退（{prev_turn} → {turn}）")
            else:
                prev_turn = turn
        elif kind == "summary":
            summary_rows += 1
    if sequence_rows == 0:
        problems.append(f"{seq_path.name} 无 sequence 记录")
    if summary_rows == 0:
        problems.append(f"{seq_path.name} 无 summary 记录")
    return problems


# ── 主流程 ───────────────────────────────────────────────────

def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="悬浮助手 · 离线会话回放驱动器（M0 0-1）")
    parser.add_argument("--recog-log", type=Path, default=DEFAULT_RECOG_LOG,
                        help="recog_log NDJSON（session_start + frame 序列）")
    parser.add_argument("--banner-aggregate", type=Path, default=DEFAULT_BANNER_AGG,
                        help="banner_instances_aggregated.json（此前零引用的聚合产物）")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR,
                        help="回放产物输出目录（默认落在 gitignore 屏蔽的 temp_references/ 下）")
    parser.add_argument("--skip-rust", action="store_true",
                        help="只跑识别侧 + 产物写出，不调用 cargo test")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    print("=== 悬浮助手 · 离线会话回放（M0 0-1）")
    print(f"  回放输入 : {args.recog_log}")
    print(f"  横幅聚合 : {args.banner_aggregate}")
    print(f"  输出目录 : {args.out_dir}")

    # 1) 加载
    try:
        header, frames = load_recog_log(args.recog_log)
        banner_records, banner_files = load_banner_instances(args.banner_aggregate)
    except (FileNotFoundError, ValueError, json.JSONDecodeError) as e:
        print(f"[错误] 输入加载失败：{e}", file=sys.stderr)
        return EXIT_INPUT

    session_id = str(header.get("timestamp") or args.recog_log.stem)

    # 2) 识别侧断言 + 产出回放输入产物
    problems, recognition_stats = assert_recognition(frames)
    problems += assert_banner_instances(banner_records, banner_files)
    replay_path = write_replay(args.out_dir, header, frames, session_id)
    banner_path = args.out_dir / f"{session_id}.banner_instances.ndjson"
    write_ndjson(banner_path, banner_records)

    print(f"  会话 id  : {session_id}  帧数 {len(frames)}  设备 {header.get('device')}")
    print(f"  场景分布 : {recognition_stats['scenes']}")
    print(f"  pet_name : 我方 {recognition_stats['my_pet_name_frames']}/{len(frames)} 帧"
          f" / 敌方 {recognition_stats['enemy_pet_name_frames']}/{len(frames)} 帧")
    print(f"  横幅实例 : {len(banner_records)} 条（来自 {len(banner_files)} 个分析产物）")
    print(f"  [产出] 回放输入   → {replay_path}")
    print(f"  [产出] 横幅实例   → {banner_path}")

    if problems:
        print("\n[断言失败] 识别侧：", file=sys.stderr)
        for item in problems:
            print(f"  - {item}", file=sys.stderr)
        return EXIT_ASSERT
    print("  识别侧断言 : ✅ 全部通过")

    # 3) Rust 侧会话推进（回合推进逻辑唯一落点）
    if args.skip_rust:
        print("  Rust 侧     : 已跳过（--skip-rust）")
        return EXIT_OK

    code = run_rust_session(replay_path, args.out_dir)
    if code != EXIT_OK:
        print("[错误] Rust 侧会话推进断言失败", file=sys.stderr)
        return code

    seq_path = args.out_dir / f"{session_id}.sequence.ndjson"
    seq_problems = verify_sequence(seq_path)
    if seq_problems:
        print("[断言失败] 会话推进产物：", file=sys.stderr)
        for item in seq_problems:
            print(f"  - {item}", file=sys.stderr)
        return EXIT_ASSERT

    turn_rows = sum(1 for line in seq_path.read_text(encoding="utf-8").splitlines()
                    if line.strip() and json.loads(line).get("kind") == "sequence")
    print(f"  [产出] 会话序列   → {seq_path}（{turn_rows} 条 turn 记录）")
    print("  会话推进断言 : ✅ 全部通过")
    print("\n注：仅 1 份 session / 58 帧，M0 只验证「跑通 + 可断言」，不具统计意义（M1 扩样本）。")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
