"""验证技能和特性图标的不透明度。

统计每个目录中：
- 100% 不透明（所有 alpha=255）的文件数
- 含透明像素的文件数
- 平均非不透明像素比例
"""
from pathlib import Path

import numpy as np
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def opacity_stats(directory: Path, include_bak: bool = False):
    files = sorted([
        p for p in directory.iterdir()
        if p.suffix.lower() in ('.png', '.webp') and (include_bak or '_bak' not in p.stem)
    ])
    total = len(files)
    fully_opaque = 0
    transparent_count = 0
    ratios = []
    for p in files:
        img = Image.open(p)
        if img.mode != 'RGBA':
            fully_opaque += 1
            continue
        alpha = np.array(img)[:, :, 3]
        non_opaque = int((alpha < 255).sum())
        if non_opaque == 0:
            fully_opaque += 1
        else:
            transparent_count += 1
            ratios.append((p.name, non_opaque / alpha.size))
    avg_ratio = sum(r for _, r in ratios) / len(ratios) if ratios else 0.0
    return {
        'dir': directory,
        'total': total,
        'fully_opaque': fully_opaque,
        'transparent': transparent_count,
        'avg_ratio': avg_ratio,
        'top_transparent': sorted(ratios, key=lambda x: -x[1])[:10],
    }


def main():
    dirs = [
        ('技能当前', PROJECT_ROOT / 'assets' / 'icons' / 'skills', False),
        ('技能备份(含_bak)', PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'skills_bak_after_process', True),
        ('特性当前', PROJECT_ROOT / 'assets' / 'images' / 'icons' / 'traits', False),
        ('特性完整备份', PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'traits_pre_bg_backup', False),
        ('特性处理后备份', PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'traits_bak_after_process', False),
    ]

    for label, d, include_bak in dirs:
        if not d.exists():
            print(f'[{label}] 目录不存在: {d}')
            continue
        stats = opacity_stats(d, include_bak)
        print(
            f'[{label}] 总数={stats["total"]:>4}, '
            f'100%不透明={stats["fully_opaque"]:>4}, '
            f'含透明={stats["transparent"]:>4}, '
            f'平均透明比例={stats["avg_ratio"]*100:>6.2f}%'
        )
        for name, ratio in stats['top_transparent']:
            print(f'  - {name}: {ratio*100:.2f}%')


if __name__ == '__main__':
    main()
