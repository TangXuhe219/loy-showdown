"""查询 CSV 导出的 skills 表与 pet_forms 表，对比 TraitRegistry / SkillEffectRegistry，
输出已实现的特性与技能列表到 temp_references/docs 目录。

数据源：
- pet_forms CSV：tools/csv_export/pet_forms.csv
- skills CSV：tools/csv_export/skills.csv
- 特性注册表：packages/battle_core/lib/src/abilities/trait_registry.dart
- 技能注册表：packages/battle_core/lib/src/abilities/skill_effect_registry.dart

技能实现分类：
1. 已注册（在 SkillEffectRegistry._registry 中登记）：拥有 SkillEffect 子类实例
2. 由引擎默认处理（无需注册）：
   a. 纯伤害技能（仅"对敌方精灵造成物理/魔法伤害"，无任何附加效果）
   b. 纯连击技能（仅"造成物伤/魔伤，N连击"，由 max_hits 驱动）
   c. 纯优先度技能（仅"造成...伤害，先手+/-N"，由 priority 字段驱动）
   d. 字段驱动机制技能（纯伤害/连击 + 蓄力/迅捷/巧变，由 is_charge_skill/is_swift/qiaoBianScope 字段驱动）
   伤害/连击结算由 battle_engine._resolveSkill 基础逻辑完成，回退到 NoSkillEffect 不会输出警告日志
3. 未实现：除上述两类外的技能

用法：python tools/list_implemented_abilities.py
"""
import csv
import re
from pathlib import Path

# ── 路径 ──
PROJECT_ROOT = Path(__file__).resolve().parent.parent
PET_FORMS_CSV = PROJECT_ROOT / 'tools' / 'csv_export' / 'pet_forms.csv'
SKILLS_CSV = PROJECT_ROOT / 'tools' / 'csv_export' / 'skills.csv'
TRAIT_REGISTRY_PATH = (
    PROJECT_ROOT
    / 'packages'
    / 'battle_core'
    / 'lib'
    / 'src'
    / 'abilities'
    / 'trait_registry.dart'
)
SKILL_EFFECT_REGISTRY_PATH = (
    PROJECT_ROOT
    / 'packages'
    / 'battle_core'
    / 'lib'
    / 'src'
    / 'abilities'
    / 'skill_effect_registry.dart'
)
OUTPUT_PATH = (
    PROJECT_ROOT / 'temp_references' / 'docs' / '已实现特性与技能列表.md'
)

# 中文类别标签映射
CATEGORY_LABELS = {
    'physical': '物理',
    'magical': '魔法',
    'status': '状态',
}

# 纯伤害技能的描述模板（去句号、去首尾空白后必须完全匹配）。
# 这类技能只有"对敌方精灵造成物理/魔法伤害"，无任何附加效果，
# 伤害结算由 battle_engine._resolveSkill 基础逻辑完成，无需注册 SkillEffect。
PURE_DAMAGE_DESCRIPTIONS = {
    '对敌方精灵造成物理伤害',
    '对敌方精灵造成魔法伤害',
    # 主轴：描述含"此技能位置不会改变"，但 transmission=0 是默认值，
    # 位置不变是传动系统的默认行为，无任何附加效果，归类为纯伤害。
    # 引擎在 TransmissionCalculator 中对 transmission=0 的技能不移动槽位，
    # 故"位置不变"无需额外 SkillEffect 处理。
    '造成物伤，此技能位置不会改变',
}

# 纯连击技能的描述模板（正则匹配，去句号后）。
# 这类技能只有"造成物伤/魔伤，N连击"，无任何附加效果，
# 连击数由 skills.max_hits 字段驱动，伤害结算由 battle_engine._resolveSkill
# 基础逻辑按 maxHits 循环完成，无需注册 SkillEffect。
# 与纯伤害技能区别：纯连击技能描述含"N连击"，max_hits > 0（通常 > 1）。
# 1连击的纯连击技能（如音波弹/落石）也属于此类（描述含"1连击"）。
PURE_COMBO_PATTERN = re.compile(r'^造成(物伤|魔伤)，(\d+)连击$')

