#!/usr/bin/env python3
"""悬浮助手 · 视觉侧事件产物导出（M0 · 0-2，2026-09-14）。

用途
----
把**纯视觉链路**（不得读真值，§2.2.3 ②）的两种产物，统一导出为日落测量所需的
**识别侧事件产物**（§2.2.3 ③ 最小契约），供 `tools/sunset_eval.py` 与真值侧做键匹配。

字段名 / 枚举 / 映射表**一律 import `tools/protocol/ndjson_schema.py`**，本脚本不持有任何
字段名副本（0-2 完成判据第 4 条：Grep 本文件不得命中硬编码字段名 / 类名 / 阈值）。
该判据的口径（2026-09-14 复核）：**导出记录的契约键**全部取自 schema（清单自有的 session 键
亦收敛为常量 `MANIFEST_SESSION_KEY`，不散落字面量）；文件内经复核**刻意保留**的字面量仅两类 ——
① 读取**上游源文件**的键（`bannerSequence` 的 `side` / `event` / `tMs` / `raw`、
`recog_log` 帧的 `tMs` / `events`，以及帧内元素的 `side` / `event` / `raw`），属输入格式，
不是本脚本的导出契约；② 漂移守护 assert 与注释中的 `# "kind"` 对照值
（用于在 schema 顺序变化时立刻报警）。

两个输入源（形状为 2026-09-14 实测，非推测）
-------------------------------------------
- 源 A · 离线分析器产物 `analysis_rec_*.json`（OfflineAnalyzer）：
  顶层键 `video / width / height / durationMs / stepMs / frames / partial / sceneTransitions /
  bannerSequence / lineups`；本脚本只消费 `bannerSequence`，每条 =
  `{side, event, raw, detail, tMs, petResolved?, confidence?}`（`side ∈ MY/ENEMY/SYSTEM`，
  `event` 为 PascalCase 事件名，**无 turn / 无 slot**）。
  实测样本 `analysis_rec_1788152122242.json` = 81 条 banner（其中 `SYSTEM/ResultBanner` 19 条）。
- 源 B · Android 实时 `recog_log_*.jsonl`：首行 `type="session_start"`（含 `timestamp`），
  其后每帧 `type="frame"`（帧级 `tMs` / `scene_type` / `my_team` / `enemy_team` / `region_texts` /
  `events`）；`events[]` 元素仅 `{side, event, raw}`（**无 detail、无 tMs、无 turn、无 slot**）。
  实测样本 `recog_log_1788152125329.jsonl` = 58 帧 / 102 条事件（`MY` 52、`ENEMY` 50）。

当前实际实现效果（务必按此理解，勿过度解读）
--------------------------------------------
1. **exported 记录一律为「契约不完整」**：`turn` 与 `slot` 在两条视觉链路中**均不存在且不可推导**，
   故本脚本**不猜、不填**（B-07 / L1-019），整条记录缺这两个必填字段 ⇒ `classify_sunset_event`
   判为 `contract_incomplete`，**不计入覆盖率分子**且在清单中计数。补齐依赖 E-14（turn）/ M3（slot
   语义收敛），属已知限制显式标注（L2-014），**不得**把它当成「已对齐」。
2. `side` 经 `VISUAL_SIDE_TO_ALIGN_SIDE` 映射（大写 `MY`/`ENEMY` → `my`/`enemy`）；映射表外取值
   （实测有 `SYSTEM`，来自结算横幅 `ResultBanner`）**不写入 side 字段**，由分类器计入
   `contract_incomplete`，并在清单中按原始取值分桶留痕（禁止静默跳过）。
3. `kind` 经 `VISUAL_EVENT_TO_KIND` 映射；表外事件名一律落 `EVENT_KIND_UNKNOWN`（⇒ `unclassified`
   桶，不计入分子，报告须单列）——**禁止**为凑覆盖率把无法归类的名字映射成五类之一（L1-019）。
   实测两源合计可归入五类的仅 `UseSkill→skill_use` / `Switch→switch_pet` 两类。
4. `t_frame` 取事件时间戳（源 A = banner `tMs`；源 B = 所属帧 `tMs`），**仅作诊断**，
   不参与键匹配（§2.2.3 ④）。
5. **session id 口径**：源 A 取 `video` 文件名去扩展名（实测 `rec_1788152122242`）；源 B 取
   `session_start.timestamp`（与 `replay_session.py` 既有口径一致，实测 `1788152125329`）。
   **同一场录制的两源 id 当前并不相等**（视频起始 epoch ≠ 会话开始 epoch，实测相差约 3.1s）
   ⇒ 跨源对账须用 `--session` 显式统一（或后续 M1 在采集侧统一种子，属未收敛项 / L1-019）。

用法
----
    python tools/visual_event_export.py --analysis-rec temp_references/docs/analysis_rec_1788152122242.json
    python tools/visual_event_export.py --recog-log temp_references/docs/recog_log_1788152125329.jsonl
    python tools/visual_event_export.py --recog-log X.jsonl --session 1788152122242
    python tools/visual_event_export.py --analysis-rec A.json --recog-log B.jsonl --out-dir Z

产出
----
    <out-dir>/<session>.visual_events.ndjson    识别侧事件产物（§2.2.3 ③，每行一条）
    <out-dir>/visual_export_manifest.json       逐源清单：事件数 / 三桶计数 / 事件名分布 /
                                                side 原始取值分布 / 契约问题明细

退出码
------
    0 = 导出完成（含存在「契约不完整」的情形，清单留痕即可）
    2 = 输入错误（未指定输入 / 文件不存在 / JSON 非法 / 头记录缺失）

✅ 符合 L1-015（离线批量不阻塞）、L1-016（口径常量收敛于 ndjson_schema，不自造）、
   L1-018（阈值 / 类名 / 映射表单一真相源）、L1-019（缺口不静默、不猜值）、L2-014（已知限制显式标注）
"""
from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from protocol import ndjson_schema as schema  # noqa: E402  （字段名/映射表唯一来源）

