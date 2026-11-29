#!/usr/bin/env python3
"""区域配置跨宽高比推断工具（v1.1.6：双档位分段线性插值）。

背景（用户确认 2026-08-10）：
- 游戏为"拉伸铺满"渲染时比例坐标跨分辨率不变；若实际存在随宽高比变化的
  系统性偏移，标定 2 个档位后即可按宽高比线性推断其他档位，免逐个标定。
- 适用对象：对战 3 场景（lineup_selection / battle / battle_7skills），
  走 `regions_<bucket>.json` 分档体系。阵容图（lineup_image）为平台固定
  标准，不参与推断（遇到时跳过并警告）。

推断模型（分段线性）：
- 每个区域 id 的 left/top/width/height 视为宽高比 aspect 的线性函数
- 目标 aspect 取两侧最近的两个已标定样本插值；范围外取最近端点外推（带警告）
- rotation 取样本值（通常 0），scene/name/description 跟随样本

前提：
- 各档位文件区域 **id 必须一一对应**（同一契约清单；标定时用相同 id 命名）
- 样本越多、越靠近目标，推断越准（推荐 2~3 个档位）

用法：
    python infer_regions.py \
      --samples "regions_1_60.json:1.60,regions_1_78.json:1.78" \
      --target-aspect 1.5 \
      --output-dir assets/config
    或 --target-width 1920 --target-height 1280（自动算宽高比与档位名）

输出：regions_<bucket>.json（只含对战场景区域）。
"""
import argparse
import json
import math
import os

BATTLE_SCENES = {'lineup_selection', 'battle', 'battle_7skills'}


def load_samples(samples_str):
    """解析 "path:aspect,path:aspect" → [(aspect, {id: region}), ...]。"""
    out = []
    for item in samples_str.split(','):
        item = item.strip()
        if not item:
            continue
        if ':' not in item:
            raise SystemExit(f'样本格式错误（应为 path:aspect）: {item}')
        path, aspect_str = item.rsplit(':', 1)
        aspect = float(aspect_str)
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        regions = {
            rid: r for rid, r in data.get('regions', {}).items()
            if r.get('scene') in BATTLE_SCENES
        }
        out.append((aspect, regions))
    if len(out) < 2:
        raise SystemExit('至少需要 2 个已标定档位样本')
    out.sort(key=lambda x: x[0])
    return out


def bucket_name(aspect):
    rounded = round(aspect, 2)
    return f'{rounded:.2f}'.replace('.', '_')


def infer_one(region_id, samples, target_aspect):
    """对单个区域按分段线性插值推断目标宽高比的坐标。"""
    aspects = [s[0] for s in samples]
    # 目标在样本范围外 → 外推警告
    extrapolate = target_aspect < aspects[0] or target_aspect > aspects[-1]
    # 找两侧最近的样本
    lower = upper = None
    for aspect, regions in samples:
        if region_id not in regions:
            continue
        if aspect <= target_aspect:
            lower = (aspect, regions)
        if aspect >= target_aspect and upper is None:
            upper = (aspect, regions)
    if lower is None and upper is None:
        return None, extrapolate, '区域 id 在所有样本中均缺失'
    if lower is None:
        lower = upper  # 目标小于所有样本 → 用最小样本
    if upper is None:
        upper = lower  # 目标大于所有样本 → 用最大样本
    a1, r1_regions = lower
    a2, r2_regions = upper
    r1 = r1_regions[region_id]
    r2 = r2_regions[region_id]
    base = r1
    if a1 == a2 or abs(a2 - a1) < 1e-9:
        result = dict(base)
    else:
        t = (target_aspect - a1) / (a2 - a1)
        result = {}
        for key in ('top_ratio', 'left_ratio', 'width_ratio', 'height_ratio'):
            v1 = r1.get(key)
            v2 = r2.get(key)
            if v1 is None or v2 is None:
                result = dict(base)  # 缺字段 → 用样本值
                break
            result[key] = round(v1 + (v2 - v1) * t, 6)
        result['rotation'] = r1.get('rotation', 0)
        for k in ('name', 'description', 'scene'):
            if k in base:
                result[k] = base[k]
    note = '外推（目标宽高比超出样本范围）' if extrapolate else None
    return result, extrapolate, note


