#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""真实局决策样本批导出（RM-ML-001 · 批 0 冒烟）。

实际实现效果
------------
把 `_tmp_corpus/` 里的语料局（账本转换，fidelity B）逐局跑两个既有 Rust 探针：

1. `replay_facts_probe`：帧流 → `replay_facts/v1` 真值时间轴（在场/HP/阵亡）；
2. `engine_replay_probe`（`samples` 模式）：真值锚定状态 → `StateEncoder` 特征 +
   `LegalActionGenerator` 候选 + `0x1322` 我方指令标签（`action_slot` v1 槽位），
   每局落一份 `samples_*.jsonl`。

再把所有局拼成 **`teacher_label/v3` 同构**的 `teacher_labels.jsonl` +
`teacher_batch_manifest.json`，可直接喂 `tools/ml/train_teacher_student.py`。
语义判定全部在 Rust 侧（L1-003 / L2-011），本脚本只编排、聚合、写批次清单。

口径与近似（与探针输出一致，L1-019 全部登记）
--------------------------------------------
- **状态**：回合开始前由协议真值重建（HP/阵亡/在场 = facts；能量 = 0x1324
  `PetSyncInfo.energy_after` 终值；初值 10/10）。**不用引擎推演回合态**
  （对拍基线 3.9%，漂移态当观测 = 学错前提）。
- **动作标签**：`0x1322` 非空指令且 `player_uin == 我方`；caster 与 `0x1324`
  `actor_slot` 同空间（1..6 我 / 401..406 敌），**额外槽（供给/召唤，7..12）一律弃用**。
- **技能面**：样本态 = 携带 4 技（runtime 槽序）+ 观测施放学到的号位/变体技，截断 8；
  回放用的「携带 ∪ 全量学习池」并集**不进样本**。
- **候选**：`LegalActionGenerator`（不建模眩晕/冷却；能量为协议终值近似）。chosen 不在
  候选中时追加并计数 `chosen_outside_legal`（BC 标签仍可训，但掩码语义要跟着看）。
- **价值标签**：`0x132c` 结算码 → 我方视角 1.0/0.0/0.5；无结算码的局整局弃用。
- **单视角**：只标我方（对手指令在协议里是空同步帧）；`label_sides: [0]`。

用法
----
    python tools/ml/export_real_decision_batch.py                  # 全量
    python tools/ml/export_real_decision_batch.py --limit 5         # 冒烟
    python tools/ml/export_real_decision_batch.py --games <dir1,dir2>

产物：`<out>/teacher_labels.jsonl` + `<out>/teacher_batch_manifest.json` +
`<out>/batch_summary.json`（逐局计数）+ `<out>/per_game/<game>.jsonl`。
退出码：0 成功；2 环境错误（探针二进制缺失等硬故障）；3 无可用样本。

安全边界
--------
只允许仓库内已构建的二进制（`core/target/debug/`），**不从 PATH 查找**；子进程 argv 恒为
模块级常量，目标路径作为**数据**经 stdin 传给探针（与 `tools/replay_corpus.py` 同口径）。

分层：Python 编排层；不实现任何协议/引擎语义。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BIN_DIR = REPO / "core" / "target" / "debug"
# argv 恒为常量（Mimosa 口径：外部路径只走 stdin 数据，不进 argv）。
FACTS_PROBE = str(BIN_DIR / "replay_facts_probe.exe")
ENGINE_PROBE = str(BIN_DIR / "engine_replay_probe.exe")
SELF_PLAY = str(BIN_DIR / "self-play.exe")
DEFAULT_CORPUS = REPO / "_tmp_corpus"
DEFAULT_OUT = REPO / "tools" / "ml" / "training_data" / "real_pvp_batch0"
CACHE_DIR = REPO / "_tmp_batch0"

SCHEMA = "teacher_label/v3"
ENCODER_TAG = {"v5": "v5-312-rust", "v8": "v8-3008-rust"}
ENCODER_DIM = {"v5": 312, "v8": 3008}

DROP_KEYS = [
    "drop_no_command",
    "drop_no_value",
    "drop_skill_not_in_face",
    "drop_action_no_v1_slot",
    "drop_switch_unresolved",
    "drop_null_slot",
    "drop_empty_candidates",
]


def run_facts_probe(game_dir: Path) -> dict:
    if not Path(FACTS_PROBE).is_file():
        raise SystemExit(f"缺探针二进制：{FACTS_PROBE}（先 cargo build -p boundary-common）")
    proc = subprocess.run(
        [FACTS_PROBE],
        input=json.dumps({"mode": "corpus", "path": str(game_dir)}, ensure_ascii=False).encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"replay_facts_probe 退出码 {proc.returncode}: "
            f"{proc.stderr.decode('utf-8', 'replace')[:400]}"
        )
    return json.loads(proc.stdout.decode("utf-8", "replace"))


