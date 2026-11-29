"""验证 A 类拼音差异精灵的 pak 源是否存在，并生成 PINYIN_OVERRIDES 字典。

背景
----
项目使用 pypinyin 将中文精灵名转拼音，用于在 assets 目录中查找头像/立绘文件。
但部分精灵的 pak 源命名与 pypinyin 输出存在差异（多音字、误拼、 leader 形态
带 `_shouling` 后缀等），导致 generate_asset_map_dart.py 无法匹配到文件。

本脚本对 A 类差异精灵逐项验证：
1. pak 源数据 (Pets.json) 中是否存在该精灵，以及对应的 head icon 资源是否就绪；
2. 项目 assets 目录下是否存在以 pak_pinyin 命名的资源文件；
3. 数据库 pet_forms 表中该精灵的 form_type，用于判断 `_shouling` 后缀是否合理。

最终输出可安全 override 的 PINYIN_OVERRIDES 字典内容，供 generate_asset_map_dart.py
在调用 to_pinyin 前做名称修正。

用法
----
    python tools/verify_pinyin_overrides.py

输出：控制台报告 + 末尾打印建议的 PINYIN_OVERRIDES 字典。
"""
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict

# ── 路径常量 ──
PROJ_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAK_PETS_JSON = os.path.join(
    PROJ_ROOT, 'temp_references', 'github_references',
    'pak-public-kit', 'output', 'data', 'Pets.json',
)
PAK_ASSETS_ROOT = os.path.join(
    PROJ_ROOT, 'temp_references', 'github_references',
    'pak-public-kit', 'output', 'assets', 'webp',
    'Game', 'NewRoco', 'Modules', 'System', 'Common', 'Icon',
)
ASSETS_HEAD_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'images', 'icons', 'pets', 'head',
)
ASSETS_HEAD_BIG_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'images', 'icons', 'pets', 'head_big',
)
DB_FILE = os.path.join(PROJ_ROOT, '.dev_data', 'loy_showdown.sqlite')

# ── A 类拼音差异精灵：中文名 → pak 源 pinyin（与 pypinyin 输出不同）──
# 说明：
# - 无后缀的（如 '魔力猫': 'molimiao'）= default/variant 形态的 pak 资源名；
# - 带 `_shouling` 后缀的（如 '圣剑骑士': 'shengjianX_shouling'）= leader 形态专用资源名，
#   此类需确认 DB form_type 为 leader 才可安全 override；
# - 带 `_boss` 后缀的（如 '奇丽果': 'qilihua_boss'）= leader 形态另一种命名，同理需 leader。
A_CLASS_DIFFERENCES = {
    '魔力猫': 'molimiao',
    '海豹船长': 'haibaochuangzhang',
    '爆焰喷喷': 'baoyanpengpeng',
    '学院呱呱': 'xueyuanguagua',
    '帕尔萨斯': 'paersasi2',
    '徘徊爪爪': 'paihuaizhuazhua',
    '小鼠獭': 'xiaoshulan',
    '幽冥眼': 'youmingzhiyan',
    '瑰眼仔': 'guiyankungchong',
    '秩序鱿墨': 'zhixumoyu',
    '蓝珠天鹅': 'lanzhutianer',
    '雷鸣小子': 'leimingwang',
    '春兔': 'chuntuxiaozi',
    '治愈兔': 'zhiyuhuowa',
    '奇丽果': 'qilihua_boss',
    '圣剑骑士': 'shengjianX_shouling',
    '伊兰龙': 'yilanyalong_shouling',
    '千棘海针': 'qianjikui_shouling',
    '恶魔狼王': 'emolang_shouling',
    '鸭吉吉国王': 'yajiji_shouling',
}

# 形态后缀（用于判断 pak_pinyin 是否为 leader 专用命名）
LEADER_SUFFIXES = ('_shouling', '_boss')


def load_pak_pets() -> dict:
    """加载 Pets.json，按中文名分组返回。

    返回：{中文名: [pet_entry, ...]}
    每个 entry 至少保留 id / name(pak_pinyin) / form / is_leader_form /
    head_normal_id（从 assets.head.normal 路径解析出的图标 id）/
    head_big_id（从 assets.head.big 解析，可能为 None）。
    """
    with open(PAK_PETS_JSON, encoding='utf-8') as f:
        pets = json.load(f)

    by_name: dict[str, list[dict]] = defaultdict(list)
    for p in pets:
        zh = p.get('localized', {}).get('zh', {}).get('name', '')
        if not zh:
            continue
        head = p.get('assets', {}).get('head', {}) or {}
        normal_path = head.get('normal') or ''
        big_path = head.get('big') or ''
        entry = {
            'id': p.get('id'),
            'pak_pinyin': p.get('name', ''),
            'form': p.get('form', ''),
            'is_leader_form': p.get('is_leader_form', False),
            'head_normal_id': _extract_icon_id(normal_path),
            'head_big_id': _extract_icon_id(big_path),
            'head_normal_path': normal_path,
            'head_big_path': big_path,
        }
        by_name[zh].append(entry)
    return dict(by_name)


