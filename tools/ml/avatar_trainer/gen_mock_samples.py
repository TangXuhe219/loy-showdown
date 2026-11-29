#!/usr/bin/env python3
"""生成模拟训练样本 — 用本地精灵头像 WebP 构建训练数据（服务端样本为空时的验证用）。

用途：完整跑通训练链路（train_embedding → TFLite → push）的端到端验证。
非生产数据源：真实样本应从 fetch_samples.py 拉取。

输入：assets/images/sprites/pets/*.webp（精灵头像）
输出：{out}/index.json + 每批槽位裁剪图 slot_N.png（48×48 灰度，模拟截图噪声）
"""
import json
import os
import random
import sys
from collections import defaultdict

import numpy as np
from PIL import Image, ImageFilter, ImageOps

SRC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                       '../../../assets/images/sprites/pets')
SRC_DIR = os.path.abspath(SRC_DIR)


def load_local_avatars(limit_per_pet=6):
    """读取本地头像 WebP，按精灵名聚合。

    命名：JL_<pet>.webp（普通） / JL_<pet>_yise.webp（异色）
    返回 {pet_name: [file_path, ...]}（最多 limit_per_pet 个变体）
    """
    pets = defaultdict(list)
    for fname in sorted(os.listdir(SRC_DIR)):
        if not fname.endswith('.webp'):
            continue
        name = fname[3:-5]  # 去掉 JL_ 前缀和 .webp 后缀
        if name.startswith('headicon_') or name.endswith('_f90') or '_leader' in name:
            continue  # 跳过特殊资源
        # 形态分离：_yise 是异色形态
        base = name
        form = 'default'
        if name.endswith('_yise'):
            base = name[:-5]
            form = 'yise'
        pets[base].append((form, os.path.join(SRC_DIR, fname)))
    # 只保留有 >= 2 个变体的精灵，且最多取 limit_per_pet 个
    result = {}
    for pet, variants in pets.items():
        if len(variants) >= 2:
            result[pet] = variants[:limit_per_pet]
    return result


def make_slot_image(src_path, out_path, seed, jitter=True):
    """从源头像生成带模拟噪声的 48×48 灰度槽位图。"""
    rng = np.random.RandomState(seed)
    img = Image.open(src_path).convert('RGBA')
    # 抠 alpha 到白底（游戏头像背景近似）
    bg = Image.new('RGBA', img.size, (255, 255, 255, 255))
    img = Image.alpha_composite(bg, img).convert('RGB')
    img = ImageOps.fit(img, (48, 48), Image.BICUBIC)
    if jitter:
        # 模拟截图噪声：轻微缩放 + 平移 + 模糊 + 高斯噪声
        scale = 0.95 + rng.rand() * 0.1
        new_size = (int(48 * scale), int(48 * scale))
        img = img.resize(new_size, Image.BICUBIC)
        pad_x = (48 - new_size[0]) // 2 + int(rng.randn() * 1.5)
        pad_y = (48 - new_size[1]) // 2 + int(rng.randn() * 1.5)
        canvas = Image.new('RGB', (48, 48), (255, 255, 255))
        canvas.paste(img, (pad_x, pad_y))
        img = canvas
        if rng.rand() < 0.3:
            img = img.filter(ImageFilter.GaussianBlur(0.5))
    img = img.convert('L')
    arr = np.asarray(img, dtype=np.float32)
    arr += rng.randn(48, 48) * 3.0  # 高斯噪声
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    Image.fromarray(arr).save(out_path)
    return out_path


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else './training_data/samples/'
    samples_per_pet = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    num_pets = int(sys.argv[3]) if len(sys.argv) > 3 else 12

    pets = load_local_avatars()
    selected = list(pets.items())[:num_pets]
    if len(selected) < 2:
        print(f'[ERROR] 本地精灵不足 2 个（只找到 {len(selected)}），检查 {SRC_DIR}')
        sys.exit(1)

    print(f'[INFO] 本地头像源: {SRC_DIR}')
    print(f'[INFO] 选择 {len(selected)} 个精灵，每精灵 {samples_per_pet} 个变体样本')

    os.makedirs(out_dir, exist_ok=True)
    batches = []
    pet_counter = 0

    for pet, variants in selected:
        pet_counter += 1
        batch_dir = f'batch_{pet_counter:03d}_{pet}'
        batch_path = os.path.join(out_dir, batch_dir)
        os.makedirs(batch_path, exist_ok=True)

        slots = []
        samples = []
        for i, (form, src) in enumerate(variants[:samples_per_pet]):
            slot = i + 1
            fname = f'slot_{slot}.png'
            seed = pet_counter * 100 + slot
            make_slot_image(src, os.path.join(batch_path, fname), seed)
            slots.append(fname)
            samples.append({
                'slot': slot,
                'pet_name': pet,
                'form': form,
            })
        batches.append({
            'dir': batch_dir,
            'slots': slots,
            'samples': samples,
        })

    index = {'before': 0, 'batches': batches}
    with open(os.path.join(out_dir, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, indent=1)

    total = sum(len(b['samples']) for b in batches)
    print(f'[INFO] 生成 {len(batches)} 批 / {total} 样本 → {out_dir}')


if __name__ == '__main__':
    main()