def run_engine_probe(game_dir: Path, facts: dict, jsonl: Path, encoder: str) -> dict:
    if not Path(ENGINE_PROBE).is_file():
        raise SystemExit(f"缺探针二进制：{ENGINE_PROBE}（先 cargo build -p boundary-common）")
    request = {
        "mode": "corpus",
        "path": str(game_dir),
        "facts": json.dumps(facts["facts"], ensure_ascii=False),
        "samples": {"out": str(jsonl), "encoder": encoder},
    }
    proc = subprocess.run(
        [ENGINE_PROBE],
        input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"engine_replay_probe 退出码 {proc.returncode}: "
            f"{proc.stderr.decode('utf-8', 'replace')[:400]}"
        )
    return json.loads(proc.stdout.decode("utf-8", "replace"))


def engine_rule_hash() -> str:
    """当前源码引擎指纹（self-play 打印；失败则空串，训练侧会按 pre-fix 拒绝）。"""
    if not Path(SELF_PLAY).is_file():
        return ""
    proc = subprocess.run(
        [SELF_PLAY, "--print-engine-rule-hash"], capture_output=True, shell=False
    )
    if proc.returncode != 0:
        return ""
    text = proc.stdout.decode("utf-8", "replace").strip()
    return text.splitlines()[0].strip() if text else ""


