"""导入项目自定义术语名词解释到 SQLite 的 term_glossaries 统一表。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

将项目自定义术语（如"选择"/"明"/"暗"等游戏内未单独解释的机制）
写入 term_glossaries 统一表（v45 合并后的表结构），source='custom'。

与 import_term_glossary.py 的区别：
- import_term_glossary.py：从官方 DESC_NOTE_CONF.json 导入，source='official'
  uid 规则为 'desc_'+desc_id（如 'desc_1001'）
- 本脚本：导入项目自定义术语，source='custom'
  uid 为人工指定（如 'choice'/'light'/'dark'）

v45 合并变更（用户确认 2026-07-25）：
- 原写入 custom_term_glossaries 表，v45 合并后写入 term_glossaries 统一表
- 通过 source 字段区分来源，official 和 custom 互不影响
- ensure_table_exists 与 import_term_glossary.py 共用同一表结构

UI 解析（v45 统一后两种标记查询同一张表）：
- <term_uid=xxx>名词</>：通过 uid 字段查找（本脚本导入的自定义术语）
- <desc_id=xxx>名词</>：通过 official_desc_id 字段查找（import_term_glossary.py 导入的官方术语）
两种标记可在同一描述文本中混用。

安全保证：
- 单事务执行（BEGIN/COMMIT），异常自动 ROLLBACK
- UPSERT 模式：已存在的 uid 更新，不存在的插入
- 仅更新 source='custom' 的记录（不影响 source='official' 的官方术语）
- 数据一致时跳过 UPDATE（避免无谓写入）
- 表不存在时自动创建（CREATE IF NOT EXISTS，幂等）

用法：
    py tools/import_custom_terms.py [--db DB_PATH] [--dry-run] [-v]

示例：
    # 默认：导入到种子 DB
    py tools/import_custom_terms.py

    # 指定数据库
    py tools/import_custom_terms.py --db path/to/runtime.sqlite

    # 试运行（只打印不写入）
    py tools/import_custom_terms.py --dry-run -v
"""
import argparse
import json
import logging
import os
import sqlite3
import sys
from datetime import datetime, timezone

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 默认数据库路径（权威开发库 .dev_data/ 的种子 DB）
DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)


# ══════════════════════════════════════════════════════════════
# 展示分组分类规则（v46 新增，与 import_term_glossary.py 共用逻辑）
# ══════════════════════════════════════════════════════════════
# 用于"效果名词"页面的 5 分类 TabBar 展示（印记/增益/减益/天气/其他）。
# 自定义术语可通过 CUSTOM_TERMS 中的 'display_group' 字段手动指定，
# 未指定时使用关键词自动分类。

# 印记关键词
_MARK_KW = ['印记']

# 天气关键词
_WEATHER_KW = [
    '天气', '沙暴', '雨天', '暴风雪', '晴天', '雷鸣', '雪天', '冰雹', '光天',
]

# 减益关键词
_DEBUFF_KW = [
    '中毒', '灼烧', '冻结', '麻痹', '寄生', '减益', '负面', '眩晕', '混乱', '恐惧',
]

# 增益关键词
_BUFF_KW = [
    '增益', '蓄力', '加速', '护盾', '强化', '正面',
]


def get_display_group(term: str, desc: str) -> str:
    """根据术语名和描述分配展示分组（5类）。

    两阶段匹配：先检查术语名（精确），再检查描述（宽泛）。
    与 import_term_glossary.py 的 get_display_group 逻辑一致。

    Args:
        term: 术语名称
        desc: 术语描述文本

    Returns:
        分组字符串（mark/buff/debuff/weather/other）
    """
    # ── 阶段1：检查术语名（更精确）──
    if '印记' in term:
        return 'mark'
    if any(k in term for k in _WEATHER_KW):
        return 'weather'
    if '减益' in term or any(k in term for k in _DEBUFF_KW):
        return 'debuff'
    if '增益' in term or any(k in term for k in _BUFF_KW):
        return 'buff'

    # ── 阶段2：术语名不匹配时，检查描述文本（更宽泛）──
    text = f'{term}{desc}'
    if '印记' in desc:
        return 'mark'
    if '天气' in text:
        return 'weather'
    if any(k in text for k in _DEBUFF_KW):
        return 'debuff'
    if any(k in text for k in _BUFF_KW):
        return 'buff'

    return 'other'


