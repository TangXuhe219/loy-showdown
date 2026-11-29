#!/usr/bin/env python3
"""悬浮助手 · 日落门槛测量（M0 · 0-2，2026-09-14）。

用途
----
把「真值侧事件」与「识别侧事件」按 §2.2.3 ④ 匹配键做**键匹配**，算出五类事件的覆盖率、
致命漏判（F-1/F-2/F-3），并逐场产出 `sunset_eval/<session>.json`、追加总台账
`sunset_eval_history.jsonl`。

口径唯一真相源
--------------
本脚本**不持有任何阈值 / 类名 / 字段名 / 文案副本**：全部口径常量 import 自
`tools/protocol/ndjson_schema.py`（§2.2.3 ①③④⑤⑦⑧ 已在 schema 层固化，另有 import 期断言）。
阈值调整须**先改 §2.2.3 + schema + 单测 → 再改本脚本**（L1-018 单向流程）。

两侧输入（物理隔离 · §2.2.3 ②）
--------------------------------
- 真值侧 `--truth`：**独立真值 NDJSON**（键契约，`session/turn/kind/side/slot` 齐备；
  `session.ndjson × E-14 turn/slot` 的 join 归上游 E-14/E-13，本脚本不猜、不补）。
- 识别侧 `--visual`：`tools/visual_event_export.py` 产物（`*.visual_events.ndjson`，纯视觉链路）。

当前实际实现效果（务必按此理解，勿过度解读）
--------------------------------------------
1. **匹配键去重**：同一 `(session,turn,kind,side,slot)` 重复出现只计一次（键集合语义），
   因此覆盖率分母 = 该场该类的**唯一真值键数**；原始行数会在台账留痕以便对照。
2. **真值侧分桶**（只进五类的键进分母）：`key`（五类且五键合法）进分母；
   `unknown`（B-07 零伪造口径）与 `other`（`battle_start` 等六类外取值）**不进分母**；
   `invalid`（五类但键缺失/非法，如当前真值侧 `turn`/`actor` 恒 null）**不进分母并计告警**
   （L1-019，不得静默剔除）。
3. **识别侧分桶**：直接复用 `schema.classify_sunset_event`；仅 `ok` 桶进分子，
   `contract_incomplete` / `unclassified` 均不进分子并留痕（§2.2.3 ③）。
4. **覆盖率**：`coverage_k = matched_k / truth_k`；`min_coverage` 只对 `truth_k ≥ 1` 的类取最小
   （`truth_k = 0` 的类标「该类本场无真值事件（未测）」，**不视为 100% 通过**）；
   `coverage_micro/macro` 按 §2.2.3 ⑤ **仅报告、不参与门槛**（macro 只对已测类取均值）。
5. **致命漏判**：F-1 = 某类 `truth_k ≥ 1` 且 `matched_k = 0`；F-2 = 识别侧 spurious 键命中
   某真值键的 `(turn,kind)` 但 `side`/`slot` 不同（错侧/错槽）；F-3 = 命中某真值键的
   `(kind,side,slot)` 但 `turn` 不同（回合错位）。**单条 spurious 按 F-2 → F-3 优先级归一类**
   （§2.2.3 未定义重叠归属，此处显式收敛，防重复计数；两者均为 0 才通过，优先级不影响达标判定）。
6. **达标判定**：`pass = 真值可测 且 min_coverage ≥ 0.95 且 F-1/F-2/F-3 均 0`；
   若真值侧 `kind=unknown` 占比 > 10% ⇒ 追加 `SUNSET_TRUTH_INCOMPLETE_NOTE` 且 **强制 pass=false**
   （§2.2.3 ⑧，不得据此判达标）。
7. **连续通过计数**：台账字段 `consecutive_pass`；某场不通过即归零重新起算（§2.2.3 ⑦）。
   重跑同一 `session` 时先丢弃该 session 的尾行再重算，避免重复累加虚增连续数（L1-019）。

用法
----
    python tools/sunset_eval.py --truth T.ndjson --visual V.visual_events.ndjson
    python tools/sunset_eval.py --truth A.ndjson --truth B.ndjson --visual V.ndjson --out-dir Z

产出
----
    <out-dir>/sunset_eval/<session>.json    逐场报告（五类明细 + 覆盖率 + 致命漏判 + pass）
    <out-dir>/sunset_eval_history.jsonl     总台账（每场一行：ts/session/min_coverage/f1/f2/f3/pass/连续计数）

退出码
------
    0 = 测量完成（**含不达标**，pass 记录在产物内，不作为进程失败）
    2 = 输入错误（未指定输入 / 文件不存在 / NDJSON 非法 / 非 JSON 对象）

✅ 符合 L1-015（离线批量不阻塞）、L1-016（口径收敛于 ndjson_schema，不自造）、
   L1-018（阈值 / 类名单一真相源）、L1-019（缺口不静默、不猜值）、L2-011（风格对齐 recognition_eval）
"""
from __future__ import annotations