def facts_for(game_dir: Path, cache_dir: Path) -> dict:
    cache = cache_dir / f"facts_{game_dir.name}.json"
    if cache.is_file():
        return json.loads(cache.read_text(encoding="utf-8"))
    out = run_facts_probe(game_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def export_game(game_dir: Path, facts: dict, out_dir: Path, encoder: str) -> dict:
    per_game = out_dir / "per_game"
    per_game.mkdir(parents=True, exist_ok=True)
    jsonl = per_game / f"{game_dir.name}.jsonl"
    out = run_engine_probe(game_dir, facts, jsonl, encoder)
    stats = out.get("samples") or {}
    return {
        "game": game_dir.name,
        "jsonl": str(jsonl),
        "turns": stats.get("turns", 0),
        "emitted": stats.get("emitted", 0),
        "written": stats.get("written", 0),
        "value_target": stats.get("value_target"),
        "settle_code": stats.get("settle_code"),
        "counters": stats,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus-root", default=str(DEFAULT_CORPUS))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--encoder", choices=["v5", "v8"], default="v5")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--games", default="", help="逗号分隔的局目录名（不给=全部 ledger_*）")
    args = ap.parse_args()

    corpus_root = Path(args.corpus_root)
    out_dir = Path(args.out)
    if not corpus_root.is_dir():
        print(f"缺语料根：{corpus_root}", file=sys.stderr)
        return 2
    games = sorted(p for p in corpus_root.iterdir() if p.is_dir() and p.name.startswith("ledger_"))
    if args.games:
        wanted = {s.strip() for s in args.games.split(",") if s.strip()}
        games = [g for g in games if g.name in wanted]
    if args.limit:
        games = games[: args.limit]
    if not games:
        print("没有可处理的局目录", file=sys.stderr)
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    rows: list[str] = []
    summary: list[dict] = []
    agg = {k: 0 for k in DROP_KEYS}
    agg.update(
        {
            "games": 0,
            "emitted": 0,
            "turns": 0,
            "chosen_outside_legal": 0,
            "cmds_total": 0,
            "cmds_sync_empty": 0,
            "cmds_other_side": 0,
            "cmds_side_unknown": 0,
            "cmds_incomplete": 0,
            "caster_from_slot": 0,
            "caster_extra_slot": 0,
            "caster_absent": 0,
            "switch_cluster_hit": 0,
            "switch_miss": 0,
            "pool_cluster_unmapped": 0,
            "skills_missing_in_table_face": 0,
            "face_empty_pets": 0,
        }
    )
    nonzero_ratios: list[float] = []
    dim_seen: set[int] = set()

    for game in games:
        try:
            facts = facts_for(game, CACHE_DIR)
            row = export_game(game, facts, out_dir, args.encoder)
        except Exception as exc:  # 单局失败如实计入，不静默
            summary.append({"game": game.name, "error": str(exc)})
            continue
        c = row["counters"]
        agg["games"] += 1
        agg["turns"] += row["turns"]
        agg["emitted"] += row["written"]
        for k in DROP_KEYS:
            agg[k] += c.get(k, 0)
        for k in (
            "chosen_outside_legal",
            "cmds_total",
            "cmds_sync_empty",
            "cmds_other_side",
            "cmds_side_unknown",
            "cmds_incomplete",
            "pool_cluster_unmapped",
            "skills_missing_in_table_face",
            "face_empty_pets",
        ):
            agg[k] += c.get(k, 0)
        agg["caster_from_slot"] += (c.get("caster") or {}).get("from_slot", 0)
        agg["caster_extra_slot"] += (c.get("caster") or {}).get("extra_slot", 0)
        agg["caster_absent"] += (c.get("caster") or {}).get("absent", 0)
        agg["switch_cluster_hit"] += (c.get("switch") or {}).get("cluster_hit", 0)
        agg["switch_miss"] += (c.get("switch") or {}).get("miss", 0)
        dim = c.get("feature_dim") or 0
        if dim:
            dim_seen.add(dim)
            nz = c.get("feature_nonzero_last") or 0
            nonzero_ratios.append(nz / dim)
        if row["written"]:
            for line in Path(row["jsonl"]).read_text(encoding="utf-8").splitlines():
                if line.strip():
                    rows.append(line)
        summary.append(row)

    (out_dir / "batch_summary.json").write_text(
        json.dumps({"aggregate": agg, "games": summary}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    if not rows:
        print("无可用样本（全部被弃用）：见 batch_summary.json", file=sys.stderr)
        return 3

    dims = sorted(dim_seen)
    if len(dims) != 1:
        print(f"特征维度不一致：{dims}（拒写批次）", file=sys.stderr)
        return 2
    if dims[0] != ENCODER_DIM[args.encoder]:
        print(
            f"特征维度 {dims[0]} 与 encoder={args.encoder} 契约 {ENCODER_DIM[args.encoder]} 不符",
            file=sys.stderr,
        )
        return 2

    (out_dir / "teacher_labels.jsonl").write_text("\n".join(rows) + "\n", encoding="utf-8")

    rule_hash = engine_rule_hash()
    mean_nz = sum(nonzero_ratios) / len(nonzero_ratios) if nonzero_ratios else 0.0
    manifest = {
        "schema_version": SCHEMA,
        "batch_id": f"real-pvp-batch0-{date.today().isoformat()}",
        "source": "real_pvp_ledger",
        "games": agg["games"],
        "counts": {
            "turns_scanned": agg["turns"],
            "captured_decision_points": agg["emitted"],
            "samples_kept": len(rows),
            "dropped": {k: agg[k] for k in DROP_KEYS},
            "chosen_outside_legal": agg["chosen_outside_legal"],
            "commands": {
                "total": agg["cmds_total"],
                "sync_empty": agg["cmds_sync_empty"],
                "other_side": agg["cmds_other_side"],
                "side_unknown": agg["cmds_side_unknown"],
                "incomplete": agg["cmds_incomplete"],
            },
            "caster": {
                "from_slot": agg["caster_from_slot"],
                "extra_slot": agg["caster_extra_slot"],
                "absent": agg["caster_absent"],
            },
            "switch": {"cluster_hit": agg["switch_cluster_hit"], "miss": agg["switch_miss"]},
            "pool_cluster_unmapped": agg["pool_cluster_unmapped"],
            "skills_missing_in_table_face": agg["skills_missing_in_table_face"],
            "face_empty_pets": agg["face_empty_pets"],
            "feature_nonzero_ratio_mean": round(mean_nz, 4),
        },
        "feature_dim": dims[0],
        "encoder_version": ENCODER_TAG[args.encoder],
        "action_slot_count": 61,
        "engine_rule_hash": rule_hash,
        "ratio_real_selfplay": "100:0",
        "label_sides": [0],
        "evaluator_version": "real_pvp_bc/batch0",
        "registered_approximations": [
            "状态=协议真值锚定（非引擎推演）：HP/阵亡/在场来自 replay_facts",
            "能量=0x1324 energy_after 终值，初值 10/10；不建模眩晕/冷却",
            "技能面=携带 4 技 + 观测施放学到的号位/变体技，截断 8（池学习面不进样本）",
            "标签只标我方（0x1322 player_uin 判定）；额外槽 7..12 弃用",
            "chosen 不在 LegalActionGenerator 候选中时追加并计数（chosen_outside_legal）",
            "fidelity B：语料由账本转换（TGCP 头尾合成，proto 区逐字节）",
        ],
        "note": "批 0 冒烟批次：验证数据管线与指标，不代表可用军师；不可与 teacher 自对弈批混训。",
    }
    (out_dir / "teacher_batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8"
    )

    print(
        json.dumps(
            {
                "out": str(out_dir),
                "games": agg["games"],
                "samples": len(rows),
                "turns_scanned": agg["turns"],
                "feature_dim": dims[0],
                "encoder": ENCODER_TAG[args.encoder],
                "engine_rule_hash": rule_hash,
                "feature_nonzero_ratio_mean": round(mean_nz, 4),
                "drop": {k: agg[k] for k in DROP_KEYS},
                "chosen_outside_legal": agg["chosen_outside_legal"],
            },
            ensure_ascii=False,
            indent=1,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
