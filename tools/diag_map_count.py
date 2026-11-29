#!/usr/bin/env python3
"""[已弃用] 统计 petSpriteAssetMap 和 skillPinyinMap 的映射数。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 的字段完整度面板覆盖。
   请使用: python tools/data_validator.py
"""
import re
from pathlib import Path

content = Path("lib/data/pet_asset_map.dart").read_text(encoding="utf-8")

# 统计 petSpriteAssetMap
match = re.search(r"petSpriteAssetMap\s*=\s*\{(.*?)\};", content, re.DOTALL)
if match:
    body = match.group(1)
    entries = re.findall(r"'([^']+)':\s*'([^']+)'", body)
    print(f"petSpriteAssetMap 映射数: {len(entries)}")
    default_count = sum(1 for k, v in entries if "|default|" in k)
    leader_count = sum(1 for k, v in entries if "|leader|" in k)
    variant_count = sum(1 for k, v in entries if "|variant|" in k)
    print(f"  default: {default_count}")
    print(f"  leader: {leader_count}")
    print(f"  variant: {variant_count}")
    print(f"  前 5 个映射: {entries[:5]}")

print()

# 统计 skillPinyinMap
match2 = re.search(r"skillPinyinMap\s*=\s*\{(.*?)\};", content, re.DOTALL)
if match2:
    body2 = match2.group(1)
    entries2 = re.findall(r"'([^']+)':\s*'([^']+)'", body2)
    print(f"skillPinyinMap 映射数: {len(entries2)}")
    print(f"  前 5 个映射: {entries2[:5]}")