def _extract_icon_id(path: str) -> int | None:
    """从 pak 资源路径中解析图标 id。

    例：'assets/webp/.../Icon/HeadIcon/3007.webp' → 3007
    """
    if not path:
        return None
    m = re.search(r'/(\d+)\.webp$', path)
    return int(m.group(1)) if m else None


def query_db_form_types() -> dict:
    """查询 DB pet_forms 表，返回 {pet_name: [form_row, ...]}。

    form_row = {form_name, form_type, pokedex_no, game_pet_id}
    一个 pet_name 可能有多行（多形态）。
    """
    if not os.path.exists(DB_FILE):
        return {}
    conn = sqlite3.connect(DB_FILE)
    try:
        cur = conn.execute(
            "SELECT pet_name, form_name, form_type, pokedex_no, game_pet_id "
            "FROM pet_forms"
        )
        by_name: dict[str, list[dict]] = defaultdict(list)
        for row in cur.fetchall():
            pet_name, form_name, form_type, pokedex_no, game_pet_id = row
            by_name[pet_name].append({
                'form_name': form_name or '',
                'form_type': form_type,
                'pokedex_no': pokedex_no,
                'game_pet_id': game_pet_id,
            })
        return dict(by_name)
    finally:
        conn.close()


def check_file(path: str) -> bool:
    """检查文件是否存在且大小 > 0。"""
    return os.path.isfile(path) and os.path.getsize(path) > 0


def pak_head_icon_path(icon_id: int) -> str:
    return os.path.join(PAK_ASSETS_ROOT, 'HeadIcon', f'{icon_id}.webp')


def pak_big_head_icon_path(icon_id: int) -> str:
    return os.path.join(PAK_ASSETS_ROOT, 'BigHeadIcon256', f'{icon_id}.webp')


def project_head_path(pak_pinyin: str) -> str:
    return os.path.join(ASSETS_HEAD_DIR, f'headicon_{pak_pinyin}.webp')


def project_head_big_path(pak_pinyin: str) -> str:
    return os.path.join(ASSETS_HEAD_BIG_DIR, f'headicon_256_{pak_pinyin}.webp')


def has_leader_suffix(pak_pinyin: str) -> bool:
    """判断 pak_pinyin 是否带 leader 形态后缀（_shouling / _boss）。"""
    return any(pak_pinyin.endswith(suf) for suf in LEADER_SUFFIXES)


