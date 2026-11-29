"""验证 v49 修订后的匹配效果。

重点验证：
1. 契约的形状（陨星虫）会出现在哪些术语的关联里
2. 稀兽花宝（兽花蕾）会出现在哪些术语的关联里
3. 折射技能会出现在哪些术语的关联里
4. 攻击印记描述更新后的效果
5. buff_attack（物攻增加）能匹配到哪些精灵（验证最高阶过滤 + 核心关键词提取）

v49 修订（2026-07-26 完整版）：
- 轨道 1：标记匹配（<desc_id=xxx> / <term_uid=xxx>）
- 轨道 2：术语名词匹配（仅 term.term，不用 alias）
- 轨道 3：buff/debuff 类术语的核心关键词匹配（剥离后缀提取核心属性名）
"""
import sqlite3
import json
from pathlib import Path

RUNTIME_DB = Path.home() / 'AppData' / 'Roaming' / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'

conn = sqlite3.connect(RUNTIME_DB)
cur = conn.cursor()


def contains_chinese(text: str) -> bool:
    for ch in text:
        if '\u4e00' <= ch <= '\u9fa5':
            return True
    return False


# v49 轨道 3：核心关键词提取（与 lib/utils/term_keyword_utils.dart 的 extractCoreKeyword 同构）
# 后缀列表（从长到短，顺序敏感）：
# - "百分比增加" 必须在 "增加" 之前，避免 "技能威力百分比增加" 残留 "百分比"
# - "次数增加" 必须在 "增加" 之前，避免 "连击次数增加" 残留 "次数"
# - "次数减少" 必须在 "减少" 之前，避免 "连击次数减少" 残留 "次数"
SUFFIXES = [
    '百分比增加',
    '次数增加',
    '次数减少',
    '增加',
    '降低',
    '减少',
    '翻倍',
]


def extract_core_keyword(term: str):
    """剥离 buff/debuff 术语后缀，提取核心属性名。"""
    for suffix in SUFFIXES:
        if term.endswith(suffix) and len(term) > len(suffix):
            return term[:-len(suffix)]
    return None


def build_keywords(term_term: str, term_alias: list, official_desc_id, display_group=None, term_uid=None):
    """v49：仅用 term.term，不用 alias；buff/debuff 类追加核心关键词。"""
    markers = []
    if official_desc_id:
        markers.append(f"<desc_id={official_desc_id}>")
    # v49: <term_uid=xxx> 标记匹配仍保留（v49 仅移除 alias 文本匹配，标记匹配不变）
    if term_uid:
        markers.append(f"<term_uid={term_uid}>")
    text_keywords = set()
    if len(term_term) >= 2 and contains_chinese(term_term):
        text_keywords.add(term_term)

    # v49 轨道 3：buff/debuff 类术语的核心关键词
    if display_group in ('buff', 'debuff'):
        core = extract_core_keyword(term_term)
        if core and len(core) >= 2 and contains_chinese(core):
            text_keywords.add(core)

    return markers, text_keywords


def match(text, markers, text_keywords):
    for m in markers:
        if m in text:
            return True
    for kw in text_keywords:
        if kw in text:
            return True
    return False


def get_term(uid):
    cur.execute(
        "SELECT uid, term, alias, official_desc_id, description, display_group "
        "FROM term_glossaries WHERE uid = ?",
        (uid,)
    )
    row = cur.fetchone()
    if not row:
        return None
    return {
        'uid': row[0],
        'term': row[1],
        'alias': json.loads(row[2]) if row[2] else [],
        'official_desc_id': row[3],
        'description': row[4],
        'display_group': row[5],
    }


