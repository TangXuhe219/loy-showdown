#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 APK 预置资源清单（preset_asset_manifest.json）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
客户端热更新（schema 6.0）的资源 diff 基于「应用文档目录的 packetDir」：
  - 服务端 manifest.assets 下发全部资源清单（立绘/技能图标/头像等，~100MB）
  - 客户端扫描 packetDir 本地已有文件，sha256 相同则跳过下载

问题：APK 预置的精灵立绘等资源从未同步到 packetDir，
导致首次热更新把全部立绘重新下载一遍（~100MB、串行、卡死 UI）。

方案（APK 资源基线）：
  构建期生成本清单，记录「APK 内置资源」的清单路径 → sha256/size。
  APK 打包时随资源一起发布（pubspec.yaml 声明为 asset）。
  客户端热更新 diff 时把本清单合并进「本地已有文件」，
  sha256 匹配的资源（APK 已内置）直接跳过下载，只拉取新增/变更文件。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
清单路径重映射（与 export_db_to_packet_v37.py 的 ASSET_SUBDIRS 完全一致）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
采用 (源目录, 清单路径) 元组格式：
  - 源目录   ：文件在 assets/ 下的实际位置
  - 清单路径 ：客户端 diff 用的 path（与服务端 manifest.assets[].path 一致）

  ("images/sprites/pets",        "sprites/pets"),        # 精灵立绘 webp
  ("icons/skills",               "icons/skills"),        # 技能图标
  ("images/icons/pets/head",     "icons/pets/head"),     # 标准头像 webp
  ("images/icons/pets/head_big", "icons/pets/head_big")  # 高清头像 webp

注意：特性图标（assets/images/icons/traits/）不在服务端资源清单中
（走 APK 预置 + 数据包目录复制），故不纳入本清单。

用法：
    python tools/generate_preset_asset_manifest.py [--verify]

输出：
    assets/data/preset_asset_manifest.json
    {
      "version": 1,
      "generated_at": "2026-08-08T...",
      "assets": [
        {"path": "sprites/pets/JL_dimo.webp", "sha256": "...", "size": 12345, "category": "sprite"}
      ]
    }

客户端读取位置：
    lib/services/packet/asset_downloader.dart 的 loadBundledAssetHashes()
    （rootBundle.loadString('assets/data/preset_asset_manifest.json')）
"""
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS_DIR = os.path.join(PROJECT_ROOT, 'assets')

# 需要扫描的资源子目录：(源目录, 清单路径) —— 与 export_db_to_packet_v37.py 一致
ASSET_SUBDIRS = [
    ('images/sprites/pets', 'sprites/pets'),
    ('icons/skills', 'icons/skills'),
    ('images/icons/pets/head', 'icons/pets/head'),
    ('images/icons/pets/head_big', 'icons/pets/head_big'),
]

# 支持的图片扩展名（与 export_db_to_packet_v37.py 一致）
IMAGE_EXTENSIONS = {'.png', '.jpg', '.jpeg', '.gif', '.webp'}

OUTPUT_PATH = os.path.join(ASSETS_DIR, 'data', 'preset_asset_manifest.json')


def main():
    start = time.time()
    print('=' * 60)
    print('[INFO] 生成 APK 预置资源清单')
    print('[INFO] 资源根目录:', ASSETS_DIR)
    print('=' * 60)

    assets = []
    for src_subdir, manifest_subdir in ASSET_SUBDIRS:
        src_path = os.path.join(ASSETS_DIR, src_subdir)
        if not os.path.isdir(src_path):
            print(f'[WARN] 源目录不存在，跳过: {src_subdir}')
            continue
        count = 0
        for root, dirs, files in os.walk(src_path):
            for fname in sorted(files):
                ext = os.path.splitext(fname)[1].lower()
                if ext not in IMAGE_EXTENSIONS:
                    continue
                full = os.path.join(root, fname)
                rel = os.path.relpath(full, src_path).replace('\\', '/')
                sha = hashlib.sha256(open(full, 'rb').read()).hexdigest()
                size = os.path.getsize(full)
                assets.append({
                    'path': f'{manifest_subdir}/{rel}',
                    'sha256': sha,
                    'size': size,
                    'category': 'sprite' if manifest_subdir.startswith('sprites') else 'icon',
                })
                count += 1
        print(f'[INFO] {src_subdir}: {count} 个文件 → 清单路径 {manifest_subdir}/')

    total_size = sum(a['size'] for a in assets)
    print(f'[INFO] 总计: {len(assets)} 个文件, {total_size / 1024 / 1024:.1f} MB')

    data = {
        'version': 1,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'assets': assets,
    }
    os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
    with open(OUTPUT_PATH, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)

    print(f'[OK] 已生成: {OUTPUT_PATH}')
    print(f'[INFO] 耗时 {time.time() - start:.1f}s')

    # --verify：校验 path 唯一性
    if '--verify' in sys.argv:
        paths = [a['path'] for a in assets]
        dup = {p for p in paths if paths.count(p) > 1}
        print(f'[VERIFY] path 唯一性: {"通过" if not dup else f"重复 {dup}"}')


if __name__ == '__main__':
    main()
