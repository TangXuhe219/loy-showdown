#!/usr/bin/env python3
"""语料库台账工具（ADR-308 S1）：validate / index / coverage。

## 为什么存在

ADR-308 要求「一份语料库 + 三个闸」。语料一旦攒起来，就必须能回答三个问题：
① 这局语料结构对不对？② 它在库里凭什么？③ 覆盖矩阵还缺哪些格？
本工具只做**聚合与台账**——语义校验的唯一实现是 Rust 的
`protocol_wire::battle_replay::validate`，本文件通过 `battle_replay_cli` 调用它，
**不在这里重写任何校验规则**（L1-016 单点）。

## 用法

```
python tools/replay_corpus.py validate [path] [--json]
python tools/replay_corpus.py index    [--root corpus] [--check]
python tools/replay_corpus.py coverage [--root corpus] [--check] [--json]
python tools/replay_corpus.py all      [--root corpus] [--check]
```

退出码（三态，ADR-308 D3）：
- `0` PASS
- `1` FAIL（校验有 Error / 有未登记空格 / 有被拒条目且 --check）
- `3` **UNVERIFIED**（Rust 校验器不可用——此时**禁止**当作 PASS）

## 与 ADR 的对应

- D3 三态：分母与 UNVERIFIED 显式打印，0/0 也要出声；
- D5.1 覆盖矩阵：按维度独立判定，**不做全笛卡尔积**；空格必须登记理由；
  **「样本不足」与「维度不可观测」分开**：前者是 `insufficient`（UNVERIFIED），
  后者才是 `gap_unregistered`（真缺口）——混成一类会逼人批量登记来关灯；
- D5.2 归属制：无 `defect_id` / `coverage_cell` 的语料**不进索引**；
- D5.3 可信分级：`trusted` 才可作 golden（索引里如实统计，不做推断）。

`--check` 只拦「未登记的结构性缺口」；`--strict` 额外把 `insufficient` 也判红
（发版闸用 strict，日常用 check）。

## 安全边界

校验器**只允许**用仓库内已构建的二进制（`core/target/{debug,release}/`），
**不从 PATH 查找**——否则 PATH 上的同名程序会被当成校验器执行。
目标路径经 **stdin 以数据形式**传给校验器，argv 恒为常量：不拼命令行字符串，
用户路径也不会成为命令行的一部分。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_INDEX = "battle_replay_index/v1"
SCHEMA_COVERAGE = "battle_replay_coverage/v1"
SCHEMA_GAPS = "battle_replay_known_gaps/v1"

EXIT_PASS, EXIT_FAIL, EXIT_UNVERIFIED = 0, 1, 3

VALIDATOR_NAMES = ("battle_replay_cli.exe", "battle_replay_cli")


# ─────────────────────────── 校验（薄壳，语义在 Rust） ───────────────────────────


def find_validator() -> Path | None:
    """找仓库内已构建的 Rust CLI；**只认仓库内路径**，找不到返回 None。

    不从 PATH 查找是刻意的安全边界：校验器一旦可被 PATH 劫持，
    「语料是否合格」就交给了一个来路不明的程序。
    """
    for profile in ("debug", "release"):
        for name in VALIDATOR_NAMES:
            candidate = (ROOT / "core" / "target" / profile / name).resolve()
            if not candidate.is_file():
                continue
            # 双重保险：解析后必须仍在仓库内（防符号链接逃逸）。
            try:
                candidate.relative_to(ROOT)
            except ValueError:
                continue
            return candidate
    return None


def run_validator(target: Path, root_mode: bool) -> dict | None:
    exe = find_validator()
    if exe is None:
        print(
            "UNVERIFIED：找不到仓库内的 battle_replay_cli。\n"
            "  先构建：cd core && cargo build -p protocol-wire --bin battle_replay_cli\n"
            "  （设计如此：校验语义只有 Rust 一份实现，Python 不重写规则）",
            file=sys.stderr,
        )
        return None
    # argv 只有固定子命令；目标路径作为**数据**走 stdin（不拼命令行）。
    request = json.dumps({"mode": "root" if root_mode else "game", "path": str(target)})
    proc = subprocess.run(
        [str(exe), "check-stdin"],
        input=request,
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
    )
    if proc.returncode == 2:
        print(f"UNVERIFIED：校验器用法错误：{proc.stderr.strip()}", file=sys.stderr)
        return None
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        print(f"UNVERIFIED：校验器输出无法解析：{proc.stdout[:200]}", file=sys.stderr)
        return None


# ─────────────────────────── 覆盖矩阵定义 ───────────────────────────


def _length_bucket(turns_observed: int) -> str:
    """回合数 → 长度格。0 恒为 unknown（**不猜**：采集端没写就是没观测到）。"""
    if turns_observed <= 0:
        return "unknown"
    if turns_observed < 8:
        return "lt8"
    if turns_observed <= 20:
        return "8_20"
    return "gt20"


DIMENSIONS: dict[str, dict] = {
    "source": {
        "values": ["real_match", "user_report", "spectate"],
        "min": 2,
        "derive": lambda m: m.get("source"),
    },
    "fidelity": {
        "values": ["A", "B", "C"],
        "min": 2,
        "derive": lambda m: m.get("fidelity"),
    },
    "length": {
        "values": ["lt8", "8_20", "gt20", "unknown"],
        "min": 2,
        "derive": lambda m: _length_bucket(int(m.get("turns_observed") or 0)),
    },
    "abnormal": {
        "values": ["normal", "truncated"],
        "min": 1,
        "derive": lambda m: (
            "truncated"
            if int(m.get("dropped") or 0) > 0 or m.get("fidelity") == "C"
            else "normal"
        ),
    },
    "trust": {
        "values": ["observed", "trusted", "suspect"],
        "min": 1,
        "derive": lambda m: m.get("trust"),
    },
    # 版本维度：取值是动态的（每个 engine_rule_hash 一格），单独处理
    "version": {"values": [], "min": 3, "derive": None},
    # 以下维度**当前不可观测**（meta 里没有这个事实）⇒ 只能登记为 known_gap
    "mode": {"values": ["pvp_ranked", "pvp_casual", "pve", "qi_yu", "ai"], "min": 2, "derive": None},
    "channel": {"values": ["android_vpn", "windows_pcap"], "min": 2, "derive": None},
    "lineup": {"values": ["top20_each_once"], "min": 1, "derive": None},
}


def load_gaps(root: Path) -> dict:
    path = root / "known_gaps.json"
    if not path.exists():
        return {"schema": SCHEMA_GAPS, "accepted": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        print(f"known_gaps.json 解析失败（按「未登记」处理）：{e}", file=sys.stderr)
        return {"schema": SCHEMA_GAPS, "accepted": {}}
    data.setdefault("accepted", {})
    return data


# ─────────────────────────── 子命令 ───────────────────────────


def cmd_validate(args: argparse.Namespace) -> int:
    path = Path(args.path)
    root_mode = path.is_dir() and not (path / "meta.json").exists()
    report = run_validator(path, root_mode)
    if report is None:
        return EXIT_UNVERIFIED

    if root_mode:
        games = report.get("games", [])
        errors = [g for g in games if not g.get("ok")]
        warns = sum(len(g.get("warnings") or []) for g in games)
        print(f"语料校验：{len(games)} 局，Error 局 {len(errors)}，Warning 条 {warns}")
        for g in errors[:20]:
            print(f"  [FAIL] {g.get('game_uid') or g.get('dir')}")
            if g.get("load_error"):
                print(f"         {g['load_error']}")
            for e in g.get("errors") or []:
                print(f"         {e['code']}: {e['detail']}")
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        return EXIT_FAIL if errors else EXIT_PASS

    ok = bool(report.get("ok"))
    print(
        f"语料校验：{'PASS' if ok else 'FAIL'} "
        f"frames={report.get('frames')} trust={report.get('trust')}"
    )
    if report.get("load_error"):
        print(f"  {report['load_error']}")
    for e in report.get("errors") or []:
        print(f"  [ERROR] {e['code']}: {e['detail']}")
    for w in report.get("warnings") or []:
        print(f"  [WARN]  {w['code']}: {w['detail']}")
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return EXIT_PASS if ok else EXIT_FAIL


def _derive_cell(meta: dict) -> str:
    """从**已观测事实**派生覆盖格坐标（不猜任何未观测字段）。

    只允许用 meta 里确有的值：source / 长度桶 / 截断标记 / 版本前缀。
    派生结果会写进索引行并标 `coverage_cell_derived=true`，便于事后区分
    「人工归的属」与「机器按事实归的属」。
    """
    src = meta.get("source") or "unknown"
    length = _length_bucket(int(meta.get("turns_observed") or 0))
    abnormal = (
        "truncated"
        if int(meta.get("dropped") or 0) > 0 or meta.get("fidelity") == "C"
        else "normal"
    )
    ver = str(meta.get("engine_rule_hash") or "unknown")
    ver_short = ver.split(":")[-1][:8] if ver != "unknown" else "unknown"
    return f"source={src}/length={length}/abnormal={abnormal}/ver={ver_short}"


def cmd_index(args: argparse.Namespace) -> int:
    root = Path(args.root)
    if not root.is_dir():
        print(f"语料根目录不存在：{root}")
        return EXIT_FAIL

    report = run_validator(root, root_mode=True)
    if report is None:
        return EXIT_UNVERIFIED
    validated = {g.get("game_uid"): g for g in report.get("games", [])}

    accepted: dict[str, dict] = {}
    rejected: list[dict] = []
    derived_count = 0
    for meta_path in sorted(root.glob("*/meta.json")):
        game_dir = meta_path.parent
        rel = game_dir.name
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as e:
            rejected.append({"dir": rel, "reason": "meta_parse_failed", "detail": str(e)})
            continue

        uid = str(meta.get("game_uid") or "")
        problems: list[tuple[str, str]] = []
        # 目录名必须与 game_uid 后缀一致：改名会让归属与内容脱钩。
        if uid.startswith("sha256:") and uid.split(":", 1)[1] != rel:
            problems.append(("uid_dir_mismatch", f"dir={rel} uid={uid}"))
        # D5.2 归属制：无归属不进库。
        # `--derive-cell` 允许按**已观测事实**派生格坐标（显式动作，非默认）。
        if not (meta.get("defect_id") or meta.get("coverage_cell")):
            if getattr(args, "derive_cell", False):
                meta["coverage_cell"] = _derive_cell(meta)
                meta["coverage_cell_derived"] = True
                derived_count += 1
            else:
                problems.append(
                    (
                        "no_attribution",
                        "缺 defect_id / coverage_cell（ADR-308 D5.2 归属制；"
                        "自动采集局可用 --derive-cell 按事实派生）",
                    )
                )
        # 必须以 Rust 校验通过为前提（校验语义单点）。
        v = validated.get(uid)
        if v is None:
            problems.append(("not_validated", "校验器未返回该局（可能读取失败）"))
        elif not v.get("ok"):
            problems.append(("validation_failed", "Rust 校验有 Error，见 validate 输出"))

        if problems:
            rejected.append(
                {
                    "dir": rel,
                    "game_uid": uid,
                    "reason": problems[0][0],
                    "problems": [{"code": c, "detail": d} for c, d in problems],
                }
            )
            continue

        if uid in accepted:
            # 同 uid 重复：保留 started_at 较晚的一局，另外记一笔（不静默）。
            prev = accepted[uid]
            keep = meta if str(meta.get("started_at")) >= str(prev.get("started_at")) else prev
            rejected.append(
                {
                    "dir": rel,
                    "game_uid": uid,
                    "reason": "duplicate_uid",
                    "detail": "同 uid 保留 started_at 较晚的一局",
                }
            )
            accepted[uid] = keep
            continue
        accepted[uid] = meta

    rows = sorted(accepted.values(), key=lambda m: str(m.get("started_at")))
    index_path = root / "index.jsonl"
    with index_path.open("w", encoding="utf-8", newline="\n") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")

    frames = sum(int(m.get("frames") or 0) for m in rows)
    derived_note = f"（其中 {derived_count} 局按事实派生归属）" if derived_count else ""
    print(
        f"索引：接受 {len(rows)} 局 / 拒绝 {len(rejected)} 局{derived_note}，"
        f"总帧 {frames}，写入 {index_path}"
    )
    for r in rejected[:20]:
        print(f"  [REJECT] {r.get('dir')}: {r.get('reason')} {r.get('detail') or ''}")
    if len(rejected) > 20:
        print(f"  …另有 {len(rejected) - 20} 条拒绝（用 --json 查看全部）")
    if args.json:
        print(json.dumps({"accepted": len(rows), "rejected": rejected},
                         ensure_ascii=False, indent=2))
    if rejected and args.check:
        return EXIT_FAIL
    return EXIT_PASS


def cmd_coverage(args: argparse.Namespace) -> int:
    root = Path(args.root)
    index_path = root / "index.jsonl"
    if not index_path.exists():
        print(f"索引不存在（先跑 index）：{index_path}")
        return EXIT_FAIL
    rows = [
        json.loads(line)
        for line in index_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    gaps = load_gaps(root)
    accepted_gaps: dict[str, str] = gaps.get("accepted", {})

    counts: dict[str, Counter] = defaultdict(Counter)
    for m in rows:
        for dim, spec in DIMENSIONS.items():
            derive = spec["derive"]
            if derive is None:
                continue
            value = derive(m)
            if value in (None, ""):
                value = "unknown"
            counts[dim][str(value)] += 1
        # 版本维度：每个 engine_rule_hash 一格
        ver = m.get("engine_rule_hash") or "unknown"
        counts["version"][str(ver)] += 1

    cells: list[dict] = []
    unregistered: list[str] = []
    for dim, spec in DIMENSIONS.items():
        minimum = int(spec["min"])
        values = list(spec["values"])
        if dim == "version":
            values = sorted(counts[dim].keys()) or []
        if spec["derive"] is None and dim != "version":
            # 不可观测维度：只能登记，不能假装覆盖。
            status = "gap_registered" if dim in accepted_gaps else "gap_unregistered"
            if status == "gap_unregistered":
                unregistered.append(dim)
            cells.append(
                {
                    "dimension": dim,
                    "value": "*",
                    "count": counts[dim].get("unknown", 0),
                    "required": minimum,
                    "status": status,
                    "reason": accepted_gaps.get(dim, "meta 无该维度事实，采集端未观测"),
                }
            )
            continue
        for value in values:
            n = counts[dim].get(value, 0)
            if dim == "version" and value == "unknown":
                # 「版本未知」不能被当成覆盖：它恰好说明采集端没写指纹。
                status = "missing"
            elif n >= minimum:
                status = "covered"
            elif n > 0:
                # 有样本但不够：是「还没攒够」，不是「结构性缺口」。
                status = "insufficient"
            elif dim in accepted_gaps:
                status = "gap_registered"
            else:
                status = "missing"
            cells.append(
                {
                    "dimension": dim,
                    "value": value,
                    "count": n,
                    "required": minimum,
                    "status": status,
                    "reason": accepted_gaps.get(dim) if status == "gap_registered" else None,
                }
            )

    out = {
        "schema": SCHEMA_COVERAGE,
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "root": str(root),
        "totals": {
            "games": len(rows),
            "frames": sum(int(m.get("frames") or 0) for m in rows),
            "trusted": sum(1 for m in rows if m.get("trust") == "trusted"),
            "holdout": sum(1 for m in rows if m.get("holdout")),
            "dropped_frames": sum(int(m.get("dropped") or 0) for m in rows),
        },
        "cells": cells,
        "registered_gaps": sorted(accepted_gaps.keys()),
        "unregistered_gaps": sorted(unregistered),
    }
    (root / "coverage.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    t = out["totals"]
    print(
        f"覆盖：{t['games']} 局 / {t['frames']} 帧 / trusted {t['trusted']} / "
        f"holdout {t['holdout']} / dropped {t['dropped_frames']}"
    )
    by_status = Counter(c["status"] for c in cells)
    print(f"  格状态：{dict(by_status)}")
    thin = [
        f"{c['dimension']}:{c['value']}"
        for c in cells
        if c["status"] in ("insufficient", "missing")
    ]
    if thin:
        print(
            f"  样本不足 {len(thin)} 格（UNVERIFIED，不是结构性缺口）："
            f"{', '.join(thin[:10])}"
        )
    if unregistered:
        print(f"  未登记的结构性缺口 {len(unregistered)} 个：{', '.join(unregistered[:12])}")
        print(f"  登记方式：在 {root / 'known_gaps.json'} 的 accepted 里写维度 → 理由")
    else:
        print("  无未登记的结构性缺口")
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    if unregistered and args.check:
        return EXIT_FAIL
    if getattr(args, "strict", False) and thin:
        return EXIT_FAIL
    return EXIT_PASS


def find_gate() -> Path | None:
    """找闸 1 的可执行文件（同样只认仓库内路径）。"""
    for profile in ("debug", "release"):
        for name in ("battle_replay_gate.exe", "battle_replay_gate"):
            candidate = (ROOT / "core" / "target" / profile / name).resolve()
            if not candidate.is_file():
                continue
            try:
                candidate.relative_to(ROOT)
            except ValueError:
                continue
            return candidate
    return None


def run_gate(root: Path) -> dict | None:
    exe = find_gate()
    if exe is None:
        print(
            "UNVERIFIED：找不到仓库内的 battle_replay_gate。\n"
            "  先构建：cd core && cargo build -p protocol-wire --bin battle_replay_gate",
            file=sys.stderr,
        )
        return None
    request = json.dumps({"mode": "root", "path": str(root)})
    proc = subprocess.run(
        [str(exe), "stdin"],
        input=request,
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
    )
    if proc.returncode == 2:
        print(f"UNVERIFIED：闸 1 用法错误：{proc.stderr.strip()}", file=sys.stderr)
        return None
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        print(f"UNVERIFIED：闸 1 输出无法解析：{proc.stdout[:200]}", file=sys.stderr)
        return None


def cmd_gate(args: argparse.Namespace) -> int:
    root = Path(args.root)
    if not root.is_dir():
        print(f"语料根目录不存在：{root}")
        return EXIT_FAIL
    report = run_gate(root)
    if report is None:
        return EXIT_UNVERIFIED

    games = report.get("games", [])
    failing = [g for g in games if g.get("a_class")]
    unverified = [
        g for g in games if g.get("coverage", {}).get("status") != "computed"
    ]
    pending = sum(
        1
        for g in games
        if g.get("engine_compare", {}).get("status") == "pending"
    )
    b = [g.get("b_class", {}) for g in games]

    def total(key: str) -> int:
        return sum(int(x.get(key) or 0) for x in b)

    print(
        f"闸 1（协议侧真值表）：{len(games)} 局 / {report.get('frames_total', 0)} 帧 / "
        f"{report.get('turns_total', 0)} 次回合观测"
    )
    print(
        f"  A 类硬不变量：{'0 命中' if not failing else f'{len(failing)} 局命中'}"
        f" | 可比局 {len(games) - len(unverified)} / UNVERIFIED {len(unverified)}"
    )
    print(
        f"  B 类观测：回合 {total('turns_observed')}（distinct {total('distinct_turns')}）"
        f" / HP {total('hp_samples')} / 阵亡 {total('deaths')}"
        f" / 技能池帧 {total('skill_pool_frames')} / 动作回推 {total('result_frames')}"
    )
    print(
        f"  旧语料裁剪假设：{total('trailer_absent')} 帧缺 trailer_ok"
        f"（按裁尾口径回放；新采集已带该字段）"
    )
    if pending:
        print(
            f"  引擎比对：[PENDING] {pending} 局——battle_session 摄入实现分散在 ffi/wasm，"
            f"未下沉 battle-core（不造第三份真相）"
        )
    for g in failing:
        for a in g["a_class"]:
            print(f"  [FAIL] {g.get('game_uid')}: {a['code']} {a.get('detail', '')}")
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    if failing and args.check:
        return EXIT_FAIL
    if unverified and getattr(args, "strict", False):
        return EXIT_FAIL
    return EXIT_PASS


def cmd_all(args: argparse.Namespace) -> int:
    code = cmd_validate(argparse.Namespace(path=args.root, json=False))
    if code == EXIT_UNVERIFIED:
        return code
    code = cmd_index(args)
    if code != EXIT_PASS:
        return code
    return cmd_coverage(args)


def main() -> int:
    parser = argparse.ArgumentParser(description="ADR-308 语料库台账（validate/index/coverage）")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("validate", help="结构校验（语义在 Rust）")
    p.add_argument("path", nargs="?", default=str(ROOT / "corpus"))
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_validate)

    for name, fn in (("index", cmd_index), ("coverage", cmd_coverage),
                     ("gate", cmd_gate), ("all", cmd_all)):
        p = sub.add_parser(name)
        p.add_argument("--root", default=str(ROOT / "corpus"))
        p.add_argument("--json", action="store_true")
        p.add_argument("--check", action="store_true", help="未登记的结构性缺口即判红")
        p.add_argument(
            "--strict",
            action="store_true",
            help="额外把「样本不足」也判红（发版闸用；日常只用 --check）",
        )
        if name in ("index", "all"):
            p.add_argument(
                "--derive-cell",
                action="store_true",
                help="对无归属的自动采集局，按已观测事实派生 coverage_cell（显式动作）",
            )
        p.set_defaults(func=fn)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