SCHEMA_VERSION = 1

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "temp_references" / "docs" / "sunset_visual"

EXIT_OK, EXIT_INPUT = 0, 2

EXPORT_SUFFIX = ".visual_events.ndjson"
MANIFEST_NAME = "visual_export_manifest.json"

# 清单（本脚本自有产物）内标识 session 的键名。**刻意不叫 `session`**：清单不是
# §2.2.3 ③ 记录契约，用 `session_id` 与契约键区分，杜绝「清单键被误读为契约键副本」。
# 写入与渲染两处统一引用本常量（单一真相源，防改一处漏一处）。
MANIFEST_SESSION_KEY = "session_id"

# 事件级记录中本脚本附加的**诊断字段**（不属 §2.2.3 ③ 必填集，纯审计用）。
DIAG_SOURCE = "visual_source"
DIAG_EVENT = "visual_event"
DIAG_RAW = "raw"

# 源标识（清单留痕用）
SOURCE_ANALYSIS = "analysis_rec"
SOURCE_RECOG_LOG = "recog_log"


# ── 源 A：离线分析器产物 ────────────────────────────────────────

def session_id_from_analysis(data: dict, path: Path) -> str:
    """源 A 会话标识：`video` 文件名去扩展名（无 `video` 时回退输入文件 stem）。"""
    video = (data.get("video") or "").strip()
    return Path(video).stem if video else path.stem


def iter_analysis_banners(data: dict) -> list[dict]:
    """取 `bannerSequence` 列表（缺键 / 非列表 ⇒ 空表，由上层计告警）。"""
    banners = data.get("bannerSequence")
    return banners if isinstance(banners, list) else []


# ── 源 B：Android 实时 recog_log ────────────────────────────────

def load_recog_log(path: Path) -> tuple[dict, list[dict]]:
    """读 recog_log NDJSON，返回 (session_start 头, frame 列表)；结构非法直接抛 ValueError。"""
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


def session_id_from_recog_log(header: dict, path: Path) -> str:
    """源 B 会话标识：`timestamp` 优先，回退文件名 stem（与 `replay_session.py` 同口径）。"""
    return str(header.get("timestamp") or path.stem)


# ── 记录构造（唯一映射入口）────────────────────────────────────

