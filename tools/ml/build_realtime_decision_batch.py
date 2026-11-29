#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""实时决策样本 → teacher_label/v3 批次构建器（批 1 · ADR-353 · RM-ML-001）。

实际实现效果
------------
输入 = 桌面端 `decisionSampler` 落盘的 `decision_samples.jsonl`（append-only，
`%APPDATA%/com.loyshowdown.desktop/decision_samples.jsonl`）：

- `type:"sample"` 行：`{sessionId, turn, stateFingerprint, capturedAt, encoderVersion,
  featuresDim, featuresBase64(f64 LE), candidates[{actionId,label,energyCost,slot,...}],
  chosen{actionId,slot,kind,skillId,special,changeInPetId}, chosenInLegal, myPlayerId}`；
- `type:"settle"` 行：`{sessionId, resultCode, result, value}`（value ∈ {1,0,null}——
  null = 未判定局，ADR-252 口径不入训练池）。

输出 = `teacher_label/v3` 同构批次（`train_teacher_student.py` 零改动消费）：
- `features` = base64 解码的 312 维 f64（v5 冻结口径；与 wasm `encode_state_features`
  字节序契约一致）；
- `candidates` = 样本行候选（带引擎单源 `slot`；slot=null 的行剔除——不在 v1 槽表）；
- `policy_target` = chosen 槽 one-hot（chosen 不在候选中时追加行并计数，掩码语义
  与批 0 一致）；`advantage` = 全零（实时线无 advantage 标签）；`value_target` =
  结算 value；
- 按 `sessionId` 分局（train 侧 holdout 按局切分直接可用）。

口径与近似（L1-019 全部写进 manifest）
--------------------------------------
- 观测 = 决策点实时快照（wasm 会话态；`capturedAt` 如实透传——prev_tick/this_tick）；
- chosen 槽 = 引擎单源 slot（TS 侧解析、不猜；解析失败的指令在写入前已被弃置计数）；
- advantage 头无信号（批 1 数据面不含该标签）；
- 明/暗变体与共鸣组合不在标签面（采样侧已弃置，此处如实统计 `chosen.kind` 分布）。

用法
----
    python tools/ml/build_realtime_decision_batch.py                     # 读缺省路径
    python tools/ml/build_realtime_decision_batch.py --input <jsonl> --out <dir>

退出码：0 成功；2 环境错误；3 无可用样本（如实报告，不伪造空批次）。

分层：Python 工具层；引擎指纹经 `export_real_decision_batch.engine_rule_hash` 复用
（同目录 sibling，本文件零 subprocess）。
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import struct
import sys
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_real_decision_batch import engine_rule_hash  # noqa: E402 （同目录 sibling 复用）

DEFAULT_OUT = REPO / "tools" / "ml" / "training_data" / "realtime_batch1"

SCHEMA = "teacher_label/v3"
SLOT_COUNT = 61  # action_slot v1（ADR-137 D-A2 冻结；引擎单源）


def default_input() -> str:
    appdata = os.environ.get("APPDATA", "")
    if not appdata:
        return ""
    return str(Path(appdata) / "com.loyshowdown.desktop" / "decision_samples.jsonl")


