"""阶段2调研：统计攻击技能的附加效果分布。

从 skills.description 中提取常见效果关键词，统计每种效果类型的技能数量，
为 SkillEffect 子类设计提供数据基础。
"""
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def main():
    con = sqlite3.connect(DB_PATH)
    cur = con.cursor()

    # 攻击技能总数（physical + magical）
    cur.execute("SELECT COUNT(*) FROM skills WHERE category IN ('physical', 'magical')")
    total = cur.fetchone()[0]
    print(f'攻击技能总数: {total}')

    # 有 has_effects 标记的攻击技能
    cur.execute("SELECT COUNT(*) FROM skills WHERE category IN ('physical', 'magical') AND has_effects=1")
    has_effects = cur.fetchone()[0]
    print(f'has_effects=1 的攻击技能: {has_effects}')

    # 从 description 中提取效果关键词
    cur.execute("""
        SELECT name, description FROM skills
        WHERE category IN ('physical', 'magical') AND has_effects=1
    """)
    rows = cur.fetchall()

    # 效果关键词模式（基于 parse_skill_structured_fields.py 的规则积累）
    # 注：原 parse_skill_effects.py 已于 2026-07-26 v51 重命名为
    # parse_skill_structured_fields.py，让出名称给容器技能拆分脚本
    # 改进：支持百分比写法（如"魔防-50%"）和层数写法（如"物攻-2层"）
    patterns = {
        '中毒': re.compile(r'中毒'),
        '灼烧': re.compile(r'灼烧'),
        '冻结': re.compile(r'冻结'),
        '寄生': re.compile(r'寄生'),
        '降物攻': re.compile(r'物攻(力)?(下降|降低|减少)|物攻-\d+|物理攻击力?下降'),
        '降魔攻': re.compile(r'魔攻(力)?(下降|降低|减少)|魔攻-\d+|魔法攻击力?下降'),
        '降物防': re.compile(r'物防(御)?(下降|降低|减少)|物防-\d+|物理防御力?下降'),
        '降魔防': re.compile(r'魔防(御)?(下降|降低|减少)|魔防-\d+|魔法防御力?下降'),
        '降速度': re.compile(r'速度(下降|降低|减少)|速度-\d+'),
        '降双攻': re.compile(r'双攻(下降|降低|减少)|双攻-\d+'),
        '降双防': re.compile(r'双防(下降|降低|减少)|双防-\d+'),
        '升物攻': re.compile(r'物攻(力)?(\+|\s*提升|上升|增加)|物攻\+\d+|物理攻击力?提升'),
        '升魔攻': re.compile(r'魔攻(力)?(\+|\s*提升|上升|增加)|魔攻\+\d+|魔法攻击力?提升'),
        '升物防': re.compile(r'物防(御)?(\+|\s*提升|上升|增加)|物理防御力?提升'),
        '升魔防': re.compile(r'魔防(御)?(\+|\s*提升|上升|增加)|魔法防御力?提升'),
        '升速度': re.compile(r'速度(\+|\s*提升|上升|增加)'),
        '升双攻': re.compile(r'双攻(\+|\s*提升|上升|增加)'),
        '升双防': re.compile(r'双防(\+|\s*提升|上升|增加)'),
        '吸血': re.compile(r'吸血'),
        '恐惧': re.compile(r'恐惧'),
        '混乱': re.compile(r'混乱'),
        '麻痹': re.compile(r'麻痹'),
        '催眠': re.compile(r'催眠|睡眠'),
        '束缚': re.compile(r'束缚'),
        '嘲讽': re.compile(r'嘲讽'),
        '蓄力': re.compile(r'蓄力'),
        '无需蓄力': re.compile(r'无需蓄力'),
        '应对状态': re.compile(r'应对状态'),
        '击败触发': re.compile(r'若击败|击败敌方|击杀'),
        '连击': re.compile(r'\d+连击|连击'),
        '迸发': re.compile(r'迸发'),
        '传动': re.compile(r'传动'),
    }

    counter = Counter()
    examples = {k: [] for k in patterns}
    examples['(未分类)'] = []

    for name, desc in rows:
        if not desc:
            continue
        matched_any = False
        for label, pat in patterns.items():
            if pat.search(desc):
                counter[label] += 1
                if len(examples[label]) < 3:
                    examples[label].append((name, desc[:60]))
                matched_any = True
        if not matched_any:
            counter['(未分类)'] += 1
            if len(examples['(未分类)']) < 10:
                examples['(未分类)'].append((name, desc[:80]))

    print(f'\n=== 效果类型分布（共 {len(rows)} 个 has_effects=1 攻击技能）===')
    for label, count in counter.most_common():
        print(f'  {label}: {count}')
        for ex_name, ex_desc in examples[label]:
            print(f'    - {ex_name}: {ex_desc}')

    con.close()


if __name__ == '__main__':
    main()