def main() -> int:
    # ── 前置检查 ──
    if not os.path.exists(PAK_PETS_JSON):
        print(f'[ERROR] Pets.json 不存在: {PAK_PETS_JSON}')
        return 1
    if not os.path.exists(DB_FILE):
        print(f'[ERROR] 数据库不存在: {DB_FILE}')
        return 1

    print('=' * 78)
    print('Loy Showdown — A 类拼音差异精灵验证报告')
    print('=' * 78)
    print(f'Pets.json    : {PAK_PETS_JSON}')
    print(f'DB           : {DB_FILE}')
    print(f'pak assets   : {PAK_ASSETS_ROOT}')
    print(f'project head : {ASSETS_HEAD_DIR}')
    print(f'project head_big : {ASSETS_HEAD_BIG_DIR}')
    print()

    pak_pets = load_pak_pets()
    db_forms = query_db_form_types()

    # ── 逐精灵验证 ──
    # 每条记录：pet_name, pak_pinyin, db_form_types, pak_ids, file checks, safe
    records: list[dict] = []

    for pet_name, pak_pinyin in A_CLASS_DIFFERENCES.items():
        pak_entries = pak_pets.get(pet_name, [])
        db_rows = db_forms.get(pet_name, [])

        # 收集 pak 中所有相关 id（entry 自身 id + head.normal 引用的 icon id）
        # icon_id_set：实际需要检查的 pak 图标文件 id 集合
        icon_id_set: set[int] = set()
        pak_pinyins_seen: set[str] = set()
        for e in pak_entries:
            if e['head_normal_id'] is not None:
                icon_id_set.add(e['head_normal_id'])
            if e['head_big_id'] is not None:
                icon_id_set.add(e['head_big_id'])
            if e['id'] is not None:
                icon_id_set.add(e['id'])
            if e['pak_pinyin']:
                pak_pinyins_seen.add(e['pak_pinyin'])

        # 检查 pak 源文件（对每个 id 检查 HeadIcon 与 BigHeadIcon256）
        pak_id_details: list[dict] = []
        pak_has_head = False       # 任一 id 存在 HeadIcon
        pak_has_big = False        # 任一 id 存在 BigHeadIcon256
        for icon_id in sorted(icon_id_set):
            head_ok = check_file(pak_head_icon_path(icon_id))
            big_ok = check_file(pak_big_head_icon_path(icon_id))
            pak_id_details.append({
                'id': icon_id,
                'head': head_ok,
                'big': big_ok,
            })
            if head_ok:
                pak_has_head = True
            if big_ok:
                pak_has_big = True

        # 检查项目资源（以 pak_pinyin 命名）
        proj_head_ok = check_file(project_head_path(pak_pinyin))
        proj_big_ok = check_file(project_head_big_path(pak_pinyin))

        # DB form_type 汇总
        db_form_types = sorted({r['form_type'] for r in db_rows})
        db_form_names = sorted({r['form_name'] for r in db_rows}) if db_rows else []

        # 判断是否可安全 override
        # 不安全条件 1：pak 源缺失（连标准头像都没有）
        # 不安全条件 2：pak_pinyin 带 leader 后缀，但 DB form_type 含 default
        #              （即该精灵存在 default 形态，不应该用 leader 专用文件名）
        unsafe_reasons: list[str] = []
        if not pak_has_head:
            unsafe_reasons.append('pak 标准头像源缺失')
        if has_leader_suffix(pak_pinyin) and 'default' in db_form_types:
            unsafe_reasons.append(
                f"pak_pinyin 带 leader 后缀但 DB 含 default 形态 "
                f"(form_types={db_form_types})"
            )
        # 额外提示：项目资源缺失（不直接判 unsafe，但影响可用性）
        proj_missing: list[str] = []
        if not proj_head_ok:
            proj_missing.append('项目标准头像缺失')
        if not proj_big_ok:
            proj_missing.append('项目高清头像缺失')

        # 安全 override 判定：
        # pak 源存在（标准头像）+ 项目至少有一个 pak 命名资源 + 无 unsafe 理由
        safe = (
            pak_has_head
            and (proj_head_ok or proj_big_ok)
            and not unsafe_reasons
        )

        records.append({
            'pet_name': pet_name,
            'pak_pinyin': pak_pinyin,
            'pak_entries': pak_entries,
            'pak_pinyins_seen': pak_pinyins_seen,
            'pak_id_details': pak_id_details,
            'pak_has_head': pak_has_head,
            'pak_has_big': pak_has_big,
            'proj_head_ok': proj_head_ok,
            'proj_big_ok': proj_big_ok,
            'db_rows': db_rows,
            'db_form_types': db_form_types,
            'db_form_names': db_form_names,
            'unsafe_reasons': unsafe_reasons,
            'proj_missing': proj_missing,
            'safe': safe,
        })

    # ── 打印逐精灵报告 ──
    print('-' * 78)
    print('逐精灵验证明细')
    print('-' * 78)
    for r in records:
        print(f"\n【{r['pet_name']}】  pak_pinyin = {r['pak_pinyin']!r}")
        # pak 源
        if r['pak_entries']:
            print(f"  pak 源（Pets.json）: 找到 {len(r['pak_entries'])} 条记录")
            for e in r['pak_entries'][:4]:  # 最多打印 4 条避免过长
                print(f"    - id={e['id']} name={e['pak_pinyin']!r} "
                      f"form={e['form']!r} is_leader={e['is_leader_form']}")
            if len(r['pak_entries']) > 4:
                print(f"    ... 还有 {len(r['pak_entries']) - 4} 条")
            # pak_pinyin 一致性
            if r['pak_pinyins_seen']:
                consistent = r['pak_pinyins_seen'] == {r['pak_pinyin']}
                tag = '一致' if consistent else '不一致'
                print(f"  pak name 一致性: {tag}  (Pets.json 中 name 集合 = "
                      f"{sorted(r['pak_pinyins_seen'])})")
        else:
            print('  pak 源（Pets.json）: 未找到')
        # pak 源文件
        print(f"  pak 源文件检查:")
        for d in r['pak_id_details']:
            head_tag = 'OK' if d['head'] else 'MISSING'
            big_tag = 'OK' if d['big'] else 'MISSING'
            print(f"    - id={d['id']}: HeadIcon={head_tag}, BigHeadIcon256={big_tag}")
        # 项目资源
        head_tag = 'OK' if r['proj_head_ok'] else 'MISSING'
        big_tag = 'OK' if r['proj_big_ok'] else 'MISSING'
        print(f"  项目资源检查:")
        print(f"    - headicon_{r['pak_pinyin']}.webp          = {head_tag}")
        print(f"    - headicon_256_{r['pak_pinyin']}.webp      = {big_tag}")
        # DB
        if r['db_rows']:
            print(f"  DB pet_forms: {len(r['db_rows'])} 行  "
                  f"form_types={r['db_form_types']}  "
                  f"form_names={r['db_form_names']}")
        else:
            print('  DB pet_forms: 未找到（该精灵不在数据库中）')
        # 结论
        if r['safe']:
            print(f"  结论: ✓ 可安全 override")
        else:
            reasons = '；'.join(r['unsafe_reasons']) if r['unsafe_reasons'] else '项目无 pak 命名资源'
            print(f"  结论: ✗ 不可 override — {reasons}")
        if r['proj_missing']:
            print(f"  注意: {'；'.join(r['proj_missing'])}")

    # ── 汇总 ──
    safe_records = [r for r in records if r['safe']]
    unsafe_records = [r for r in records if not r['safe']]

    print()
    print('=' * 78)
    print('汇总')
    print('=' * 78)
    print(f'A 类差异精灵总数: {len(records)}')
    print(f'可安全 override : {len(safe_records)}')
    print(f'不可 override   : {len(unsafe_records)}')
    print()

    print('-' * 78)
    print('可安全 override 的精灵')
    print('-' * 78)
    if safe_records:
        for r in safe_records:
            proj_status = []
            if r['proj_head_ok']:
                proj_status.append('标准头像OK')
            if r['proj_big_ok']:
                proj_status.append('高清头像OK')
            if not r['proj_head_ok']:
                proj_status.append('标准头像缺失')
            if not r['proj_big_ok']:
                proj_status.append('高清头像缺失')
            print(f"  {r['pet_name']:<8} → {r['pak_pinyin']:<28} "
                  f"[{', '.join(proj_status)}]  form_types={r['db_form_types']}")
    else:
        print('  （无）')

    print()
    print('-' * 78)
    print('不可 override 的精灵及原因')
    print('-' * 78)
    if unsafe_records:
        for r in unsafe_records:
            reasons = '；'.join(r['unsafe_reasons']) if r['unsafe_reasons'] else '项目无 pak 命名资源文件'
            extra = ''
            if r['proj_missing']:
                extra = f"（额外: {'；'.join(r['proj_missing'])}）"
            print(f"  {r['pet_name']:<8} → {r['pak_pinyin']:<28} 原因: {reasons} {extra}")
    else:
        print('  （无）')

    # ── 输出建议的 PINYIN_OVERRIDES 字典 ──
    print()
    print('=' * 78)
    print('建议的 PINYIN_OVERRIDES 字典（仅含可安全 override 的精灵）')
    print('=' * 78)
    print()
    print('# 在 generate_asset_map_dart.py 的 to_pinyin() 调用前应用此覆盖表，')
    print('# 将 pypinyin 输出修正为 pak 源实际命名，使 generate_asset_map_dart.py ')
    print('# 能匹配到 assets 目录下以 pak_pinyin 命名的资源文件。')
    print('#')
    print('# 规则：to_pinyin(name) 命中此表时，直接返回表中的 pak_pinyin，')
    print('# 否则回退到 pypinyin.lazy_pinyin(name) 输出。')
    print('#')
    print('# 注意：带 _shouling / _boss 后缀的条目仅适用于 leader 形态精灵，')
    print('# 调用方需确保仅在 leader 形态上下文中使用，default 形态不可使用。')
    print()
    print('PINYIN_OVERRIDES = {')
    for r in safe_records:
        # 注释：标注 form_type 与项目资源完整度，便于后续维护
        form_types_str = ','.join(r['db_form_types']) if r['db_form_types'] else 'N/A'
        proj_full = r['proj_head_ok'] and r['proj_big_ok']
        completeness = '完整' if proj_full else (
            '仅标准头像' if r['proj_head_ok'] else '仅高清头像')
        comment = f'# form_type={form_types_str}; 项目资源{completeness}'
        print(f"    {r['pet_name']!r:<12}: {r['pak_pinyin']!r:<28}, {comment}")
    print('}')

    # ── leader 后缀专项核查 ──
    print()
    print('=' * 78)
    print('Leader 后缀专项核查（pak_pinyin 带 _shouling / _boss）')
    print('=' * 78)
    leader_records = [r for r in records if has_leader_suffix(r['pak_pinyin'])]
    for r in leader_records:
        is_leader_in_db = all(
            row['form_type'] == 'leader' for row in r['db_rows']
        ) if r['db_rows'] else False
        consistent = is_leader_in_db and r['safe']
        tag = '✓ 一致（DB 全为 leader）' if is_leader_in_db else '✗ 不一致（DB 含非 leader 形态）'
        print(f"  {r['pet_name']:<8} → {r['pak_pinyin']:<28} {tag}")
        print(f"    DB form_types = {r['db_form_types']}")
        print(f"    结论: {'可安全 override' if consistent else '不可 override'}")

    print()
    print('=' * 78)
    print('验证完成。')
    print('=' * 78)
    return 0


if __name__ == '__main__':
    sys.exit(main())
