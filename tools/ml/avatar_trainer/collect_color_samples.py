#!/usr/bin/env python3
"""本地截图采集器 — 从真实游戏截图裁剪 12 槽位头像并标注（Windows/开发机）。

用途：采集「游戏实际渲染」的头像裁剪图 + 人工标注真值，输出与
fetch_samples.py 完全兼容的 index.json 样本目录，供
eval_color_thresholds.py 调优颜色预过滤阈值（当前 0.30）与融合权重（当前 0.7/0.3）。

数据流：
  1. --screenshots 目录下的首发选择界面截图（真机截图拷贝到开发机，
     横屏，宽高比需与 --regions 配置匹配；不匹配时打印警告）
  2. 按 battle_regions.json 的 12 个头像区域（left_pet_1_avatar ..
     right_pet_6_avatar）裁剪 → {out}/{shot_id}/slot_{n}.png
     （比例公式与客户端 RegionRatio.toAbsoluteRect 完全一致）
  3. 标注（二选一）：
     - --labels labels.json：批量预标注（非交互）
       {"<shot_id>_slot_<n>": {"pet_name": "乌拉塔", "form": "极夜的样子"}}
     - --interactive：逐槽位交互标注（用 gallery.json 的名称做模糊匹配
       建议；直接回车跳过空槽位；输入 q 结束当前截图）
  4. 生成 {out}/index.json（batches/slots/samples，供分析/训练消费）

推荐采集量（保证统计可靠）：
  - 首发界面截图 ≥ 30 张（尽量覆盖多种分辨率/宽高比，不同设备头像
    占比不同，颜色直方图中心裁剪统计才更接近上线分布）
  - 覆盖 ≥ 20 种不同精灵；形态消歧重点精灵（多形态 / 异色 / 炫彩）
    的每种形态各 ≥ 5 条——样本太少时形态级准确率不可信
  - 普通 / 异色 / 炫彩需成组采集（同一精灵三种形态），否则无法评估
    「仅颜色不同」的形态消歧能力（这正是融合评分的核心收益场景）

标注规范：
  - pet_name 用官方名（与 gallery.json 名称一致，否则匹配不到真实条目
    会被跳过）
  - form 按实际显示填写（异色 / 炫彩填对应形态名；默认形态留空），
    与样本标签同构，分析脚本按 (pet_name, form) 精确匹配 gallery 条目
  - 头像被截断 / 严重模糊 / 被特效遮挡的槽位跳过不标（避免脏标签污染
    正样本分布，导致阈值误调）

用法：
  python collect_color_samples.py --screenshots ./shots/ \
      --regions ../../assets/config/battle_regions.json \
      --gallery ./model/gallery.json --interactive \
      --out ./training_data/samples/
"""

import argparse
import json
import os
import sys


# 12 个头像槽位区域 ID（顺序：左 1-6 → 右 1-6，与客户端一致）
AVATAR_REGION_IDS = [
    'left_pet_1_avatar', 'left_pet_2_avatar', 'left_pet_3_avatar',
    'left_pet_4_avatar', 'left_pet_5_avatar', 'left_pet_6_avatar',
    'right_pet_1_avatar', 'right_pet_2_avatar', 'right_pet_3_avatar',
    'right_pet_4_avatar', 'right_pet_5_avatar', 'right_pet_6_avatar',
]

IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.bmp'}


def load_regions(path):
    """读取 battle_regions.json → {region_id: (top, left, width, height) 比例}。"""
    with open(path, encoding='utf-8') as f:
        raw = json.load(f)
    regions = raw.get('regions', {})
    out = {}
    for rid, cfg in regions.items():
        out[rid] = (
            float(cfg['top_ratio']),
            float(cfg['left_ratio']),
            float(cfg['width_ratio']),
            float(cfg['height_ratio']),
        )
    return raw.get('screen_orientation', 'landscape'), out