# 纯优先度技能的描述模板（正则匹配，去句号后）。
# 这类技能只有"造成物理伤害/物伤/魔法伤害/魔伤 + 先手+/-N"，无任何附加效果，
# 优先级由 skills.priority 字段驱动，引擎在 _resolveSkillOrder 中读取 priority
# 决定先后手，无需注册 SkillEffect。
# 与纯伤害技能区别：描述含"先手+/-N"文本，priority 字段非 0。
PURE_PRIORITY_PATTERN = re.compile(
    r'^造成(物理伤害|物伤|魔法伤害|魔伤)，先手[+-]\d+$'
)

# 字段驱动机制+纯伤害/连击技能的描述模板（正则匹配，去句号后）。
# 这类技能的描述 = 纯伤害/连击基础 + 字段驱动机制附加文本（蓄力/迅捷/巧变），
# 机制部分由数据库字段驱动（is_charge_skill / is_swift / qiaoBianScope），
# 引擎通过字段自动处理，伤害/连击由引擎默认逻辑结算，无需注册 SkillEffect。
# 与纯伤害/连击技能区别：描述含"蓄力"/"迅捷"/"巧变：..."等机制关键词。
FIELD_DRIVEN_PURE_PATTERNS = [
    # 蓄力+纯伤害："蓄力，对敌方造成(物理|魔法)伤害"（如升龙咆哮）
    re.compile(r'^蓄力，对敌方造成(物理|魔法)伤害$'),
    # 迅捷+纯伤害："造成(物伤|魔伤|物理伤害|魔法伤害)，迅捷"（如翼击）
    re.compile(r'^造成(物伤|魔伤|物理伤害|魔法伤害)，迅捷$'),
    # 巧变+纯伤害："造成(物伤|魔伤|物理伤害|魔法伤害)，巧变：..."（如同频/杂耍）
    re.compile(r'^造成(物伤|魔伤|物理伤害|魔法伤害)，巧变：.+$'),
    # 巧变+纯连击："造成(物伤|魔伤)，N连击。巧变：..."（如飞箭）
    re.compile(r'^造成(物伤|魔伤)，(\d+)连击。巧变：.+$'),
]


def is_pure_damage_skill(name: str, description: str, category: str) -> bool:
    """判定一个技能是否为"纯伤害技能"（无需注册即可由引擎默认处理）。

    判定条件：
    1. category 为 physical 或 magical（攻击类技能）
    2. description 去除句号和首尾空白后，完全等于"对敌方精灵造成物理/魔法伤害"

    任何带有附加效果（连击/吸血/buff/印记/先手/应对/蓄力等）的技能都不属于此类，
    仍需注册 SkillEffect。
    """
    if category not in ('physical', 'magical'):
        return False
    desc = (description or '').strip().rstrip('。').strip()
    return desc in PURE_DAMAGE_DESCRIPTIONS


def is_pure_combo_skill(name: str, description: str, category: str) -> bool:
    """判定一个技能是否为"纯连击技能"（无需注册即可由引擎默认处理）。

    判定条件：
    1. category 为 physical 或 magical（攻击类技能）
    2. description 去除句号和首尾空白后，匹配"造成物伤/魔伤，N连击"

    与纯伤害技能区别：纯连击技能描述含"N连击"，由 max_hits 驱动连击数。
    任何带有附加效果（吸血/buff/印记/先手/应对/蓄力/条件连击等）的连击技能
    不属于此类（描述会有额外文本），仍需注册 SkillEffect。
    """
    if category not in ('physical', 'magical'):
        return False
    desc = (description or '').strip().rstrip('。').strip()
    return bool(PURE_COMBO_PATTERN.match(desc))


