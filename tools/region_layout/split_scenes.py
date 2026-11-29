#!/usr/bin/env python3
"""按 scene 拆分区域配置 JSON（v1.1.6 阵容图独立化）。

背景：
- 对战 3 场景（lineup_selection / battle / battle_7skills）坐标随分辨率/宽高比
  变化，走 `regions_<bucket>.json` 分档体系（识别层按宽高比加载）。
- 阵容图（lineup_image）是手机/电脑各自**固定标准**（平台固定布局，不随宽高比
  变），独立为 `lineup_image_<platform>.json`，不走分档。

用法：
    python split_scenes.py --input <源.json> --bucket 1_60 --output-dir assets/config [--platform pc]

输出（写 JSON，格式与原文件一致，另加 source 溯源字段）：
    regions_<bucket>.json      对战 3 场景合并（供识别层分档加载）
    lineup_image_<platform>.json  阵容图（平台固定标准）
"""
import argparse
import json
import os

# 对战场景（随宽高比变化 → 分档体系）；其余（lineup_image）→ 平台固定标准
BATTLE_SCENES = {'lineup_selection', 'battle', 'battle_7skills'}


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--input', required=True, help='源区域配置 JSON')
    ap.add_argument('--bucket', required=True, help='宽高比档位名，如 1_60')
    ap.add_argument('--output-dir', default='.',
                    help='输出目录（默认当前目录）')
    ap.add_argument('--platform', default='pc', choices=['pc', 'phone'],
                    help='阵容图平台标准（默认 pc）')
    args = ap.parse_args()

    with open(args.input, encoding='utf-8') as f:
        data = json.load(f)

    battle = {}
    lineup = {}
    for rid, region in data.get('regions', {}).items():
        scene = region.get('scene', '')
        target = lineup if scene == 'lineup_image' else battle
        target[rid] = region

    def write(path, regions):
        out = dict(data)
        out['regions'] = regions
        out['source'] = os.path.basename(args.input)
        full = os.path.join(args.output_dir, path)
        with open(full, 'w', encoding='utf-8') as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
        print(f'已写 {full}: {len(regions)} 区域')

    write(f'regions_{args.bucket}.json', battle)
    write(f'lineup_image_{args.platform}.json', lineup)


if __name__ == '__main__':
    main()
