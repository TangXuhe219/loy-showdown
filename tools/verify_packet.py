#!/usr/bin/env python3
"""验证导出的数据包关键字段。

检查项：
  1. evolves_from_id 是否正确填充（非 null 的数量）
  2. type_chart 是否使用洛克王国 18 属性（不含 rock/psychic/steel/fairy）
  3. 形态 ID 是否全局唯一
  4. evolves_from_id 引用的形态是否存在

用法：
  python tools/verify_packet.py [--dir ../loy_pack_workspace/active_pack]
"""

import argparse
import json
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description="验证数据包关键字段")
    parser.add_argument("--dir", default="../loy_pack_workspace/active_pack", help="数据包目录")
    args = parser.parse_args()

    pkt_dir = Path(args.dir)

    # 加载文件
    pets_path = pkt_dir / "pets.json"
    type_path = pkt_dir / "type_chart.json"
    skills_path = pkt_dir / "skills.json"

    with open(pets_path, encoding="utf-8") as f:
        pets_data = json.load(f)
    with open(type_path, encoding="utf-8") as f:
        type_data = json.load(f)
    with open(skills_path, encoding="utf-8") as f:
        skills_data = json.load(f)

    pets = pets_data["pets"]
    skills = skills_data["skills"]
    chart = type_data["chart"]

    print("=" * 60)
    print(f"数据包验证：{pkt_dir}")
    print("=" * 60)

    # 1. 基本统计
    total_forms = sum(len(p["forms"]) for p in pets)
    print(f"\n[1] 基本统计")
    print(f"  宠物数: {len(pets)}")
    print(f"  形态数: {total_forms}")
    print(f"  技能数: {len(skills)}")

    # 2. 形态 ID 全局唯一性
    form_ids = [f["id"] for p in pets for f in p["forms"]]
    unique_ids = set(form_ids)
    print(f"\n[2] 形态 ID 唯一性")
    print(f"  形态 ID 总数: {len(form_ids)}")
    print(f"  唯一形态 ID: {len(unique_ids)}")
    if len(form_ids) != len(unique_ids):
        print(f"  ❌ 存在重复的形态 ID！")
    else:
        print(f"  ✅ 形态 ID 全局唯一")
    print(f"  ID 范围: {min(form_ids)} ~ {max(form_ids)}")

    # 3. evolves_from_id 验证
    print(f"\n[3] evolves_from_id 验证")
    with_evo = [(p, f) for p in pets for f in p["forms"]
                if f.get("evolves_from_id") is not None]
    print(f"  有进化来源的形态: {len(with_evo)} / {total_forms}")
    if not with_evo:
        print(f"  ⚠️  没有任何形态带 evolves_from_id")
    else:
        # 检查引用的 ID 是否都存在
        missing_refs = []
        for p, f in with_evo:
            ref = f["evolves_from_id"]
            if ref not in unique_ids:
                missing_refs.append((p["name"], f["id"], ref))
        if missing_refs:
            print(f"  ❌ 有 {len(missing_refs)} 个引用指向不存在的形态 ID:")
            for name, fid, ref in missing_refs[:5]:
                print(f"     pet={name} form_id={fid} → evolves_from_id={ref} (不存在)")
        else:
            print(f"  ✅ 所有 evolves_from_id 引用都指向存在的形态")

        # 展示前 5 个示例
        print(f"  前 5 个示例:")
        for p, f in with_evo[:5]:
            form_name = f.get("form_name") or f.get("form_type", "default")
            print(f"     pet={p['name']}(#{p['id']}) form_id={f['id']} "
                  f"form_name={form_name} → evolves_from_id={f['evolves_from_id']}")

    # 4. 属性克制表验证
    print(f"\n[4] 属性克制表验证")
    type_keys = set(chart.keys())
    # 收集所有被引用的防御属性
    all_def_types = set()
    for atk, def_map in chart.items():
        all_def_types.update(def_map.keys())

    expected_types = {
        "normal", "grass", "fire", "water", "light", "ground",
        "ice", "dragon", "electric", "poison", "bug", "fighting",
        "flying", "cute", "ghost", "dark", "machine", "phantom",
    }
    pokemon_types = {"rock", "psychic", "steel", "fairy"}

    print(f"  攻击属性数: {len(type_keys)}")
    print(f"  攻击属性: {sorted(type_keys)}")

    extra_in_attack = type_keys - expected_types
    missing_in_attack = expected_types - type_keys
    pokemon_in_attack = type_keys & pokemon_types

    if pokemon_in_attack:
        print(f"  ❌ 发现宝可梦属性（不应存在）: {sorted(pokemon_in_attack)}")
    else:
        print(f"  ✅ 不含宝可梦属性 (rock/psychic/steel/fairy)")

    if extra_in_attack:
        print(f"  ⚠️  额外属性: {sorted(extra_in_attack)}")
    if missing_in_attack:
        print(f"  ❌ 缺失洛克属性: {sorted(missing_in_attack)}")
    else:
        print(f"  ✅ 洛克王国 18 属性齐全")

    # 5. 技能关联验证
    print(f"\n[5] 技能关联验证")
    skill_ids = {s["id"] for s in skills}
    total_links = 0
    missing_skill_refs = 0
    for p in pets:
        for f in p["forms"]:
            for sid in f.get("skills", []):
                total_links += 1
                if sid not in skill_ids:
                    missing_skill_refs += 1
    print(f"  技能关联总数: {total_links}")
    if missing_skill_refs > 0:
        print(f"  ❌ {missing_skill_refs} 个关联指向不存在的技能 ID")
    else:
        print(f"  ✅ 所有技能关联都指向存在的技能")

    print("\n" + "=" * 60)
    print("验证完成")
    print("=" * 60)


if __name__ == "__main__":
    main()
