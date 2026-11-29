#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""悬浮助手 · 日落测量构造数据单测（M0 · 0-2，2026-09-14）。

目的
----
用**构造数据**验证 `tools/sunset_eval.py` 的匹配 / 覆盖率 / 致命漏判口径**真的会响应**
（防「指标恒 1.0 的假绿」）：既要有全匹配 → 1.0 的正样本，也必须有不匹配 → 明显低于 1.0
的负样本向量（miss / spurious / F-1 / F-2 / F-3），并覆盖 `unknown` 超限强制不达标、
`contract_incomplete` / `unclassified` 不进分子、`invalid` 真值不进分母等边界。

形态
----
全仓无 pytest 基础设施（无 `pytest.ini`、零 `import pytest`），故沿用 `tools/test_update_english_terms.py`
的 **stdlib + assert** 先例：本文件不依赖第三方，`python tools/test_sunset_eval.py` 退出码 0=全绿。

字段名来源
----------
构造向量一律用 `schema.SUNSET_MATCH_KEY_FIELDS` 位置化拼装（不硬编码字段名副本），
阈值 / 类名亦取自 `ndjson_schema`，防与口径真相源漂移（L1-016 / L1-018）。
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from protocol import ndjson_schema as schema  # noqa: E402
import sunset_eval as se  # noqa: E402

_KF = schema.SUNSET_MATCH_KEY_FIELDS


def ev(session, turn, kind, side, slot):
    """按 §2.2.3 ④ 匹配键位置化构造一条事件（字段名取自 schema，不硬编码）。"""
    return dict(zip(_KF, (session, turn, kind, side, slot)))


def five_kinds(session):
    """五类各一条（互不相同的匹配键）——用于构造「全匹配 → 1.0」正样本。"""
    return [
        ev(session, 1, "turn_begin", "my", 1),
        ev(session, 1, "skill_use", "my", 1),
        ev(session, 1, "damage", "enemy", 1),
        ev(session, 2, "energy_change", "my", 2),
        ev(session, 2, "switch_pet", "enemy", 2),
    ]


# ── 用例 ───────────────────────────────────────────────────────

def case_perfect_match():
    """正样本：真值 = 识别 ⇒ 覆盖率 1.0、无 F-1/F-2/F-3、pass=True。"""
    truth = five_kinds("S")
    r = se.evaluate_session("S", truth, [dict(e) for e in truth])
    assert r["min_coverage"] == 1.0, r["min_coverage"]
    assert r["truth_keys_unique"] == 5 and r["recog_keys_unique"] == 5
    assert r["fatal"]["f1_count"] == 0 and r["fatal"]["f2_wrong_side_or_slot_count"] == 0
    assert r["fatal"]["f3_turn_misalign_count"] == 0
    assert r["truth_incomplete"] is False
    assert r["pass"] is True, r


def case_miss_is_not_green():
    """负样本 · miss：真值有 damage、识别无 ⇒ 该覆盖 < 1.0 且 F-1 命中（防恒 1.0 假绿）。"""
    truth = [
        ev("S", 1, "skill_use", "my", 1),
        ev("S", 1, "damage", "enemy", 1),
    ]
    visual = [ev("S", 1, "skill_use", "my", 1)]  # 缺 damage
    r = se.evaluate_session("S", truth, visual)
    assert r["classes"]["damage"]["coverage_k"] == 0.0, r["classes"]["damage"]
    assert r["classes"]["damage"]["missed_k"] == 1
    assert "damage" in r["fatal"]["f1_missing_class"], r["fatal"]["f1_missing_class"]
    assert r["min_coverage"] == 0.0 and r["pass"] is False, r


def case_spurious_wrong_side_is_f2():
    """负样本 · F-2 错侧：识别侧同 (turn,kind) 但 side 不同 ⇒ F-2=1（且 F-1 不应误报）。"""
    truth = [
        ev("S", 1, "skill_use", "my", 1),
        ev("S", 2, "skill_use", "my", 2),
    ]
    visual = [
        ev("S", 1, "skill_use", "enemy", 1),  # 错侧 ⇒ spurious ⇒ F-2
        ev("S", 2, "skill_use", "my", 2),     # 命中
    ]
    r = se.evaluate_session("S", truth, visual)
    assert r["fatal"]["f2_wrong_side_or_slot_count"] == 1, r["fatal"]
    assert r["fatal"]["f1_count"] == 0, r["fatal"]  # 该类仍有命中 ⇒ 非整类缺失
    assert r["classes"]["skill_use"]["coverage_k"] == 0.5
    assert r["pass"] is False


