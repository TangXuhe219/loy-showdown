"""构建 game_pet_id_maps 映射表。

从 pak-public-kit 的 Pets.json 提取游戏 baseConfId，
通过多种策略匹配本地 pet_forms 表，将映射关系写入 game_pet_id_maps 表。

匹配策略（按优先级）：
  0. pokedex_no 精确匹配：游戏 id 直接对应本地 pokedex_no（最可靠）
  1. (pet_name, form_name) 精确匹配
  2. 形态别名回退（如 '平常的样子' → 'default'、'月光能量的样子' → '月光能量形态'）
  3. 仅精灵名回退（忽略形态，按 pokedex_no 优先取 default 形态）

用法：
    python tools/build_game_pet_id_map.py

依赖：
    - temp_references/github_references/pak-public-kit/output/data/Pets.json
    - 本地 SQLite 数据库（权威开发库 .dev_data/loy_showdown.sqlite）
"""

import json
import os
import sqlite3
import sys
import unicodedata

# 确保输出使用 UTF-8
sys.stdout.reconfigure(encoding='utf-8')

# ── 路径配置 ──────────────────────────────────────────

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)

PETS_JSON = os.path.join(
    PROJECT_ROOT, 'temp_references', 'github_references',
    'pak-public-kit', 'output', 'data', 'Pets.json',
)

DEFAULT_DB_PROJECT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 统一使用种子数据库（项目根目录）作为数据源。
# 与 update_and_download.py / export_db_to_packet.py 等所有 Python 脚本保持一致，
# 遵循"单一数据源"原则：所有脚本操作同一份种子库，避免种子库与运行时库不同步。
# App 运行时数据库（AppData）通过 _copySeedDatabase() 首次启动时从种子库复制，
# 或通过导入数据包更新。
DB_PATH = DEFAULT_DB_PROJECT


# ── 形态别名映射 ──────────────────────────────────────
#
# 游戏 Pets.json 中的 form 名称 → 本地 pet_forms.form_name 的对应值。
# 用于处理游戏与本地对形态命名不一致的情况。
#
# 两类映射：
# 1. 游戏用"X的样子"表示默认形态 → 本地用 NULL（映射为 'default'）
# 2. 游戏用"X的样子"表示变体形态 → 本地用"X形态"（后缀替换）

FORM_ALIASES: dict[str, str] = {
    '平常的样子': 'default',
}

# ── 形态名后缀替换规则 ──────────────────────────────────
#
# 游戏中大量形态名使用"X的样子"格式，而本地数据库使用"X形态"格式。
# 此规则在 FORM_ALIASES 精确匹配失败后，按后缀模式尝试转换。
# 例如："月光能量的样子" → "月光能量形态"

FORM_SUFFIX_RULES: list[tuple[str, str]] = [
    ('的样子', '形态'),
    ('的样子', 'default'),  # 部分精灵"X的样子"实际是默认形态
]


# ── 辅助函数 ──────────────────────────────────────────

def strip_zero_width(text: str) -> str:
    """移除零宽字符（如 U+200B ZERO WIDTH SPACE）。"""
    return ''.join(ch for ch in text if unicodedata.category(ch) != 'Cf')


def normalize_name(text: str) -> str:
    """规范化名称：统一全半角、去零宽字符、去首尾空白。"""
    return strip_zero_width(unicodedata.normalize('NFKC', text)).strip()


# ── 主逻辑 ──────────────────────────────────────────

