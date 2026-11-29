"""单图标处理调试脚本：输出各算法中间结果以便对比。"""
from pathlib import Path

from remove_icon_background import (
    PROJECT_ROOT,
    flood_fill_background,
    grabcut_remove_bg,
    is_valid_result,
    kmeans_edge_remove_bg,
    transparent_ratio,
)
from PIL import Image


def main():
    # 测试几个有代表性的文件
    test_files = [
        'assets/icons/skills/JN_bianda.png',
        'assets/icons/skills/JN_bingdongguangxian.png',
        'assets/images/icons/traits/trait_anke.webp',
        'assets/images/icons/traits/trait_chongqunguwu.webp',
    ]

    out_dir = PROJECT_ROOT / 'temp_references' / 'icon_identification' / '_debug'
    out_dir.mkdir(parents=True, exist_ok=True)

    for rel in test_files:
        src = PROJECT_ROOT / rel
        if not src.exists():
            print(f'[SKIP] 不存在: {src}')
            continue

        img = Image.open(src).convert('RGBA')
        stem = src.stem
        print(f'\n[{stem}] 原始透明占比: {transparent_ratio(img):.1%}')

        # 原始图
        img.save(out_dir / f'{stem}_orig.png')

        # flood fill
        ff_img, ff_ok = flood_fill_background(img)
        print(f'  flood_fill: modified={ff_ok}, valid={is_valid_result(ff_img)}, transparent={transparent_ratio(ff_img):.1%}')
        ff_img.save(out_dir / f'{stem}_floodfill.png')

        # kmeans edge
        km_img, km_ok = kmeans_edge_remove_bg(img)
        print(f'  kmeans_edge: ok={km_ok}, valid={is_valid_result(km_img)}, transparent={transparent_ratio(km_img):.1%}')
        km_img.save(out_dir / f'{stem}_kmeans.png')

        # grabcut
        gc_img, gc_ok = grabcut_remove_bg(img)
        print(f'  grabcut: ok={gc_ok}, valid={is_valid_result(gc_img)}, transparent={transparent_ratio(gc_img):.1%}')
        gc_img.save(out_dir / f'{stem}_grabcut.png')

    print(f'\n调试输出目录: {out_dir}')


if __name__ == '__main__':
    main()
