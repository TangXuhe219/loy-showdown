#!/usr/bin/env python3
"""复现档案证据确认器（ADR-172 P1）。

读取 `tools/gen_regression_fixtures.py` 产出的 `assistant_regression/v1` 档案，执行
**纯数据断言**，回答一个问题：**这份报错的轨迹数据是否真的支持该错误簇？**

- `reproduced`：轨迹里找到了签名声称的违反（如 hp>hpMax、面板有效威力漏增量）⇒ 簇可信；
- `not_reproduced`：轨迹里没有找到 ⇒ 可能误归因/轨迹缺失，需人工复核；
- `pending`：公式/机制类，等 P1 差分重放与机制映射后转 enforce。

这不是「修完代码后的单元回归」——历史轨迹不会因代码修复而变化。修完后的验证靠
`tools/compare_report_clusters.py` 对比新旧时间窗的簇签名（消失=已修）。

用法：
    python tools/verify_regression_fixtures.py --dir reports/20261020/fixtures
    python tools/verify_regression_fixtures.py --dir ... --only-unconfirmed
    python tools/verify_regression_fixtures.py --dir ... --json-out verify.json

退出码：默认 0；`--require-all-reproduced` 时存在 not_reproduced 返回 1。
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _get(obj: Any, *keys: str, default: Any = None) -> Any:
    cur = obj
    for key in keys:
        if cur is None:
            return default
        if isinstance(cur, dict):
            cur = cur.get(key)
        else:
            return default
    return cur if cur is not None else default


def check_state_hp_le_max(fixture: dict[str, Any], side: str = "") -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        state = turn.get("state") if isinstance(turn, dict) else None
        if not isinstance(state, dict):
            continue
        for key in (["my", "enemy"] if not side else [side]):
            s = state.get(key)
            if not isinstance(s, dict):
                continue
            hp, hp_max = s.get("hp"), s.get("hpMax")
            if isinstance(hp, (int, float)) and isinstance(hp_max, (int, float)) and hp_max > 0 and hp > hp_max:
                return False, f"R{turn.get('roundNo')} {key} hp={hp} > hpMax={hp_max}"
    return True, "ok"


def check_state_hp_non_negative(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        state = turn.get("state") if isinstance(turn, dict) else None
        if not isinstance(state, dict):
            continue
        for key in ("my", "enemy"):
            s = state.get(key)
            if isinstance(s, dict) and isinstance(s.get("hp"), (int, float)) and s["hp"] < 0:
                return False, f"R{turn.get('roundNo')} {key} hp={s['hp']} < 0"
    return True, "ok"


def check_state_active_in_roster(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        state = turn.get("state") if isinstance(turn, dict) else None
        if not isinstance(state, dict):
            continue
        for key in ("my", "enemy"):
            s = state.get(key)
            if not isinstance(s, dict):
                continue
            roster = [p.get("name") for p in _as_list(s.get("roster")) if isinstance(p, dict)]
            active = s.get("activeName")
            if roster and active and active not in roster:
                return False, f"R{turn.get('roundNo')} {key} 出战「{active}」不在名单 {roster}"
    return True, "ok"


def check_state_roster_present(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        state = turn.get("state") if isinstance(turn, dict) else None
        if not isinstance(state, dict):
            continue
        for key in ("my", "enemy"):
            s = state.get(key)
            if not isinstance(s, dict) or not _as_list(s.get("roster")):
                return False, f"R{turn.get('roundNo')} {key} 名单为空/缺失"
    return True, "ok"


def check_pending_unattributed_zero(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        pending = _get(turn, "protocol", "pendingUnattributed", default=0)
        if isinstance(pending, int) and pending > 0:
            return False, f"R{turn.get('roundNo')} 待归属动作 {pending}"
    return True, "ok"


def check_no_action_after_faint(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        actions = _get(turn, "protocol", "actions", default=[])
        if not isinstance(actions, list):
            continue
        dead: set[tuple[str, str]] = set()
        for a in actions:
            if not isinstance(a, dict):
                continue
            side = str(a.get("side") or "")
            pet = str(a.get("pet") or "")
            if a.get("kind") == "faint" and pet:
                dead.add((side, pet))
            elif a.get("kind") == "skill" and pet and (side, pet) in dead:
                return False, f"R{turn.get('roundNo')} {side}:{pet} 阵亡后仍出现技能行"
    return True, "ok"


def check_action_rows_present(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        casts = _get(turn, "protocol", "casts", default=[])
        actions = _get(turn, "protocol", "actions", default=[])
        if _as_list(casts) and not _as_list(actions):
            return False, f"R{turn.get('roundNo')} 有施放记录但动作行为空"
    return True, "ok"


def check_panel_skills_present(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        state = turn.get("state") if isinstance(turn, dict) else None
        panel = turn.get("panel") if isinstance(turn, dict) else None
        if not isinstance(state, dict) or not isinstance(panel, dict):
            continue
        for key in ("my", "enemy"):
            s = state.get(key)
            p = panel.get(key)
            if not isinstance(s, dict) or not isinstance(p, dict):
                continue
            if _as_list(s.get("skills")) and not _as_list(p.get("skills")):
                return False, f"R{turn.get('roundNo')} {key} 引擎有技能但面板技能为空"
    return True, "ok"


def check_panel_hp_max_equals_state(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        state = turn.get("state") if isinstance(turn, dict) else None
        panel = turn.get("panel") if isinstance(turn, dict) else None
        if not isinstance(state, dict) or not isinstance(panel, dict):
            continue
        for key in ("my", "enemy"):
            s = state.get(key)
            p = panel.get(key)
            if not isinstance(s, dict) or not isinstance(p, dict):
                continue
            sh, ph = s.get("hpMax"), p.get("hpMax")
            if isinstance(sh, (int, float)) and isinstance(ph, (int, float)) and sh > 0 and ph > 0 and sh != ph:
                return False, f"R{turn.get('roundNo')} {key} 面板HP上限 {ph} ≠ 引擎 {sh}"
    return True, "ok"


def check_panel_power_delta(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        panel = turn.get("panel") if isinstance(turn, dict) else None
        if not isinstance(panel, dict):
            continue
        for key in ("my", "enemy"):
            p = panel.get(key)
            if not isinstance(p, dict):
                continue
            for sk in _as_list(p.get("skills")):
                if not isinstance(sk, dict):
                    continue
                delta = sk.get("powerDelta")
                eff = sk.get("effectivePower")
                power = sk.get("power")
                if (
                    isinstance(delta, (int, float))
                    and delta > 0
                    and isinstance(eff, (int, float))
                    and isinstance(power, (int, float))
                    and eff < power + delta
                ):
                    return False, f"R{turn.get('roundNo')} {key} {sk.get('name')} 有效威力 {eff} < 基础 {power}+{delta}"
    return True, "ok"


def check_panel_truth_diff_empty(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        diff = _get(turn, "panel", "blackboxDiff", default="")
        if isinstance(diff, str) and diff.strip():
            return False, f"R{turn.get('roundNo')} 黑匣子差异：{diff[:160]}"
    return True, "ok"


def check_panel_skills_named(fixture: dict[str, Any]) -> tuple[bool, str]:
    for turn in _as_list(fixture.get("turns")):
        panel = turn.get("panel") if isinstance(turn, dict) else None
        if not isinstance(panel, dict):
            continue
        for key in ("my", "enemy"):
            p = panel.get(key)
            if not isinstance(p, dict):
                continue
            for sk in _as_list(p.get("skills")):
                if isinstance(sk, dict) and not str(sk.get("name") or "").strip():
                    return False, f"R{turn.get('roundNo')} {key} 存在无名技能行"
    return True, "ok"


CHECKS = {
    "state.hp_le_max": lambda f, a: check_state_hp_le_max(f, str(a.get("side") or "")),
    "state.hp_non_negative": lambda f, _a: check_state_hp_non_negative(f),
    "state.active_in_roster": lambda f, _a: check_state_active_in_roster(f),
    "state.roster_present": lambda f, _a: check_state_roster_present(f),
    "action.pending_unattributed_zero": lambda f, _a: check_pending_unattributed_zero(f),
    "action.no_action_after_faint": lambda f, _a: check_no_action_after_faint(f),
    "action.rows_present": lambda f, _a: check_action_rows_present(f),
    "panel.skills_present": lambda f, _a: check_panel_skills_present(f),
    "panel.hp_max_equals_state": lambda f, _a: check_panel_hp_max_equals_state(f),
    "panel.effective_power_includes_delta": lambda f, _a: check_panel_power_delta(f),
    "panel.truth_diff_empty": lambda f, _a: check_panel_truth_diff_empty(f),
    "panel.skills_named": lambda f, _a: check_panel_skills_named(f),
}


def load_fixtures(root: Path) -> list[tuple[Path, dict[str, Any]]]:
    out: list[tuple[Path, dict[str, Any]]] = []
    for path in sorted(root.rglob("*.json")):
        if path.name in ("manifest.json",):
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"[skip] {path}: {exc}", file=sys.stderr)
            continue
        if isinstance(data, dict) and data.get("schema") == "assistant_regression/v1":
            out.append((path, data))
    return out


def verify_fixture(path: Path, fixture: dict[str, Any]) -> dict[str, Any]:
    results: list[dict[str, Any]] = []
    for assertion in _as_list(fixture.get("assertions")):
        if not isinstance(assertion, dict):
            continue
        kind = str(assertion.get("kind") or "")
        declared = str(assertion.get("status") or "pending")
        if declared != "enforce" or kind not in CHECKS:
            results.append(
                {
                    "kind": kind,
                    "status": "pending",
                    "detail": assertion.get("detail") or "待 P1 重放/机制映射",
                }
            )
            continue
        ok, detail = CHECKS[kind](fixture, assertion)
        # 夹具来自「已出问题的对局」：断言失败 = 轨迹数据确实复现了该不变量破坏
        # （reproduced）；断言通过 = 证据不支持该簇（not_reproduced，需人工复核是否误归因）。
        results.append(
            {
                "kind": kind,
                "status": "not_reproduced" if ok else "reproduced",
                "detail": detail,
            }
        )
    return {
        "caseId": fixture.get("caseId"),
        "file": str(path),
        "stage": _get(fixture, "cluster", "stage"),
        "signature": _get(fixture, "cluster", "signature"),
        "reportId": _get(fixture, "source", "reportId"),
        "results": results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="复现档案证据确认器（ADR-172 P1）")
    parser.add_argument("--dir", type=Path, required=True, help="档案目录")
    parser.add_argument("--only-unconfirmed", action="store_true", help="只输出证据不支持的簇")
    parser.add_argument(
        "--require-all-reproduced",
        action="store_true",
        help="存在 not_reproduced 时退出码 1（CI/批量筛查用）",
    )
    parser.add_argument("--json-out", type=Path, help="机器可读结果输出")
    args = parser.parse_args()

    fixtures = load_fixtures(args.dir)
    if not fixtures:
        print(f"未找到 assistant_regression/v1 夹具：{args.dir}", file=sys.stderr)
        return 2

    cases = [verify_fixture(path, fixture) for path, fixture in fixtures]
    total_assertions = sum(len(c["results"]) for c in cases)
    reproduced = sum(1 for c in cases for r in c["results"] if r["status"] == "reproduced")
    not_reproduced = sum(1 for c in cases for r in c["results"] if r["status"] == "not_reproduced")
    pending = sum(1 for c in cases for r in c["results"] if r["status"] == "pending")

    for case in cases:
        unconfirmed = [r for r in case["results"] if r["status"] == "not_reproduced"]
        if args.only_unconfirmed and not unconfirmed:
            continue
        confirmed = [r for r in case["results"] if r["status"] == "reproduced"]
        print(
            f"\n{'UNCONFIRMED' if unconfirmed else 'REPRODUCED'}  {case['caseId']}  "
            f"[{case['stage']}/{case['signature']}]"
        )
        for r in confirmed:
            print(f"  ✓ reproduced {r['kind']}: {r['detail']}")
        for r in unconfirmed:
            print(f"  ? not reproduced {r['kind']}: 轨迹未找到该违反（{r['detail']}）")
        pendings = [r for r in case["results"] if r["status"] == "pending"]
        if pendings:
            print(f"  … pending {len(pendings)} 条（P1 差分重放/机制映射后转 enforce）")
            if not args.only_unconfirmed:
                for r in pendings:
                    print(f"    - {r['kind']}: {r['detail']}")

    print(
        f"\n[summary] 档案 {len(cases)} / 断言 {total_assertions}："
        f"REPRODUCED {reproduced} / NOT_REPRODUCED {not_reproduced} / PENDING {pending} → {args.dir}"
    )
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(
            json.dumps(
                {
                    "generatedAt": datetime.now(timezone.utc).isoformat(),
                    "fixtureDir": str(args.dir),
                    "caseCount": len(cases),
                    "assertions": {
                        "reproduced": reproduced,
                        "notReproduced": not_reproduced,
                        "pending": pending,
                    },
                    "cases": cases,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"已写出：{args.json_out}")
    return 1 if (args.require_all_reproduced and not_reproduced > 0) else 0


if __name__ == "__main__":
    raise SystemExit(main())
