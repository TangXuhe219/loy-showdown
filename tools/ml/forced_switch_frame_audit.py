"""ForcedSwitch 取帧核对（ADR-479 D7 开放项 · 一次性审计工具）。

对 `battle_decision_cli`（decision_sample/v2）逐视角样本里的每个 `forced_switch`
决策点，量两件事，用证据裁定 `decision_state.basis` 的取帧口径：

1. **basis 有效性**：`vitals_at_faint`（阵亡所在 0x1324 包同步后快照）里阵亡宠 HP=0
   的比例——basis 的最低要求（不满足说明取帧早于死亡同步，口径要改）。
2. **basis 有没有意义**：`vitals_at_faint` 与本回合**首帧** state.vitals 的差异数
   （HP/能量漂移槽位数）——若全零，说明「回合首帧 + 阵亡标注」与「阵亡时刻快照」
   等价，ADR-477 §5 的精确取帧开放项可按「首帧即足」收敛；若普遍非零，则
   faint-moment 快照是必要精度，须保留并推进精确帧定义。

用法：
    python -I tools/ml/forced_switch_frame_audit.py <decision_v2.jsonl...> [report.json]
    python -I tools/ml/forced_switch_frame_audit.py --selftest
"""
import json
import sys
from collections import Counter
from pathlib import Path


def audit_rows(rows):
    stats = Counter()
    drift_hist = Counter()
    for r in rows:
        if r.get("decision") != "forced_switch":
            continue
        stats["forced_total"] += 1
        ds = r.get("decision_state") or {}
        vf = ds.get("vitals_at_faint") or {}
        dead = ds.get("dead_id")
        if r.get("label_present"):
            stats["label_present"] += 1
        if ds.get("basis") == "faint_packet_sync_vitals":
            stats["basis_faint_packet"] += 1
        # ① basis 有效性：阵亡宠在阵亡快照里 HP=0（或该槽无观测 → unknown）。
        dv = vf.get(str(dead)) or {}
        if dv.get("hp") == 0:
            stats["dead_zero_at_faint"] += 1
        elif dv.get("hp") is None:
            stats["dead_hp_unknown_at_faint"] += 1
        else:
            stats["dead_nonzero_at_faint"] += 1
        # ② 漂移：阵亡时刻快照 vs 回合首帧 vitals。
        v0 = ((r.get("state") or {}).get("vitals")) or {}
        drift = 0
        for k, x in vf.items():
            y = v0.get(k) or {}
            for f in ("hp", "energy"):
                if f in x and f in y and x[f] != y[f]:
                    drift += 1
        drift_hist[drift] += 1
        if drift:
            stats["rows_with_drift"] += 1
        # ③ 阵亡宠自己在回合首帧的 HP（>0 = 阵亡发生在回合内而非回合初）。
        d0 = v0.get(str(dead)) or {}
        if d0.get("hp") is not None and d0["hp"] > 0:
            stats["dead_alive_at_round_start"] += 1
    stats["rows_without_drift"] = stats["forced_total"] - stats["rows_with_drift"]
    return stats, drift_hist


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "--selftest":
        rows = [
            {"decision": "forced_switch", "label_present": True,
             "decision_state": {"basis": "faint_packet_sync_vitals", "dead_id": 401,
                                "vitals_at_faint": {"401": {"hp": 0, "energy": 3}, "402": {"hp": 5, "energy": 1}}},
             "state": {"vitals": {"401": {"hp": 12, "energy": 3}, "402": {"hp": 5, "energy": 1}}}},
            {"decision": "action_selection", "state": {"vitals": {}}},
        ]
        stats, hist = audit_rows(rows)
        assert stats["forced_total"] == 1 and stats["dead_zero_at_faint"] == 1
        assert stats["rows_with_drift"] == 1 and stats["dead_alive_at_round_start"] == 1
        assert hist[1] == 1
        print("selftest OK")
        return
    paths = [Path(p) for p in sys.argv[1:] if not p.endswith(".json") or Path(p).suffix == ".jsonl"]
    report_path = None
    for a in sys.argv[1:]:
        if a.endswith(".json"):
            report_path = Path(a)
    rows = []
    for p in paths:
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rows.append(json.loads(line))
    stats, hist = audit_rows(rows)
    report = {
        "schema": "forced_switch_frame_audit/v1",
        "input_rows": len(rows),
        "stats": dict(stats),
        "drift_hist": {str(k): v for k, v in sorted(hist.items())},
    }
    if report_path:
        report_path.write_text(json.dumps(report, ensure_ascii=True, indent=1), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=True, indent=1))


if __name__ == "__main__":
    main()