# 成对区域前缀规则（与 Dart 端 _mirrorPairId 一致）
_PAIR_PATTERNS = [
    ('battle7_ally_', 'battle7_enemy_'),
    ('left_', 'right_'),
    ('ally_', 'enemy_'),
]


def _pair_target(region_id):
    """返回 region_id 的成对目标 id，无配对返回 None。"""
    for src, dst in _PAIR_PATTERNS:
        if region_id.startswith(src):
            return dst + region_id[len(src):]
    return None


def _is_source_id(region_id):
    """判断是否为源侧（left_/ally_/battle7_ally_），只有源侧参与配对。"""
    return any(region_id.startswith(p[0]) for p in _PAIR_PATTERNS)


def _sync_paired_dimensions(regions):
    """成对区域宽高同步：left↔right 等配对的 width/height 取均值，确保一致。

    用户确认规则（2026-08-10）：
    - 首发：左右精灵头像镜像对称，区域大小一致
    - 对战：双方精灵头像/名称/HP/能量/技能名称/伤害区域大小一致
    """
    paired_ids = set()
    for rid in regions:
        if not _is_source_id(rid):
            continue
        target = _pair_target(rid)
        if target is None or target not in regions:
            continue
        if rid in paired_ids or target in paired_ids:
            continue
        paired_ids.add(rid)
        paired_ids.add(target)

        r1 = regions[rid]
        r2 = regions[target]
        avg_w = round((r1.get('width_ratio', 0) + r2.get('width_ratio', 0)) / 2, 6)
        avg_h = round((r1.get('height_ratio', 0) + r2.get('height_ratio', 0)) / 2, 6)
        r1['width_ratio'] = avg_w
        r1['height_ratio'] = avg_h
        r2['width_ratio'] = avg_w
        r2['height_ratio'] = avg_h

    synced = len(paired_ids) // 2
    if synced:
        print(f'  成对宽高同步: {synced} 对区域')
    return regions


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--samples', required=True,
                    help='已标定档位样本，如 "regions_1_60.json:1.60,regions_1_78.json:1.78"')
    ap.add_argument('--target-aspect', type=float, help='目标宽高比（如 1.5）')
    ap.add_argument('--target-width', type=int, help='目标宽度（与 --target-height 二选一）')
    ap.add_argument('--target-height', type=int, help='目标高度')
    ap.add_argument('--output-dir', default='.', help='输出目录（默认当前目录）')
    args = ap.parse_args()

    if args.target_aspect is None:
        if not args.target_width or not args.target_height:
            raise SystemExit('需提供 --target-aspect 或 --target-width --target-height')
        args.target_aspect = args.target_width / args.target_height

    samples = load_samples(args.samples)
    aspects = [s[0] for s in samples]
    if not (aspects[0] <= args.target_aspect <= aspects[-1]):
        print(f'[警告] 目标宽高比 {args.target_aspect} 超出样本范围 '
              f'[{aspects[0]}, {aspects[-1]}]，使用最近端点外推')

    # 收集所有样本中的对战区域 id（并集，按首次出现顺序）
    all_ids = []
    for _, regions in samples:
        for rid in regions:
            if rid not in all_ids:
                all_ids.append(rid)

    inferred = {}
    missing = []
    for rid in all_ids:
        region, extrap, note = infer_one(rid, samples, args.target_aspect)
        if region is None:
            missing.append((rid, note))
            continue
        inferred[rid] = region

    if missing:
        print(f'[警告] {len(missing)} 个区域未推断（{len(all_ids) - len(missing)}/{len(all_ids)} 成功）:')
        for rid, note in missing[:10]:
            print(f'  - {rid}: {note}')

    # 成对区域宽高同步（用户确认规则）
    inferred = _sync_paired_dimensions(inferred)

    out_name = f'regions_{bucket_name(args.target_aspect)}.json'
    out_path = os.path.join(args.output_dir, out_name)
    payload = {
        'version': 1,
        'coordinate_mode': 'relative_to_screen',
        'screen_orientation': 'landscape',
        'regions': inferred,
        'source': f'infer_regions.py target={args.target_aspect:.3f} '
                  f'samples={[s[0] for s in samples]}',
    }
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f'已生成 {out_path}: {len(inferred)} 区域（目标宽高比 {args.target_aspect:.3f}）')


if __name__ == '__main__':
    main()
