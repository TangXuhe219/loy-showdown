#!/usr/bin/env python3
"""悬浮助手 · 军师动作合法性指标驱动器（M0 · 0-2 ⑤，2026-09-14）。

用途
----
算出 M0 三指标之一的 `advisor_action_validity`：
把「军师动作建议」逐个交给**引擎合法集**（Rust Core `LegalActionGenerator`）判定，
`advisor_action_validity = 判定为合法的动作数 / 参与校验的动作总数`。

两段式形态（本文件不复制任何合法性判定逻辑）
--------------------------------------------
1. Rust Core（`core/battle-core/tests/advisor_validity.rs`，cargo test 单跑）：
   - 用公开构造器构造正/负样本状态 → 调 `LegalActionGenerator.generate_actions`
     → 逐样本判成员关系 → 产出 `<out>/advisor_validity.ndjson`（逐 case 记录 + summary），
     并断言「引擎判定 == 期望」（合法性唯一真相源在 Rust，L1-003 / L1-018）。
2. 本脚本（Python，编排 + 指标算术 + 台账，L1-015 离线不阻塞）：
   - 调 `cargo test` 驱动上面的断言；随后**独立复核**产物（schema / 逐 case 自洽 / summary 与 cases 一致），
   - 算出指标并落盘报告 `<out>/advisor_validity.json`、追加台账 `<out>/advisor_validity_history.jsonl`。

口径唯一真相源
--------------
指标名 / 产物命名 / schema 版本全部 import 自 `tools/protocol/ndjson_schema.py`
（`METRIC_ADVISOR_ACTION_VALIDITY` / `ADVISOR_VALIDITY_*`），本脚本**不自造**名字或路径（L1-016 / L1-018）。

当前实际实现效果（务必按此理解，勿过度解读）
--------------------------------------------
- 驱动的是 **Rust 测试内构造的样本**，**不来自真实对局、也不来自 MCTS 军师输出**：
  M0 只证明「引擎校验器可用 + 合法集语义可断言 + 指标口径可计算」；
  接真实军师推荐输出（含展示名 → 结构化的反解析）推迟到 M2（军师浮窗融合），
  届时方具统计意义。产物 / 台账均带 `metric_scope="constructed"` 标注，**不得据本值宣称军师质量**。
- 脚本**复核**产物而不重算合法性：合法性判定不得在 Python 复制（L1-003 / L1-018）。
  复核项 = ①schema 版本匹配；②逐 case `matched == (expected_valid == actual_valid)`；
  ③summary 的 total/matched 与逐 case 复算一致；④summary 声明 `failed_case_ids` 与实际不符即失败；
  ⑤样本须同时含正/负样本（防「全正样本 ⇒ 指标恒 1.0」的退化 fixture）。
- 指标 `advisor_action_validity` 在本阶段＝**校验器在构造样本上的一致性**，全绿即 1.0；
  这是 M0 的**可用性判据**，不是军师质量指标。
- 产物落在默认 `temp_references/docs/`（被 .gitignore 屏蔽）；目录不存在自动创建。

用法
----
    python tools/advisor_validity.py                     # 默认输出目录
    python tools/advisor_validity.py --out-dir Z         # 指定输出目录
    python tools/advisor_validity.py --skip-rust         # 只复核既有产物（不调 cargo）

退出码
------
    0 = 指标已产出且通过（validity == 1.0 且样本同时含正/负）
    1 = 产物复核失败 / 指标未通过
    2 = 输入错误（产物缺失 / NDJSON 非法 / schema 不匹配）
    3 = Rust 侧校验未通过（cargo 非 0 退出）

✅ 符合 L1-003（业务下沉 Rust Core）、L1-015（离线批量）、L1-016（命名收敛于 ndjson_schema）、
   L1-018（合法性规则单一真相源 = 引擎）、L2-004（可脱离平台单测）、
   L2-014（已知限制显式标注）、L1-019（缺口不静默）
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from protocol import ndjson_schema as schema  # noqa: E402  （口径常量唯一来源）

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "temp_references" / "docs"

EXIT_OK, EXIT_ASSERT, EXIT_INPUT, EXIT_RUST = 0, 1, 2, 3


# ── Rust 侧驱动 ──────────────────────────────────────────────

def run_rust_validation(out_dir: Path) -> int:
    """调 cargo test 跑 Rust 侧引擎合法性校验（合法性判定只在 Rust Core）。"""
    cmd = [
        "cargo", "test", "-p", "battle-core", "--test", "advisor_validity",
        "--offline", "--", "--nocapture",
    ]
    env = os.environ.copy()
    env["LOY_ADVISOR_OUT"] = str(out_dir)
    print(f"[信息] Rust 侧引擎合法性校验：{' '.join(cmd)}（cwd={REPO_ROOT / 'core'}）")
    try:
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT / "core"), env=env)
    except FileNotFoundError:
        print("[错误] 未找到 cargo 可执行文件，无法跑 Rust 侧引擎合法性校验", file=sys.stderr)
        return EXIT_RUST
    return EXIT_OK if proc.returncode == 0 else EXIT_RUST


# ── 产物加载与独立复核 ───────────────────────────────────────

def load_artifact(path: Path) -> tuple[list[dict], dict]:
    """读 Rust 侧产物 NDJSON，返回 (case 记录, summary 记录)；结构非法直接抛 ValueError。"""
    if not path.is_file():
        raise FileNotFoundError(f"军师校验产物缺失：{path}")
    cases: list[dict] = []
    summary: dict | None = None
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
        if obj.get("schema_version") != schema.ADVISOR_VALIDITY_SCHEMA_VERSION:
            raise ValueError(
                f"{path.name}:{lineno} schema_version 不匹配："
                f"期望 {schema.ADVISOR_VALIDITY_SCHEMA_VERSION}，实际 {obj.get('schema_version')!r}"
            )
        kind = obj.get("kind")
        if kind == "case":
            cases.append(obj)
        elif kind == "summary":
            if summary is not None:
                raise ValueError(f"{path.name} 出现多条 summary")
            summary = obj
        else:
            raise ValueError(f"{path.name}:{lineno} 未知 kind：{kind!r}")
    if summary is None:
        raise ValueError(f"{path.name} 缺少 summary 记录")
    if not cases:
        raise ValueError(f"{path.name} 无 case 记录")
    return cases, summary


def verify_artifact(cases: list[dict], summary: dict) -> list[str]:
    """独立复核产物自洽性（不重算合法性判定，只核一致性）。返回问题清单。"""
    problems: list[str] = []

    for c in cases:
        case_id = c.get("case_id")
        expected = c.get("expected_valid")
        actual = c.get("actual_valid")
        matched = c.get("matched")
        if not isinstance(expected, bool) or not isinstance(actual, bool):
            problems.append(f"case {case_id}: expected_valid/actual_valid 必须为布尔")
            continue
        if not isinstance(matched, bool):
            problems.append(f"case {case_id}: matched 必须为布尔")
            continue
        if matched != (expected == actual):
            problems.append(
                f"case {case_id}: matched={matched} 与 expected/actual 不一致"
                f"（expected={expected} actual={actual}）"
            )

    recomputed_matched = sum(1 for c in cases if c.get("matched") is True)
    recomputed_total = len(cases)
    if summary.get("total") != recomputed_total:
        problems.append(f"summary.total={summary.get('total')!r} 与逐 case 计数 {recomputed_total} 不一致")
    if summary.get("matched") != recomputed_matched:
        problems.append(f"summary.matched={summary.get('matched')!r} 与逐 case 计数 {recomputed_matched} 不一致")

    failed_ids = sorted(
        c.get("case_id") for c in cases if c.get("matched") is not True
    )
    declared_failed = sorted(summary.get("failed_case_ids") or [])
    if declared_failed != failed_ids:
        problems.append(
            f"summary.failed_case_ids={declared_failed} 与实际不符 {failed_ids}"
        )

    positive = sum(1 for c in cases if c.get("expected_valid") is True)
    negative = recomputed_total - positive
    if positive == 0 or negative == 0:
        problems.append(
            f"样本须同时含正/负样本（当前正 {positive} / 负 {negative}）——防指标恒 1.0 的退化 fixture"
        )
    if summary.get("positive_cases") != positive:
        problems.append(
            f"summary.positive_cases={summary.get('positive_cases')!r} 与逐 case 计数 {positive} 不一致"
        )

    return problems


def build_report(cases: list[dict], summary: dict) -> dict:
    """由复核后的产物构造指标报告（指标名 / 路径口径取自 ndjson_schema）。"""
    total = len(cases)
    matched = sum(1 for c in cases if c.get("matched") is True)
    positive = sum(1 for c in cases if c.get("expected_valid") is True)
    failed_ids = sorted(c.get("case_id") for c in cases if c.get("matched") is not True)
    validity = matched / total if total else None
    passed = bool(total > 0 and matched == total and positive > 0 and total - positive > 0)

    notes = [
        "样本为 Rust 测试内**构造状态**，不来自真实对局 / MCTS 军师输出 ⇒ 本指标为"
        "「校验器在构造样本上的一致性」，不具统计意义，不得据以宣称军师质量。",
        "接真实军师推荐输出（含展示名→结构化反解析）归 M2（军师浮窗融合）。",
    ]
    if not (positive and total - positive):
        notes.append("样本未同时含正/负样本，指标不可信。")
    if failed_ids:
        notes.append("未通过样本 case_id：" + ",".join(str(i) for i in failed_ids))

    return {
        "schema": schema.ADVISOR_VALIDITY_SCHEMA_VERSION,
        "contract": "任务清单 M0 0-2 · 三指标口径 advisor_action_validity（引擎合法性校验）",
        "generator": "tools/advisor_validity.py",
        "metric": schema.METRIC_ADVISOR_ACTION_VALIDITY,
        "metric_scope": "constructed",
        "total": total,
        "matched": matched,
        "validity": validity,
        "positive_cases": positive,
        "negative_cases": total - positive,
        "failed_case_ids": failed_ids,
        "pass": passed,
        "notes": notes,
    }


# ── 台账（风格对齐 sunset_eval.py::append_history）───────────

def append_history(path: Path, report: dict) -> None:
    row = {
        "ts": datetime.datetime.now().isoformat(timespec="seconds"),
        "metric": report["metric"],
        "metric_scope": report["metric_scope"],
        "total": report["total"],
        "matched": report["matched"],
        "validity": report["validity"],
        "positive_cases": report["positive_cases"],
        "negative_cases": report["negative_cases"],
        "failed_case_ids": report["failed_case_ids"],
        "pass": report["pass"],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


# ── 渲染 ─────────────────────────────────────────────────────

def render_text(report: dict) -> str:
    validity = report["validity"]
    lines = [
        f"M0 三指标 · {report['metric']}（口径源：ndjson_schema）",
        f"  scope={report['metric_scope']}  pass={report['pass']}  "
        f"validity={'null' if validity is None else format(validity, '.4f')}  "
        f"matched={report['matched']}/{report['total']}",
        f"  正样本 {report['positive_cases']} / 负样本 {report['negative_cases']}"
        f"  未通过={report['failed_case_ids']}",
    ]
    for note in report["notes"]:
        lines.append(f"  [标注] {note}")
    lines.append(
        "  说明：合法集唯一真相源 = Rust Core LegalActionGenerator（L1-003 / L1-018）；"
        "本指标 M0 为构造样本一致性，非军师质量。"
    )
    return "\n".join(lines)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="M0 三指标 · advisor_action_validity（引擎合法性校验驱动器）"
    )
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR,
                        help="产物 / 报告 / 台账输出目录（默认 temp_references/docs）")
    parser.add_argument("--skip-rust", action="store_true",
                        help="不调用 cargo test，只复核既有产物并算指标")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    out_dir: Path = args.out_dir
    print("=== M0 三指标 · advisor_action_validity（0-2 ⑤）")
    print(f"  输出目录 : {out_dir}")

    if not args.skip_rust:
        code = run_rust_validation(out_dir)
        if code != EXIT_OK:
            print("[错误] Rust 侧引擎合法性校验失败", file=sys.stderr)
            return code
    else:
        print("  Rust 侧   : 已跳过（--skip-rust）")

    artifact = out_dir / schema.ADVISOR_VALIDITY_ARTIFACT_FILE
    try:
        cases, summary = load_artifact(artifact)
    except (FileNotFoundError, ValueError) as e:
        print(f"[错误] 产物加载失败：{e}", file=sys.stderr)
        return EXIT_INPUT

    problems = verify_artifact(cases, summary)
    report = build_report(cases, summary)
    if problems:
        report["pass"] = False
        report["verify_problems"] = problems

    report_path = out_dir / schema.ADVISOR_VALIDITY_REPORT_FILE
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    append_history(out_dir / schema.ADVISOR_VALIDITY_HISTORY_FILE, report)

    print(f"  [产出] 指标报告 → {report_path}")
    print(f"  [产出] 历史台账 → {out_dir / schema.ADVISOR_VALIDITY_HISTORY_FILE}")
    print(render_text(report))

    if problems:
        print("[复核失败] 产物自洽性：", file=sys.stderr)
        for item in problems:
            print(f"  - {item}", file=sys.stderr)
        return EXIT_ASSERT
    if not report["pass"]:
        print("[未通过] advisor_action_validity 未达 1.0（存在未通过样本）", file=sys.stderr)
        return EXIT_ASSERT
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