def find_related(uid, label=None):
    term = get_term(uid)
    if not term:
        print(f'  术语 {uid} 不存在')
        return

    markers, text_keywords = build_keywords(
        term['term'], term['alias'], term['official_desc_id'],
        term['display_group'], term['uid']
    )
    print(f'\n  术语: {term["term"]} (uid={uid})' + (f' - {label}' if label else ''))
    print(f'  描述: {term["description"][:100]}...')
    print(f'  分组: {term["display_group"]}')
    print(f'  匹配关键词: {markers + list(text_keywords)}')

    # 查找精灵特性（只看最高阶精灵 + 主默认形态，模拟 v49 过滤）
    cur.execute(
        "SELECT t.trait_uid, t.trait_name, t.description, "
        "pf.pet_name, pf.form_name, pf.evolution_stage, pf.family_id, "
        "pf.form_type, pf.is_primary_form "
        "FROM traits t "
        "JOIN pet_forms pf ON pf.trait_uid = t.trait_uid "
        "WHERE pf.obtainable = 1 "
        "GROUP BY t.trait_uid "
        "ORDER BY pf.family_id, pf.evolution_stage DESC"
    )
    matched_traits = []
    seen_families = set()
    for row in cur.fetchall():
        if match(row[2], markers, text_keywords):
            # v49 过滤规则：
            # - 普通形态（form_type 不以 leader 结尾）：仅 is_primary_form=1
            # - 首领形态（form_type 以 leader 结尾）：全部展示（is_primary_form 恒为 0）
            form_type = row[7] or ''
            is_primary = row[8]
            is_leader = form_type.endswith('leader')
            if not is_leader and not is_primary:
                continue  # 跳过变种形态
            # 只取每个家族的最高阶（按 evolution_stage DESC 排序后第一个）
            fam = row[6]
            if fam not in seen_families:
                seen_families.add(fam)
                matched_traits.append(row)

    print(f'  命中特性（最高阶 + 主默认形态）: {len(matched_traits)}')
    for t in matched_traits[:10]:
        # v49：首领形态展示完整名字（petName + formName）
        pet_name = t[3]
        form_name = t[4] or ''
        form_type = t[7] or ''
        is_leader = form_type.endswith('leader')
        if is_leader and form_name:
            display = f'{pet_name} {form_name}'
        else:
            display = pet_name
        tag = '[首领]' if is_leader else '[默认]'
        print(f'    {display} {tag} (stage={t[5]}, type={form_type}) → {t[1]}')

    # 查找技能
    cur.execute("SELECT skill_uid, name, description FROM skills")
    matched_skills = []
    for row in cur.fetchall():
        if match(row[2], markers, text_keywords):
            matched_skills.append(row)
    print(f'  命中技能: {len(matched_skills)}')
    for s in matched_skills[:5]:
        print(f'    {s[1]}')


print('=' * 70)
print('v49 修订匹配效果验证')
print('=' * 70)

# 验证攻击印记描述
print('\n--- 1. 攻击印记（desc_1018）描述更新验证 ---')
term = get_term('desc_1018')
print(f'  新描述: {term["description"]}')

# 验证契约的形状/稀兽花宝/折射会出现在哪些术语里
print('\n--- 2. 契约的形状会出现在哪些术语关联里 ---')
cur.execute(
    "SELECT uid, term FROM term_glossaries "
    "WHERE term LIKE '%灼烧%' OR term LIKE '%冻结%' OR term LIKE '%中毒%' "
    "OR term LIKE '%星陨%' OR term LIKE '%吸血%' OR term LIKE '%物攻%' "
    "OR term LIKE '%魔攻%' OR term LIKE '%物防%' OR term LIKE '%魔防%' "
    "OR term LIKE '%速度%' OR term LIKE '%连击%' OR term LIKE '%能耗%' "
    "OR term LIKE '%能量%'"
)
contract_keywords = ['灼烧', '冻结', '中毒', '星陨', '吸血', '物攻', '魔攻',
                     '物防', '魔防', '速度', '连击', '能耗', '能量']
print('  契约的形状描述含关键词:', contract_keywords)
print('  可能匹配的术语:')
for row in cur.fetchall():
    term = get_term(row[0])
    if term:
        # 检查术语名词是否在契约的形状描述中
        cur.execute(
            "SELECT description FROM traits WHERE trait_uid = 'c463526ce7bac5ac'"
        )
        desc = cur.fetchone()[0]
        if term['term'] in desc:
            print(f'    ✓ {row[0]} ({row[1]}) - 术语名词在描述中')

# 直接验证几个关键术语能否匹配到契约的形状
print('\n--- 3. 关键术语能否匹配到契约的形状/稀兽花宝/折射 ---')
test_terms = [
    'desc_1001',  # 中毒
    'desc_1002',  # 灼烧
    'desc_1004',  # 冻结
    'desc_1035',  # 星陨印记
    'buff_vampirism',  # 吸血
    'buff_attack',  # 物攻增加
    'buff_magic_attack',  # 魔攻增加
    'buff_speed',  # 速度增加
]

for uid in test_terms:
    find_related(uid)

# 验证最高阶过滤
print('\n--- 4. buff_attack（物攻增加）匹配精灵（验证最高阶过滤）---')
find_related('buff_attack', '验证最高阶过滤')

# 验证 desc_1002（灼烧）匹配精灵
print('\n--- 5. desc_1002（灼烧）匹配精灵（应包含陨星虫/兽花蕾）---')
find_related('desc_1002', '应包含陨星虫/兽花蕾')

conn.close()