def crop_slot(image, ratio):
    """按 (top, left, width, height) 比例裁剪（与客户端裁剪完全一致）。

    客户端（recognition_preview_service._matchAvatar）：
      x = (left_ratio*W).toInt(); y = (top_ratio*H).toInt()
      w = (width_ratio*W).toInt() 夹取 [1, W-x]; h 同理
    这里逐分量 int() 截断（等价 Dart .toInt()），禁止对求和结果取整。
    """
    from PIL import Image
    w, h = image.size
    top, left, rw, rh = ratio
    x = int(left * w)
    y = int(top * h)
    cw = max(1, min(int(rw * w), w - x))
    ch = max(1, min(int(rh * h), h - y))
    return image.crop((x, y, x + cw, y + ch))


def load_gallery_suggestions(gallery_path):
    """gallery.json → {(pet_name, form)} 集合 + pet_name 列表（标注建议用）。"""
    with open(gallery_path, encoding='utf-8') as f:
        raw = json.load(f)
    entries = raw.get('entries', raw) if isinstance(raw, dict) else raw
    pairs = set()
    names = []
    for e in entries:
        pet = (e.get('pet_name') or '').strip()
        form = (e.get('form') or '').strip()
        if not pet:
            continue
        pairs.add((pet, form))
        if pet not in names:
            names.append(pet)
    return pairs, names


def suggest_pet(pet_names, text):
    """按子串模糊匹配精灵名，返回匹配列表。"""
    text = text.strip()
    if not text:
        return []
    hits = [n for n in pet_names if text in n or n in text]
    return hits[:5]


def annotate_interactive(shot_id, pairs, pet_names):
    """交互式标注 12 槽位 → [{slot, pet_name, form}]（跳过空槽位）。"""
    labels = []
    for n in range(1, 13):
        print(f'--- {shot_id} 槽位 {n}/12 ---')
        raw = input('精灵名（回车跳过 / q 结束本张）: ').strip()
        if raw.lower() == 'q':
            break
        if not raw:
            continue
        # 子串模糊匹配：唯一命中直接采用；多个命中列出让用户选；无命中用原名
        hits = suggest_pet(pet_names, raw)
        if len(hits) == 1:
            pet = hits[0]
            print(f'  → 命中: {pet}')
        elif len(hits) > 1:
            print('  多个候选:')
            for i, h in enumerate(hits, 1):
                print(f'    {i}: {h}')
            choice = input('  输入编号（回车用原名）: ').strip()
            if choice.isdigit() and 1 <= int(choice) <= len(hits):
                pet = hits[int(choice) - 1]
            else:
                pet = raw
        else:
            pet = raw
        # 形态：gallery 中该精灵唯一形态时自动补全
        forms = [f for (p, f) in pairs if p == pet]
        default_form = forms[0] if len(forms) == 1 else ''
        if default_form:
            print(f'  形态自动补全: {default_form}')
            form = default_form
        else:
            form = input('形态（回车=默认/无）: ').strip()
        labels.append({'slot': n, 'pet_name': pet, 'form': form})
    return labels


def annotate_from_file(labels_path, shot_id):
    """从 --labels JSON 读取本张截图的标注（未标注槽位跳过）。"""
    with open(labels_path, encoding='utf-8') as f:
        labels_map = json.load(f)
    labels = []
    for n in range(1, 13):
        item = labels_map.get(f'{shot_id}_slot_{n}')
        if not item:
            continue
        labels.append({
            'slot': n,
            'pet_name': item.get('pet_name', '').strip(),
            'form': item.get('form', '').strip(),
        })
    return labels