def case_spurious_wrong_slot_is_f2():
    """负样本 · F-2 错槽：识别侧同 (turn,kind) 但 slot 不同 ⇒ F-2=1。"""
    truth = [
        ev("S", 1, "damage", "my", 1),
        ev("S", 2, "damage", "my", 2),
    ]
    visual = [
        ev("S", 1, "damage", "my", 3),  # 错槽 ⇒ F-2
        ev("S", 2, "damage", "my", 2),
    ]
    r = se.evaluate_session("S", truth, visual)
    assert r["fatal"]["f2_wrong_side_or_slot_count"] == 1, r["fatal"]
    assert r["fatal"]["f3_turn_misalign_count"] == 0


def case_turn_misalign_is_f3():
    """负样本 · F-3 回合错位：同 (kind,side,slot) 但 turn 不同 ⇒ F-3=1。"""
    truth = [
        ev("S", 1, "switch_pet", "my", 1),
        ev("S", 3, "switch_pet", "my", 1),  # 仅 turn 不同
    ]
    visual = [
        ev("S", 1, "switch_pet", "my", 1),  # 命中
        ev("S", 2, "switch_pet", "my", 1),  # 回合错位 ⇒ F-3
    ]
    r = se.evaluate_session("S", truth, visual)
    assert r["fatal"]["f3_turn_misalign_count"] == 1, r["fatal"]
    assert r["fatal"]["f2_wrong_side_or_slot_count"] == 0
    assert r["fatal"]["f1_count"] == 0
    assert r["classes"]["switch_pet"]["coverage_k"] == 0.5


def case_contract_incomplete_not_in_numerator():
    """识别侧缺 turn/slot ⇒ contract_incomplete，不进分子、不计入 spurious。"""
    truth = [ev("S", 1, "skill_use", "my", 1)]
    visual = [{"session": "S", "kind": "skill_use", "side": "my"}]  # 缺 turn/slot
    r = se.evaluate_session("S", truth, visual)
    assert r["recog_buckets"][schema.SUNSET_EVENT_CONTRACT_INCOMPLETE] == 1, r["recog_buckets"]
    assert r["recog_keys_unique"] == 0
    assert r["fatal"]["other_spurious_count"] == 0
    assert r["classes"]["skill_use"]["coverage_k"] == 0.0  # 真值有、识别无 ⇒ miss


def case_unclassified_not_in_numerator():
    """识别侧 kind 落 EVENT_KINDS 但不属五类（如 faint）⇒ unclassified，不进分子。"""
    truth = [ev("S", 1, "skill_use", "my", 1)]
    visual = [ev("S", 1, "skill_use", "my", 1), ev("S", 1, "faint", "enemy", 1)]
    r = se.evaluate_session("S", truth, visual)
    assert r["recog_buckets"][schema.SUNSET_UNCLASSIFIED_LABEL] == 1, r["recog_buckets"]
    assert r["recog_keys_unique"] == 1  # 仅五类那条进分子
    assert r["min_coverage"] == 1.0 and r["pass"] is True


def case_truth_invalid_not_in_denominator():
    """真值侧五类但 turn=null（当前真值侧现状）⇒ invalid，不进分母并出标注。"""
    truth = [ev("S", None, "skill_use", "my", 1)]
    visual = []
    r = se.evaluate_session("S", truth, visual)
    assert r["truth_buckets"][se.TRUTH_INVALID] == 1, r["truth_buckets"]
    assert r["classes"]["skill_use"]["truth_k"] == 0
    assert r["min_coverage"] is None and r["pass"] is False
    assert any("键不完整" in n for n in r["notes"]), r["notes"]


def case_unknown_over_limit_forces_fail():
    """真值侧 unknown 占比 > 10% ⇒ 追加固定文案且强制 pass=False（即使覆盖满）。"""
    truth = five_kinds("S") + [ev("S", 9, "unknown", "my", 1)]
    r = se.evaluate_session("S", truth, [dict(e) for e in five_kinds("S")])
    assert r["min_coverage"] == 1.0, r["min_coverage"]
    assert r["truth_incomplete"] is True
    assert r["pass"] is False, "unknown 超限必须强制不达标"
    assert any(schema.SUNSET_TRUTH_INCOMPLETE_NOTE in n for n in r["notes"]), r["notes"]