def decode_features(b64: str, expect_dim: int) -> "list[float] | None":
    try:
        raw = base64.b64decode(b64)
    except Exception:
        return None
    if len(raw) != expect_dim * 8:
        return None
    return list(struct.unpack("<%dd" % expect_dim, raw))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=default_input())
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()

    if not args.input:
        print("缺 --input（且 APPDATA 缺省路径不可用）", file=sys.stderr)
        return 2
    src = Path(args.input)
    if not src.is_file():
        print(f"样本文件不存在：{src}（先装机打一局实时采样）", file=sys.stderr)
        return 2

    samples: list[dict] = []
    settles: "dict[str, dict]" = {}
    bad_lines = 0
    with src.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except Exception:
                bad_lines += 1
                continue
            if r.get("schema") != "realtime_decision_sample/v1":
                bad_lines += 1
                continue
            if r.get("type") == "settle":
                settles[r.get("sessionId") or "?"] = r
            elif r.get("type") == "sample":
                samples.append(r)
            else:
                bad_lines += 1

    counts = {
        "samples_read": len(samples),
        "settles_read": len(settles),
        "bad_lines": bad_lines,
        "drop_no_settle": 0,
        "drop_value_unknown": 0,
        "drop_features_decode": 0,
        "drop_no_chosen_slot": 0,
        "drop_dup": 0,
        "kept": 0,
        "chosen_outside_legal": 0,
        "captured_at": {"prev_tick": 0, "this_tick": 0},
        "chosen_kind": {},
        "sessions": 0,
    }

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows: "list[str]" = []
    seen: set = set()
    dims: set = set()

    for r in samples:
        sid = r.get("sessionId") or "?"
        st = settles.get(sid)
        if st is None:
            counts["drop_no_settle"] += 1
            continue
        if st.get("value") is None:
            counts["drop_value_unknown"] += 1
            continue
        chosen = r.get("chosen") or {}
        slot = chosen.get("slot")
        if not isinstance(slot, int) or not (0 <= slot < SLOT_COUNT):
            counts["drop_no_chosen_slot"] += 1
            continue
        dim = r.get("featuresDim") or 312
        feats = decode_features(r.get("featuresBase64") or "", dim)
        if feats is None:
            counts["drop_features_decode"] += 1
            continue
        key = (sid, r.get("turn"), chosen.get("actionId"))
        if key in seen:
            counts["drop_dup"] += 1
            continue
        seen.add(key)
        dims.add(dim)

        cand_rows = []
        slots = []
        for c in r.get("candidates") or []:
            s = c.get("slot")
            if not isinstance(s, int) or not (0 <= s < SLOT_COUNT):
                continue  # Wait/越界：不在 v1 槽表，不进候选面
            if s in slots:
                continue
            slots.append(s)
            cand_rows.append({
                "kind": c.get("actionId", "?"),
                "slot": s,
                "energy_cost": c.get("energyCost", 0),
            })
        if slot not in slots:
            counts["chosen_outside_legal"] += 1
            slots.append(slot)
            cand_rows.append({
                "kind": "chosen_not_in_legal",
                "slot": slot,
                "energy_cost": 0,
            })
        chosen_pos = slots.index(slot)
        policy = [1.0 if s == slot else 0.0 for s in slots]

        cap = r.get("capturedAt") or "?"
        if cap in counts["captured_at"]:
            counts["captured_at"][cap] += 1
        kind = chosen.get("kind") or "?"
        counts["chosen_kind"][kind] = counts["chosen_kind"].get(kind, 0) + 1

        row = {
            "schema_version": SCHEMA,
            "sample_id": "%s#T%s#%s" % (sid, r.get("turn"), slot),
            "source": "realtime_decision_sample",
            "game_id": sid,
            "decision_idx": len(rows),
            "turn_no": r.get("turn"),
            "root_side": "my",
            "root_side_idx": 0,
            "state_fingerprint": r.get("stateFingerprint"),
            "candidates": cand_rows,
            "policy_target": policy,
            "top_k": [{"idx": chosen_pos, "prob": 1.0}],
            "value_target": st["value"],
            "advantage": [0.0] * len(slots),
            "features": feats,
            "encoder_version": r.get("encoderVersion") or "v5-312-rust",
            "action_slot_count": SLOT_COUNT,
            "evaluator_version": "realtime_bc/batch1",
            "quality": {
                "capturedAt": cap,
                "chosenInLegal": bool(r.get("chosenInLegal")),
                "chosenSkillId": chosen.get("skillId"),
                "chosenSpecial": chosen.get("special"),
                "settleCode": st.get("resultCode"),
            },
            "human_verdict": "unverified",
        }
        rows.append(json.dumps(row, ensure_ascii=False))
        counts["kept"] += 1

    counts["sessions"] = len({json.loads(x)["game_id"] for x in rows}) if rows else 0

    (out_dir / "batch_summary.json").write_text(
        json.dumps(counts, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    if not rows:
        print("无可用样本：见 batch_summary.json", file=sys.stderr)
        return 3
    if len(dims) != 1:
        print("特征维度不一致：%s（拒写批次）" % sorted(dims), file=sys.stderr)
        return 2

    (out_dir / "teacher_labels.jsonl").write_text("\n".join(rows) + "\n", encoding="utf-8")
    manifest = {
        "schema_version": SCHEMA,
        "batch_id": "realtime-batch1-%s" % date.today().isoformat(),
        "source": "realtime_decision_sample",
        "games": counts["sessions"],
        "counts": counts,
        "feature_dim": dims.pop(),
        "encoder_version": "v5-312-rust",
        "action_slot_count": SLOT_COUNT,
        "engine_rule_hash": engine_rule_hash(),
        "ratio_real_selfplay": "100:0",
        "label_sides": [0],
        "evaluator_version": "realtime_bc/batch1",
        "registered_approximations": [
            "观测=决策点实时快照（wasm 会话态；capturedAt 逐样本透传）",
            "chosen 槽=引擎单源 slot；明/暗变体与共鸣组合不在标签面（采样侧已弃置计数）",
            "advantage 头无信号（批 1 数据面不含 advantage 标签）",
            "value=0x132c 结算码经 F-65 映射（本机视角；未判定局已弃置）",
            "chosen 不在候选中时追加行并计数（掩码语义与批 0 一致）",
        ],
        "note": "批 1 实时采样批次：观测含能量/buff/冷却（在线校准会话态）；不可与批 0 / teacher 自对弈批混训。",
    }
    (out_dir / "teacher_batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    print(json.dumps({
        "out": str(out_dir),
        "samples": len(rows),
        "sessions": counts["sessions"],
        "drop": {k: v for k, v in counts.items() if k.startswith("drop_")},
        "chosen_outside_legal": counts["chosen_outside_legal"],
        "captured_at": counts["captured_at"],
        "chosen_kind": counts["chosen_kind"],
        "engine_rule_hash": manifest["engine_rule_hash"],
    }, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
