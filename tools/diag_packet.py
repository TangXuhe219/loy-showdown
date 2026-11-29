#!/usr/bin/env python3
"""[已弃用] 诊断生成的数据包结构。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 的数据浏览器面板覆盖。
   请使用: python tools/data_validator.py

原始功能：
1. pets.json 中 forms 与 leader_forms 字段的分布
2. form_type='leader' 的形态是否正确归类
3. learn_method 标准化是否生效
"""
import json
from pathlib import Path

packet_dir = Path(__file__).parent.parent / "loy_pack_workspace" / "active_pack"

with open(packet_dir / "pets.json", "r", encoding="utf-8") as f:
    pets_data = json.load(f)

pets = pets_data["pets"]
print(f"宠物总数: {len(pets)}")
print(f"第一个宠物的 keys: {list(pets[0].keys())}")
print(f"forms 数量: {len(pets[0].get('forms', []))}")
print(f"leader_forms 数量: {len(pets[0].get('leader_forms', []))}")
print()

# 统计 leader_forms 字段非空的宠物
pets_with_leader_field = [p for p in pets if p.get("leader_forms")]
print(f"leader_forms 字段非空的宠物数: {len(pets_with_leader_field)}")

# 统计 forms 字段中包含 form_type='leader' 的宠物
pets_with_leader_in_forms = []
for pet in pets:
    leaders_in_forms = [f for f in pet.get("forms", []) if f.get("form_type", "").endswith("leader")]
    if leaders_in_forms:
        pets_with_leader_in_forms.append((pet["name"], len(leaders_in_forms)))

print(f"forms 字段中包含 leader 形态的宠物数: {len(pets_with_leader_in_forms)}")
if pets_with_leader_in_forms[:3]:
    print(f"前 3 个示例: {pets_with_leader_in_forms[:3]}")