def is_pure_priority_skill(name: str, description: str, category: str) -> bool:
    """判定一个技能是否为"纯优先度技能"（无需注册即可由引擎默认处理）。

    判定条件：
    1. category 为 physical 或 magical（攻击类技能）
    2. description 去除句号和首尾空白后，匹配"造成物理伤害/物伤/魔法伤害/魔伤，先手+/-N"

    优先级由 skills.priority 字段驱动，引擎在 _resolveSkillOrder 中读取
    skill.priority 决定先后手，无需注册 SkillEffect。
    任何带有除优先度外附加效果的技能不属于此类（描述会有额外文本）。
    """
    if category not in ('physical', 'magical'):
        return False
    desc = (description or '').strip().rstrip('。').strip()
    return bool(PURE_PRIORITY_PATTERN.match(desc))


def is_field_driven_mechanism_skill(name: str, description: str, category: str) -> bool:
    """判定一个技能是否为"字段驱动机制+纯伤害/连击技能"（无需注册即可由引擎默认处理）。

    判定条件：
    1. category 为 physical 或 magical（攻击类技能）
    2. description 去除句号和首尾空白后，匹配 FIELD_DRIVEN_PURE_PATTERNS 中任一模式

    这类技能的描述 = 纯伤害/连击基础 + 字段驱动机制附加文本（蓄力/迅捷/巧变）。
    机制部分由数据库字段驱动（is_charge_skill / is_swift / qiaoBianScope），
    引擎通过字段自动处理：
    - 蓄力：is_charge_skill=1，引擎在 _phaseSkill 中锁定技能并自动蓄力/释放
    - 迅捷：is_swift=true，引擎在 _phaseSkill 步骤1 通过 checkSwift 自动触发
    - 巧变：qiaoBianScope，引擎在技能使用后通过 _triggerQiaoBianMorph 自动变形
    伤害/连击由引擎默认逻辑结算，无需注册 SkillEffect。

    已知技能（5 个）：
    - 升龙咆哮：蓄力+纯伤害
    - 翼击：迅捷+纯伤害
    - 同频/杂耍：巧变+纯伤害
    - 飞箭：巧变+纯连击
    """
    if category not in ('physical', 'magical'):
        return False
    desc = (description or '').strip().rstrip('。').strip()
    return any(p.match(desc) for p in FIELD_DRIVEN_PURE_PATTERNS)


def is_engine_default_skill(name: str, description: str, category: str) -> bool:
    """判定一个技能是否由引擎默认处理（无需注册 SkillEffect）。

    包含 4 类：
    1. 纯伤害技能
    2. 纯连击技能
    3. 纯优先度技能
    4. 字段驱动机制+纯伤害/连击技能（蓄力/迅捷/巧变+纯伤害/连击）
    """
    return (is_pure_damage_skill(name, description, category) or
            is_pure_combo_skill(name, description, category) or
            is_pure_priority_skill(name, description, category) or
            is_field_driven_mechanism_skill(name, description, category))


def parse_trait_registry(content: str) -> set:
    """从 trait_registry.dart 中解析已注册的特性名。

    匹配格式：'特性名': TraitInstance(),
    """
    pattern = re.compile(r"'([^']+)':\s*[A-Z]\w*\(")
    return set(pattern.findall(content))


def parse_skill_effect_registry(content: str) -> set:
    """从 skill_effect_registry.dart 中解析已注册的技能名。

    匹配格式：'技能名': EffectInstance(),
    """
    pattern = re.compile(r"'([^']+)':\s*[A-Z]\w*\(")
    return set(pattern.findall(content))