def build_event_record(
    session: str,
    visual_event: str,
    side_raw: object,
    t_ms: object,
    raw: object,
    source: str,
) -> dict:
    """把一条视觉事件映射为识别侧记录（§2.2.3 ③ 契约 + 诊断字段）。

    - `kind`：`VISUAL_EVENT_TO_KIND` 命中即该类，未命中一律 `EVENT_KIND_UNKNOWN`（禁猜，L1-019）；
    - `side`：仅当 `VISUAL_SIDE_TO_ALIGN_SIDE` 命中才写入（大写 / `SYSTEM` 不落 side，交由分类器计
      `contract_incomplete`）；
    - `turn` / `slot`：**两条视觉链路均不可得且不可推导 ⇒ 不写入**（不猜值，B-07 / L1-019），
      由 `classify_sunset_event` 判 `contract_incomplete` 并留痕；
    - `t_frame`：诊断用时间戳（可选字段），非数字时不写入。
    """
    record: dict = {
        schema.SUNSET_EVENT_REQUIRED_FIELDS[0]: session,  # "session"
        schema.SUNSET_EVENT_REQUIRED_FIELDS[2]: schema.VISUAL_EVENT_TO_KIND.get(
            visual_event, schema.EVENT_KIND_UNKNOWN
        ),
    }
    key_kind = schema.SUNSET_EVENT_REQUIRED_FIELDS[2]  # "kind"
    assert key_kind == "kind", "SUNSET_EVENT_REQUIRED_FIELDS 顺序变化，须同步本函数"
    mapped_side = schema.VISUAL_SIDE_TO_ALIGN_SIDE.get(side_raw) if isinstance(side_raw, str) else None
    if mapped_side:
        record[schema.SUNSET_EVENT_REQUIRED_FIELDS[3]] = mapped_side  # "side"
    if isinstance(t_ms, (int, float)) and not isinstance(t_ms, bool) and t_ms >= 0:
        record[schema.SUNSET_EVENT_OPTIONAL_FIELDS[0]] = int(t_ms)  # "t_frame"
    record[DIAG_SOURCE] = source
    record[DIAG_EVENT] = visual_event
    if isinstance(raw, str) and raw:
        record[DIAG_RAW] = raw
    return record


# ── 单源导出 ───────────────────────────────────────────────────

def collect_records(
    session: str, source: str, items: list[tuple[str, object, object, object]]
) -> tuple[list[dict], collections.Counter]:
    """把 (visual_event, side_raw, t_ms, raw) 序列映射为识别侧记录。

    返回 (记录列表, 原始事件名计数)；**不丢弃任何一条**（结构非法的由调用方另行计告警）。
    """
    records: list[dict] = []
    event_counter: collections.Counter = collections.Counter()
    for visual_event, side_raw, t_ms, raw in items:
        event_counter[str(visual_event)] += 1
        records.append(
            build_event_record(session, str(visual_event), side_raw, t_ms, raw, source)
        )
    return records, event_counter


def summarize(records: list[dict], events: collections.Counter) -> dict:
    """按 §2.2.3 三桶归置全部记录，产出单源清单（三桶计数 + 问题明细 + 分布）。"""
    buckets: collections.Counter = collections.Counter()
    issues: collections.Counter = collections.Counter()
    side_raw: collections.Counter = collections.Counter()
    for record in records:
        bucket, detail = schema.classify_sunset_event(record)
        buckets[bucket] += 1
        for item in detail:
            issues[item] += 1
        side_raw[str(record.get(schema.SUNSET_EVENT_REQUIRED_FIELDS[3], "<缺失>"))] += 1
    return {
        "events_total": len(records),
        "buckets": {name: buckets.get(name, 0) for name in schema.SUNSET_EVENT_BUCKETS},
        "visual_event_counts": dict(events.most_common()),
        "record_side_counts": dict(side_raw.most_common()),
        "contract_issues": dict(issues.most_common()),
    }


def malformed_items(items: list, where: str, warnings: list[str]) -> list:
    """过滤非 dict 条目并记告警（不得静默跳过，L1-019）。"""
    good = []
    bad = 0
    for item in items:
        if isinstance(item, dict):
            good.append(item)
        else:
            bad += 1
    if bad:
        warnings.append(f"{where}: {bad} 条非对象条目已跳过（结构非法，计入告警不计入产物）")
    return good