# ══════════════════════════════════════════════════════════════
# 自定义术语数据定义
# ══════════════════════════════════════════════════════════════
# 每条术语字段说明：
#   uid             : 本地唯一标识（英文小写+下划线）
#   term            : 术语名（中文）
#   description     : 解释文本（可含 <term_uid=xxx> 或 <desc_id=xxx> 标记）
#   category        : 分类（status/world/mechanic/term）
#   official_desc_id: 官方 desc_id（可空，用于关联官方术语）
#   alias           : 别名列表（用于搜索匹配）
#   icon_path       : 图标路径（可空）
#   related_uids    : 相关术语 uid 列表
#
# source 字段固定为 'custom'，在 import_to_db 中统一设置。
# 新增自定义术语时，在此列表追加条目即可。
CUSTOM_TERMS = [
    {
        'uid': 'choice',
        'term': '选择',
        'description': (
            '可以从2个效果中选择1个使用。'
            '（2个效果视为相同技能，'
            '分别记为「<desc_id=9026>明</>」和「<desc_id=9014>暗</>」）'
        ),
        'category': 'mechanic',
        'official_desc_id': 9013,
        'alias': ['二选一', '明暗选择'],
        'icon_path': None,
        'related_uids': ['light', 'dark'],
    },
    {
        'uid': 'light',
        'term': '明',
        'description': (
            '「<desc_id=9013>选择</>」技能的第1个效果分支。'
            '与「<desc_id=9014>暗</>」相对，'
            '同一选择技能的明暗效果各使用1次算作完整使用1次'
            '（如"猫精灵的礼物"特性据此触发）。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9026,
        'alias': ['明面', '正面效果'],
        'icon_path': None,
        'related_uids': ['choice', 'dark'],
    },
    {
        'uid': 'dark',
        'term': '暗',
        'description': (
            '「<desc_id=9013>选择</>」技能的第2个效果分支。'
            '与「<desc_id=9026>明</>」相对，'
            '同一选择技能的明暗效果各使用1次算作完整使用1次'
            '（如"猫精灵的礼物"特性据此触发）。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9014,
        'alias': ['暗面', '背面效果'],
        'icon_path': None,
        'related_uids': ['choice', 'light'],
    },
    # ── 阶段I4 引电机制（用户确认 2026-07-25，2026-07-26 修订：引电不是印记，归到 debuff 组）──
    # 引电是独立的负面效果类型，不是"印记"（印记 = 常驻全队的效果 desc_id=3010）
    # 2026-07-26 二次修订：用户反馈"萌化、引电也属于减益"，将 display_group 从 mark 改为 debuff
    # 引电无官方 BUFF_CONF icon_id，图标走 BuffIcon 兜底逻辑（红色背景 + "引"字）
    {
        'uid': 'electric_induction',
        'term': '引电',
        'description': (
            '负面效果（非印记）。获得2层引电时，立即受到25%最大生命的电系伤害，'
            '并失去2层引电。电系精灵免疫此伤害效果（但仍会累积引电）。'
            '引电可通过"通电"等技能施加。'
            '注意：引电不是<desc_id=3010>印记</>，是独立的负面效果类型，'
            '爆发后会消耗层数（每次消耗2层）。'
            '与<desc_id=9015>暗涌印记</>不同：'
            '引电累积到2层立即爆发（消耗2层造成伤害）；'
            '暗涌印记是常驻全队的印记，离场时触发但不消耗层数。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9025,
        'alias': [
            '引电', 'electricInduction', 'MarkType.electricInduction', '感应电',
        ],
        'icon_path': 'debuff_yindian.png',  # 无官方图标，走 BuffIcon 兜底（debuff 红色 + "引"字）
        'related_uids': ['thunder_weather', 'dark_surge'],
        'display_group': 'debuff',  # 用户确认 2026-07-26：引电归到减益组
        'is_real_term': True,
    },
    # ── 阶段I4 雷鸣天气（惊雷技能触发，用户确认 2026-07-25）──
    {
        'uid': 'thunder_weather',
        'term': '雷鸣',
        'description': (
            '天气之一，由"惊雷"等技能触发，持续8回合。'
            '雷鸣天气下，电系技能威力+50%。'
            '与"雷鸣"天气相关的机制包括引电爆发（电系伤害）。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9027,
        'alias': ['雷鸣天气', '雷电天气'],
        'icon_path': None,
        'related_uids': ['electric_induction'],
    },
    # ── 阶段I4 第三批 暗涌印记机制（用户确认 2026-07-26）──
    # 由"纺纱"技能施加，"诅咒"特性受击时也会施加给攻击方
    # 暗涌印记是真正的"印记"（常驻全队不消耗），与引电（非印记，爆发消耗2层）不同
    {
        'uid': 'dark_surge',
        'term': '暗涌印记',
        'description': (
            '负面<desc_id=3010>印记</>。持有印记一方的精灵离场时，'
            '每有1层暗涌印记，更换入场的精灵获得随机5层属性减益。'
            '暗涌印记可通过"纺纱"技能施加，'
            '或被"诅咒"特性在受到技能攻击时施加给攻击方。'
            '印记常驻不消耗：触发后层数保留，每次精灵离场都会按当前层数触发效果。'
            '与<desc_id=9025>引电</>不同：'
            '引电不是印记（独立的负面效果），累积到2层时立即爆发（消耗2层造成伤害）；'
            '暗涌印记是真正的印记，离场时触发但不消耗层数。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9015,
        'alias': ['暗涌'],
        'icon_path': 'mark_anyongyinji.png',
        'related_uids': ['electric_induction'],
        'display_group': 'mark',
        'is_real_term': True,
    },
    # ══════════════════════════════════════════════════════════════
    # 阶段 I5 效果名词补全（用户确认 2026-07-26）
    # ══════════════════════════════════════════════════════════════
    # 补全 BuffType / MarkType 枚举对应的所有术语名词，
    # 覆盖增益（12）/减益（14）/印记（13）三大类。
    # icon_path 字段存储标准文件名（如 'buff_wugongzengjia.png'），
    # 实际图标文件由 cut_buff_icons.py 从 BuffIcon.webp 切割得到，
    # 在文件就绪前 BuffIcon Widget 会走兜底逻辑（分组色+首字）。

    # ── BuffType 增益（12 条）──
    {
        'uid': 'buff_attack',
        'term': '物攻增加',
        'description': (
            '物攻等级提升。每层 <desc_id=3014>属性增益</>：物攻 +10%。'
            '与<desc_id=9007>魔攻增加</>对应，'
            '被<desc_id=9016>物攻降低</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9001,
        'alias': ['物攻+', 'ATK+', 'attack', 'BuffType.attack', '物理攻击增加', '物攻等级提升'],
        'icon_path': 'buff_wugongzengjia.png',
        'related_uids': ['buff_magic_attack', 'debuff_attack_down', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_magic_attack',
        'term': '魔攻增加',
        'description': (
            '魔攻等级提升。每层 <desc_id=3014>属性增益</>：魔攻 +10%。'
            '与<desc_id=9001>物攻增加</>对应，'
            '被<desc_id=9021>魔攻降低</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9007,
        'alias': ['魔攻+', 'MATK+', 'magicAttack', 'BuffType.magicAttack', '魔法攻击增加', '魔攻等级提升'],
        'icon_path': 'buff_mogongzengjia.png',
        'related_uids': ['buff_attack', 'debuff_magic_attack_down', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_defense',
        'term': '物防增加',
        'description': (
            '物防等级提升。每层 <desc_id=3014>属性增益</>：物防 +10%。'
            '与<desc_id=9008>魔防增加</>对应，'
            '被<desc_id=9018>物防降低</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9003,
        'alias': ['物防+', 'DEF+', 'defense', 'BuffType.defense', '物理防御增加', '物防等级提升'],
        'icon_path': 'buff_wufangzengjia.png',
        'related_uids': ['buff_magic_defense', 'debuff_defense_down', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_magic_defense',
        'term': '魔防增加',
        'description': (
            '魔防等级提升。每层 <desc_id=3014>属性增益</>：魔防 +10%。'
            '与<desc_id=9003>物防增加</>对应，'
            '被<desc_id=9022>魔防降低</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9008,
        'alias': ['魔防+', 'MDEF+', 'magicDefense', 'BuffType.magicDefense', '魔法防御增加', '魔防等级提升'],
        'icon_path': 'buff_mofangzengjia.png',
        'related_uids': ['buff_defense', 'debuff_magic_defense_down', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_speed',
        'term': '速度增加',
        'description': (
            '速度等级提升。每层 <desc_id=3014>属性增益</>：速度 +10%。'
            '影响出手顺序，速度高者优先行动。'
            '被<desc_id=9024>速度降低</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9011,
        'alias': ['速度+', 'SPD+', 'speed', 'BuffType.speed', '速度提升'],
        'icon_path': 'buff_suduzengjia.png',
        'related_uids': ['debuff_speed_down', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_power',
        'term': '技能威力增加',
        'description': (
            '技能威力提升。每层增加固定威力值，直接作用于伤害计算。'
            '与<desc_id=9010>技能威力百分比增加</>不同：'
            '本效果为固定数值加成，非百分比加成。'
            '被<desc_id=9023>技能威力降低</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9009,
        'alias': ['威力+', 'power', 'BuffType.power', '技能威力提升', '威力提升'],
        'icon_path': 'buff_jinengweilizengjia.png',
        'related_uids': ['buff_power_percent', 'debuff_power_down', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_power_percent',
        'term': '技能威力百分比增加',
        'description': (
            '技能威力按百分比提升。每层增加一定百分比的技能威力。'
            '与<desc_id=9009>技能威力增加</>不同：'
            '本效果为百分比加成，非固定数值加成。'
            '图标复用<desc_id=9009>技能威力增加</>（官方无独立图标）。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9010,
        'alias': ['威力%+', 'powerPercent', 'BuffType.powerPercent'],
        'icon_path': 'buff_jinengweilibaifenzbizengjia.png',  # 复用 buff_power 图标
        'related_uids': ['buff_power', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_hit_count',
        'term': '连击次数增加',
        'description': (
            '连击次数提升。每层增加 1 次连击。'
            '影响多段攻击技能的出手次数。'
            '被<desc_id=9019>连击减少</>抵消。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9004,
        'alias': ['连击+', 'hitCount', 'BuffType.hitCount', '连击'],
        'icon_path': 'buff_lianjicishuzengjia.png',
        'related_uids': ['buff_hit_count_double', 'debuff_hit_count_down'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_hit_count_double',
        'term': '连击翻倍',
        'description': (
            '连击数 +100%（暴风眼效果）。'
            '与<desc_id=9004>连击次数增加</>不同：'
            '本效果为翻倍加成，非固定次数加成。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9005,
        'alias': ['连击翻倍', 'hitCountDouble', 'BuffType.hitCountDouble', '暴风眼'],
        'icon_path': 'buff_lianjifanbei.png',
        'related_uids': ['buff_hit_count'],
        'display_group': 'buff',
        'is_real_term': True,
    },
    {
        'uid': 'buff_vampirism',
        'term': '吸血',
        'description': (
            '攻击时回复造成伤害一定比例的生命值。'
            '吸血比例由技能或特性决定。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9012,
        'alias': ['吸血', 'vampirism', 'BuffType.vampirism'],
        'icon_path': 'buff_xixue.png',
        'related_uids': [],
        'display_group': 'buff',
        'is_real_term': True,
    },
    # buff_overdrive 已合并到 official desc_1034（merge_custom_into_official.py，2026-07-26）
    # 保留 buff_cost_reduction 等无 official_desc_id 的 custom 术语
    {
        'uid': 'buff_cost_reduction',
        'term': '能耗减少',
        'description': (
            '技能能耗降低。每层减少 1 点能耗。'
            '被<desc_id=9017>能耗增加</>抵消。'
            '注意：通用技能（如"聚能"）固定 0 能耗，不受此效果影响。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9002,
        'alias': ['能耗-', 'costReduction', 'BuffType.costReduction'],
        'icon_path': 'buff_nenghaojianshao.png',
        'related_uids': ['debuff_cost_increase'],
        'display_group': 'buff',
        'is_real_term': True,
    },

    # ── 先手增益（1 条 — 用户核对 2026-07-26，icon_id=830049，BUFF_CONF 21080174）──
    # 用户在 BuffIcon.webp 切分图中识别为新术语（contact_sheet r10_c0），BUFF_CONF name="先手"
    # 与"速度增加"不同：速度影响行动顺序的数值，先手是直接的顺序修正值
    {
        'uid': 'buff_initiative',
        'term': '先手',
        'description': (
            '先手值提升。每层 <desc_id=3014>属性增益</>：先手 +1。'
            '先手值高的精灵在回合中优先行动。'
            '被<desc_id=9020>先手降低</>抵消。'
            '注意：与<desc_id=9011>速度增加</>不同，'
            '速度是影响行动顺序的基础数值，先手是直接的顺序修正值。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9006,
        'alias': ['先手+', '先手增加', 'initiative', 'BuffType.initiative', '先手值提升'],
        'icon_path': 'buff_xianshou.png',
        'related_uids': ['debuff_initiative_down', 'buff_speed', 'desc_3014'],
        'display_group': 'buff',
        'is_real_term': True,
    },

    # ── BuffType 减益（14 条 — 用户确认 2026-07-26）──
    # 包含 7 个属性降低 + 连击减少 + 能耗增加 + 4 个持续伤害/控制 + 萌化 + 引电
    {
        'uid': 'debuff_attack_down',
        'term': '物攻降低',
        'description': (
            '物攻等级降低。每层 <desc_id=3014>属性增益</>：物攻 -10%。'
            '与<desc_id=9001>物攻增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9016,
        'alias': ['物攻-', 'ATK-', 'attackDown', 'BuffType.attackDown', '物理攻击降低', '物攻等级降低'],
        'icon_path': 'debuff_wugongjiangdi.png',
        'related_uids': ['buff_attack', 'desc_3014'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_magic_attack_down',
        'term': '魔攻降低',
        'description': (
            '魔攻等级降低。每层 <desc_id=3014>属性增益</>：魔攻 -10%。'
            '与<desc_id=9007>魔攻增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9021,
        'alias': ['魔攻-', 'MATK-', 'magicAttackDown', 'BuffType.magicAttackDown', '魔法攻击降低', '魔攻等级降低'],
        'icon_path': 'debuff_mogongjiangdi.png',
        'related_uids': ['buff_magic_attack', 'desc_3014'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_defense_down',
        'term': '物防降低',
        'description': (
            '物防等级降低。每层 <desc_id=3014>属性增益</>：物防 -10%。'
            '与<desc_id=9003>物防增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9018,
        'alias': ['物防-', 'DEF-', 'defenseDown', 'BuffType.defenseDown', '物理防御降低', '物防等级降低'],
        'icon_path': 'debuff_wufangjiangdi.png',
        'related_uids': ['buff_defense', 'desc_3014'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_magic_defense_down',
        'term': '魔防降低',
        'description': (
            '魔防等级降低。每层 <desc_id=3014>属性增益</>：魔防 -10%。'
            '与<desc_id=9008>魔防增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9022,
        'alias': ['魔防-', 'MDEF-', 'magicDefenseDown', 'BuffType.magicDefenseDown', '魔法防御降低', '魔防等级降低'],
        'icon_path': 'debuff_mofangjiangdi.png',
        'related_uids': ['buff_magic_defense', 'desc_3014'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_speed_down',
        'term': '速度降低',
        'description': (
            '速度等级降低。每层 <desc_id=3014>属性增益</>：速度 -10%。'
            '影响出手顺序，速度低者后手行动。'
            '与<desc_id=9011>速度增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9024,
        'alias': ['速度-', 'SPD-', 'speedDown', 'BuffType.speedDown'],
        'icon_path': 'debuff_sudujiangdi.png',
        'related_uids': ['buff_speed', 'desc_3014'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_power_down',
        'term': '技能威力降低',
        'description': (
            '技能威力降低。每层减少固定威力值，直接作用于伤害计算。'
            '与<desc_id=9009>技能威力增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9023,
        'alias': ['威力-', 'powerDown', 'BuffType.powerDown', '伤害降低'],
        'icon_path': 'debuff_jinengweilijiangdi.png',
        'related_uids': ['buff_power', 'desc_3014'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_hit_count_down',
        'term': '连击减少',
        'description': (
            '连击次数降低。每层减少 1 次连击。'
            '影响多段攻击技能的出手次数。'
            '与<desc_id=9004>连击次数增加</>对应。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9019,
        'alias': ['连击-', 'hitCountDown', 'BuffType.hitCountDown', '连击次数减少'],
        'icon_path': 'debuff_lianjijianshao.png',
        'related_uids': ['buff_hit_count'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    {
        'uid': 'debuff_cost_increase',
        'term': '能耗增加',
        'description': (
            '技能能耗增加。每层增加 1 点能耗。'
            '与<desc_id=9002>能耗减少</>对应。'
            '注意：通用技能（如"聚能"）固定 0 能耗，不受此效果影响。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9017,
        'alias': ['能耗+', 'costIncrease', 'BuffType.costIncrease'],
        'icon_path': 'debuff_nenghaozengjia.png',
        'related_uids': ['buff_cost_reduction'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    # ── 以下 5 条 debuff 已合并到 official（merge_custom_into_official.py，2026-07-26）──
    # debuff_poison    (中毒) → desc_1001
    # debuff_burn      (灼烧) → desc_1002
    # debuff_parasite  (寄生) → desc_1008
    # debuff_freeze    (冻结) → desc_1004
    # debuff_menghua   (萌化) → desc_1006
    # 这 5 条 custom 的 description/alias/icon_path/related_uids/display_group 字段
    # 已迁移到对应 official 记录，custom 记录已从数据库删除。
    # 重新执行本脚本不会再插入这些 custom 条目（定义已从此处移除）。

    # ── 先手减益（1 条 — 用户核对 2026-07-26，icon_id=830050，BUFF_CONF 21080181）──
    # 用户在 BuffIcon.webp 切分图中识别为新术语（contact_sheet r9_c1），BUFF_CONF name="先手降低"
    # 注意：BUFF_CONF 中 830050 同时被"先手降低"和"速度降低"引用，但 icon_id 800034 才是"速度降低"的标准图标
    {
        'uid': 'debuff_initiative_down',
        'term': '先手降低',
        'description': (
            '先手值降低。每层先手 -1。'
            '被<desc_id=9006>先手</>抵消。'
            '注意：与<desc_id=9024>速度降低</>不同，'
            '速度降低影响行动顺序的基础数值，先手降低是直接的顺序修正值。'
        ),
        'category': 'mechanic',
        'official_desc_id': 9020,
        'alias': ['先手-', '先手减少', 'initiativeDown', 'BuffType.initiativeDown', '先手值降低'],
        'icon_path': 'debuff_xianshoujiangdi.png',
        'related_uids': ['buff_initiative', 'debuff_speed_down'],
        'display_group': 'debuff',
        'is_real_term': True,
    },
    # ── 以下 13 条 mark 已合并到 official（merge_custom_into_official.py，2026-07-26）──
    # mark_wet       (湿润印记) → desc_1022
    # mark_dragon    (龙噬印记) → desc_1031
    # mark_charge    (蓄势印记) → desc_1030
    # mark_wind      (风起印记) → desc_1027
    # mark_electric  (蓄电印记) → desc_1023
    # mark_photo     (光合印记) → desc_1021
    # mark_attack    (攻击印记) → desc_1018
    # mark_sprout    (萌芽印记) → desc_3012
    # mark_slow      (减速印记) → desc_1032
    # mark_spirit    (降灵印记) → desc_1028
    # mark_meteor    (星陨印记) → desc_1035
    # mark_poison    (中毒印记) → desc_1014
    # mark_thorn     (棘刺印记) → desc_1019
    # 这 13 条 custom 的 description/alias/icon_path/related_uids/display_group 字段
    # 已迁移到对应 official 记录，custom 记录已从数据库删除。
    # 重新执行本脚本不会再插入这些 custom 条目（定义已从此处移除）。
    #
    # 保留的 custom mark 术语（无 official_desc_id，独立保留）：
    # - dark_surge (暗涌印记) — 新增机制，无官方数据提取数据
    # - electric_induction (引电) — 引电视为减益（非印记），见上方定义
]


def ensure_table_exists(cur: sqlite3.Cursor) -> None:
    """确保 term_glossaries 统一表存在（幂等）。

    与 database.dart v45 迁移逻辑一致，使用 CREATE IF NOT EXISTS。
    与 import_term_glossary.py 共用同一表结构。

    v45 表结构：uid（TEXT 主键）+ source 字段区分来源。

    Args:
        cur: SQLite 游标
    """
    cur.execute('''
        CREATE TABLE IF NOT EXISTS "term_glossaries" (
          "uid" TEXT NOT NULL PRIMARY KEY,
          "term" TEXT NOT NULL,
          "description" TEXT NOT NULL DEFAULT '',
          "category" TEXT NOT NULL DEFAULT 'mechanic',
          "source" TEXT NOT NULL,
          "official_desc_id" INTEGER NULL,
          "alias" TEXT NULL,
          "icon_path" TEXT NULL,
          "related_uids" TEXT NULL,
          "display_group" TEXT NOT NULL DEFAULT 'other',
          "is_real_term" BOOLEAN NOT NULL DEFAULT 1,
          "created_at" INTEGER NOT NULL,
          "updated_at" INTEGER NOT NULL
        )
    ''')


def import_to_db(
    conn: sqlite3.Connection,
    terms: list,
    logger: logging.Logger,
) -> tuple:
    """将自定义术语导入数据库（单事务 UPSERT）。

    策略：
    1. 按 uid 检查是否已存在
    2. 不存在 → INSERT（source='custom'，含 display_group 分类 + is_real_term 默认值）
    3. 已存在 → 比较数据是否一致
       - 数据一致 → 跳过（避免无谓写入）
       - 数据不一致 → UPDATE（更新 updated_at）

    display_group 保留策略（v46 新增，v47 修订 2026-07-26）：
    - INSERT：写入计算值（CUSTOM_TERMS 指定值或关键词分类）
    - UPDATE（显式指定 display_group 时）：始终使用显式值（覆盖现有值）
      原因：显式指定代表最新的设计决策（如引电从 mark 改为 debuff），应优先于历史值
    - UPDATE（未显式指定，走自动分类时）：仅当现有值为默认 'other' 时才覆盖；
      非 'other' 保留（用户已手动调整）

    is_real_term 保留策略（v47 新增）：
    - INSERT：写入 CUSTOM_TERMS 指定值（默认 true）
    - UPDATE：始终保留现有值，不覆盖。

    仅操作 source='custom' 的记录，不影响 source='official' 的官方术语。
    全部在单事务中执行，异常自动回滚。

    Args:
        conn: SQLite 连接
        terms: 术语字典列表（来自 CUSTOM_TERMS）
        logger: 日志记录器

    Returns:
        (inserted, updated, unchanged) 三元组
    """
    cur = conn.cursor()
    ensure_table_exists(cur)

    inserted = 0
    updated = 0
    unchanged = 0

    # 当前 UTC 时间戳（秒）
    now_ts = int(datetime.now(timezone.utc).timestamp())

    try:
        with conn:  # 单事务，异常自动 ROLLBACK
            for t in terms:
                # JSON 数组字段序列化
                alias_json = json.dumps(t['alias'], ensure_ascii=False) if t['alias'] else None
                related_json = (
                    json.dumps(t['related_uids'], ensure_ascii=False)
                    if t['related_uids'] else None
                )

                # 展示分组：优先使用 CUSTOM_TERMS 中的手动指定值，
                # 未指定时使用关键词自动分类
                computed_dg = t.get('display_group') or get_display_group(
                    t['term'], t['description'],
                )
                # 是否显式指定 display_group（区分显式指定 vs 自动分类）
                has_explicit_dg = bool(t.get('display_group'))

                # 是否真实名词：自定义术语默认 true（均为 PVP 机制）
                is_real_term = t.get('is_real_term', True)

                # 检查是否已存在（按 uid 查找，含 display_group 和 is_real_term）
                cur.execute(
                    'SELECT term, description, category, official_desc_id, '
                    'alias, icon_path, related_uids, display_group, is_real_term '
                    'FROM term_glossaries WHERE uid = ?',
                    (t['uid'],),
                )
                existing = cur.fetchone()

                # 准备新值元组（用于比较和写入，不含 display_group/is_real_term/source/时间戳）
                new_vals = (
                    t['term'],
                    t['description'],
                    t['category'],
                    t['official_desc_id'],
                    alias_json,
                    t['icon_path'],
                    related_json,
                )

                if existing is None:
                    # INSERT：新增条目
                    # 列顺序：uid, term, description, category, official_desc_id,
                    #         alias, icon_path, related_uids, display_group,
                    #         is_real_term, source, created_at, updated_at
                    cur.execute('''
                        INSERT INTO term_glossaries
                        (uid, term, description, category, official_desc_id,
                         alias, icon_path, related_uids, display_group,
                         is_real_term, source, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ''', (
                        t['uid'], *new_vals, computed_dg, is_real_term,
                        'custom', now_ts, now_ts,
                    ))
                    inserted += 1
                else:
                    # existing 前 7 项为比较字段，第 8 项为 display_group，第 9 项为 is_real_term
                    existing_compare = existing[:7]
                    existing_dg = existing[7]

                    # display_group 保留策略（v47 修订 2026-07-26）：
                    # - 显式指定 display_group 时：始终使用显式值（覆盖现有值）
                    #   原因：显式指定代表最新设计决策（如引电从 mark 改为 debuff）
                    # - 未显式指定（走自动分类）时：仅当现有值为 'other' 时覆盖；
                    #   非 'other' 保留（用户已手动调整）
                    if has_explicit_dg:
                        dg_to_write = computed_dg
                    else:
                        dg_to_write = (
                            computed_dg if existing_dg == 'other' else existing_dg
                        )

                    # is_real_term 保留策略：始终保留现有值，不覆盖。
                    # is_real_term 不参与一致性比较，不触发无谓 UPDATE。

                    # 比较数据是否一致（compare 字段 + display_group 是否需变更）
                    if existing_compare != new_vals or existing_dg != dg_to_write:
                        # UPDATE：数据变化才更新（更新 updated_at）
                        # 注意：不更新 is_real_term（保留用户手动标记）
                        cur.execute('''
                            UPDATE term_glossaries SET
                            term = ?, description = ?, category = ?,
                            official_desc_id = ?, alias = ?, icon_path = ?,
                            related_uids = ?, display_group = ?, updated_at = ?
                            WHERE uid = ?
                        ''', (*new_vals, dg_to_write, now_ts, t['uid']))
                        updated += 1
                    else:
                        unchanged += 1
    except Exception:
        # with conn 上下文管理器已自动 ROLLBACK
        raise

    return inserted, updated, unchanged


def main():
    parser = argparse.ArgumentParser(
        description='导入项目自定义术语到 term_glossaries 统一表（source=custom）',
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认：{DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='只打印不写入数据库',
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='详细日志模式（输出每条术语的导入状态）',
    )
    args = parser.parse_args()

    # 日志配置
    log_level = logging.DEBUG if args.verbose else logging.INFO
    logging.basicConfig(
        level=log_level,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger(__name__)

    start_time = datetime.now()
    logger.info('═══ 项目自定义术语导入工具启动（v45 统一表，source=custom）═══')
    logger.info(f'数据库: {args.db}')
    logger.info(f'模式: {"DRY-RUN（只打印）" if args.dry_run else "写入数据库"}')
    logger.info(f'待导入术语: {len(CUSTOM_TERMS)} 条')

    # verbose 模式：打印每条术语
    if args.verbose:
        logger.debug('═══ 术语详情 ═══')
        for t in CUSTOM_TERMS:
            related = t['related_uids'] or []
            logger.debug(
                f'  uid="{t["uid"]}"  '
                f'category={t["category"]:<10}  '
                f'term="{t["term"]}"  '
                f'related={related}'
            )

    # dry-run 模式：只打印不写入
    if args.dry_run:
        logger.info(f'[DRY-RUN] 共 {len(CUSTOM_TERMS)} 条术语，未写入数据库')
        elapsed = (datetime.now() - start_time).total_seconds()
        logger.info(f'═══ 完成（dry-run），耗时 {elapsed:.2f}s ═══')
        return

    # 写入数据库
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    logger.info('开始写入数据库（source=custom）...')
    conn = sqlite3.connect(args.db)
    try:
        inserted, updated, unchanged = import_to_db(conn, CUSTOM_TERMS, logger)
    finally:
        conn.close()

    logger.info(f'导入完成: 新增 {inserted} 条, 更新 {updated} 条, 未变化 {unchanged} 条')

    elapsed = (datetime.now() - start_time).total_seconds()
    logger.info(f'═══ 完成，总耗时 {elapsed:.2f}s ═══')


if __name__ == '__main__':
    main()
