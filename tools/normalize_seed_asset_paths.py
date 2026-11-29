"""seed / 权威库的立绘路径归一（2026-11-01，新精灵 sprite_url 口径分裂修复）。

问题：`pet_forms.sprite_url` 在权威库里有两种口径——
- 存量 621 行：本地相对路径 `images/sprites/pets/JL_{拼音}.webp`（端侧可直接拼）
- 2026-10-29 增量批 12 行：BWIKI 上游 URL（`https://patchwiki.biligame.com/...`）

同一字段两种语义属数据口径分裂（L1-019）：Android `PetAssetMap.resolvePinyin`
会从该字段反推拼音（上游 URL 反推出的是一串 hash，映射缺失时必落空），
Web 速度线也把它当头像 URL 用（远程图与本地图混用）。

本工具把「本地文件已存在」的形态一律归一到本地相对路径，幂等可重跑：

1. `assets/seed_data/pets.json`（客户端分发产物，压缩单行格式按原样回写）
2. `.dev_data/loy_showdown.sqlite`（导出真相源：pet_forms.sprite_url / shiny_sprite_url）
3. `assets/seed_data/seed_rust.db`（Android 侧权威库副本，仅有 sprite_url 列）

用法：
    python tools/normalize_seed_asset_paths.py --dry-run
    python tools/normalize_seed_asset_paths.py

✅ 符合 L1-019（口径显性、不留双语义）、L1-016（同一不变量单点实现）
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
from pathlib import Path

from bwiki_common import PROJECT_ROOT
from asset_map_seed_overlay import SEED_PATH, base_names

ROOT = Path(PROJECT_ROOT).resolve()
ASSETS = (ROOT / 'assets').resolve()
SEED_JSON = Path(SEED_PATH).resolve()
DEV_DB = (ROOT / '.dev_data' / 'loy_showdown.sqlite').resolve()
SEED_RUST = (ASSETS / 'seed_data' / 'seed_rust.db').resolve()
SPRITE_REL = 'images/sprites/pets/'
# 文件名白名单（基础名形如 JL_yunmengtun / JL_xxx_yise，只允许 ASCII 字母/数字/下划线）
NAME_RE = re.compile(r'^[A-Za-z0-9_]+$')


def inside_root(path: Path) -> Path:
    """解析真实路径并确认落在仓库根内；越界直接终止。"""
    real = path.resolve()
    try:
        real.relative_to(ROOT)
    except ValueError:
        raise SystemExit(f'[ERROR] 拒绝仓库外路径: {path}')
    return real


def local_rel(name: str) -> str | None:
    """基础名 → 本地相对路径（名字非法或文件不存在返回 None）。"""
    if not NAME_RE.match(name or ''):
        return None
    target = ASSETS / 'images' / 'sprites' / 'pets' / f'{name}.webp'
    try:
        target.resolve().relative_to(ASSETS)
    except ValueError:
        return None
    return f'{SPRITE_REL}{name}.webp' if target.is_file() else None


def plan(seed: dict) -> list[tuple[str, str, str, str]]:
    """返回待归一清单：(form_uid, 字段, 现值, 目标值)。

    只归一「现值是上游 URL」的行——存量本地路径（含变体共用家族默认图、旧
    `.png` 相对路径等历史口径）一律不动，避免把 171 个形态的历史口径一并重写。
    """
    changes = []
    for family in seed.get('pets', []):
        for form in family.get('forms', []):
            uid = form.get('form_uid')
            if not uid:
                continue
            sprite_base = base_names(form)['petSpriteAssetMap']
            for field, name in (
                ('sprite_url', sprite_base),
                ('shiny_sprite_url', sprite_base + '_yise'),
            ):
                current = form.get(field) or ''
                if not current.lower().startswith(('http://', 'https://')):
                    continue
                target = local_rel(name)
                if target is not None:
                    changes.append((uid, field, current, target))
    return changes


def main() -> int:
    parser = argparse.ArgumentParser(description='立绘路径归一（上游 URL → 本地相对路径）')
    parser.add_argument('--dry-run', action='store_true', help='只打印待改项，不写盘')
    args = parser.parse_args()

    seed_file = inside_root(SEED_JSON)
    seed = json.loads(seed_file.read_text(encoding='utf-8'))
    changes = plan(seed)
    if not changes:
        print('[OK] 全部立绘路径已是本地相对路径，无需归一')
        return 0

    print(f'[INFO] 待归一 {len(changes)} 项（{len({c[0] for c in changes})} 个形态）')
    for uid, field, cur, target in changes:
        shown = cur if len(cur) <= 64 else cur[:61] + '...'
        print(f'  {uid} {field}: {shown or "(空)"} → {target}')
    if args.dry_run:
        print('[DRY-RUN] 未写盘')
        return 0

    # 1. 反写 seed（保持压缩单行 + 无末尾换行，与生成器输出逐字节同构）
    by_uid = {}
    for family in seed.get('pets', []):
        for form in family.get('forms', []):
            if form.get('form_uid'):
                by_uid[form['form_uid']] = form
    for uid, field, _cur, target in changes:
        by_uid[uid][field] = target
    payload = json.dumps(seed, ensure_ascii=False, separators=(',', ':'))
    inside_root(SEED_JSON).write_text(payload, encoding='utf-8')
    print(f'[OK] 已回写 seed: {SEED_JSON}')

    # 2. 权威库（导出真相源）
    with sqlite3.connect(str(inside_root(DEV_DB))) as conn:
        for uid, field, _cur, target in changes:
            conn.execute(f'UPDATE pet_forms SET {field}=? WHERE form_uid=?', (target, uid))
        conn.commit()
    print(f'[OK] 已更新权威库: {DEV_DB}')

    # 3. Android 侧库副本（仅有 sprite_url 列）
    rust_db = inside_root(SEED_RUST)
    if rust_db.is_file():
        with sqlite3.connect(str(rust_db)) as conn:
            for uid, field, _cur, target in changes:
                if field == 'sprite_url':
                    conn.execute('UPDATE pet_forms SET sprite_url=? WHERE form_uid=?', (target, uid))
            conn.commit()
        print(f'[OK] 已更新 Android 侧库副本: {SEED_RUST}')

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
