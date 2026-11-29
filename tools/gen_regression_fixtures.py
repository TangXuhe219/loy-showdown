#!/usr/bin/env python3
"""报错簇 → 回归夹具生成器（ADR-172 P1）。

输入 = `tools/pull_assistant_reports.py` 拉取的 reports 目录（或任意报错快照目录），
自动按错误簇抽取代表报告，生成 `assistant_regression/v1` 夹具：

    fixtures/<stage>/<signature>/<reportId>.json

每个夹具包含：
- 簇信息（阶段/签名/报告数/用户数/版本）；
- 命中的轨迹回合（动作/状态/机制/伤害/面板五段，原样保留）；
- 相关观测（伤害观测 vs 预估、未映射效果、信念异常）；
- **声明式断言**（纯数据可验证的标 pass/fail 口径；公式/机制类标 pending，等 P1 重放）。

配套 `tools/verify_regression_fixtures.py` 可在每次修复后重跑：
纯数据断言（动作/状态/面板）必须 PASS，公式/机制类在 P1 重放落地前显示 PENDING。

注意：夹具含 beta 用户展示名/对局内容，默认写到仓库外；确认脱敏后再挑选入库。

用法：
    python tools/gen_regression_fixtures.py \
        --dir reports/20261020/reports \
        --out reports/20261020/fixtures \
        --per-cluster 3
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import assistant_mechanism_audit as audit  # noqa: E402


def sanitize(text: str, max_len: int = 80) -> str:
    cleaned = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff._-]+", "_", text).strip("_")
    return (cleaned or "case")[:max_len]


def flag_base(signature: str) -> str:
    return signature.split(":", 1)[0]


def select_turns(rep: dict[str, Any], signature: str) -> list[dict[str, Any]]:
    trace = rep.get("sessionTrace") if isinstance(rep.get("sessionTrace"), dict) else {}
    turns = [t for t in audit._as_list(trace.get("turns")) if isinstance(t, dict)]
    if signature.startswith(("unmapped:", "belief_")):
        return turns
    base = flag_base(signature)
    detail = signature.split(":", 1)[1] if ":" in signature else ""
    out: list[dict[str, Any]] = []
    for turn in turns:
        for flag in audit._as_list(turn.get("flags")):
            if not isinstance(flag, str):
                continue
            if flag == base or flag.startswith(base + ":"):
                if detail and ":" in flag and detail not in flag:
                    continue
                out.append(turn)
                break
    return out


def extract_damage(turns: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for turn in turns:
        for d in audit._as_list(turn.get("damage")):
            if not isinstance(d, dict):
                continue
            rows.append(
                {
                    "roundNo": turn.get("roundNo"),
                    "engineTurn": turn.get("engineTurn"),
                    "attackerSide": d.get("attackerSide"),
                    "actor": d.get("actor"),
                    "target": d.get("target"),
                    "skill": d.get("skill"),
                    "skillId": d.get("skillId"),
                    "observed": d.get("observed"),
                    "predicted": d.get("predicted"),
                    "predictedHpPct": d.get("predictedHpPct"),
                    "hpAfter": d.get("hpAfter"),
                    "overflow": d.get("overflow"),
                    "beliefStatus": d.get("beliefStatus"),
                    "beliefReason": d.get("beliefReason"),
                    "predictedAt": d.get("predictedAt"),
                }
            )
    return rows


def extract_unmapped(rep: dict[str, Any], signature: str) -> list[dict[str, Any]]:
    rows = audit._as_list(audit._get(rep, "mechanismCoverage", "unmappedEffects", default=[]))
    out = [r for r in rows if isinstance(r, dict)]
    if signature.startswith("unmapped:"):
        try:
            wanted = int(signature.split(":", 1)[1])
        except ValueError:
            return out
        out = [r for r in out if r.get("id") == wanted]
    return out


def extract_beliefs(rep: dict[str, Any], signature: str) -> list[dict[str, Any]]:
    rows = audit.collect_beliefs([(Path("report.json"), rep)])
    if ":" in signature:
        reason = signature.split(":", 1)[1]
        rows = [r for r in rows if str(r.get("reason") or "") == reason]
    return rows


def assertions_for(
    signature: str,
    turns: list[dict[str, Any]],
    damage: list[dict[str, Any]],
    unmapped: list[dict[str, Any]],
    beliefs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """声明式断言：kind + status 口径。纯数据类由验证器执行；公式/机制类 pending。"""
    out: list[dict[str, Any]] = []

    def add(kind: str, status: str, detail: str, **params: Any) -> None:
        out.append({"kind": kind, "status": status, "detail": detail, **params})

    base = flag_base(signature)
    if base == "state_hp_exceeds_max":
        side = signature.split(":", 1)[1] if ":" in signature else ""
        add("state.hp_le_max", "enforce", "所有回合、所有侧 HP ≤ HP上限", side=side)
    elif base == "state_hp_negative":
        add("state.hp_non_negative", "enforce", "所有回合 HP ≥ 0")
    elif base == "state_active_not_in_roster":
        add("state.active_in_roster", "enforce", "出战名必须存在于同侧名单（名单非空时）")
    elif base == "state_roster_empty":
        add("state.roster_present", "enforce", "引擎快照必须有名单")
    elif base == "action_unattributed":
        add("action.pending_unattributed_zero", "enforce", "报错回合不得有待归属动作")
    elif base == "action_after_faint":
        add("action.no_action_after_faint", "enforce", "同一回合阵亡后不得再出现该宠技能行")
    elif base == "action_rows_missing":
        add("action.rows_present", "enforce", "有施放记录时必须有动作行")
    elif base == "panel_skills_missing":
        add("panel.skills_present", "enforce", "引擎有技能时面板技能区不得为空")
    elif base == "panel_hp_max_mismatch":
        add("panel.hp_max_equals_state", "enforce", "面板 HP上限必须等于引擎状态值")
    elif base == "panel_power_delta_not_shown":
        add(
            "panel.effective_power_includes_delta",
            "enforce",
            "有永久威力增量时面板有效威力 ≥ 基础威力 + 增量",
        )
    elif base == "panel_truth_diff":
        add("panel.truth_diff_empty", "enforce", "黑匣子「应显 vs 实显」差异必须为空")
    elif base == "panel_skills_unnamed":
        add("panel.skills_named", "enforce", "面板技能行必须有名字")
    elif base == "mechanism_trait_not_injected":
        add("mechanism.trait_injected", "pending", "协议有特性时引擎 spec.trait_name 必须非空（需 replay 验证）")
    elif base == "damage_observed_vs_predicted":
        add(
            "damage.matches_engine",
            "pending",
            "观测伤害必须等于引擎正向重放值（依赖 P1 差分重放）",
            observations=damage,
        )
    elif base in ("damage_belief_contradiction", "damage_belief_rejected"):
        add(
            "formula.belief_consistent",
            "pending",
            "信念不应把可解释观测判为矛盾/拒收（依赖上下文完备 + P1 重放）",
            observations=damage,
        )
    elif base.startswith("unmapped"):
        add(
            "mechanism.effect_mapped",
            "pending",
            "协议效果 id 必须被引擎映射（当前未实现，P1 机制覆盖修复）",
            effects=unmapped,
        )
    elif base.startswith("belief_"):
        add(
            "formula.belief_consistent",
            "pending",
            "信念矛盾/拒收必须可解释（依赖 P1 重放与上下文）",
            beliefs=beliefs,
        )
    else:
        add("unknown.signature", "pending", f"未识别的签名：{signature}")

    return out


def build_fixture(
    path: Path,
    rep: dict[str, Any],
    cluster: dict[str, Any],
    root_stage: str | None,
) -> dict[str, Any]:
    signature = cluster["signature"]
    turns = select_turns(rep, signature)
    damage = extract_damage(turns)
    unmapped = extract_unmapped(rep, signature)
    beliefs = extract_beliefs(rep, signature)
    build = rep.get("build") if isinstance(rep.get("build"), dict) else {}
    trace = rep.get("sessionTrace") if isinstance(rep.get("sessionTrace"), dict) else {}
    return {
        "schema": "assistant_regression/v1",
        "caseId": sanitize(f"{audit.report_label(path, rep)}-{signature}", 120),
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "source": {
            "reportId": audit.report_label(path, rep),
            "createdAt": audit._get(rep, "_feedback", "created_at"),
            "reporter": audit._get(rep, "_feedback", "reporter_display_name"),
            "appVersion": build.get("appVersion"),
            "engineRev": build.get("engineRev"),
            "dataRev": build.get("dataRev"),
            "parserRev": build.get("parserRev"),
            "traceSchema": trace.get("schema"),
        },
        "cluster": {
            "stage": cluster["stage"],
            "signature": signature,
            "reportCount": cluster["reportCount"],
            "userCount": cluster["userCount"],
            "versions": cluster["versions"],
            "rootStage": root_stage,
        },
        "turns": turns,
        "observations": {
            "damage": damage,
            "unmappedEffects": unmapped,
            "beliefAnomalies": beliefs,
        },
        "assertions": assertions_for(signature, turns, damage, unmapped, beliefs),
    }


def write_readme(out: Path) -> None:
    (out / "README.md").write_text(
        """# 报错簇复现档案（assistant_regression/v1）