def case_unknown_at_limit_is_ok():
    """边界：unknown 占比 = 10%（不 > 10%）⇒ 不触发 incomplete，pass 由覆盖率决定。

    构造 9 条五类键 + 1 条 unknown ⇒ 1/10 = 10%，恰好落在阈值上（条件为严格大于）。
    """
    truth = [ev("S", i, "turn_begin", "my", 1) for i in range(1, 10)]  # 9 条五类
    truth += [ev("S", 9, "unknown", "my", 1)]  # 1 条 unknown
    visual = [ev("S", i, "turn_begin", "my", 1) for i in range(1, 10)]
    r = se.evaluate_session("S", truth, visual)
    assert r["truth_unknown_ratio"] == 0.1, r["truth_unknown_ratio"]
    assert r["truth_incomplete"] is False
    assert r["pass"] is True, r


# ── CLI 端到端（产物 + 台账）────────────────────────────────────

def _write_ndjson(path: Path, events: list[dict]) -> None:
    path.write_text(
        "\n".join(schema.to_ndjson_line(e) for e in events) + "\n", encoding="utf-8"
    )


def case_cli_end_to_end():
    """CLI 端到端：逐场产物落盘 + 台账连续计数（通过 → 不通过 归零）。"""
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        truth = tmp / "truth.ndjson"
        visual = tmp / "visual.ndjson"
        # 场 1：全匹配 ⇒ pass、连续=1
        _write_ndjson(truth, five_kinds("S1"))
        _write_ndjson(visual, five_kinds("S1"))
        r = subprocess.run(
            [sys.executable, str(HERE / "sunset_eval.py"),
             "--truth", str(truth), "--visual", str(visual), "--out-dir", str(tmp)],
            capture_output=True, text=True, encoding="utf-8",
        )
        assert r.returncode == 0, r.stderr
        rep1 = json.loads((tmp / schema.SUNSET_EVAL_DIR / "S1.json").read_text(encoding="utf-8"))
        assert rep1["pass"] is True, rep1
        hist1 = (tmp / schema.SUNSET_EVAL_HISTORY_FILE).read_text(encoding="utf-8").strip().splitlines()
        assert len(hist1) == 1 and json.loads(hist1[0])["consecutive_pass"] == 1, hist1

        # 场 2：缺一整类 ⇒ 不通过、连续归零
        _write_ndjson(truth, five_kinds("S2"))
        _write_ndjson(visual, five_kinds("S2")[:-1])  # 少一条 ⇒ 该类全缺
        r = subprocess.run(
            [sys.executable, str(HERE / "sunset_eval.py"),
             "--truth", str(truth), "--visual", str(visual), "--out-dir", str(tmp)],
            capture_output=True, text=True, encoding="utf-8",
        )
        assert r.returncode == 0, r.stderr
        hist2 = (tmp / schema.SUNSET_EVAL_HISTORY_FILE).read_text(encoding="utf-8").strip().splitlines()
        last = json.loads(hist2[-1])
        assert last["session"] == "S2" and last["pass"] is False and last["consecutive_pass"] == 0, hist2


CASES = [
    case_perfect_match,
    case_miss_is_not_green,
    case_spurious_wrong_side_is_f2,
    case_spurious_wrong_slot_is_f2,
    case_turn_misalign_is_f3,
    case_contract_incomplete_not_in_numerator,
    case_unclassified_not_in_numerator,
    case_truth_invalid_not_in_denominator,
    case_unknown_over_limit_forces_fail,
    case_unknown_at_limit_is_ok,
    case_cli_end_to_end,
]


def main() -> int:
    failures = 0
    for case in CASES:
        try:
            case()
        except AssertionError as e:
            failures += 1
            print(f"[FAIL] {case.__name__}: {e}")
        else:
            print(f"[PASS] {case.__name__}")
    if failures:
        print(f"{failures}/{len(CASES)} 用例失败")
        return 1
    print(f"全部 {len(CASES)} 用例通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
