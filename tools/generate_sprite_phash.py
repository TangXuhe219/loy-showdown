"""
精灵立绘 pHash 特征库生成入口（v2 · 委托 Rust 生成器）

# 为什么改成委托（2026-11-21 B3 批，规划 docs/规划_扫图识别提升_v1_20261121.md P1-2）

特征口径必须与识别端**同一份实现**：索引侧（离机建库）与查询侧（卡上识别）都要把
「内容包围盒 → 正方形白底」归一后再算 pHash。历史上生成器在 Python、匹配在 Rust，
两份实现各写一遍 → 口径漂移（v1 事故：整图 hash vs 卡截图 hash，距离 18~22 全 miss）。

故生成逻辑已迁到 `core/battle-ai/examples/gen_sprite_phash.rs`，归一化实现复用
`battle_ai::image_recognition::sprite_normalize`（与识别端同一函数）。本脚本只保留
**既有命令入口**（文档/脚本仍可 `python tools/generate_sprite_phash.py`）：

    python tools/generate_sprite_phash.py            # 生成并覆盖 assets/seed_data/sprite_phash.json
    python tools/generate_sprite_phash.py --dry-run  # 只打印统计，不写文件

# v2 索引内容（由 Rust 生成器产出，写入 assets/seed_data/sprite_phash.json）

- 源 = `assets/seed_data/pets.json`（形态目录单一真相源）的 `sprite_url` /
  `shiny_sprite_url` + `<slug>_yise` 同族文件（异色）；
- 每条 = `{pet_name, form_name, form_type, variant, file, phash, hue_hist, mean_rgb}`；
- `variant`：`normal` / `shiny`；`hue_hist` 12 桶（同形不同色消歧用）。

# 与 v1（Python 直算整图 pHash）的差异（2026-11-21 已取证）

1. 缺条目（鸡麻麻 等）→ v2 覆盖 660/662 形态；
2. `default` 行指向变体图（乌拉塔默认 → 极昼图）→ v2 不再合成 default，直接按目录；
3. 无「异色」维度（214 个 `*_yise` 资产只被冻结 map 引用 10 个）→ v2 补 153 条异色。
"""

import sys


def main() -> int:
    dry_run = '--dry-run' in sys.argv[1:]
    try:
        if dry_run:
            return subprocess_call_dry()
        return subprocess_call()
    except FileNotFoundError:
        print(
            '[ERROR] 未找到 cargo；生成器已迁到 Rust（见本文件头），请先安装 Rust 工具链',
            file=sys.stderr,
        )
        return 2


def subprocess_call() -> int:
    import subprocess

    return subprocess.call([
        'cargo', 'run', '-q', '--manifest-path', 'core/Cargo.toml',
        '-p', 'battle-ai', '--example', 'gen_sprite_phash',
    ])


def subprocess_call_dry() -> int:
    import subprocess

    return subprocess.call([
        'cargo', 'run', '-q', '--manifest-path', 'core/Cargo.toml',
        '-p', 'battle-ai', '--example', 'gen_sprite_phash', '--', '--dry-run',
    ])


if __name__ == '__main__':
    sys.exit(main())