def main():
    print(f'[INFO] 使用数据库: {DB_PATH}')

    # 1. 加载 Pets.json
    if not os.path.exists(PETS_JSON):
        print(f'[ERROR] Pets.json 不存在: {PETS_JSON}')
        sys.exit(1)

    with open(PETS_JSON, 'r', encoding='utf-8') as f:
        game_pets = json.load(f)
    print(f'[INFO] 加载 Pets.json: {len(game_pets)} 条记录')

    # 2. 连接本地数据库
    if not os.path.exists(DB_PATH):
        print(f'[ERROR] 数据库不存在: {DB_PATH}')
        sys.exit(1)

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 3. 确保 game_pet_id_maps 表存在
    cur.execute('''
        CREATE TABLE IF NOT EXISTS "game_pet_id_maps" (
            "game_base_conf_id" INTEGER NOT NULL,
            "local_pet_form_id" INTEGER NOT NULL,
            PRIMARY KEY ("game_base_conf_id")
        )
    ''')

    # 4. 加载本地 pet_forms
    cur.execute(
        'SELECT id, pokedex_no, pet_name, form_name, form_type FROM pet_forms'
    )
    local_forms = cur.fetchall()
    print(f'[INFO] 加载 pet_forms: {len(local_forms)} 条记录')

    # 5. 构建查找表
    # 5a. pokedex_no 查找：pokedex_no -> [(fid, ftype, fname), ...]
    #     游戏的 id 就是本地 pokedex_no，这是最可靠的匹配方式
    pokedex_lookup: dict[int, list[tuple[int, str, str]]] = {}
    # 5b. 精确查找：(pet_name, form_name) -> local pet_form id
    # form_name 在本地 DB 中 None 表示默认形态，Pets.json 中 form 为 "default"
    local_lookup: dict[tuple[str, str], tuple[int, int, str]] = {}
    # 5c. 仅精灵名查找（回退用）：pet_name -> [(fid, pno, ftype, fname), ...]
    pet_name_lookup: dict[str, list[tuple[int, int, str, str]]] = {}
    for fid, pno, pname, fname, ftype in local_forms:
        npname = normalize_name(pname)
        nfname = normalize_name(fname) if fname else 'default'
        pokedex_lookup.setdefault(pno, []).append((fid, ftype, nfname))
        local_lookup[(npname, nfname)] = (fid, pno, ftype)
        pet_name_lookup.setdefault(npname, []).append((fid, pno, ftype, nfname))

    # 6. 匹配并写入映射表
    matched = 0
    matched_by_pokedex = 0    # 通过 pokedex_no 精确匹配
    matched_by_alias = 0      # 通过形态别名匹配
    matched_by_suffix = 0     # 通过后缀替换匹配
    matched_by_name_only = 0  # 通过仅精灵名回退匹配
    missing_species_name = 0  # 本地 pet_forms 中连同名物种都不存在
    form_name_mismatch = 0    # 本地存在同名物种，但形态名未对齐
    unmatched = []
    skipped_duplicate = 0

    # 先清空旧数据
    cur.execute('DELETE FROM game_pet_id_maps')

    for gp in game_pets:
        gid = gp['id']
        zh = normalize_name(gp.get('localized', {}).get('zh', {}).get('name', ''))
        form = normalize_name(gp.get('form', 'default'))

        if not zh:
            unmatched.append((gid, gp.get('name', '?'), '(empty name)', form))
            continue

        fid = None
        match_type = 'exact'

        # 策略 0：pokedex_no 精确匹配（最可靠）
        # 游戏的 id 就是本地 pokedex_no，直接按编号查找
        if gid in pokedex_lookup:
            candidates = pokedex_lookup[gid]
            if form == 'default':
                # 优先取 default 形态
                default_cands = [c for c in candidates if c[1] == 'default']
                if default_cands:
                    fid = default_cands[0][0]
                    match_type = 'pokedex'
                else:
                    fid = candidates[0][0]
                    match_type = 'pokedex'
            else:
                # 非 default 形态，尝试按 form_name 匹配
                form_cands = [c for c in candidates if c[2] == form]
                if form_cands:
                    fid = form_cands[0][0]
                    match_type = 'pokedex'
                else:
                    # pokedex_no 匹配但 form_name 不匹配，取该 pokedex 下的第一个
                    fid = candidates[0][0]
                    match_type = 'pokedex'

        # 策略 1：精确匹配 (pet_name, form_name)
        if fid is None:
            key = (zh, form)
            if key in local_lookup:
                fid = local_lookup[key][0]

        # 策略 2a：形态别名精确回退（如 '平常的样子' → 'default'）
        if fid is None and form in FORM_ALIASES:
            alias_key = (zh, FORM_ALIASES[form])
            if alias_key in local_lookup:
                fid = local_lookup[alias_key][0]
                match_type = 'alias'

        # 策略 2b：形态名后缀替换（如 '月光能量的样子' → '月光能量形态'）
        # 在 FORM_ALIASES 精确匹配失败后，按后缀模式尝试转换
        if fid is None:
            for old_suffix, new_suffix in FORM_SUFFIX_RULES:
                if form.endswith(old_suffix):
                    converted = form[:-len(old_suffix)] + new_suffix
                    suffix_key = (zh, converted)
                    if suffix_key in local_lookup:
                        fid = local_lookup[suffix_key][0]
                        match_type = 'suffix'
                        break

        # 策略 3：仅精灵名回退（忽略形态，按 pokedex_no 优先取 default 形态）
        # 适用于本地缺默认形态、只有 variant 形态的情况（如晶石蜗）
        if fid is None and zh in pet_name_lookup:
            candidates = pet_name_lookup[zh]
            # 优先取 default 形态
            default_cands = [c for c in candidates if c[2] == 'default']
            if default_cands:
                fid = default_cands[0][0]
            else:
                fid = candidates[0][0]
            match_type = 'name_only'

        if fid is not None:
            try:
                cur.execute(
                    'INSERT INTO game_pet_id_maps (game_base_conf_id, local_pet_form_id) '
                    'VALUES (?, ?)',
                    (gid, fid),
                )
                if match_type == 'pokedex':
                    matched_by_pokedex += 1
                elif match_type == 'alias':
                    matched_by_alias += 1
                elif match_type == 'suffix':
                    matched_by_suffix += 1
                elif match_type == 'name_only':
                    matched_by_name_only += 1
                else:
                    matched += 1
            except sqlite3.IntegrityError:
                skipped_duplicate += 1
        else:
            if zh not in pet_name_lookup:
                missing_species_name += 1
            else:
                form_name_mismatch += 1
            unmatched.append((gid, gp.get('name', '?'), zh, form))

    conn.commit()

    # 7. 输出统计
    total_matched = matched + matched_by_pokedex + matched_by_alias + matched_by_suffix + matched_by_name_only
    print()
    print(f'[RESULT] pokedex匹配: {matched_by_pokedex}')
    print(f'[RESULT] 精确匹配:   {matched}')
    print(f'[RESULT] 别名回退:   {matched_by_alias}')
    print(f'[RESULT] 后缀替换:   {matched_by_suffix}')
    print(f'[RESULT] 仅名回退:   {matched_by_name_only}')
    print(f'[RESULT] 合计匹配:   {total_matched}')
    print(f'[RESULT] 跳过重复:   {skipped_duplicate}')
    print(f'[RESULT] 未匹配:     {len(unmatched)}')
    print(f'[RESULT] 缺本地物种: {missing_species_name}')
    print(f'[RESULT] 形态未对齐: {form_name_mismatch}')
    print()

    if unmatched:
        print('=== 前 30 条未匹配记录 ===')
        for gid, ename, zh, form in unmatched[:30]:
            print(f'  id={gid}, en={ename}, zh={zh}, form={form}')
        if len(unmatched) > 30:
            print(f'  ... 还有 {len(unmatched) - 30} 条')

    # 8. 验证：检查映射表行数
    cur.execute('SELECT COUNT(*) FROM game_pet_id_maps')
    count = cur.fetchone()[0]
    print()
    print(f'[INFO] game_pet_id_maps 表当前行数: {count}')

    conn.close()
    print('[DONE] 映射表构建完成')


if __name__ == '__main__':
    main()
