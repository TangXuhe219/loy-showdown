#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""信念摘要特征编码（`belief_feature_v1` · ADR-503）。

## 当前实际实现效果
- **单一来源**：`belief_summary/v1` 的固定键序（`tools/ml/belief_summary_v1_catalog.json`
  的键集排序）→ 训练特征列。数据集构建器 `build_belief_imitation_samples.py` 与训练
  脚本 `train_belief_imitation.py` 共用本模块，禁止各自复制缩放/校验逻辑（L1-016）。
- **编码**：每个启用键输出 2 维 `[scaled_value, mask]`；`mask=1` ⇔ 摘要
  `mask[key]=true` 且 `features[key]` 为有限数值；未知键输出 `value=0, mask=0`
  （不填点值，L1-019）。启用键可由训练侧按训练切分动态列裁剪（见
  `dynamic_belief_keys`），裁剪只依赖训练切分，不读 held-out。
- **缩放**（`scale_belief_feature`，确定性、无数据依赖、可复现）：
  - `opp.active.energy` ÷ 100（能量量级）；
  - 键名后缀 `.hp` / `.max_hp` / `.min` / `.max` ÷ 1000（生命/面板量级）；
  - 键名后缀 `_count` / `.count` / `_total` 与显式计数字段（`policy.observed_turns`、
    `uncertainty.effective_worlds`、`intent.effective_hypotheses`、
    `uncertainty.effective_team_candidates`）÷ 32；
  - 其余（0/1 标记、[0,1] 概率/比例）保持原值。
- **校验**：`validate_summary` 检查 `schema_version`、`mask/features` 键集封闭（均 ⊆
  catalog 键集）、`mask=true ⇔ features` 存在有限数值、`mask=false` 不得出现
  `features`（ADR-487 D5 契约；不合法摘要不静默通过）。

合规：✅ L1-016 / L1-019；ADR-487 D5；ADR-503。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_CATALOG = HERE / "belief_summary_v1_catalog.json"
SUMMARY_SCHEMA = "belief_summary/v1"
SNAPSHOT_SCHEMA = "belief_snapshot/v1"
FEATURE_SPEC = "belief_feature_v1"

SCALED_100_KEYS = frozenset({"opp.active.energy"})
SCALED_32_KEYS = frozenset({
    "policy.observed_turns",
    "uncertainty.effective_worlds",
    "intent.effective_hypotheses",
    "uncertainty.effective_team_candidates",
})
SCALED_1000_SUFFIXES = (".hp", ".max_hp", ".min", ".max")
SCALED_32_SUFFIXES = ("_count", ".count", "_total")


def load_catalog(path: Path = DEFAULT_CATALOG) -> dict:
    """读取并校验 belief_summary catalog。"""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("schema_version") != SUMMARY_SCHEMA:
        raise SystemExit(f"catalog schema_version 非法: {data.get('schema_version')}")
    if data.get("snapshot_schema") != SNAPSHOT_SCHEMA:
        raise SystemExit(f"catalog snapshot_schema 非法: {data.get('snapshot_schema')}")
    features = data.get("features")
    if not isinstance(features, dict) or not features:
        raise SystemExit("catalog features 缺失")
    return data


def catalog_keys(catalog: dict) -> list[str]:
    """固定键序（字典序）——构建器与训练器共用的唯一列顺序。"""
    return sorted(catalog["features"].keys())


def scale_group(key: str) -> str:
    """键的缩放分组（文档/报告用；覆盖 catalog 全部键）。"""
    if key in SCALED_100_KEYS:
        return "energy_100"
    if key in SCALED_32_KEYS:
        return "count_32"
    if key.endswith(SCALED_1000_SUFFIXES):
        return "panel_1000"
    if key.endswith(SCALED_32_SUFFIXES):
        return "count_32"
    return "raw"


def scale_belief_feature(key: str, value: float) -> float:
    """按缩放分组把已知信念特征值变为有界训练输入（确定性）。"""
    group = scale_group(key)
    if group == "energy_100":
        return value / 100.0
    if group == "panel_1000":
        return value / 1000.0
    if group == "count_32":
        return value / 32.0
    return float(value)