def export_analysis_rec(path: Path, session_override: str | None, warnings: list[str]) -> tuple[str, dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{path.name} 顶层不是 JSON 对象")
    session = session_override or session_id_from_analysis(data, path)
    banners = malformed_items(iter_analysis_banners(data), f"{path.name}.bannerSequence", warnings)
    if not banners:
        warnings.append(f"{path.name}: 无 bannerSequence（本场无识别侧事件可导出）")
    items = [
        (b.get("event"), b.get("side"), b.get("tMs"), b.get("raw"))
        for b in banners
    ]
    records, events = collect_records(session, SOURCE_ANALYSIS, items)
    summary = summarize(records, events)
    summary.update({"source": SOURCE_ANALYSIS, "source_file": str(path)})
    return session, {"summary": summary, "records": records}


def export_recog_log(path: Path, session_override: str | None, warnings: list[str]) -> tuple[str, dict]:
    header, frames = load_recog_log(path)
    session = session_override or session_id_from_recog_log(header, path)
    items: list[tuple[str, object, object, object]] = []
    for frame in frames:
        t_ms = frame.get("tMs")
        events = malformed_items(frame.get("events") or [], f"{path.name} frame.events", warnings)
        for event in events:
            items.append((event.get("event"), event.get("side"), t_ms, event.get("raw")))
    if not items:
        warnings.append(f"{path.name}: frames 内无 events（本场无识别侧事件可导出）")
    records, events = collect_records(session, SOURCE_RECOG_LOG, items)
    summary = summarize(records, events)
    summary.update({"source": SOURCE_RECOG_LOG, "source_file": str(path)})
    return session, {"summary": summary, "records": records}


# ── 产物写出 ───────────────────────────────────────────────────

def write_records(path: Path, records: list[dict]) -> None:
    """逐行写出识别侧事件产物（显式 UTF-8；禁 PowerShell 批量改写，见 .trae/rules/git-safety.md）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    body = "\n".join(schema.to_ndjson_line(r) for r in records)
    path.write_text((body + "\n") if body else "", encoding="utf-8")


def render_text(manifest: dict) -> str:
    lines = [
        "视觉侧事件导出（§2.2.3 ③ 识别侧最小契约）",
        f"  输出目录: {manifest['out_dir']}",
    ]
    for entry in manifest["sessions"]:
        s = entry["summary"]
        lines.append(
            f"  - session={entry[MANIFEST_SESSION_KEY]}  源={s['source']}  事件={s['events_total']}"
            f"  三桶={s['buckets']}"
        )
        lines.append(f"      事件名分布: {s['visual_event_counts']}")
        lines.append(f"      写入 side 分布: {s['record_side_counts']}")
    for note in manifest["notes"]:
        lines.append(f"  [提示] {note}")
    for warn in manifest["warnings"]:
        lines.append(f"  [告警] {warn}")
    lines.append(
        "  说明：turn / slot 在视觉链路不可得 ⇒ 本产物当前全部落 contract_incomplete"
        "（不计入分子）；补齐依赖 E-14 / M3。"
    )
    return "\n".join(lines)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="视觉侧事件产物导出（实施规范 v1 §2.2.3 ③ 识别侧最小契约）"
    )
    parser.add_argument(
        "--analysis-rec", action="append", default=[], metavar="FILE",
        help="离线分析器产物 analysis_rec_*.json（可多次）",
    )
    parser.add_argument(
        "--recog-log", action="append", default=[], metavar="FILE",
        help="Android 实时识别日志 recog_log_*.jsonl（可多次）",
    )
    parser.add_argument(
        "--session", default=None,
        help="强制覆盖 session id（源 A/B 的 id 口径不一致，跨源对账时显式统一；仅限单输入）",
    )
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR), help="输出目录")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    inputs = [(Path(p), export_analysis_rec) for p in args.analysis_rec]
    inputs += [(Path(p), export_recog_log) for p in args.recog_log]
    if not inputs:
        print("错误：未指定输入（至少一个 --analysis-rec 或 --recog-log）", file=sys.stderr)
        return EXIT_INPUT
    if args.session and len(inputs) > 1:
        print("错误：--session 仅可用于单输入（多输入会互相覆盖同一 session id）", file=sys.stderr)
        return EXIT_INPUT

    warnings: list[str] = []
    out_dir = Path(args.out_dir)
    sessions: list[dict] = []
    for path, loader in inputs:
        if not path.is_file():
            print(f"错误：输入缺失 {path}", file=sys.stderr)
            return EXIT_INPUT
        try:
            session, payload = loader(path, args.session, warnings)
        except ValueError as e:
            print(f"错误：{e}", file=sys.stderr)
            return EXIT_INPUT
        out_path = out_dir / f"{session}{EXPORT_SUFFIX}"
        write_records(out_path, payload["records"])
        sessions.append({
            MANIFEST_SESSION_KEY: session,
            "out_file": str(out_path),
            "summary": payload["summary"],
        })

    manifest = {
        "schema": SCHEMA_VERSION,
        "contract": "实施规范 §2.2.3 ③ 识别侧最小契约",
        "generator": "tools/visual_event_export.py",
        "out_dir": str(out_dir),
        "sessions": sessions,
        "notes": [
            "turn / slot 在视觉链路不可得且不可推导 ⇒ 本脚本不填（不猜值），"
            "全部记录落 contract_incomplete，不计入覆盖率分子（L1-019 / B-07）",
            "源 A / 源 B 的 session id 口径不同（视频 epoch vs 会话 epoch），"
            "跨源对账须用 --session 统一（未收敛项，M1 采集侧统一）",
        ],
        "warnings": warnings,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / MANIFEST_NAME).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(render_text(manifest))
    print(f"清单已写入 {out_dir / MANIFEST_NAME}")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