import argparse
import collections
import datetime
import json
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from protocol import ndjson_schema as schema  # noqa: E402  （口径常量唯一来源）

SCHEMA_VERSION = 1

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "temp_references" / "docs"

EXIT_OK, EXIT_INPUT = 0, 2

# §2.2.3 ④ 匹配键的字段名与位置（顺序由 schema 的 import 期断言锁死）。
KEY_FIELDS = schema.SUNSET_MATCH_KEY_FIELDS
_I_SESSION, _I_TURN, _I_KIND, _I_SIDE, _I_SLOT = range(len(KEY_FIELDS))
assert len(KEY_FIELDS) == 5 and KEY_FIELDS[_I_KIND] == "kind", (
    "SUNSET_MATCH_KEY_FIELDS 顺序变化，须同步本脚本的键数据提取"
)

# 真值侧分桶（**评测内部记账**，非跨脚本契约；契约取值域见 schema.SUNSET_EVENT_*）。
TRUTH_KEY = "key"            # 五类且五键合法 ⇒ 进分母
TRUTH_UNKNOWN = "unknown"   # kind=unknown ⇒ 不进分母（B-07）
TRUTH_OTHER = "other"       # kind 落 EVENT_KINDS 但不属五类 ⇒ 不进分母
TRUTH_INVALID = "invalid"   # 五类但键缺失/非法 ⇒ 不进分母并计告警
TRUTH_BUCKETS = (TRUTH_KEY, TRUTH_UNKNOWN, TRUTH_OTHER, TRUTH_INVALID)


# ── 输入加载 ──────────────────────────────────────────────────

def load_ndjson(path: Path) -> list[dict]:
    """读 NDJSON 为对象列表；空行跳过，非法 JSON / 非对象直接抛 ValueError。"""
    if not path.is_file():
        raise FileNotFoundError(f"输入缺失：{path}")
    records: list[dict] = []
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
        records.append(obj)
    return records


def group_by_session(records: list[dict]) -> dict[str, list[dict]]:
    """按匹配键首字段（session）分组；缺 session / 非字符串的条目归入空串组（由上层计告警）。"""
    grouped: dict[str, list[dict]] = collections.defaultdict(list)
    for record in records:
        session = record.get(KEY_FIELDS[_I_SESSION])
        grouped[session if isinstance(session, str) else ""].append(record)
    return grouped


# ── 真值侧分桶 ─────────────────────────────────────────────────

def classify_truth_event(event: dict) -> tuple[str, list[str]]:
    """归置单条**真值侧**事件，返回 `(分桶, 问题清单)`；**不抛异常**。

    仅 `key` 桶进分母（§2.2.3 ① 五类）；`unknown` / `other` / `invalid` 均不进分母。
    `invalid` 覆盖「五类但键缺失或非法」：当前真值侧 `turn`/`actor` 恒 null，会落此处并计告警
    （join 归上游 E-14，本脚本不补值，L1-016 / L1-019）。
    """
    if not isinstance(event, dict):
        return TRUTH_INVALID, [f"事件必须是 JSON 对象: {type(event).__name__}"]

    missing = [f for f in KEY_FIELDS if f not in event]
    if missing:
        # 连 kind 都读不到时无法分类，按 invalid 记账
        return TRUTH_INVALID, [f"缺字段: {','.join(missing)}"]

    kind = event[KEY_FIELDS[_I_KIND]]
    if kind == schema.EVENT_KIND_UNKNOWN:
        return TRUTH_UNKNOWN, []
    if kind not in schema.SUNSET_EVENT_KINDS:
        return TRUTH_OTHER, []

    issues: list[str] = []
    session = event[KEY_FIELDS[_I_SESSION]]
    if not isinstance(session, str) or not session:
        issues.append(f"session 必须为非空字符串: {session!r}")
    turn = event[KEY_FIELDS[_I_TURN]]
    if not isinstance(turn, int) or isinstance(turn, bool) or turn < 0:
        issues.append(f"turn 必须为非负整数（当前真值侧常为 null，join 归上游 E-14）: {turn!r}")
    side = event[KEY_FIELDS[_I_SIDE]]
    if side not in schema.ALIGN_SIDES:
        issues.append(
            f"side 非法: {side!r}（须已由上游把 actor 映射为 {schema.ALIGN_SIDES}）"
        )
    slot = event[KEY_FIELDS[_I_SLOT]]
    if not isinstance(slot, int) or isinstance(slot, bool) or slot < schema.SUNSET_SLOT_MIN:
        issues.append(f"slot 必须为 ≥{schema.SUNSET_SLOT_MIN} 的整数（1-based）: {slot!r}")

    if issues:
        return TRUTH_INVALID, issues
    return TRUTH_KEY, []