def read_pet_forms(csv_path: Path):
    """读取 pet_forms.csv，返回 [(trait_name, trait_description, pet_count)]。

    CSV 第一行为 schema 注释（以 # 开头），第二行为表头。
    """
    if not csv_path.exists():
        raise SystemExit(f'找不到 pet_forms CSV：{csv_path}')

    # trait_name -> (description, pet_count)
    trait_map = {}
    with csv_path.open('r', encoding='utf-8-sig', newline='') as f:
        # 跳过第一行 schema 注释
        # 鲁棒处理：去除 BOM 和首尾引号、空白后检查是否以 '#' 开头
        # （旧版 export_db_to_csv.py 用 csv.writer 写注释行，会被双引号包裹）
        first_line = f.readline()
        stripped = first_line.lstrip('\ufeff').strip().strip('"').strip()
        if not stripped.startswith('#'):
            # 不是注释，回到文件开头
            f.seek(0)
        reader = csv.DictReader(f)
        for row in reader:
            name = (row.get('trait_name') or '').strip()
            if not name:
                continue
            desc = (row.get('trait_description') or '').strip()
            if name in trait_map:
                cur_desc, cur_cnt = trait_map[name]
                trait_map[name] = (cur_desc, cur_cnt + 1)
            else:
                trait_map[name] = (desc, 1)
    # 按特性名排序
    return [(name, desc, cnt) for name, (desc, cnt) in
            sorted(trait_map.items(), key=lambda x: x[0])]


def read_skills(csv_path: Path):
    """读取 skills.csv，返回 [(name, description, category)]。

    仅返回真实技能（is_real_skill=1），过滤系统/测试技能（is_real_skill=0）。
    过滤依据（用户确认 2026-07-25）：
        "正常的游戏内可用的真实技能都是会有精灵能够学习的，
         也就是正常的技能都是在精灵的技能池中的"
    CSV 由 tools/export_db_to_csv.py 导出，默认已应用 WHERE is_real_skill=1 过滤。
    此处再校验一次，防止旧 CSV 或 --include-system-skills 导出的 CSV 污染统计。

    向后兼容：若 CSV 不含 is_real_skill 列（v40 之前的旧导出），保留全部行。
    """
    if not csv_path.exists():
        raise SystemExit(f'找不到 skills CSV：{csv_path}')

    result = []
    skipped_system = 0
    has_real_skill_col = False
    with csv_path.open('r', encoding='utf-8-sig', newline='') as f:
        # 跳过第一行 schema 注释
        # 鲁棒处理：去除 BOM 和首尾引号、空白后检查是否以 '#' 开头
        # （旧版 export_db_to_csv.py 用 csv.writer 写注释行，会被双引号包裹）
        first_line = f.readline()
        stripped = first_line.lstrip('\ufeff').strip().strip('"').strip()
        if not stripped.startswith('#'):
            f.seek(0)
        reader = csv.DictReader(f)
        # 探测 CSV 是否含 is_real_skill 列（v41+ schema 才有）
        fieldnames = reader.fieldnames or []
        has_real_skill_col = 'is_real_skill' in [fn.strip() for fn in fieldnames]
        for row in reader:
            name = (row.get('name') or '').strip()
            if not name:
                continue
            # 真实技能过滤：is_real_skill=1 才计入统计
            # 旧 CSV 无此列时不过滤（向后兼容）
            if has_real_skill_col:
                is_real = (row.get('is_real_skill') or '1').strip()
                if is_real not in ('1', 'true', 'True'):
                    skipped_system += 1
                    continue
            desc = (row.get('description') or '').strip()
            category = (row.get('category') or '').strip()
            result.append((name, desc, category))
    if skipped_system > 0:
        print(
            f'[skills] 已过滤 {skipped_system} 条 is_real_skill=0 的系统/测试技能'
            f'（仅统计真实技能）'
        )
    elif has_real_skill_col:
        print('[skills] CSV 含 is_real_skill 列，所有技能均为真实技能（is_real_skill=1）')
    else:
        print(
            '[skills] 警告：CSV 不含 is_real_skill 列（旧版导出），'
            '未过滤系统/测试技能，建议重新运行 tools/export_db_to_csv.py'
        )
    # 按技能名排序
    result.sort(key=lambda x: x[0])
    return result


