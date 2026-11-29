"""验证 v49 描述更新与匹配机制（一次性核查脚本）。

检查项：
1. 攻击印记 (desc_1018) 描述是否已更新为"印记效果，全技能威力+10%"
2. 契约的形状特性描述是否包含 13 种咕噜球
3. 稀兽花宝特性描述是否包含 18 种血脉
4. 折射技能描述是否包含 17 种属性
5. buff/debuff 术语是否已录入
6. alias 字段是否仍保留（虽不参与匹配）
"""

import sqlite3
import sys
from pathlib import Path


DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def main() -> int:
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    print('=== 1. 攻击印记 (desc_1018) ===')
    cur.execute("SELECT uid, term, description FROM term_glossaries WHERE uid='desc_1018'")
    row = cur.fetchone()
    if row:
        print(f'  uid: {row[0]}')
        print(f'  term: {row[1]}')
        print(f'  description: {row[2]}')
        ok = '全技能威力+10%' in (row[2] or '')
        print(f'  ✓ 含"全技能威力+10%"：{ok}')
    else:
        print('  ✗ 未找到 desc_1018')

    print()
    print('=== 2. 契约的形状特性 ===')
    cur.execute("SELECT trait_name, description FROM traits WHERE trait_name='契约的形状'")
    row = cur.fetchone()
    if row:
        desc = row[1] or ''
        print(f'  name: {row[0]}')
        print(f'  description 长度: {len(desc)} 字符')
        balls = ['普通球', '高级球', '国王球', '美妙球', '调温球', '光合球',
                 '网兜球', '绝缘球', '淘沙球', '变幻球', '暗星球', '好战球',
                 '捕光球', '织梦棱镜球', '棱镜球']
        missing = [b for b in balls if b not in desc]
        print(f'  ✓ 包含全部 13+ 种球：{not missing}')
        if missing:
            print(f'  ✗ 缺失：{missing}')
        # 打印前 200 字符预览
        print(f'  预览：{desc[:200]}...')
    else:
        print('  ✗ 未找到"契约的形状"特性')

    print()
    print('=== 3. 稀兽花宝特性 ===')
    cur.execute("SELECT trait_name, description FROM traits WHERE trait_name='稀兽花宝'")
    row = cur.fetchone()
    if row:
        desc = row[1] or ''
        print(f'  name: {row[0]}')
        print(f'  description 长度: {len(desc)} 字符')
        bloodlines = ['电', '光', '冰', '普', '虫', '翼', '幽', '草', '水',
                      '萌', '龙', '毒', '地', '幻', '恶', '机', '火', '武']
        # 检查是否包含"电："、"光："等模式
        missing = [b for b in bloodlines if f'{b}：' not in desc]
        print(f'  ✓ 包含全部 18 种血脉：{not missing}')
        if missing:
            print(f'  ✗ 缺失：{missing}')
        print(f'  预览：{desc[:200]}...')
    else:
        print('  ✗ 未找到"稀兽花宝"特性')

    print()
    print('=== 4. 折射技能 ===')
    cur.execute("SELECT name, description FROM skills WHERE name='折射'")
    row = cur.fetchone()
    if row:
        desc = row[1] or ''
        print(f'  name: {row[0]}')
        print(f'  description 长度: {len(desc)} 字符')
        elements = ['光系', '水系', '电系', '草系', '火系', '普通系', '幻系',
                    '恶系', '冰系', '翼系', '武系', '虫系', '龙系', '幽系',
                    '机械系', '萌系', '毒系', '地系']
        missing = [e for e in elements if e not in desc]
        print(f'  ✓ 包含全部 17+ 种属性：{not missing}')
        if missing:
            print(f'  ✗ 缺失：{missing}')
        print(f'  预览：{desc[:200]}...')
    else:
        print('  ✗ 未找到"折射"技能')

    print()
    print('=== 5. buff/debuff 术语清单 ===')
    cur.execute("""
        SELECT uid, term, display_group, alias
        FROM term_glossaries
        WHERE display_group IN ('buff', 'debuff')
          AND is_real_term = 1
        ORDER BY display_group, uid
    """)
    rows = cur.fetchall()
    print(f'  共 {len(rows)} 条 buff/debuff 术语')
    for r in rows[:5]:
        print(f'    {r[0]} | {r[1]} | {r[2]} | alias={r[3][:50] if r[3] else "NULL"}...')
    if len(rows) > 5:
        print(f'    ...（共 {len(rows)} 条）')

    print()
    print('=== 6. alias 字段是否保留 ===')
    cur.execute("""
        SELECT COUNT(*) FROM term_glossaries
        WHERE alias IS NOT NULL AND alias != '' AND display_group IN ('buff', 'debuff')
    """)
    cnt = cur.fetchone()[0]
    print(f'  有 alias 的 buff/debuff 术语：{cnt} 条（字段保留但不参与匹配）')

    conn.close()
    print()
    print('=== 验证完成 ===')
    return 0


if __name__ == '__main__':
    sys.exit(main())