# ── 键匹配与指标 ───────────────────────────────────────────────

def key_of(event: dict) -> tuple:
    """按 §2.2.3 ④ 匹配键取元组（顺序 = schema.SUNSET_MATCH_KEY_FIELDS）。"""
    return tuple(event[f] for f in KEY_FIELDS)


def _fatal_classification(spurious: set[tuple], truth: set[tuple]) -> dict:
    """按 §2.2.3 ⑥ 把 spurious 键归入 F-2 / F-3（F-2 优先，其余单列）。"""
    truth_by_turn_kind: dict[tuple, set] = collections.defaultdict(set)
    truth_by_kind_side_slot: dict[tuple, set] = collections.defaultdict(set)
    for k in truth:
        truth_by_turn_kind[(k[_I_TURN], k[_I_KIND])].add((k[_I_SIDE], k[_I_SLOT]))
        truth_by_kind_side_slot[(k[_I_KIND], k[_I_SIDE], k[_I_SLOT])].add(k[_I_TURN])

    f2: list[tuple] = []
    f3: list[tuple] = []
    other: list[tuple] = []
    for s in sorted(spurious):
        if (s[_I_TURN], s[_I_KIND]) in truth_by_turn_kind:
            f2.append(s)  # 键不同 ⇒ side/slot 必不同（错侧 / 错槽）
        elif (s[_I_KIND], s[_I_SIDE], s[_I_SLOT]) in truth_by_kind_side_slot:
            f3.append(s)  # 回合错位
        else:
            other.append(s)
    return {"f2": f2, "f3": f3, "other_spurious": other}