def clean_text(text: str, max_len: int = 80) -> str:
    """清理文本用于 Markdown 表格展示。"""
    text = (text or '').replace('\n', ' ').replace('\r', ' ')
    text = text.replace('|', '\\|')
    if len(text) > max_len:
        text = text[:max_len - 3] + '...'
    return text


def main():
    # ── 解析已实现的特性 ──
    trait_implemented = set()
    if TRAIT_REGISTRY_PATH.exists():
        trait_implemented = parse_trait_registry(
            TRAIT_REGISTRY_PATH.read_text(encoding='utf-8')
        )
    else:
        print(f'警告：找不到 {TRAIT_REGISTRY_PATH}')

    # ── 解析已实现的技能 ──
    skill_implemented = set()
    if SKILL_EFFECT_REGISTRY_PATH.exists():
        skill_implemented = parse_skill_effect_registry(
            SKILL_EFFECT_REGISTRY_PATH.read_text(encoding='utf-8')
        )
    else:
        print(f'警告：找不到 {SKILL_EFFECT_REGISTRY_PATH}')

    # ── 读取 CSV 数据 ──
    db_traits = read_pet_forms(PET_FORMS_CSV)
    db_skills = read_skills(SKILLS_CSV)

    # ── 计算统计 ──
    trait_total = len(db_traits)
    trait_done = sum(1 for r in db_traits if r[0] in trait_implemented)

    skill_total = len(db_skills)
    # 已注册的技能
    skill_registered = sum(1 for r in db_skills if r[0] in skill_implemented)
    # 由引擎默认处理的技能（未注册但无需注册）：纯伤害 + 纯连击 + 纯优先度 + 字段驱动机制
    skill_engine_default_damage = sum(
        1 for r in db_skills
        if r[0] not in skill_implemented
        and is_pure_damage_skill(r[0], r[1], r[2])
    )
    skill_engine_default_combo = sum(
        1 for r in db_skills
        if r[0] not in skill_implemented
        and is_pure_combo_skill(r[0], r[1], r[2])
    )
    skill_engine_default_priority = sum(
        1 for r in db_skills
        if r[0] not in skill_implemented
        and is_pure_priority_skill(r[0], r[1], r[2])
    )
    skill_engine_default_field_driven = sum(
        1 for r in db_skills
        if r[0] not in skill_implemented
        and is_field_driven_mechanism_skill(r[0], r[1], r[2])
    )
    skill_engine_default = (
        skill_engine_default_damage
        + skill_engine_default_combo
        + skill_engine_default_priority
        + skill_engine_default_field_driven
    )
    # 总"已实现" = 已注册 + 引擎默认处理
    skill_done = skill_registered + skill_engine_default

    trait_pct = trait_done * 100 // trait_total if trait_total else 0
    skill_pct = skill_done * 100 // skill_total if skill_total else 0

    # ── 输出 Markdown 报告 ──
    lines = []
    lines.append('# 已实现特性与技能列表')
    lines.append('')
    lines.append('> 本文档由 `tools/list_implemented_abilities.py` 自动生成。')
    lines.append('>')
    lines.append('> 数据源：')
    lines.append('> - pet_forms CSV：`tools/csv_export/pet_forms.csv`')
    lines.append('> - skills CSV：`tools/csv_export/skills.csv`（仅含 is_real_skill=1 的真实技能）')
    lines.append(
        '> - 特性注册表：`packages/battle_core/lib/src/abilities/trait_registry.dart`'
    )
    lines.append(
        '> - 技能注册表：`packages/battle_core/lib/src/abilities/skill_effect_registry.dart`'
    )
    lines.append('>')
    lines.append('> **统计口径**（用户确认 2026-07-25）：')
    lines.append('> - 技能总数仅统计**真实技能**（`is_real_skill=1`）')
    lines.append('> - 真实技能判定：`is_common=1`（通用技能）或被 `pet_form_skills` 引用（在精灵技能池中）')
    lines.append('> - 系统/测试技能（`is_real_skill=0`，如积蓄/等待/逃跑/首领BOSS技能）已过滤，不计入统计')
    lines.append('> - CSV 由 `tools/export_db_to_csv.py` 导出时已应用 `WHERE is_real_skill=1` 过滤')
    lines.append('')
    lines.append('## 实现进度总览')
    lines.append('')
    lines.append('| 类别 | 已实现 | 总数 | 完成率 |')
    lines.append('| --- | --- | --- | --- |')
    lines.append(
        f'| 特性（pet_forms.trait_name） | {trait_done} | {trait_total} | {trait_pct}% |'
    )
    lines.append(
        f'| 技能（skills.name） | {skill_done}（注册 {skill_registered} + 引擎默认 {skill_engine_default}：纯伤害 {skill_engine_default_damage} + 纯连击 {skill_engine_default_combo} + 纯优先度 {skill_engine_default_priority} + 字段驱动机制 {skill_engine_default_field_driven}） | {skill_total} | {skill_pct}% |'
    )
    lines.append('')
    lines.append('> 技能"已实现"包含两类：')
    lines.append('> 1. **已注册**：在 `SkillEffectRegistry._registry` 中登记的技能，拥有专门的 `SkillEffect` 子类')
    lines.append('> 2. **引擎默认处理**：无需注册 `SkillEffect`，由 `battle_engine._resolveSkill` 基础逻辑结算：')
    lines.append('>    - **纯伤害技能**：仅造成物理/魔法伤害，无附加效果（含"位置不变"等 transmission=0 默认行为描述，如主轴）')
    lines.append('>    - **纯连击技能**：仅"造成物伤/魔伤，N连击"，连击数由 `skills.max_hits` 驱动，无其他附加效果')
    lines.append('>    - **纯优先度技能**：仅"造成物理伤害/物伤/魔法伤害/魔伤，先手+/-N"，优先级由 `skills.priority` 字段驱动，无其他附加效果')
    lines.append('>    - **字段驱动机制技能**：纯伤害/连击 + 蓄力/迅捷/巧变，机制由数据库字段驱动（is_charge_skill / is_swift / qiaoBianScope），引擎自动处理，无需注册 SkillEffect')
    lines.append('')

    # ── 特性部分 ──
    lines.append('## 已实现的特性列表')
    lines.append('')
    lines.append(
        f'共 **{trait_done}** 项特性已实现（来自 TraitRegistry，'
        f'按 pet_forms 表中持有该特性的精灵数量降序排序）。'
    )
    lines.append('')
    lines.append('| # | 特性名 | 持有精灵数 | 特性描述 |')
    lines.append('| --- | --- | --- | --- |')
    # 按持有精灵数降序排序
    done_traits = [r for r in db_traits if r[0] in trait_implemented]
    done_traits.sort(key=lambda x: (-x[2], x[0]))
    idx = 1
    for name, desc, cnt in done_traits:
        lines.append(
            f'| {idx} | {name} | {cnt} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 技能部分 ──
    lines.append('## 已实现的技能列表（已注册）')
    lines.append('')
    lines.append(
        f'共 **{skill_registered}** 项技能已在 `SkillEffectRegistry._registry` 中注册'
        f'（按技能名排序）。'
    )
    lines.append('')
    lines.append('| # | 技能名 | 类别 | 技能描述 |')
    lines.append('| --- | --- | --- | --- |')
    done_skills = [r for r in db_skills if r[0] in skill_implemented]
    idx = 1
    for name, desc, category in done_skills:
        cat_label = CATEGORY_LABELS.get(category, category or '')
        lines.append(
            f'| {idx} | {name} | {cat_label} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 由引擎默认处理的技能（纯伤害 + 纯连击）──
    lines.append('## 由引擎默认处理的技能列表（纯伤害，无需注册）')
    lines.append('')
    lines.append(
        f'共 **{skill_engine_default_damage}** 项纯伤害技能无需注册 `SkillEffect`，'
        f'由 `battle_engine._resolveSkill` 基础逻辑结算伤害（按技能名排序）。'
    )
    lines.append('')
    lines.append(
        '> 判定规则：category 为 physical/magical 且 description 完全等于'
        ' "对敌方精灵造成物理伤害"、"对敌方精灵造成魔法伤害"，'
        ' 或"造成物伤，此技能位置不会改变"（主轴：transmission=0 默认行为，无附加效果）。'
    )
    lines.append('')
    lines.append('| # | 技能名 | 类别 | 技能描述 |')
    lines.append('| --- | --- | --- | --- |')
    engine_default_skills = [
        r for r in db_skills
        if r[0] not in skill_implemented
        and is_pure_damage_skill(r[0], r[1], r[2])
    ]
    idx = 1
    for name, desc, category in engine_default_skills:
        cat_label = CATEGORY_LABELS.get(category, category or '')
        lines.append(
            f'| {idx} | {name} | {cat_label} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 由引擎默认处理的纯连击技能 ──
    lines.append('## 由引擎默认处理的技能列表（纯连击，无需注册）')
    lines.append('')
    lines.append(
        f'共 **{skill_engine_default_combo}** 项纯连击技能无需注册 `SkillEffect`，'
        f'由 `battle_engine._resolveSkill` 按 `skills.max_hits` 循环结算伤害'
        f'（按技能名排序）。'
    )
    lines.append('')
    lines.append(
        '> 判定规则：category 为 physical/magical 且 description 去句号后'
        ' 匹配正则 `^造成(物伤|魔伤)，(\\d+)连击$`。'
        ' 连击数由 `skills.max_hits` 字段驱动（由 `tools/fill_max_hits.py` 从'
        ' description 解析填充）。'
    )
    lines.append('')
    lines.append('| # | 技能名 | 类别 | 技能描述 |')
    lines.append('| --- | --- | --- | --- |')
    engine_default_combo_skills = [
        r for r in db_skills
        if r[0] not in skill_implemented
        and is_pure_combo_skill(r[0], r[1], r[2])
    ]
    idx = 1
    for name, desc, category in engine_default_combo_skills:
        cat_label = CATEGORY_LABELS.get(category, category or '')
        lines.append(
            f'| {idx} | {name} | {cat_label} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 由引擎默认处理的纯优先度技能 ──
    lines.append('## 由引擎默认处理的技能列表（纯优先度，无需注册）')
    lines.append('')
    lines.append(
        f'共 **{skill_engine_default_priority}** 项纯优先度技能无需注册 `SkillEffect`，'
        f'由 `battle_engine._resolveSkillOrder` 读取 `skills.priority` 字段'
        f'决定先后手（按技能名排序）。'
    )
    lines.append('')
    lines.append(
        '> 判定规则：category 为 physical/magical 且 description 去句号后'
        ' 匹配正则 `^造成(物理伤害|物伤|魔法伤害|魔伤)，先手[+-]\\d+$`。'
        ' 优先级由 `skills.priority` 字段驱动（+1 = 先手+1，-1 = 先手-1）。'
    )
    lines.append('')
    lines.append('| # | 技能名 | 类别 | 技能描述 |')
    lines.append('| --- | --- | --- | --- |')
    engine_default_priority_skills = [
        r for r in db_skills
        if r[0] not in skill_implemented
        and is_pure_priority_skill(r[0], r[1], r[2])
    ]
    idx = 1
    for name, desc, category in engine_default_priority_skills:
        cat_label = CATEGORY_LABELS.get(category, category or '')
        lines.append(
            f'| {idx} | {name} | {cat_label} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 由引擎默认处理的字段驱动机制技能 ──
    lines.append('## 由引擎默认处理的技能列表（字段驱动机制，无需注册）')
    lines.append('')
    lines.append(
        f'共 **{skill_engine_default_field_driven}** 项字段驱动机制技能无需注册 `SkillEffect`，'
        f'机制由数据库字段驱动，伤害/连击由引擎默认逻辑结算（按技能名排序）。'
    )
    lines.append('')
    lines.append(
        '> 判定规则：category 为 physical/magical 且 description 去句号后'
        ' 匹配字段驱动机制模式（蓄力/迅捷/巧变 + 纯伤害/连击）。\n>'
        ' 机制由数据库字段驱动：\n>'
        ' - **蓄力**：`is_charge_skill=1`，引擎在 `_phaseSkill` 中锁定技能并自动蓄力/释放\n>'
        ' - **迅捷**：`is_swift=true`，引擎在 `_phaseSkill` 步骤1 通过 `checkSwift` 自动触发\n>'
        ' - **巧变**：`qiaoBianScope`，引擎在技能使用后通过 `_triggerQiaoBianMorph` 自动变形'
    )
    lines.append('')
    lines.append('| # | 技能名 | 类别 | 技能描述 |')
    lines.append('| --- | --- | --- | --- |')
    engine_default_field_driven_skills = [
        r for r in db_skills
        if r[0] not in skill_implemented
        and is_field_driven_mechanism_skill(r[0], r[1], r[2])
    ]
    idx = 1
    for name, desc, category in engine_default_field_driven_skills:
        cat_label = CATEGORY_LABELS.get(category, category or '')
        lines.append(
            f'| {idx} | {name} | {cat_label} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 未实现清单（便于后续跟进）──
    lines.append('## 附录：未实现的特性与技能')
    lines.append('')
    lines.append('### 未实现的特性')
    lines.append('')
    lines.append(
        f'共 **{trait_total - trait_done}** 项特性尚未实现'
        f'（按持有精灵数量降序排序）。'
    )
    lines.append('')
    lines.append('| # | 特性名 | 持有精灵数 | 特性描述 |')
    lines.append('| --- | --- | --- | --- |')
    pending_traits = [r for r in db_traits if r[0] not in trait_implemented]
    pending_traits.sort(key=lambda x: (-x[2], x[0]))
    idx = 1
    for name, desc, cnt in pending_traits:
        lines.append(
            f'| {idx} | {name} | {cnt} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    lines.append('### 未实现的技能')
    lines.append('')
    skill_pending = skill_total - skill_done
    lines.append(
        f'共 **{skill_pending}** 项技能尚未实现（按技能名排序）。'
        f'已扣除 {skill_engine_default} 项由引擎默认处理的技能'
        f'（纯伤害 {skill_engine_default_damage} + 纯连击 {skill_engine_default_combo}'
        f' + 纯优先度 {skill_engine_default_priority}'
        f' + 字段驱动机制 {skill_engine_default_field_driven}）。'
    )
    lines.append('')
    lines.append('| # | 技能名 | 类别 | 技能描述 |')
    lines.append('| --- | --- | --- | --- |')
    pending_skills = [
        r for r in db_skills
        if r[0] not in skill_implemented
        and not is_engine_default_skill(r[0], r[1], r[2])
    ]
    idx = 1
    for name, desc, category in pending_skills:
        cat_label = CATEGORY_LABELS.get(category, category or '')
        lines.append(
            f'| {idx} | {name} | {cat_label} | {clean_text(desc)} |'
        )
        idx += 1
    lines.append('')

    # ── 写入文件 ──
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text('\n'.join(lines), encoding='utf-8')

    # ── 控制台输出摘要 ──
    print(f'特性实现进度：{trait_done}/{trait_total}（{trait_pct}%）')
    print(
        f'技能实现进度：{skill_done}/{skill_total}（{skill_pct}%）'
        f'  [注册 {skill_registered} + 引擎默认 {skill_engine_default}'
        f'：纯伤害 {skill_engine_default_damage}'
        f' + 纯连击 {skill_engine_default_combo}'
        f' + 纯优先度 {skill_engine_default_priority}'
        f' + 字段驱动机制 {skill_engine_default_field_driven}]'
    )
    print(f'报告已写入：{OUTPUT_PATH}')


if __name__ == '__main__':
    main()
