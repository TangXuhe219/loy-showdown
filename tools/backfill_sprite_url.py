"""从本地文件回填 sprite_url 字段。

实际实现效果：
- 扫描 assets/sprites/pets/JL_*.png 本地文件
- 通过 pypinyin 反向匹配 pet_forms 中的精灵
- 更新 sprite_url 为 Bwiki URL 格式（若已知）或本地相对路径
- 单事务执行，异常回滚

修复 2026-07-21：deep_clear_db.py 清空了 sprite_url 后未重新回填，
导致 0/630 填充率。本地有 752 个 PNG 文件可用。
"""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(r'D:\VScodeWorkspace\loy_showdown')
DB_PATH = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
SPRITES_DIR = PROJECT_ROOT / 'assets' / 'sprites' / 'pets'


def try_import_pypinyin():
    try:
        from pypinyin import lazy_pinyin, Style
        return lazy_pinyin, Style
    except ImportError:
        print('[ERROR] pypinyin 未安装，请运行: pip install pypinyin')
        sys.exit(1)


def to_pinyin(name: str, lazy_pinyin, Style) -> str:
    if not name:
        return ''
    return ''.join(lazy_pinyin(name, style=Style.NORMAL)).lower()


def main() -> None:
    lazy_pinyin, Style = try_import_pypinyin()

    print(f'[INFO] DB: {DB_PATH}')
    print(f'[INFO] Sprites: {SPRITES_DIR}')

    # ── 1. 扫描本地 JL_*.png 文件 ──
    if not SPRITES_DIR.exists():
        print(f'[ERROR] 目录不存在: {SPRITES_DIR}')
        sys.exit(1)

    local_files = {}
    for f in SPRITES_DIR.glob('JL_*.png'):
        # 文件名格式: JL_{pinyin}.png 或 JL_{pinyin}_yise.png
        name = f.stem  # JL_shengshuidimo
        pinyin = name[3:]  # 去掉 JL_ 前缀 → shengshuidimo
        if pinyin.endswith('_yise'):
            pinyin = pinyin[:-5]  # 去掉 _yise 后缀
            local_files.setdefault(pinyin, {'normal': None, 'shiny': None})
            local_files[pinyin]['shiny'] = f.name
        else:
            local_files.setdefault(pinyin, {'normal': None, 'shiny': None})
            local_files[pinyin]['normal'] = f.name

    print(f'[INFO] 本地 JL_ 文件数: {len(local_files)} 个唯一拼音')

    # ── 2. 读取 DB 所有 pet_forms ──
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    cur.execute(
        "SELECT form_uid, pokedex_no, pet_name, form_name, form_type "
        "FROM pet_forms ORDER BY pokedex_no"
    )
    all_rows = cur.fetchall()
    print(f'[INFO] DB pet_forms 总数: {len(all_rows)}')

    # 构造 pokedex_no → default pet_name 映射
    default_name_by_pno = {}
    for r in all_rows:
        if r['form_type'] == 'default' and r['pokedex_no'] not in default_name_by_pno:
            default_name_by_pno[r['pokedex_no']] = r['pet_name']

    # ── 3. 匹配并更新 ──
    matched = 0
    unmatched = 0
    updates = []

    for r in all_rows:
        pet_name = r['pet_name']
        form_name = r['form_name'] or ''
        form_type = r['form_type']
        pno = r['pokedex_no']

        # 构造候选拼音列表（与 generate_asset_map_dart.py 逻辑一致）
        pet_py = to_pinyin(pet_name, lazy_pinyin, Style)
        if not pet_py:
            continue

        candidates = []
        if form_type == 'default':
            candidates = [pet_py]
        elif form_type == 'leader':
            default_pet_name = default_name_by_pno.get(pno, pet_name)
            base_py = to_pinyin(default_pet_name, lazy_pinyin, Style)
            candidates = [
                f'{base_py}_shouling',
                base_py,
                pet_py,
                f'{pet_py}_shouling',
            ]
        elif form_type == 'variant':
            form_py = to_pinyin(form_name, lazy_pinyin, Style)
            if form_py:
                candidates = [
                    f'{pet_py}_{form_py}',
                    f'{pet_py}_{form_py}_shouling',
                ]
            candidates.append(pet_py)
        else:
            candidates = [pet_py]

        # 尝试匹配
        matched_file = None
        for c in candidates:
            if c in local_files:
                matched_file = local_files[c]
                break

        if matched_file and matched_file['normal']:
            # 构造 sprite_url（使用本地相对路径，因为 Bwiki URL 的 hash 未知）
            sprite_url = f'assets/sprites/pets/{matched_file["normal"]}'
            shiny_url = None
            if matched_file['shiny']:
                shiny_url = f'assets/sprites/pets/{matched_file["shiny"]}'

            updates.append({
                'form_uid': r['form_uid'],
                'sprite_url': sprite_url,
                'shiny_sprite_url': shiny_url,
                'pet_name': pet_name,
                'form_name': form_name,
            })
            matched += 1
        else:
            unmatched += 1

    print(f'\n[STAT] 匹配成功: {matched}')
    print(f'[STAT] 未匹配: {unmatched}')

    # ── 4. 单事务更新 ──
    print(f'\n[INFO] 开始更新 DB（单事务）...')
    try:
        conn.execute('BEGIN')
        for u in updates:
            conn.execute(
                "UPDATE pet_forms SET sprite_url = ? WHERE form_uid = ?",
                (u['sprite_url'], u['form_uid']),
            )
            if u['shiny_sprite_url']:
                conn.execute(
                    "UPDATE pet_forms SET shiny_sprite_url = ? "
                    "WHERE form_uid = ? AND has_shiny = 1",
                    (u['shiny_sprite_url'], u['form_uid']),
                )
        conn.commit()
        print(f'[OK] 已更新 {len(updates)} 条 sprite_url')
    except Exception as e:
        conn.rollback()
        print(f'[ERROR] 更新失败，已回滚: {e}')
        sys.exit(1)

    # ── 5. 验证 ──
    cur.execute(
        "SELECT COUNT(*) AS c FROM pet_forms "
        "WHERE sprite_url IS NOT NULL AND sprite_url != ''"
    )
    filled = cur.fetchone()['c']
    cur.execute('SELECT COUNT(*) AS c FROM pet_forms')
    total = cur.fetchone()['c']
    pct = filled / total * 100 if total else 0
    print(f'\n[VERIFY] sprite_url 填充率: {filled}/{total} ({pct:.1f}%)')

    # 输出未匹配的样本
    if unmatched > 0:
        print(f'\n[WARN] {unmatched} 条未匹配的精灵（前 20 条）:')
        cur.execute(
            "SELECT pokedex_no, pet_name, form_name, form_type "
            "FROM pet_forms "
            "WHERE sprite_url IS NULL OR sprite_url = '' "
            "ORDER BY pokedex_no LIMIT 20"
        )
        for r in cur.fetchall():
            print(f'  #{r["pokedex_no"]} {r["pet_name"]} / {r["form_name"]} ({r["form_type"]})')

    conn.close()


if __name__ == '__main__':
    main()