def evaluate_session(session: str, truth_events: list[dict], visual_events: list[dict]) -> dict:
    """算单场指标：五类覆盖率 + 覆盖率汇总 + F-1/F-2/F-3 + pass（§2.2.3 ④⑤⑥⑦⑧）。"""
    truth_buckets: collections.Counter = collections.Counter()
    truth_issues: collections.Counter = collections.Counter()
    truth_keys: set[tuple] = set()
    for event in truth_events:
        bucket, issues = classify_truth_event(event)
        truth_buckets[bucket] += 1
        for item in issues:
            truth_issues[item] += 1
        if bucket == TRUTH_KEY:
            truth_keys.add(key_of(event))

    recog_buckets: collections.Counter = collections.Counter()
    recog_issues: collections.Counter = collections.Counter()
    recog_keys: set[tuple] = set()
    for event in visual_events:
        bucket, issues = schema.classify_sunset_event(event)
        recog_buckets[bucket] += 1
        for item in issues:
            recog_issues[item] += 1
        if bucket == schema.SUNSET_EVENT_OK:
            recog_keys.add(key_of(event))

    matched = truth_keys & recog_keys
    spurious = recog_keys - truth_keys

    classes: dict[str, dict] = {}
    for kind in schema.SUNSET_EVENT_KINDS:
        truth_k = sum(1 for k in truth_keys if k[_I_KIND] == kind)
        matched_k = sum(1 for k in matched if k[_I_KIND] == kind)
        spurious_k = sum(1 for k in spurious if k[_I_KIND] == kind)
        classes[kind] = {
            "truth_k": truth_k,
            "matched_k": matched_k,
            "missed_k": truth_k - matched_k,
            "spurious_k": spurious_k,
            "coverage_k": (matched_k / truth_k) if truth_k else None,
            "measured": truth_k > 0,
        }

    measured = [c for c in classes.values() if c["measured"]]
    min_coverage = min((c["coverage_k"] for c in measured), default=None)
    total_truth = sum(c["truth_k"] for c in classes.values())
    total_matched = sum(c["matched_k"] for c in classes.values())
    coverage_micro = (total_matched / total_truth) if total_truth else None
    coverage_macro = (
        statistics.fmean([c["coverage_k"] for c in measured]) if measured else None
    )

    fatal = _fatal_classification(spurious, truth_keys)
    f1 = sorted(k for k, c in classes.items() if c["truth_k"] >= 1 and c["matched_k"] == 0)

    truth_events_total = sum(truth_buckets.values())
    unknown_ratio = (truth_buckets[TRUTH_UNKNOWN] / truth_events_total) if truth_events_total else 0.0
    truth_incomplete = unknown_ratio > schema.SUNSET_TRUTH_UNKNOWN_MAX_RATIO

    gate_pass = (
        min_coverage is not None
        and min_coverage >= schema.SUNSET_COVERAGE_MIN
        and not f1
        and not fatal["f2"]
        and not fatal["f3"]
    )
    passed = bool(gate_pass and not truth_incomplete)

    notes: list[str] = []
    unmeasured = [k for k, c in classes.items() if not c["measured"]]
    if unmeasured:
        notes.append(
            "本场无真值事件（未测）的类：" + ",".join(unmeasured) + "（不作为 100% 通过）"
        )
    if not measured:
        notes.append("本场五类均无真值 ⇒ 无法测量，不得据此判达标")
    if truth_incomplete:
        notes.append(
            schema.SUNSET_TRUTH_INCOMPLETE_NOTE
            + f"（真值侧 kind=unknown 占比 {unknown_ratio:.2%} > {schema.SUNSET_TRUTH_UNKNOWN_MAX_RATIO:.0%}，"
            "须先收敛 kind_map.json，见 §6 D-02）"
        )
    if truth_buckets[TRUTH_INVALID]:
        notes.append(
            f"真值侧有 {truth_buckets[TRUTH_INVALID]} 条五类事件键不完整（turn/slot 缺失或被 join 上游未补），未进分母"
        )

    return {
        "schema": SCHEMA_VERSION,
        "contract": "实施规范 v1 §2.2.3 日落门槛口径",
        "generator": "tools/sunset_eval.py",
        "session": session,
        "truth_events_total": truth_events_total,
        "truth_buckets": {b: truth_buckets.get(b, 0) for b in TRUTH_BUCKETS},
        "truth_unknown_ratio": unknown_ratio,
        "truth_incomplete": truth_incomplete,
        "truth_contract_issues": dict(truth_issues.most_common()),
        "recog_buckets": {b: recog_buckets.get(b, 0) for b in schema.SUNSET_EVENT_BUCKETS},
        "recog_contract_issues": dict(recog_issues.most_common()),
        "truth_keys_unique": len(truth_keys),
        "recog_keys_unique": len(recog_keys),
        "classes": classes,
        "coverage_micro": coverage_micro,
        "coverage_macro": coverage_macro,
        "min_coverage": min_coverage,
        "fatal": {
            "f1_missing_class": f1,
            "f1_count": len(f1),
            "f2_wrong_side_or_slot_count": len(fatal["f2"]),
            "f2_detail": [list(k) for k in fatal["f2"]],
            "f3_turn_misalign_count": len(fatal["f3"]),
            "f3_detail": [list(k) for k in fatal["f3"]],
            "other_spurious_count": len(fatal["other_spurious"]),
        },
        "notes": notes,
        "pass": passed,
    }


# ── 台账（风格对齐 recognition_eval.py::append_history）──────

