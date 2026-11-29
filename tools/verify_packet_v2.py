#!/usr/bin/env python3
"""验证 schema 2.0 数据包格式。"""
import json
from pathlib import Path

pkt_dir = Path("../loy_pack_workspace/active_pack")

with open(pkt_dir / "manifest.json", encoding="utf-8") as f:
    manifest = json.load(f)
with open(pkt_dir / "pets.json", encoding="utf-8") as f:
    pets_data = json.load(f)
with open(pkt_dir / "skills.json", encoding="utf-8") as f:
    skills_data = json.load(f)

pets = pets_data["pets"]
print(f"schema_version: {manifest['schema_version']}")
print(f"宠物数: {len(pets)}")
print(f"技能数: {len(skills_data['skills'])}")

# 检查第一个宠物的第一个形态
sample = pets[0]["forms"][0]
print(f"\n=== 样例形态（pet={pets[0]['name']}, form_id={sample['id']}）===")
print(f"  pet_name: {sample.get('pet_name')}")
print(f"  form_name: {sample.get('form_name')}")
print(f"  form_type: {sample.get('form_type')}")
print(f"  has_shiny: {sample.get('has_shiny')}")
print(f"  obtainable: {sample.get('obtainable')}")
print(f"  sprite_url: {sample.get('sprite_url')}")
print(f"  bwiki_link: {sample.get('bwiki_link')}")
print(f"  skills[0]: {sample['skills'][0] if sample['skills'] else 'empty'}")
print(f"  skills 数量: {len(sample['skills'])}")

# 统计 learn_method 分布
method_counts = {}
total_forms = 0
total_skills = 0
leader_forms = 0
leader_with_pet_name = 0
for p in pets:
    for f in p["forms"]:
        total_forms += 1
        if f.get("form_type") == "leader":
            leader_forms += 1
            if f.get("pet_name") and f["pet_name"] != p["name"]:
                leader_with_pet_name += 1
        for s in f.get("skills", []):
            total_skills += 1
            method = s.get("learn_method", "unknown")
            method_counts[method] = method_counts.get(method, 0) + 1

print(f"\n=== 统计 ===")
print(f"总形态: {total_forms}")
print(f"leader 形态: {leader_forms}")
print(f"  其中 pet_name 不同于物种名: {leader_with_pet_name}")
print(f"总技能关联: {total_skills}")
print(f"learn_method 分布:")
for m, c in sorted(method_counts.items(), key=lambda x: -x[1]):
    print(f"  {m}: {c}")

# 检查是否所有形态都有 pet_name 和资源字段
missing_pet_name = sum(1 for p in pets for f in p["forms"] if not f.get("pet_name"))
missing_has_shiny = sum(1 for p in pets for f in p["forms"] if "has_shiny" not in f)
missing_obtainable = sum(1 for p in pets for f in p["forms"] if "obtainable" not in f)
print(f"\n=== 字段完整性 ===")
print(f"缺 pet_name 的形态: {missing_pet_name}")
print(f"缺 has_shiny 的形态: {missing_has_shiny}")
print(f"缺 obtainable 的形态: {missing_obtainable}")

# 展示一个 leader 形态的样例
print(f"\n=== leader 形态样例 ===")
count = 0
for p in pets:
    for f in p["forms"]:
        if f.get("form_type") == "leader":
            print(f"  物种名={p['name']} | pet_name={f.get('pet_name')} | form_name={f.get('form_name')}")
            count += 1
            if count >= 5:
                break
    if count >= 5:
        break