def main():
    parser = argparse.ArgumentParser(description='本地截图采集器（Windows/开发机）')
    parser.add_argument('--screenshots', required=True,
                        help='首发选择界面截图目录（真机截图拷贝到开发机）')
    parser.add_argument('--regions', default='../../assets/config/battle_regions.json',
                        help='battle_regions.json 路径（默认仓库内配置）')
    parser.add_argument('--gallery', default=None,
                        help='gallery.json（交互标注的精灵名建议来源）')
    parser.add_argument('--labels', default=None,
                        help='批量预标注 JSON（非交互模式）')
    parser.add_argument('--interactive', action='store_true',
                        help='交互式逐槽位标注（默认：有 --labels 用文件，否则交互）')
    parser.add_argument('--out', default='./training_data/samples/',
                        help='样本输出目录（生成 {out}/index.json + {out}/{shot_id}/slot_*.png）')
    args = parser.parse_args()

    if not os.path.isdir(args.screenshots):
        print(f'[ERROR] 截图目录不存在: {args.screenshots}', flush=True)
        sys.exit(1)
    if not args.labels and not args.interactive:
        args.interactive = True

    orientation, regions = load_regions(args.regions)
    missing = [rid for rid in AVATAR_REGION_IDS if rid not in regions]
    if missing:
        print(f'[ERROR] 区域配置缺少头像区域: {missing}', flush=True)
        sys.exit(1)

    pairs, pet_names = set(), []
    if args.gallery and os.path.exists(args.gallery):
        pairs, pet_names = load_gallery_suggestions(args.gallery)
        print(f'[INFO] gallery 精灵建议: {len(pet_names)} 个名称, '
              f'{len(pairs)} 个 (精灵,形态) 组合')
    else:
        print('[WARN] 未提供 gallery.json，交互标注无名称建议')

    shots = sorted(
        f for f in os.listdir(args.screenshots)
        if os.path.splitext(f)[1].lower() in IMAGE_EXTS)
    if not shots:
        print(f'[ERROR] 截图目录无图片: {args.screenshots}', flush=True)
        sys.exit(1)
    print(f'[INFO] 发现 {len(shots)} 张截图，区域配置: {orientation}')

    from PIL import Image
    os.makedirs(args.out, exist_ok=True)
    batches = []
    for fname in shots:
        shot_id = os.path.splitext(fname)[0]
        shot_path = os.path.join(args.screenshots, fname)
        img = Image.open(shot_path).convert('RGB')
        w, h = img.size
        # 横屏校验（区域配置按 landscape 标定，竖屏会全错）
        if w < h:
            print(f'[WARN] {shot_id}: 竖屏截图 ({w}x{h})，区域配置为横屏，'
                  f'裁剪可能全部错位，建议排除')
        if orientation == 'landscape' and w < h:
            continue
        print(f'[INFO] 处理 {shot_id} ({w}x{h})...')

        batch_dir = os.path.join(args.out, shot_id)
        os.makedirs(batch_dir, exist_ok=True)
        slots = []
        for n, rid in enumerate(AVATAR_REGION_IDS, 1):
            crop = crop_slot(img, regions[rid])
            slot_name = f'slot_{n}.png'
            crop.save(os.path.join(batch_dir, slot_name))
            slots.append(slot_name)

        if args.labels:
            labels = annotate_from_file(args.labels, shot_id)
        else:
            labels = annotate_interactive(shot_id, pairs, pet_names)

        if not labels:
            print(f'[WARN] {shot_id} 无任何标注，仍保留裁剪（可在 labels.json '
                  f'补标后重跑）')
        batches.append({
            'dir': shot_id,
            'screenshot': 'screenshot.png',
            'slots': slots,
            'samples': labels,
        })

    index = {
        'source': 'local_windows_collector',
        'schema_version': 1,
        'note': 'collect_color_samples.py 产物，与 fetch_samples.py 格式兼容',
        'batches': batches,
    }
    index_path = os.path.join(args.out, 'index.json')
    with open(index_path, 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    total = sum(len(b['samples']) for b in batches)
    print(f'[INFO] 完成: {len(batches)} 张截图, {total} 条已标注样本 → {index_path}')


if __name__ == '__main__':
    main()