def load_history(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    rows: list[dict] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            rows.append(obj)
    return rows


def compute_streak(history: list[dict], session: str, passed: bool) -> int:
    """连续通过计数（§2.2.3 ⑦）；重跑同 session 先丢弃其尾行再重算，防虚增。"""
    rows = list(history)
    if rows and rows[-1].get("session") == session:
        rows = rows[:-1]
    prev = rows[-1] if rows else None
    if not passed:
        return 0
    if prev and prev.get("pass"):
        return int(prev.get("consecutive_pass", 0)) + 1
    return 1


def append_history(path: Path, report: dict, streak: int) -> None:
    row = {
        "ts": datetime.datetime.now().isoformat(timespec="seconds"),
        "session": report["session"],
        "min_coverage": report["min_coverage"],
        "f1": report["fatal"]["f1_count"],
        "f2": report["fatal"]["f2_wrong_side_or_slot_count"],
        "f3": report["fatal"]["f3_turn_misalign_count"],
        "pass": report["pass"],
        "consecutive_pass": streak,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


# ── 渲染 ───────────────────────────────────────────────────────

def render_text(reports: list[dict], streaks: dict[str, int], consecutive_min: int) -> str:
    lines = ["日落门槛测量（实施规范 v1 §2.2.3）"]
    for r in reports:
        mc = r["min_coverage"]
        micro = r["coverage_micro"]
        macro = r["coverage_macro"]
        lines.append(
            f"  - session={r['session']}  pass={r['pass']}  min_coverage="
            f"{'null' if mc is None else format(mc, '.4f')}  F1={r['fatal']['f1_count']} "
            f"F2={r['fatal']['f2_wrong_side_or_slot_count']} F3={r['fatal']['f3_turn_misalign_count']} "
            f"连续={streaks[r['session']]}/{consecutive_min}"
        )
        lines.append(
            f"      真值桶={r['truth_buckets']}  识别桶={r['recog_buckets']}  "
            f"micro={'null' if micro is None else format(micro, '.4f')} "
            f"macro={'null' if macro is None else format(macro, '.4f')}"
        )
        for note in r["notes"]:
            lines.append(f"      [标注] {note}")
    lines.append(
        f"  说明：日落门槛 = 连续 {consecutive_min} 场均通过（min_coverage ≥ "
        f"{schema.SUNSET_COVERAGE_MIN} 且 F-1/F-2/F-3 均为 0）；任一场不通过则计数归零。"
    )
    lines.append(
        "  日落语义（2026-09-17 修订）：达标 = 协议退出运行期判定环、降级为离线度量器；"
        "协议采集与解析能力保留、不弃用（ADR-014 AD-6 v1.2）。"
    )
    return "\n".join(lines)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="日落门槛测量（实施规范 v1 §2.2.3）"
    )
    parser.add_argument(
        "--truth", action="append", default=[], metavar="FILE",
        help="真值侧独立 NDJSON（键契约 session/turn/kind/side/slot，可多次）",
    )
    parser.add_argument(
        "--visual", action="append", default=[], metavar="FILE",
        help="识别侧事件产物（visual_event_export.py 输出，可多次）",
    )
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR), help="输出目录（默认 temp_references/docs）")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if not args.truth or not args.visual:
        print("错误：须同时指定至少一个 --truth 与一个 --visual", file=sys.stderr)
        return EXIT_INPUT

    truth_records: list[dict] = []
    visual_records: list[dict] = []
    for p in args.truth:
        try:
            truth_records += load_ndjson(Path(p))
        except (FileNotFoundError, ValueError) as e:
            print(f"错误：{e}", file=sys.stderr)
            return EXIT_INPUT
    for p in args.visual:
        try:
            visual_records += load_ndjson(Path(p))
        except (FileNotFoundError, ValueError) as e:
            print(f"错误：{e}", file=sys.stderr)
            return EXIT_INPUT

    truth_by_session = group_by_session(truth_records)
    visual_by_session = group_by_session(visual_records)
    sessions = sorted(set(truth_by_session) | set(visual_by_session))

    out_dir = Path(args.out_dir)
    eval_dir = out_dir / schema.SUNSET_EVAL_DIR
    history_path = out_dir / schema.SUNSET_EVAL_HISTORY_FILE
    history = load_history(history_path)

    reports: list[dict] = []
    streaks: dict[str, int] = {}
    for session in sessions:
        report = evaluate_session(
            session, truth_by_session.get(session, []), visual_by_session.get(session, [])
        )
        eval_dir.mkdir(parents=True, exist_ok=True)
        (eval_dir / f"{session or 'unknown_session'}.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        streak = compute_streak(history, session, report["pass"])
        streaks[session] = streak
        append_history(history_path, report, streak)
        reports.append(report)

    print(render_text(reports, streaks, schema.SUNSET_CONSECUTIVE_SESSIONS))
    print(f"逐场报告已写入 {eval_dir}；台账已追加 {history_path}")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