def validate_summary(summary, keys: list[str]) -> list[str]:
    """校验 `belief_summary/v1` 结构；返回错误列表（空 = 合法）。"""
    errors: list[str] = []
    if not isinstance(summary, dict):
        return ["summary 不是对象"]
    if summary.get("schema_version") != SUMMARY_SCHEMA:
        errors.append(f"schema_version 非法: {summary.get('schema_version')}")
    features = summary.get("features")
    mask = summary.get("mask")
    if not isinstance(features, dict) or not isinstance(mask, dict):
        errors.append("features/mask 缺失或不是对象")
        return errors
    key_set = set(keys)
    unknown_mask = sorted(set(mask.keys()) - key_set)
    unknown_feat = sorted(set(features.keys()) - key_set)
    if unknown_mask:
        errors.append(f"mask 含 catalog 外键: {unknown_mask[:3]}")
    if unknown_feat:
        errors.append(f"features 含 catalog 外键: {unknown_feat[:3]}")
    missing_mask = sorted(key_set - set(mask.keys()))
    if missing_mask:
        errors.append(f"mask 缺 catalog 键: {missing_mask[:3]}")
    for key, flag in mask.items():
        if not isinstance(flag, bool):
            errors.append(f"mask[{key}] 不是 bool")
            continue
        if flag:
            if key not in features:
                errors.append(f"mask[{key}]=true 但 features 缺值")
                continue
            val = features[key]
            if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)):
                errors.append(f"features[{key}] 不是有限数值")
        elif key in features:
            errors.append(f"mask[{key}]=false 但 features 有值（禁止填点值）")
    if "degraded" in summary and not isinstance(summary["degraded"], bool):
        errors.append("degraded 不是 bool")
    return errors


def known_values(summary: dict) -> dict[str, float]:
    """取摘要中的已知特征（仅 mask=true 且 features 有有限数值的键）。"""
    mask = summary.get("mask") or {}
    features = summary.get("features") or {}
    out: dict[str, float] = {}
    for key, flag in mask.items():
        if flag and key in features:
            val = features[key]
            if not isinstance(val, bool) and isinstance(val, (int, float)) and math.isfinite(float(val)):
                out[key] = float(val)
    return out


def dynamic_belief_keys(train_rows: list[dict], keys: list[str]) -> list[str]:
    """训练切分上有信息量的键：至少一行已知，且已知取值至少 2 个不同值。

    只读训练切分（不读 held-out）；未命中/常量的键被裁掉（协议观测语料里
    stats 区间/team_belief/意图/policy 等多为显式 unknown，裁掉可避免噪声列）。
    """
    keep: list[str] = []
    for key in keys:
        values = set()
        for row in train_rows:
            known = row.get("belief_known") or {}
            if key in known:
                values.add(round(float(known[key]), 6))
        if len(values) >= 2:
            keep.append(key)
    return keep


def encode_belief_columns(known: dict, keys: list[str]) -> list[float]:
    """把已知信念特征值编码为 `[scaled_value, mask]` 列（按 keys 顺序）。"""
    out: list[float] = []
    for key in keys:
        if key in known:
            out.append(scale_belief_feature(key, float(known[key])))
            out.append(1.0)
        else:
            out.append(0.0)
            out.append(0.0)
    return out


def _selftest() -> None:
    catalog = load_catalog()
    keys = catalog_keys(catalog)
    assert len(keys) == 131 and keys == sorted(keys), len(keys)
    # 每个键都有确定的缩放组；缩放结果有限。
    groups = {}
    for key in keys:
        groups.setdefault(scale_group(key), 0)
        groups[scale_group(key)] += 1
        assert math.isfinite(scale_belief_feature(key, 123.0))
    assert scale_belief_feature("opp.active.energy", 20.0) == 0.2
    assert scale_belief_feature("opp.active.max_hp", 443.0) == 0.443
    assert scale_belief_feature("opp.slot.0.stat.attack.min", 200.0) == 0.2
    assert scale_belief_feature("opp.revealed_skill_count_total", 8.0) == 0.25
    assert scale_belief_feature("opp.slot.0.revealed", 1.0) == 1.0
    mask = {k: False for k in keys}
    feats: dict[str, float] = {}
    mask["opp.active.hp"] = True
    feats["opp.active.hp"] = 400.0
    summary = {
        "schema_version": SUMMARY_SCHEMA,
        "features": feats,
        "mask": mask,
        "degraded": False,
        "degradations": [],
    }
    assert validate_summary(summary, keys) == []
    known = known_values(summary)
    assert known == {"opp.active.hp": 400.0}
    vec = encode_belief_columns(known, keys)
    assert len(vec) == len(keys) * 2
    idx = keys.index("opp.active.hp") * 2
    assert vec[idx] == 0.4 and vec[idx + 1] == 1.0
    # mask=false 但 features 有值 → 必须报错。
    bad = json.loads(json.dumps(summary))
    bad["features"]["opp.active.energy"] = 1.0
    assert validate_summary(bad, keys), "mask=false 填点值应报错"
    # mask=true 但缺 features → 必须报错。
    bad2 = json.loads(json.dumps(summary))
    bad2["mask"]["opp.active.energy"] = True
    assert validate_summary(bad2, keys), "mask=true 缺值应报错"
    # 动态列裁剪：常量/全未知键不进列。
    rows = [
        {"belief_known": {"a": 1.0, "b": 2.0}},
        {"belief_known": {"a": 1.0, "b": 3.0}},
    ]
    assert dynamic_belief_keys(rows, ["a", "b", "c"]) == ["b"]
    print("belief_features selftest OK", groups)


if __name__ == "__main__":
    _selftest()