由 `tools/gen_regression_fixtures.py` 从 beta 报错快照自动生成。

## 使用

```bash
# 1. 证据确认：轨迹数据是否真的支持该错误簇
python tools/verify_regression_fixtures.py --dir <本目录>

# 2. 只看证据不支持的簇
python tools/verify_regression_fixtures.py --dir <本目录> --only-unconfirmed
```

- `reproduced`：轨迹里找到了签名声称的违反（如 hp>hpMax、面板有效威力漏增量）⇒ 簇可信。
- `not_reproduced`：轨迹里没找到 ⇒ 可能误归因/轨迹缺失，人工复核。
- `pending`：公式/机制类，等 P1 差分重放与机制映射落地后转 enforce。

**这不是修完代码后的单元回归**：历史轨迹不会因代码修复而变化。修完后的验证 =
`tools/compare_report_clusters.py` 对比新旧时间窗的簇签名（消失 = 已修）。

## 注意

档案包含 beta 用户展示名/对局内容。默认写入仓库外；入库前必须脱敏并挑选代表性样例
（禁止把全量用户数据提交到 git）。
""",
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="报错簇 → 回归夹具（ADR-172 P1）")
    parser.add_argument("--dir", type=Path, required=True, help="报错快照目录（pull 产出的 reports/）")
    parser.add_argument("--out", type=Path, required=True, help="夹具输出目录（建议仓库外）")
    parser.add_argument("--per-cluster", type=int, default=3, help="每个簇最多生成几份夹具（默认 3）")
    parser.add_argument("--min-reports", type=int, default=1, help="只生成报告数 ≥ N 的簇（默认 1）")
    args = parser.parse_args()

    reports = audit.load_reports(args.dir)
    if not reports:
        print(f"未找到可识别的报告：{args.dir}", file=sys.stderr)
        return 2
    by_label = {audit.report_label(p, r): (p, r) for p, r in reports}
    diagnoses = {d["report"]: d for d in audit.diagnose_reports(reports)}
    clusters = [c for c in audit.cluster_reports(reports) if c["reportCount"] >= args.min_reports]

    args.out.mkdir(parents=True, exist_ok=True)
    manifest: list[dict[str, Any]] = []
    written = 0
    for cluster in clusters:
        stage_dir = args.out / sanitize(cluster["stage"])
        sig_dir = stage_dir / sanitize(cluster["signature"])
        for label in cluster["reports"][: max(1, args.per_cluster)]:
            hit = by_label.get(label)
            if not hit:
                continue
            path, rep = hit
            root_stage = diagnoses.get(label, {}).get("rootStage")
            fixture = build_fixture(path, rep, cluster, root_stage)
            sig_dir.mkdir(parents=True, exist_ok=True)
            out_file = sig_dir / f"{sanitize(label, 40)}.json"
            out_file.write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding="utf-8")
            written += 1
            manifest.append(
                {
                    "caseId": fixture["caseId"],
                    "file": str(out_file),
                    "stage": cluster["stage"],
                    "signature": cluster["signature"],
                    "reportId": label,
                    "assertions": len(fixture["assertions"]),
                }
            )

    (args.out / "manifest.json").write_text(
        json.dumps(
            {
                "schema": "assistant_regression_manifest/v1",
                "generatedAt": datetime.now(timezone.utc).isoformat(),
                "sourceDir": str(args.dir),
                "caseCount": written,
                "cases": manifest,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    write_readme(args.out)
    print(f"[done] {len(clusters)} 个簇 → {written} 份夹具 → {args.out}")
    print(f"        下一步：python tools/verify_regression_fixtures.py --dir {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
