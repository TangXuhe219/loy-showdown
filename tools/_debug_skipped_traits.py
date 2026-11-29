"""调试被跳过的特性图标。"""
from pathlib import Path

import numpy as np
from PIL import Image

from remove_icon_background import (
    PROJECT_ROOT,
    edge_connected_transparent_ratio,
    flood_fill_background,
    grabcut_remove_bg,
    is_valid_result,
    kmeans_edge_remove_bg,
    largest_opaque_component_ratio,
    opaque_area_ratio,
    transparent_ratio,
)


def analyze(img: Image.Image, label: str):
    print(f'\n[{label}] 原始透明占比: {transparent_ratio(img):.1%}')

    ff_img, ff_ok = flood_fill_background(img)
    print(f'  flood_fill: modified={ff_ok}, transparent={transparent_ratio(ff_img):.1%}, '
          f'opaque={opaque_area_ratio(ff_img):.1%}, largest={largest_opaque_component_ratio(ff_img):.1%}, '
          f'edge_conn={edge_connected_transparent_ratio(ff_img):.1%}, valid={is_valid_result(ff_img)}')

    km_img, km_ok = kmeans_edge_remove_bg(img)
    print(f'  kmeans_edge: ok={km_ok}, transparent={transparent_ratio(km_img):.1%}, '
          f'opaque={opaque_area_ratio(km_img):.1%}, largest={largest_opaque_component_ratio(km_img):.1%}, '
          f'edge_conn={edge_connected_transparent_ratio(km_img):.1%}, valid={is_valid_result(km_img)}')

    gc_img, gc_ok = grabcut_remove_bg(img)
    print(f'  grabcut: ok={gc_ok}, transparent={transparent_ratio(gc_img):.1%}, '
          f'opaque={opaque_area_ratio(gc_img):.1%}, largest={largest_opaque_component_ratio(gc_img):.1%}, '
          f'edge_conn={edge_connected_transparent_ratio(gc_img):.1%}, valid={is_valid_result(gc_img)}')

    # 保存中间结果
    out_dir = PROJECT_ROOT / 'temp_references' / 'icon_identification' / '_debug_skipped'
    out_dir.mkdir(parents=True, exist_ok=True)
    km_img.save(out_dir / f'{label}_kmeans.png')
    gc_img.save(out_dir / f'{label}_grabcut.png')


files = [
    'assets/images/icons/traits/trait_fanyinlie.webp',
    'assets/images/icons/traits/trait_huajingling.webp',
    'assets/images/icons/traits/trait_jingti.webp',
    'assets/images/icons/traits/trait_shuangxiangguangsu.webp',
    'assets/images/icons/traits/trait_zhanchi.webp',
    'assets/images/icons/traits/trait_zhuhunniao.webp',
]

for rel in files:
    p = PROJECT_ROOT / rel
    img = Image.open(p).convert('RGBA')
    analyze(img, p.stem)
