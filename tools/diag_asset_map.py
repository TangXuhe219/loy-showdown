#!/usr/bin/env python3
"""[已弃用] 诊断资源文件覆盖率。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 的字段完整度面板覆盖。
   请使用: python tools/data_validator.py

原始功能：检查 assets/images/sprites/pets/ (webp) 和 assets/sprites/pets/ (png) 的覆盖情况。
"""
import json
from pathlib import Path

root = Path(__file__).parent.parent

# 读取生成的 pets.json
with open(root / "loy_pack_workspace" / "active_pack" / "pets.json", "r", encoding="utf-8") as f:
    pets_data = json.load(f)
pets = pets_data["pets"]

# 列出 assets/images/sprites/pets/ 下的 .webp 文件
sprites_dir = root / "assets" / "images" / "sprites" / "pets"
webp_files = {f.stem: f.name for f in sprites_dir.glob("*.webp")}
print(f"assets/images/sprites/pets/ 下的 .webp 文件数: {len(webp_files)}")
print(f"前 10 个文件示例: {list(webp_files.keys())[:10]}")
print()

# 统计数据库中的精灵形态
total_forms = 0
default_forms = 0
leader_forms = 0
variant_forms = 0
for pet in pets:
    for form in pet.get("forms", []):
        total_forms += 1
        ft = form.get("form_type", "default")
        if ft == "default":
            default_forms += 1
        elif ft == "leader":
            leader_forms += 1
        elif ft == "variant":
            variant_forms += 1

print(f"数据库形态总数: {total_forms}")
print(f"  default: {default_forms}")
print(f"  leader: {leader_forms}")
print(f"  variant: {variant_forms}")
print()

# 检查 assets/sprites/pets/ 下的 .png 文件
png_dir = root / "assets" / "sprites" / "pets"
png_files_set = {f.stem for f in png_dir.glob("*.png")}
print(f"assets/sprites/pets/ 下的 .png 文件数: {len(png_files_set)}")
print(f"前 10 个文件示例: {list(png_files_set)[:10]}")
print()

# 取交集和差集
webp_files_set = set(webp_files.keys())
common = webp_files_set & png_files_set
only_webp = webp_files_set - png_files_set
only_png = png_files_set - webp_files_set
print(f"两套资源的交集: {len(common)}")
print(f"仅 .webp 有的: {len(only_webp)}")
print(f"仅 .png 有的: {len(only_png)}")
if list(only_png)[:5]:
    print(f"仅 .png 的前 5 个: {list(only_png)[:5]}")
if list(only_webp)[:5]:
    print(f"仅 .webp 的前 5 个: {list(only_webp)[:5]}")
