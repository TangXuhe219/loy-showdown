"""按 seed 补齐本地立绘 / 头像 webp（新精灵「无立绘」增量通道，2026-11-01）。

背景：BWIKI 增量管线（`tools/update_bwiki_data.py`）在 `--skip-assets` 或抓取失败时，
只把上游 URL 写进 `pet_forms.sprite_url`，**不落本地资产**；而 Web / Android 立绘走
`assets/images/sprites/pets/*.webp`（打包主源），缺失即「首字占位 / 家族回落」。
实证（2026-10-29 增量批）：云梦豚 / 长江豚整族无图、10 个新变体无专属立绘。

本工具以 seed（`assets/seed_data/pets.json`，已含逐形态 `sprite_url` /
`shiny_sprite_url` / `icon_url`）为清单补齐本地资产，**不依赖重新抓页面**：

    下载（复用 bwiki_common.download_file）
      → 转 webp（立绘 1024px / 头像 128px，与既有资产同规格）
      → assets/images/{sprites/pets, icons/pets/head}

命名与 `tools/update_bwiki_data.py` 阶段 3、`tools/asset_map_seed_overlay.py` 同规则：
    立绘 JL_{精灵拼音}[_{形态拼音}]（异色追加 `_yise`）
    头像 headicon_{精灵拼音}[_{形态拼音}]
上游头像只有 128px；高清头像 `headicon_256_*` 来自 pak（新精灵暂无），
端侧解析链会自动回落标准头像，不影响展示。

用法：
    python tools/fetch_seed_assets.py                        # 只补当前缺图的形态
    python tools/fetch_seed_assets.py --pokedex-no 467 468   # 指定图鉴号
    python tools/fetch_seed_assets.py --pokedex-no 467 --force

✅ 符合 L1-008（资源路径集中）、L1-019（缺图显性上报，不静默）、L2-011（复用下载/转码实现）
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import tempfile

import bwiki_common as bc
from asset_map_seed_overlay import SEED_PATH, base_names, form_key

SPRITE_DIR = os.path.join(bc.PROJECT_ROOT, 'assets', 'images', 'sprites', 'pets')
HEAD_DIR = os.path.join(bc.PROJECT_ROOT, 'assets', 'images', 'icons', 'pets', 'head')

SPRITE_MAX_SIZE = 1024
SPRITE_QUALITY = 85
HEAD_MAX_SIZE = 128
HEAD_QUALITY = 85


def _target(map_name: str, base: str) -> str:
    """基础文件名 → 目标 webp 路径。"""
    root = SPRITE_DIR if map_name == 'petSpriteAssetMap' else HEAD_DIR
    return os.path.join(root, base + '.webp')


def _fetch(url: str, dst_webp: str, max_size: int, quality: int, force: bool,
           logger: logging.Logger, tmpdir: str) -> str:
    """下载 → 转码 → 清理临时 PNG。返回 'ok' / 'skip' / 'fail'。"""
    if os.path.isfile(dst_webp) and os.path.getsize(dst_webp) > 0 and not force:
        return 'skip'
    tmp_png = os.path.join(tmpdir, os.path.basename(dst_webp) + '.png')
    if not bc.download_file(url, tmp_png, True, logger):
        return 'fail'
    try:
        ok = bc.convert_image_to_webp(
            tmp_png, dst_webp, max_size=max_size, quality=quality, method=6,
        )
    finally:
        if os.path.exists(tmp_png):
            os.remove(tmp_png)
    return 'ok' if ok else 'fail'


def main() -> int:
    parser = argparse.ArgumentParser(description='按 seed 补齐本地立绘 / 头像 webp')
    parser.add_argument('--pokedex-no', nargs='+', type=int, default=None,
                        help='只处理指定图鉴号（默认：扫描全部缺图形态）')
    parser.add_argument('--force', action='store_true', help='重新下载已有文件')
    parser.add_argument('-v', '--verbose', action='store_true')
    args = parser.parse_args()

    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.WARNING,
                        format='%(message)s')
    logger = logging.getLogger('fetch_seed_assets')

    with open(SEED_PATH, encoding='utf-8') as fp:
        seed = json.load(fp)

    targets = []  # (family, form)
    for family in seed.get('pets', []):
        fam_name = family.get('name') or ''
        for form in family.get('forms', []):
            if args.pokedex_no and form.get('pokedex_no') not in args.pokedex_no:
                continue
            targets.append((fam_name, form))

    stats = {'ok': 0, 'skip': 0, 'fail': 0}
    failed = []
    tmpdir = tempfile.mkdtemp(prefix='fetch_seed_assets_')
    try:
        for fam_name, form in targets:
            bases = base_names(form)
            jobs = [
                ('petSpriteAssetMap', bases['petSpriteAssetMap'], form.get('sprite_url')),
                ('petHeadAssetMap', bases['petHeadAssetMap'], form.get('icon_url')),
                ('petSpriteAssetMap', bases['petSpriteAssetMap'] + '_yise',
                 form.get('shiny_sprite_url')),
            ]
            todo = []  # 仅在缺图（或 --force）时才算待办
            for map_name, base, url in jobs:
                if not url:
                    continue
                dst = _target(map_name, base)
                if os.path.isfile(dst) and os.path.getsize(dst) > 0 and not args.force:
                    stats['skip'] += 1
                    continue
                todo.append((map_name, base, url))
            if not todo:
                continue
            print(f'[{fam_name}] {form_key(fam_name, form)} → {len(todo)} 张待补')
            for map_name, base, url in todo:
                dst = _target(map_name, base)
                size = SPRITE_MAX_SIZE if map_name == 'petSpriteAssetMap' else HEAD_MAX_SIZE
                quality = SPRITE_QUALITY if map_name == 'petSpriteAssetMap' else HEAD_QUALITY
                logger.debug(f'  下载 {base}: {url}')
                result = _fetch(url, dst, size, quality, args.force, logger, tmpdir)
                stats[result] += 1
                if result == 'fail':
                    failed.append((base, url))
                else:
                    print(f'  [{result}] {os.path.relpath(dst, bc.PROJECT_ROOT)}')
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    print('-' * 60)
    print(f'完成：写入 {stats["ok"]}，跳过 {stats["skip"]}，失败 {stats["fail"]}')
    if failed:
        print('失败清单（下次重跑自动重试）：')
        for base, url in failed:
            print(f'  - {base}: {url}')
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
