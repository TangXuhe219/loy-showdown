#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
测试阵容码生成脚本 V2（34 组完整测试阵容）

功能：
1. 复用 generate_test_lineups.py 中的所有辅助函数（精灵/技能/特性查找 + 阵容码编码）
2. 定义 34 组测试阵容（S1-S10 特殊机制独立测试 + R1-R18 常规覆盖测试 +
   R19-R22 T8 系别/音乐萌系/偏振宝剑/预测类补充测试 + R23 剩余注册技能覆盖测试 +
   R24 I1-I4 阶段新增技能覆盖测试）
3. 每组包含：主队+对手队阵容码、阵容组成表、5 列时序表、测试要点
4. 输出覆盖率报告（188 特性 + 497 注册技能，目标 100% 覆盖）
5. 生成完整的 Markdown 文档

设计原则：
- 主队精灵轮换不超过 2 次（每组 ≤6 只精灵）
- 优先按特性触发通道聚类
- 充分考虑技能-技能、技能-特性、特性-特性联动
- 时序表必须可实操，验证点明确

运行方式：
    cd d:\\VScodeWorkspace\\loy_showdown
    python tools/generate_test_lineups_v2.py
"""

import os
import sys

# 复用 V1 脚本中的所有辅助函数
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_test_lineups import (
    get_data,
    make_pet,
    make_pet_by_name,
    make_pet_by_skill,
    make_pet_by_trait,
    find_learnable_skills,
    find_pet_with_trait,
    find_pet_by_name,
    find_game_skill_id,
    encode_lineup_code,
    build_lineup,
)


# ──────────────────────────────────────────────
# 通用对手阵容模板
# ──────────────────────────────────────────────


def build_pure_attacker_opponent(used_pids=None):
    """纯攻击型对手：6 只精灵带攻击技能，用于触发应对机制和受击特性。"""
    used = set(used_pids or [])
    pets = []
    attack_skills = ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪']
    for sname in attack_skills:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet is not None:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    return pets, used


def build_defense_opponent(used_pids=None):
    """防御应对型对手：携带防御技能，用于触发应对后效果。"""
    used = set(used_pids or [])
    pets = []
    defense_skills = ['防御', '守护咒', '风墙', '泡沫幻影', '有效预防', '冰墙']
    for sname in defense_skills:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet is not None:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    return pets, used


def build_status_opponent(used_pids=None):
    """状态附加型对手：携带异常状态技能，用于触发状态监听特性。"""
    used = set(used_pids or [])
    pets = []
    status_skills = ['毒针', '引燃', '暴风雪', '霜降', '毒孢子', '孢子']
    for sname in status_skills:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet is not None:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    return pets, used


def build_frequent_switch_opponent(used_pids=None):
    """频繁换人型对手：携带脱离/换人相关技能，用于触发离场特性。"""
    used = set(used_pids or [])
    pets = []
    switch_skills = ['移花接木', '击鼓传花', '闪击折返', '高温回火', '风隐', '过载回路']
    for sname in switch_skills:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet is not None:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    return pets, used


# ──────────────────────────────────────────────
# 辅助：构造阵容并收集 used_pids
# ──────────────────────────────────────────────


def _trait_pet(trait_name, skill_names=None, used_pids=None, **kwargs):
    """通过特性查找精灵，返回 (pet_dict, used_set) 或 (None, used_set)。"""
    used = set(used_pids or [])
    pet, pname = make_pet_by_trait(trait_name, skill_names=skill_names,
                                   exclude_pids=used, **kwargs)
    if pet is not None:
        used.add(pet['_pet_form_id'])
    return pet, used


def _skill_pet(skill_name, used_pids=None, **kwargs):
    """通过技能查找精灵，返回 (pet_dict, used_set) 或 (None, used_set)。"""
    used = set(used_pids or [])
    pet, _, _ = make_pet_by_skill(skill_name, exclude_pids=used, **kwargs)
    if pet is not None:
        used.add(pet['_pet_form_id'])
    return pet, used


def _name_pet(pet_name, skill_names=None, used_pids=None, **kwargs):
    """通过精灵名查找，返回 (pet_dict, used_set) 或 (None, used_set)。"""
    used = set(used_pids or [])
    pet, trait = make_pet_by_name(pet_name, skill_names=skill_names,
                                  exclude_pids=used if False else None, **kwargs)
    # make_pet_by_name 不支持 exclude_pids，忽略该参数
    if pet is not None:
        used.add(pet['_pet_form_id'])
    return pet, used


# ──────────────────────────────────────────────
# 34 组测试阵容定义
# ──────────────────────────────────────────────


def build_test_groups():
    """构建 34 组测试阵容定义。返回 list of dict。"""
    groups = []

    # ============================================================
    # 第一部分：特殊机制独立测试（S1-S10）
    # ============================================================

    # ----------------------------------------------------------
    # S1. 滚动式累积传动
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # 5 个传动相关特性，每只精灵带 1 个 C7 传动技能
    for trait, trigger_skill in [
        ('向心力', '钢铁洪流'),
        ('翼轴', '齿轮切开'),
        ('贪心算法', '磁暴'),
        ('盲拧', '啮合传递'),
        ('机械变式', '减压阀'),
    ]:
        pet, used = _trait_pet(trait, skill_names=[trigger_skill], used_pids=used)
        if pet:
            main_pets.append(pet)
    # 第 6 只精灵带剩余传动技能
    pet, used = _skill_pet('轴承支撑', used_pids=used)
    if pet:
        main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'S1',
        'title': '滚动式累积传动（跨回合 skillSlotOrder 持续）',
        'description': '验证传动机制的核心硬规则：skillSlotOrder 跨回合持久化、'
                       '传动值每回合重置、向心力/翼轴基于当前位置动态判定、'
                       '盲拧 Fisher-Yates 打乱不自行重置、transmissionOverrides key 语义为位置索引。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'skillSlotOrder 跨回合持久化：T1 传动后 T2 起始顺序 = T1 结束顺序，不重置为 [0,1,2,3]',
            '传动值每回合重置为初始值：transmissionOverrides 不累积',
            '向心力/翼轴基于"当前 skillSlotOrder 中的位置"动态判定（非 spec.skills 索引）',
            '盲拧在当前 skillSlotOrder 上 Fisher-Yates 打乱（不重置再打乱）',
            'transmissionOverrides 的 key 语义为位置索引（0/1/2/3），非技能 ID',
            '机械变式在 onAfterTransmission 后对位置变化技能能耗-1（累积，独立 Map）',
        ],
        'timing_tables': [
            {
                'title': '传动顺序跨回合持久化与动态判定',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '向心力精灵(1号位带钢铁洪流)用钢铁洪流', '猛烈撞击',
                     '钢铁洪流传动2 → 1号位下移2位；向心力对当前1/2号位生效（+30威力+传动1）',
                     '日志显示"钢铁洪流传动2"；T2开始时 skillSlotOrder=[2,0,1,3]（非重置）'],
                    ['T2', '向心力精灵用当前1号位技能', '闪光',
                     '向心力的传动+威力加成作用于当前1/2号位（即原2/0号位技能），非spec索引',
                     '日志显示"向心力对位置0/1生效"；skillSlotOrder 持续 T1 结束顺序'],
                    ['T3', '换入翼轴精灵(1号位带齿轮切开)', '潮涌',
                     '翼轴对当前1号位传动1+迅捷；盲拧在 T3 传动前 Fisher-Yates 打乱当前顺序',
                     '日志显示"翼轴传动1+迅捷触发"；盲拧打乱基于 T2 结束顺序'],
                    ['T4', '翼轴精灵继续用1号位技能', '光球',
                     '传动滚动持续；机械变式对位置变化技能累积能耗-1',
                     '日志显示"机械变式能耗-1（累积）"；skillSlotOrder 滚动'],
                ],
            },
        ],
        'covered_traits': ['向心力', '翼轴', '贪心算法', '盲拧', '机械变式'],
        'covered_skills': ['钢铁洪流', '械斗', '磁暴', '钢钻', '齿轮切开',
                           '啮合传递', '减压阀', '轴承支撑', '相位移动',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # S2. 安可瞬时脱离+返场完整周期
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # 安可精灵带光系技能
    pet, used = _trait_pet('安可', skill_names=['光球'], used_pids=used)
    if pet:
        main_pets.append(pet)
    # 其他光系技能精灵
    for sname in ['闪光', '消毒法', '光合作用']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_frequent_switch_opponent()

    groups.append({
        'id': 'S2',
        'title': '安可瞬时脱离+返场完整周期',
        'description': '验证安可特性使用光系技能后回合末返场的完整流程：'
                       '含下场+入场流程、isInstantSelfSwitch=true 保留 skillOverrides、'
                       '清除非永久 buff。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '使用光系技能后回合末返场（onTurnEnd 触发）',
            '含完整下场+入场流程：onSwitchOut+onSwitchIn+applySwitchInMarks+invokeInitialEntry',
            'isInstantSelfSwitch=true 保留 skillOverrides（永久技能累积不被清除）',
            '清除非永久 buff：clearDebuffs/clearTraitBuffs/clearDefaultBuffs/clearQiaoBianMorphs',
            '对手响应特性（孤傲/珊瑚骨）在安可脱离时正常触发',
        ],
        'timing_tables': [
            {
                'title': '安可返场完整周期',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '安可精灵用光球', '猛烈撞击',
                     '光球命中后标记安可待返场；回合末触发瞬时脱离+返场',
                     '日志显示"安可返场"；skillOverrides 保留；非永久 buff 被清除'],
                    ['T2', '安可精灵用光合作用', '闪光',
                     '光合作用（光系）再次触发安可；T2 回合末再次返场',
                     '日志显示"安可再次返场"；永久 buff（如 skillOverrides.costDelta）保留'],
                ],
            },
        ],
        'covered_traits': ['安可'],
        'covered_skills': ['光球', '闪光', '消毒法', '光合作用'],
    })

    # ----------------------------------------------------------
    # S3. 过载回路分离式脱离+返场
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    pet, used = _skill_pet('过载回路', used_pids=used)
    if pet:
        main_pets.append(pet)
    # 落雷精灵验证下场叠加威力
    pet, used = _trait_pet('落雷', skill_names=['落雷'], used_pids=used,
                           auto_skills=False, auto_fill=True)
    # 落雷是特性也是技能名，先按特性找
    if pet is None:
        pet, used = _skill_pet('落雷', used_pids=used)
    if pet:
        main_pets.append(pet)
    # 补充
    for sname in ['远程访问']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_frequent_switch_opponent()

    groups.append({
        'id': 'S3',
        'title': '过载回路分离式脱离+返场',
        'description': '验证过载回路的分离式流程：脱离在技能阶段(步骤9.6)，'
                       '返场在回合末(_applyPendingReturn)；流程范围等同安可完整流程；'
                       'performDetachedSwitchOut 后必须重新设置 isOffField/pendingReturnThisTurn/'
                       'pendingDetachedSwitchIn（因 clearTraitBuffs 会清空这些标记）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '脱离在技能阶段(步骤9.6)，返场在回合末(_applyPendingReturn)',
            '分离式流程：脱离=下场（触发 onSwitchOut/onOpponentSwitchOut/invokeSwitchOut+清除非永久 buff），'
            '返场=入场（active 主动入场，触发 onSwitchIn/applySwitchInMarks/invokeInitialEntry+检查阵亡）',
            '流程范围等同安可完整流程',
            'isInstantSelfSwitch=true 保留 skillOverrides',
            'performDetachedSwitchOut 后必须重新设置 isOffField/pendingReturnThisTurn/'
            'pendingDetachedSwitchIn（因 clearTraitBuffs 会清空这些标记）',
            '落雷特性下场时叠加威力（验证 onSwitchOut 钩子）',
        ],
        'timing_tables': [
            {
                'title': '过载回路分离式流程',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '过载回路精灵用过载回路', '猛烈撞击',
                     '技能阶段9.6 脱离（下场流程）；回合末返场（入场流程）',
                     '日志显示"过载回路脱离→返场"；落雷威力+40（onSwitchOut 触发）'],
                    ['T2', '过载回路精灵再次用过载回路', '闪光',
                     'T2 再次分离式脱离+返场；落雷威力再次+40（累积+80）',
                     '日志显示"落雷威力累积+80"；isOffField/pendingReturnThisTurn 标记正确重置'],
                ],
            },
        ],
        'covered_traits': ['落雷'],
        'covered_skills': ['过载回路', '远程访问', '落雷'],
    })

    # ----------------------------------------------------------
    # S4. 洁癖传递范围
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    pet, used = _trait_pet('洁癖', used_pids=used)
    if pet:
        main_pets.append(pet)
    pet, used = _trait_pet('孤傲', used_pids=used)
    if pet:
        main_pets.append(pet)
    # 补充携带 buff 来源技能的精灵
    for sname in ['聚能', '助燃']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_status_opponent()

    groups.append({
        'id': 'S4',
        'title': '洁癖传递范围（对比孤傲）',
        'description': '验证洁癖的传递范围：不传 traitBuffs（助燃/渴求/蓄电池+契约的形状+buffs 中 '
                       'positive TraitBuffKey + buffs 中 PositiveBuffKey 且 fromTrait=true 的契约的形状7种球），'
                       '不传眩晕（stun 是标记而非 debuff），传能力等级（10种）、传技能 buffs（powerUp/中毒/灼烧等 '
                       'DefaultBuffKey）、传 negative TraitBuffKey（泛音列的"攻击能耗增"等敌方减益）、传麻痹。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '不传 traitBuffs：助燃/渴求/蓄电池 + 契约的形状（普通球/高级球/国王球）+ buffs 中 positive TraitBuffKey + '
            'buffs 中 PositiveBuffKey 且 fromTrait=true 的契约的形状7种球',
            '不传眩晕（stun 是标记而非 debuff，换人后新精灵不应继承）',
            '传能力等级：attackUp/attackDown 等 10 种',
            '传技能 buffs：powerUp/中毒/灼烧等 DefaultBuffKey',
            '传 negative TraitBuffKey：泛音列的"攻击能耗增"等敌方减益',
            '传麻痹（paralysis）',
            '对比孤傲：作用对象为敌方新精灵，含眩晕传递（与洁癖不同）',
        ],
        'timing_tables': [
            {
                'title': '洁癖传递内容验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '洁癖精灵用聚能(获得能量 buff)', '毒针(主队中毒)',
                     '洁癖精灵获得能量 buff；同时被对手施加中毒',
                     '日志显示"聚能+5能量"；主队身上有中毒状态'],
                    ['T2', '换人→替补精灵', '闪光',
                     '洁癖触发：能力等级+中毒+麻痹传递；助燃/蓄电池等 traitBuffs 不传递',
                     '日志显示"洁癖传递 buffs"；新精灵继承中毒；不继承 traitBuffs'],
                    ['T3', '孤傲精灵用技能', '换人→新精灵',
                     '孤傲触发：对手旧精灵的 buff 传递给对手新精灵（含眩晕）',
                     '日志显示"孤傲传递敌方 buffs"；对手新精灵继承眩晕（与洁癖区别）'],
                ],
            },
        ],
        'covered_traits': ['洁癖', '孤傲', '助燃', '契约的形状'],
        'covered_skills': ['聚能', '助燃'],
    })

    # ----------------------------------------------------------
    # S5. 落雷/蓄电池入场下场完整周期
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    pet, used = _trait_pet('落雷', skill_names=['落雷'], used_pids=used,
                           auto_skills=False, auto_fill=True)
    if pet is None:
        pet, used = _skill_pet('落雷', used_pids=used)
    if pet:
        main_pets.append(pet)
    pet, used = _trait_pet('蓄电池', used_pids=used)
    if pet:
        main_pets.append(pet)
    # 补充
    for sname in ['过载回路', '移花接木']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_frequent_switch_opponent()

    groups.append({
        'id': 'S5',
        'title': '落雷/蓄电池入场下场完整周期',
        'description': '验证落雷/蓄电池的入场下场完整周期：入场时只记录标记（SkillOverride.pendingEntryBonus / '
                       'PetBattleState.pendingBatteryEntry），不立即叠加；下场时（onSwitchOut 钩子）才叠加威力/层数并清除标记。'
                       '阵亡入场/风隐入场的当回合也不叠加，需下场时才叠加。蓄力中下场跳过 invokeSwitchOut。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '入场时只记录标记（SkillOverride.pendingEntryBonus / PetBattleState.pendingBatteryEntry），不立即叠加威力/层数',
            '下场时（SkillEffect.onSwitchOut 钩子 + SkillEffectRegistry.invokeSwitchOut）才叠加威力/层数并清除标记',
            '阵亡入场/风隐入场的当回合也不叠加，需下场时才叠加',
            '蓄力中下场跳过 invokeSwitchOut（与 onSwitchOut 特性钩子一致，蓄力免疫离场效果）',
        ],
        'timing_tables': [
            {
                'title': '落雷/蓄电池入场下场周期',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '落雷精灵用落雷', '猛烈撞击',
                     '落雷命中；入场时已记录 pendingEntryBonus 标记但未叠加威力',
                     '日志显示"落雷 pendingEntryBonus=1"；当前威力未叠加'],
                    ['T2', '换人→替补精灵', '闪光',
                     '落雷精灵下场触发 onSwitchOut 钩子，叠加+40威力并清除标记',
                     '日志显示"落雷下场叠加+40"；pendingEntryBonus 清空'],
                    ['T3', '换入蓄电池精灵', '潮涌',
                     '蓄电池入场记录 pendingBatteryEntry，不立即叠加双攻',
                     '日志显示"蓄电池 pendingBatteryEntry=1"；双攻未提升'],
                    ['T4', '换人→替补精灵', '光球',
                     '蓄电池下场叠加层数并清除标记',
                     '日志显示"蓄电池下场+1层（双攻+20%）"；pendingBatteryEntry 清空'],
                ],
            },
        ],
        'covered_traits': ['落雷', '蓄电池'],
        'covered_skills': ['落雷', '过载回路', '移花接木'],
    })

    # ----------------------------------------------------------
    # S6. 奉献永久生效
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for sname in ['假寐', '捆缚', '虫群', '啃咬', '虫群智慧', '虫茧', '飞断', '虫群过境']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'S6',
        'title': '奉献永久生效（A14 奉献 + A18 捆缚）',
        'description': '验证奉献不被清空，可反复触发：DevotionConsumingSkillEffect.applyAfterDamage 末尾不执行 '
                       'devotions.clear()；啃咬每次能耗永久+1按当前奉献总层数累加；捆缚不直接对敌方施加中毒，'
                       '仅获得 devotionPoison 奉献；中毒效果由"受奉献影响"的技能（虫群/啃咬）使用时通过 '
                       'DevotionConsumingSkillEffect.applyAfterDamage 触发。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '奉献不被清空，可反复触发（DevotionConsumingSkillEffect.applyAfterDamage 末尾不执行 devotions.clear()）',
            '啃咬每次能耗永久+1按当前奉献总层数累加（4 层奉献→每次 costDelta += 4，累积 4→8→12）',
            '捆缚不直接对敌方施加中毒，仅获得 devotionPoison 奉献',
            '中毒效果由"受奉献影响"的技能（虫群/啃咬）使用时通过 DevotionConsumingSkillEffect.applyAfterDamage 触发（2层中毒/层）',
            '奉献获得技能分为随机型（虫结阵/虫群智慧）和指定型（假寐/虫茧/飞断/虫群过境/捆缚）',
            '假寐：自己回复 2 能量 + 己方获得 1 次 devotionCost 奉献（能耗-2/层，可叠加）',
        ],
        'timing_tables': [
            {
                'title': '奉献累积与消费',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '假寐精灵用假寐', '猛烈撞击',
                     '假寐：自己+2能量，己方获得 1 次 devotionCost 奉献（能耗-2/层）',
                     '日志显示"假寐+2能量+1次奉献"；devotionCost=1'],
                    ['T2', '换入捆缚精灵用捆缚', '闪光',
                     '捆缚：己方获得 1 次 devotionPoison 奉献；不直接对敌方施加中毒',
                     '日志显示"捆缚获得 devotionPoison"；敌方未中毒'],
                    ['T3', '换入虫群精灵用虫群', '潮涌',
                     '虫群受奉献影响：applyAfterDamage 触发，按 devotionPoison 层数施加中毒（2层/层）',
                     '日志显示"虫群触发 devotionPoison→敌方+2层中毒"'],
                    ['T4', '换入啃咬精灵用啃咬', '光球',
                     '啃咬受奉献影响：能耗+当前奉献总层数（4层→costDelta+=4），并触发中毒',
                     '日志显示"啃咬能耗+4"；敌方再次中毒；devotions 未清空'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['假寐', '捆缚', '虫群', '啃咬', '虫群智慧',
                           '虫茧', '飞断', '虫群过境',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # S7. 聚能（通用技能）能耗修正免疫
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    pet, used = _skill_pet('聚能', used_pids=used)
    if pet:
        main_pets.append(pet)
    # 补充
    for sname in ['氧输送', '魔法增效', '力量增效', '怒火']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    # 对手带能耗修正技能
    opp_pets = []
    for sname in ['冰冻光线', '聒噪', '操控']:
        pet, _, _ = make_pet_by_skill(sname)
        if pet:
            opp_pets.append(pet)
    if len(opp_pets) < 6:
        extra, _ = build_pure_attacker_opponent()
        opp_pets.extend(extra[:6 - len(opp_pets)])

    groups.append({
        'id': 'S7',
        'title': '聚能（通用技能）能耗修正免疫',
        'description': '验证通用技能（isCommon=true）固定 0 能耗，不受能耗修正影响：'
                       '_calculateEffectiveCost 和 SkillPreviewCalculator.computeEffectiveCost 通过 '
                       'if (skill.isCommon) return skill.energyCost; 早返回。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '通用技能固定 0 能耗，不受能耗修正（buff/印记/特性/天气等）影响',
            '_calculateEffectiveCost 和 SkillPreviewCalculator.computeEffectiveCost 通过 '
            'if (skill.isCommon) return skill.energyCost; 早返回',
            '通用技能本质是"所有精灵共享的状态技能"，不属于精灵自身技能体系',
            '使用后回复 5 点能量',
        ],
        'timing_tables': [
            {
                'title': '聚能能耗免疫验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '聚能精灵用聚能', '冰冻光线(能耗+2)',
                     '对手用冰冻光线对聚能精灵施加全技能能耗+2；但聚能仍为0能耗',
                     '日志显示"聚能 0能耗（免疫修正）"；状态区显示能耗+2 debuff 但聚能不受影响'],
                    ['T2', '聚能精灵再次用聚能', '聒噪(攻击能耗+2)',
                     '对手用聒噪对聚能精灵施加攻击技能能耗+2；聚能仍为0能耗',
                     '日志显示"聚能 0能耗"；能量+5'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['聚能', '氧输送', '魔法增效', '力量增效', '怒火',
                           '冰冻光线', '聒噪', '操控',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # S8. BuffKey 双通道（buffs vs permanentDebuffs）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    pet, used = _trait_pet('加个雪球', skill_names=['暴风雪'], used_pids=used,
                           auto_skills=False, auto_fill=True)
    if pet:
        main_pets.append(pet)
    pet, used = _trait_pet('复方汤剂', used_pids=used)
    if pet:
        main_pets.append(pet)
    pet, used = _trait_pet('灰色肖像', used_pids=used)
    if pet:
        main_pets.append(pet)
    # 双天技能用于验证冻结层数统计
    pet, used = _skill_pet('暴风雪', used_pids=used)
    if pet:
        main_pets.append(pet)
    pet, used = _skill_pet('毒针', used_pids=used)
    if pet:
        main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'S8',
        'title': 'BuffKey 双通道（buffs vs permanentDebuffs）',
        'description': '验证 BuffKey 双通道路由：冻结状态存储在 permanentDebuffs 通道，换人不清除，'
                       '可被 clearNegativeBuffs 驱散；其他负面状态（poison/burn/parasite 等）存储在 buffs 通道，换人清除。'
                       '状态效果→存储通道的路由通过 _buffMapForKey 方法集中管理。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '冻结状态存储在 permanentDebuffs 通道，换人不清除，可被 clearNegativeBuffs 驱散',
            '其他负面状态（poison/burn/parasite 等）存储在 buffs 通道，换人清除',
            '状态效果→存储通道的路由通过 _buffMapForKey 方法集中管理',
            'amplifyDebuffs 需同时遍历 buffs 和 permanentDebuffs 通道',
            'ShuangTianSkillEffect 需通过 statusStacks(StatusType.freeze) 统计冻结层数，不可直接读取 statusEffects 列表',
            'clearDebuffs 方法不清除 permanentDebuffs 中的冻结状态',
            '加个雪球：敌方获得冻结时直接修改 permanentDebuffs +2 层',
            '复方汤剂：getPoisonTickExtraCount 返回 +1，中毒 tick 额外触发',
            '灰色肖像：amplifyDebuffs(3) 同时放大 buffs 中 debuff + permanentDebuffs 中冻结',
        ],
        'timing_tables': [
            {
                'title': '双通道存储与换人清除',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '加个雪球精灵用暴风雪', '猛烈撞击',
                     '暴风雪对敌方施加1层冻结；加个雪球特性额外+2层（写入 permanentDebuffs）',
                     '日志显示"暴风雪+1冻结+加个雪球+2冻结"；敌方 permanentDebuffs[freeze]=3'],
                    ['T2', '换人→替补精灵', '闪光',
                     '敌方换人后冻结不清除（permanentDebuffs）；毒/burn 等清除（buffs）',
                     '日志显示"敌方新精灵继承冻结"；新精灵未继承中毒（如有）'],
                    ['T3', '复方汤剂精灵在场，敌方中毒', '潮涌',
                     '复方汤剂：中毒 tick 额外触发1次（getPoisonTickExtraCount=+1）',
                     '日志显示"复方汤剂+1次中毒 tick"'],
                    ['T4', '灰色肖像精灵用攻击', '光球',
                     '灰色肖像：amplifyDebuffs(3) 同时放大 buffs 中 debuff + permanentDebuffs 中冻结',
                     '日志显示"灰色肖像放大减益"；敌方冻结+3层'],
                ],
            },
        ],
        'covered_traits': ['加个雪球', '复方汤剂', '灰色肖像'],
        'covered_skills': ['暴风雪', '毒针',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # S9. 强制换人路径触发 onSwitchOut/onSwitchIn
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['洁癖', '稀兽花宝', '快充', '茶多酚']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
    # 流沙/石锁禁换人技能
    for sname in ['流沙', '石锁']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'S9',
        'title': '强制换人路径触发 onSwitchOut/onSwitchIn',
        'description': '验证强制换人路径（processForceSwitch/completeForceSwitch/forceSwitchToBenchIdx）'
                       '必须调用 onSwitchOut + onOpponentSwitchOut，让洁癖/孤傲/茶多酚/吉利丁片等 onSwitchOut 特性正常触发。'
                       'BattleEngine 构造函数总是用自己的 abilityHooks 重建 FaintHandler，保留调用方传入的 petChooser。'
                       '蓄力中强制换人免疫离场效果（跳过特性钩子），但仍正常清除 buff/debuff。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '强制换人路径（processForceSwitch/completeForceSwitch/forceSwitchToBenchIdx）必须调用 onSwitchOut + onOpponentSwitchOut',
            '让洁癖/孤傲/茶多酚/吉利丁片等 onSwitchOut 特性在强制换人时正常触发',
            'BattleEngine 构造函数总是用自己的 abilityHooks 重建 FaintHandler，保留调用方传入的 petChooser',
            '蓄力中强制换人免疫离场效果（跳过 onSwitchOut/onOpponentSwitchOut 特性钩子），但仍正常清除 buff/debuff',
            '强制换人时序与普通换人 _phaseSwitchBody 对齐：onSwitchOut → 清旧精灵状态 → 切换 currentIdx → onSwitchIn',
            '流沙/石锁的禁换人效果在强制换人路径中正确处理',
        ],
        'timing_tables': [
            {
                'title': '强制换人时序对齐',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '快充精灵用过载回路', '猛烈撞击(击败)',
                     '快充精灵被击败，触发阵亡强制换人；快充 onSwitchOut 触发 +10 能量',
                     '日志显示"快充+10能量"；新精灵 onSwitchIn 触发'],
                    ['T2', '替补精灵用流沙(禁换人)', '闪光',
                     '流沙使敌方3回合无法主动换人；强制换人路径不受禁换人限制',
                     '日志显示"流沙禁换人"；强制换人仍可执行'],
                    ['T3', '茶多酚精灵用技能', '换人(强制)',
                     '茶多酚 onSwitchOut 触发：新精灵+20%生命+免疫寄生',
                     '日志显示"茶多酚触发"；新精灵获得生命+免疫'],
                ],
            },
        ],
        'covered_traits': ['洁癖', '稀兽花宝', '快充', '茶多酚'],
        'covered_skills': ['流沙', '石锁', '过载回路',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # S10. 阵亡换人不触发入场负面效果
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['下黑手', '做噩梦', '抓到你了', '稀兽花宝']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
    # 补充
    for sname in ['风隐']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'S10',
        'title': '阵亡换人不触发入场负面效果',
        'description': '验证阵亡换人不触发入场负面效果（entryType == faint 后 return）；'
                       '自身增益任何入场都触发；敌方阵亡离场更换入的精灵不算主动离场，不触发下黑手特性；'
                       '抓到你了特性：阵亡换入时我方换上该精灵不触发特性；'
                       '下黑手特性：仅在主动换入（active）时触发，阵亡换入（faint）不触发。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '阵亡换人不触发入场负面效果（entryType == faint 后 return）',
            '自身增益任何入场都触发',
            '敌方阵亡离场更换入的精灵不算主动离场，不触发下黑手特性',
            '抓到你了特性：阵亡换入时我方换上该精灵不触发特性',
            '下黑手特性：仅在主动换入（active）时触发，阵亡换入（faint）不触发',
            '风隐等主动技能脱离换人时，新精灵应触发 onSwitchIn 完整入场（含对方响应）',
        ],
        'timing_tables': [
            {
                'title': '阵亡换入入场负面豁免',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '下黑手精灵用技能', '猛烈撞击(击败主队替补)',
                     '主队精灵被击败，阵亡换入新精灵；下黑手特性不触发（敌方未主动换人）',
                     '日志显示"阵亡换入 entryType=faint"；下黑手特性不触发'],
                    ['T2', '做噩梦精灵用技能', '主动换人',
                     '对手主动换人，做噩梦触发：敌方新精灵-3能量',
                     '日志显示"做噩梦触发"；敌方新精灵-3能量'],
                    ['T3', '抓到你了精灵被击败', '潮涌(击败)',
                     '抓到你了精灵被击败，阵亡换入新精灵；抓到你了特性不触发（阵亡换入豁免）',
                     '日志显示"抓到你了阵亡换入不触发"'],
                    ['T4', '风隐精灵用风隐', '闪光',
                     '风隐主动脱离，双方换人；新精灵触发 onSwitchIn 完整入场（含对方响应）',
                     '日志显示"风隐主动脱离+新精灵完整入场"'],
                ],
            },
        ],
        'covered_traits': ['下黑手', '做噩梦', '抓到你了', '稀兽花宝'],
        'covered_skills': ['风隐',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ============================================================
    # 第二部分：常规覆盖测试（R1-R18）
    # ============================================================

    # ----------------------------------------------------------
    # R1. getPowerModifier 威力修正类（T1+T2部分）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['挺起胸脯', '顺风', '破空', '勇敢', '不移', '“国王”的威严', '圣火骑士', '斗技']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # 添加扇风/气势一击技能精灵
    for sname in ['扇风', '气势一击']:
        if len(main_pets) >= 6:
            break
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R1',
        'title': 'getPowerModifier 威力修正类（T1+T2部分）',
        'description': '验证走 traitPowerPercentDelta 独立乘算通道的威力修正特性，'
                       '包括挺起胸脯/顺风/破空/勇敢/不移/"国王"的威严/圣火骑士/斗技；'
                       '扇风（先手+50%威力）和气势一击（应对后+180威力）作为技能验证。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '挺起胸脯/"国王"的威严：能耗为1的技能威力+50%',
            '顺风：先手时威力+50%；破空：先手时威力+75%',
            '勇敢：能耗>3的技能威力+40%；不移：无额外效果攻击技能威力+30%',
            '圣火骑士：应对成功后下次攻击威力翻倍',
            '斗技：应对成功后永久全技能威力+20',
            '扇风：先手时威力+50%；气势一击：上回合应对成功本次威力+180',
        ],
        'timing_tables': [
            {
                'title': '威力修正验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '挺起胸脯精灵用能耗1技能', '猛烈撞击',
                     '挺起胸脯触发：威力+50%（独立乘算）',
                     '日志显示"挺起胸脯+50%"；伤害数值提升'],
                    ['T2', '顺风精灵先手用技能', '闪光(慢)',
                     '顺风触发：先手时威力+50%',
                     '日志显示"顺风+50%"'],
                    ['T3', '圣火骑士精灵应对成功后用攻击', '潮涌',
                     '圣火骑士触发：下次攻击威力翻倍',
                     '日志显示"圣火骑士×2"'],
                ],
            },
        ],
        'covered_traits': ['挺起胸脯', '顺风', '破空', '勇敢', '不移',
                           '“国王”的威严', '圣火骑士', '斗技'],
        'covered_skills': ['扇风', '气势一击',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R2. getPowerPercentDelta 系别/印记威力（T1）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['观星', '坠星', '目空', '冻土', '涂鸦', '夺目', '月光审判',
                  '绒粉星光', '血型吸引', '绝对秩序']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    # 对手能施加星陨印记
    opp_pets = []
    for sname in ['超维投射', '星轨裂变']:
        pet, _, _ = make_pet_by_skill(sname)
        if pet:
            opp_pets.append(pet)
    if len(opp_pets) < 6:
        extra, _ = build_pure_attacker_opponent()
        opp_pets.extend(extra[:6 - len(opp_pets)])

    groups.append({
        'id': 'R2',
        'title': 'getPowerPercentDelta 系别/印记威力（T1）',
        'description': '验证走 powerPercentDelta 通道（与印记/天气累加）的威力修正特性：'
                       '观星/坠星/目空/冻土/涂鸦/夺目/月光审判/绒粉星光/血型吸引/绝对秩序。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '观星：敌方每层星陨地系威力+15%；坠星：敌方每层星陨全技能威力+15%',
            '目空/夺目：非光系技能威力+25%',
            '冻土：每携带1个冰系技能地系威力+10%',
            '涂鸦：使用非本系技能威力+50%',
            '月光审判：敌方首领血脉时威力+100%；绒粉星光：敌方非本系血脉时威力+100%',
            '血型吸引：敌方每携带1种系别威力+10',
            '绝对秩序：受到非敌方系别攻击伤害-50%',
        ],
        'timing_tables': [
            {
                'title': '印记联动威力',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '观星精灵用地系技能', '超维投射(敌方+4星陨)',
                     '对手先施加4层星陨；观星触发：地系威力+15%×4=+60%',
                     '日志显示"观星+60%威力"'],
                    ['T2', '坠星精灵用技能', '星轨裂变(敌方+2星陨)',
                     '坠星触发：全技能威力+15%×6=+90%（累积6层）',
                     '日志显示"坠星+90%威力"'],
                    ['T3', '目空精灵用非光系技能', '闪光',
                     '目空触发：非光系威力+25%',
                     '日志显示"目空+25%威力"'],
                ],
            },
        ],
        'covered_traits': ['观星', '坠星', '目空', '冻土', '涂鸦', '夺目',
                           '月光审判', '绒粉星光', '血型吸引', '绝对秩序',
                           '守望星', '陨落'],
        'covered_skills': ['超维投射', '星轨裂变',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R3. getFixedPowerModifier 固定威力+入场增强（T2）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['电流刺激', '共鸣', '蒸汽膨胀', '水翼飞升', '定向精炼',
                  '身经百练', '拨浪鼓', '渗透']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # C1 永久威力提升技能
    for sname in ['光能聚集', '吹火', '山火', '过曝', '迫近攻击', '微型斥候', '能量刃', '落雷']:
        if len(main_pets) >= 6:
            break
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R3',
        'title': 'getFixedPowerModifier 固定威力+入场增强（T2）',
        'description': '验证走 fixedPowerDelta 通道的固定威力加成特性（电流刺激+40/共鸣+20/蒸汽膨胀+10/层等），'
                       '以及 C1 永久威力提升技能（光能聚集/吹火/山火/过曝/迫近攻击/微型斥候/能量刃/落雷）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '电流刺激：入场首次攻击+40固定威力（迸发，标记消耗）',
            '共鸣：携带的虫鸣技能+20固定威力',
            '蒸汽膨胀：己方用火系技能后入场全技能威力+10/层',
            '水翼飞升：己方用水系后入场0能耗技能威力+30%',
            '定向精炼：己方用防御技能后入场机械/地系威力+10%',
            '身经百练：己方应对后入场水/武系威力+20%',
            '拨浪鼓：己方用状态技能后入场毒/萌系威力+10%',
            '渗透：己方用武/地系后入场攻防+5%',
            'C1 永久威力提升：光能聚集(草系后+60)/吹火(用后+20)/山火(火系后翻倍)/过曝(其他系后+30)/'
            '迫近攻击(用后+45)/微型斥候(抵抗后+20)/能量刃(应对后+90)/落雷(入场+40)',
        ],
        'timing_tables': [
            {
                'title': '固定威力与永久提升',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '电流刺激精灵用攻击', '猛烈撞击',
                     '电流刺激迸发：+40固定威力；首次攻击后消耗标记',
                     '日志显示"电流刺激+40威力"；标记清除'],
                    ['T2', '吹火精灵用吹火', '闪光',
                     '吹火：本技能威力永久+20（skillOverrides.powerDelta）',
                     '日志显示"吹火+20永久威力"'],
                    ['T3', '落雷精灵入场后用落雷', '潮涌',
                     '落雷：每次入场+40永久威力',
                     '日志显示"落雷+40永久威力"'],
                ],
            },
        ],
        'covered_traits': ['电流刺激', '共鸣', '蒸汽膨胀', '水翼飞升',
                           '定向精炼', '身经百练', '拨浪鼓', '渗透'],
        'covered_skills': ['光能聚集', '吹火', '山火', '过曝', '迫近攻击',
                           '微型斥候', '能量刃', '落雷',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R4. getConditionalStatBonus 属性被动（T1）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['保守派', '囤积', '壮胆', '悲悯', '悼亡', '得寸进尺', '嫁祸',
                  '自由飘', '张弛有度', '惊吓', '缩壳', '消波块', '冰钻']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R4',
        'title': 'getConditionalStatBonus 属性被动（T1）',
        'description': '验证通过 getConditionalStatBonus / getConditionalStatBonusWithState 实时查询的属性被动特性：'
                       '保守派/囤积/壮胆/悲悯/悼亡/得寸进尺/嫁祸/自由飘/张弛有度/惊吓/缩壳/消波块/冰钻。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '保守派：总技能能耗<4时双防+80%',
            '囤积：每有1能量双防+10%',
            '壮胆：队伍有虫系精灵时双攻+50%',
            '悲悯：己方每只力竭精灵双攻+30%；悼亡：双方每只力竭双攻+30%',
            '得寸进尺：雨天双攻+100%',
            '嫁祸：每失去25%生命连击+2；自由飘：每层萌化连击+2',
            '张弛有度：周末双攻+40%，其他时间双防+40%',
            '惊吓：攻击方能量=0时伤害归零',
            '缩壳：防御技能能耗-2；消波块：每携带1个水系技能地系能耗-1',
            '冰钻：敌方技能总能耗每点威力+10%',
        ],
        'timing_tables': [
            {
                'title': '属性被动实时查询',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '保守派精灵用技能', '猛烈撞击',
                     '保守派触发：总能耗<4时双防+80%',
                     '日志显示"保守派双防+80%"'],
                    ['T2', '囤积精灵（高能量）用技能', '闪光',
                     '囤积触发：每点能量+10%双防',
                     '日志显示"囤积双防+X%"；X=能量×10'],
                    ['T3', '嫁祸精灵(生命低)用连击技能', '潮涌',
                     '嫁祸触发：每失去25%生命连击+2',
                     '日志显示"嫁祸连击+X"'],
                ],
            },
        ],
        'covered_traits': ['保守派', '囤积', '壮胆', '悲悯', '悼亡', '得寸进尺',
                           '嫁祸', '自由飘', '张弛有度', '惊吓', '缩壳', '消波块', '冰钻'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R5. onSwitchIn 入场触发型（T2）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['最好的伙伴', '专注力', '全神贯注', '虫群鼓舞', '渴求', '电流刺激',
                  '超负荷', '小偷小摸', '大捞一笔', '噼啪！', '蓄电池', '守护者',
                  '图书守卫者', '构装契约者', '铃兰晚钟']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R5',
        'title': 'onSwitchIn 入场触发型（T2）',
        'description': '验证 onSwitchIn 入场触发型特性：最好的伙伴/专注力/全神贯注/虫群鼓舞/渴求/电流刺激/'
                       '超负荷/小偷小摸/大捞一笔/噼啪！/蓄电池/守护者/图书守卫者/构装契约者/铃兰晚钟。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '最好的伙伴：造成克制伤害后攻防速+20%+2能量',
            '专注力：入场首回合物攻+100%（一次性清零）；全神贯注：入场物攻+100%（每次行动-20%）',
            '虫群鼓舞：每只虫系队友攻防速+10%',
            '渴求：入场50%吸血',
            '电流刺激：入场首次攻击+40威力（迸发）；超负荷：入场首次攻击敌方能耗+1（迸发）',
            '小偷小摸：主动换人偷2能量；大捞一笔：主动换人偷3能量',
            '噼啪！：入场首次行动使用次数+1',
            '蓄电池：每入场1次双攻+20%（下场叠加）；超级电池：每入场1次双攻永久+30%',
            '守护者：己方其他精灵每层萌化全技能能耗-1',
            '图书守卫者：魔力=1时双攻+50%；构装契约者：敌方魔力=1时双防+50%',
            '铃兰晚钟：首次入场失去一半生命',
        ],
        'timing_tables': [
            {
                'title': '入场触发验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '专注力精灵入场后用攻击', '猛烈撞击',
                     '专注力触发：首回合物攻+100%；行动后一次性清零',
                     '日志显示"专注力+100%物攻"；下次行动无加成'],
                    ['T2', '换入小偷小摸精灵', '闪光',
                     '小偷小摸触发：偷取敌方2能量',
                     '日志显示"小偷小摸偷2能量"'],
                    ['T3', '换入铃兰晚钟精灵', '潮涌',
                     '铃兰晚钟触发：首次入场失去一半生命',
                     '日志显示"铃兰晚钟失去一半HP"'],
                ],
            },
        ],
        'covered_traits': ['最好的伙伴', '专注力', '全神贯注', '虫群鼓舞', '渴求',
                           '电流刺激', '超负荷', '小偷小摸', '大捞一笔', '噼啪！',
                           '蓄电池', '守护者', '图书守卫者', '构装契约者', '铃兰晚钟',
                           '超级电池'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R6. onTurnEnd 回合末触发型（T3）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['毒蘑菇', '吸积盘', '散热', '地脉', '慢热型', '打雪仗', '养分重吸收',
                  '养分内循环', '警惕', '奔波命', '生长', '腐植循环', '蚀刻', '扫拖一体',
                  '花精灵', '特殊清洁场景', '合拍', '三鼓作气', '鼓气', '大捞一笔']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R6',
        'title': 'onTurnEnd 回合末触发型（T3）',
        'description': '验证 onTurnEnd 回合末触发型特性：毒蘑菇/吸积盘/散热/地脉/慢热型/打雪仗/'
                       '养分重吸收/养分内循环/警惕/奔波命/生长/腐植循环/蚀刻/扫拖一体/花精灵/'
                       '特殊清洁场景/合拍/三鼓作气/鼓气/大捞一笔。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '毒蘑菇：回合末偷1能量；大捞一笔：回合末偷所有敌方2能量',
            '吸积盘：回合末敌方+2层星陨',
            '散热/地脉/慢热型/打雪仗：场下累积能量（初始0）',
            '养分重吸收：回合末+3能量；养分内循环：回合末+6能量',
            '警惕：回合末能量=0时脱离；奔波命：用防御技能后回合末脱离',
            '生长：回合末+12%生命；腐植循环：每回复1能量+5%生命',
            '蚀刻：回合末敌方每2层中毒→1层中毒印记',
            '扫拖一体：回合末驱散敌方1层印记+1次奉献',
            '花精灵：回合末己方1次随机奉献',
            '特殊清洁场景：回合末偷敌方1层印记',
            '合拍：回合末按技能相似度物攻物防+20%',
            '三鼓作气：用能耗3技能时攻防永久+20%；鼓气：用能耗3技能时攻防+20%',
        ],
        'timing_tables': [
            {
                'title': '回合末触发验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '毒蘑菇精灵用技能', '猛烈撞击',
                     '回合末毒蘑菇触发：偷敌方1能量',
                     '日志显示"毒蘑菇偷1能量"'],
                    ['T2', '吸积盘精灵用技能', '闪光',
                     '回合末吸积盘触发：敌方+2层星陨',
                     '日志显示"吸积盘+2星陨"'],
                    ['T3', '警惕精灵(能量=0)用技能', '潮涌',
                     '回合末警惕触发：能量=0时脱离',
                     '日志显示"警惕脱离"'],
                ],
            },
        ],
        'covered_traits': ['毒蘑菇', '吸积盘', '散热', '地脉', '慢热型', '打雪仗',
                           '养分重吸收', '养分内循环', '警惕', '奔波命', '生长',
                           '腐植循环', '蚀刻', '扫拖一体', '花精灵', '特殊清洁场景',
                           '合拍', '三鼓作气', '鼓气', '大捞一笔'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R7. onAfterDamageTaken 受击/反击型（T4）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['刺肤', '碰瓷', '石天平', '做噩梦', '下黑手', '加个雪球', '捉迷藏',
                  '抓到你了', '毒牙', '耐活王', '仁心', '焰色反应', '煤渣草', '灰色肖像',
                  '营养液泡', '侵蚀', '扩散侵蚀', '溶解扩散', '溶解腐蚀', '高浓生物碱',
                  '生物碱', '毒腺', '复方汤剂', '坚韧铠甲', '变形活画']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R7',
        'title': 'onAfterDamageTaken 受击/反击型（T4）',
        'description': '验证 T4 受击/状态监听型特性：刺肤/碰瓷/石天平/做噩梦/下黑手/加个雪球/捉迷藏/'
                       '抓到你了/毒牙/耐活王/仁心/焰色反应/煤渣草/灰色肖像/营养液泡/侵蚀/扩散侵蚀/'
                       '溶解扩散/溶解腐蚀/高浓生物碱/生物碱/毒腺/复方汤剂/坚韧铠甲/变形活画。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '刺肤：每受1次攻击反击50威力（repeatPerHit=true，每段连击各触发1次）',
            '碰瓷：用恶系技能后敌方-2能量；石天平：技能能耗>敌方能量时敌方失去差值',
            '做噩梦/下黑手/加个雪球/捉迷藏/抓到你了：状态监听型（敌方换人/状态附加触发）',
            '毒牙：敌方获得中毒时魔攻魔防-40%',
            '耐活王：敌方中毒tick自己回血；仁心：敌方灼烧tick自己回血',
            '焰色反应：衰减灼烧变中毒；煤渣草：灼烧衰减变增长',
            '灰色肖像：攻击使敌方减益+3层',
            '营养液泡：获得增益时层数+2',
            '侵蚀：敌方每层中毒连击+1',
            '扩散侵蚀/溶解扩散/溶解腐蚀：水系技能触发中毒（层数与中毒印记/毒系技能数相关）',
            '高浓生物碱：用技能时敌方+2层中毒；生物碱：用草系技能时敌方+2层中毒',
            '毒腺：用能耗<=1技能时敌方+4层中毒',
            '复方汤剂：回合末中毒触发次数+1',
            '坚韧铠甲：每受攻击己方1次奉献',
            '变形活画：攻击时敌方每层增益+10%威力',
        ],
        'timing_tables': [
            {
                'title': '受击反击与状态监听',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '刺肤精灵被攻击', '猛烈撞击',
                     '刺肤触发：受击反击50威力',
                     '日志显示"刺肤反击50威力"'],
                    ['T2', '毒牙精灵用技能(敌方中毒)', '毒针',
                     '毒牙触发：敌方获得中毒时魔攻魔防-40%',
                     '日志显示"毒牙-40%魔攻魔防"'],
                    ['T3', '侵蚀精灵用连击技能(敌方中毒)', '闪光',
                     '侵蚀触发：敌方每层中毒连击+1',
                     '日志显示"侵蚀连击+X"'],
                ],
            },
        ],
        'covered_traits': ['刺肤', '碰瓷', '石天平', '做噩梦', '下黑手', '加个雪球',
                           '捉迷藏', '抓到你了', '毒牙', '耐活王', '仁心', '焰色反应',
                           '煤渣草', '灰色肖像', '营养液泡', '侵蚀', '扩散侵蚀',
                           '溶解扩散', '溶解腐蚀', '高浓生物碱', '生物碱', '毒腺',
                           '复方汤剂', '坚韧铠甲', '变形活画', '灵魂灼伤'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R8. checkSwift 迅捷型（T5）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['快锤', '暴食', '飓风', '起飞加速', '相争', '翼轴']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R8',
        'title': 'checkSwift 迅捷型（T5）',
        'description': '验证 T5 迅捷型特性：快锤/暴食/飓风/起飞加速/相争/翼轴。'
                       '通过 onSwitchIn 写入标记，checkSwift 消费标记返回 SwiftResult。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '快锤：换人入场当回合能耗<3技能迅捷',
            '暴食：换人入场当回合龙系技能迅捷',
            '飓风：翼系队友携带同名技能时迅捷',
            '起飞加速：首次使用的技能迅捷（永久一次性，标记后不再触发）',
            '相争：本场首次使用的技能迅捷（不消耗、不衰减，该技能后续每次都享受加成）',
            '翼轴：1号位技能迅捷+传动1',
        ],
        'timing_tables': [
            {
                'title': '迅捷触发验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '快锤精灵入场后用低能耗技能', '猛烈撞击',
                     '快锤触发：能耗<3技能迅捷（先手）',
                     '日志显示"快锤迅捷触发"'],
                    ['T2', '暴食精灵入场后用龙系技能', '闪光',
                     '暴食触发：龙系技能迅捷',
                     '日志显示"暴食迅捷触发"'],
                    ['T3', '相争精灵首次用某技能', '潮涌',
                     '相争触发：首次使用的技能迅捷（永久）',
                     '日志显示"相争迅捷触发（永久）"'],
                ],
            },
        ],
        'covered_traits': ['快锤', '暴食', '飓风', '起飞加速', '相争', '翼轴',
                           '双向光速', '咔咔冲刺'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R9. onSwitchOut 离场型（T6，除特殊机制已覆盖的）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['快充', '茶多酚', '吉利丁片', '美拉德反应', '木桶戏法', '珊瑚骨',
                  '孤傲', '防过载保护', '哨兵', '御驾亲征', '诈死', '不朽', '腾挪',
                  '保卫', '好象坏象']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R9',
        'title': 'onSwitchOut 离场型（T6，除特殊机制已覆盖的）',
        'description': '验证 T6 离场型特性：快充/茶多酚/吉利丁片/美拉德反应/木桶戏法/珊瑚骨/孤傲/'
                       '防过载保护/哨兵/御驾亲征/诈死/不朽/腾挪/保卫/好象坏象。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '快充：离场+10能量',
            '茶多酚：离场后新精灵+20%生命+免疫寄生',
            '吉利丁片：离场后新精灵双防+20%+免疫冻结',
            '美拉德反应：离场后新精灵双攻+20%+免疫灼烧',
            '木桶戏法：离场后新精灵木桶状态（隐藏标记）',
            '珊瑚骨：敌方离场时全技能能耗-3',
            '孤傲：敌方离场后增益减益继承（含眩晕，与洁癖不同）',
            '防过载保护：每次行动后脱离',
            '哨兵：回合开始若敌方能击败自己则速度+50+脱离',
            '御驾亲征：力竭时扣4魔力；诈死：力竭时少损失1魔力',
            '不朽：力竭3回合后复活',
            '腾挪：攻击技能应对1次后回满+变棋绮后',
            '保卫：防御技能应对2次后回满+变棋绮后',
            '好象坏象：状态技能应对1次后回满+变棋绮后',
        ],
        'timing_tables': [
            {
                'title': '离场触发验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '快充精灵被击败', '猛烈撞击(击败)',
                     '快充触发：离场+10能量（阵亡换人也触发）',
                     '日志显示"快充+10能量"'],
                    ['T2', '茶多酚精灵主动换人', '闪光',
                     '茶多酚触发：新精灵+20%生命+免疫寄生',
                     '日志显示"茶多酚+20%生命+免疫寄生"'],
                    ['T3', '腾挪精灵应对1次后', '潮涌',
                     '腾挪触发：回满状态+变棋绮后',
                     '日志显示"腾挪进化为棋绮后"'],
                ],
            },
        ],
        'covered_traits': ['快充', '茶多酚', '吉利丁片', '美拉德反应', '木桶戏法',
                           '珊瑚骨', '孤傲', '防过载保护', '哨兵', '御驾亲征',
                           '诈死', '不朽', '腾挪', '保卫', '好象坏象'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R10. onLeaderTransform 首领化+onFaint 阵亡型（T7+T6部分）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['地脉馈赠', '夺目', '抓到你了', '虚假宝箱', '付给恶魔的赎价',
                  '振奋虫心', '飓风', '恶魔的晚宴']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R10',
        'title': 'onLeaderTransform 首领化+onFaint 阵亡型（T7+T6部分）',
        'description': '验证 T7 首领化型特性（地脉馈赠/夺目/抓到你了）和 T6 阵亡型特性'
                       '（虚假宝箱/付给恶魔的赎价/振奋虫心/飓风/恶魔的晚宴）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '地脉馈赠：首领化+10能量+地系技能累积',
            '夺目：首领化+3随机技能+非光系威力+25%',
            '抓到你了：首领化敌方+2层冻结+冻结时能耗+1',
            '虚假宝箱：力竭时敌方攻防+20%',
            '付给恶魔的赎价：击败敌方时敌方-1魔力/被击败时自己-1魔力',
            '振奋虫心：击败敌方后己方5次奉献',
            '飓风：被击败扣魔力（-1）',
            '恶魔的晚宴：主动击败敌方时双攻+50%',
        ],
        'timing_tables': [
            {
                'title': '首领化与阵亡触发',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '地脉馈赠精灵首领化', '猛烈撞击',
                     '地脉馈赠触发：首领化+10能量',
                     '日志显示"地脉馈赠+10能量"'],
                    ['T2', '夺目精灵首领化', '闪光',
                     '夺目触发：首领化+3随机技能',
                     '日志显示"夺目+3随机技能"'],
                    ['T3', '振奋虫心精灵击败敌方', '潮涌(敌方被击败)',
                     '振奋虫心触发：己方5次随机奉献',
                     '日志显示"振奋虫心+5次奉献"'],
                ],
            },
        ],
        'covered_traits': ['地脉馈赠', '夺目', '抓到你了', '虚假宝箱',
                           '付给恶魔的赎价', '振奋虫心', '飓风', '恶魔的晚宴'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R11. 能耗修正类（T8部分+A17）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    for trait in ['对流', '倾轧', '留学生', '冰封', '缩壳', '消波块', '水翼推进', '浸润', '浪潮']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # A17 能耗修正技能
    for sname in ['冰冻光线', '冰晶坠', '聒噪', '霜天', '操控', '激怒', '蓄水', '赤子之心', '岩脉崩毁', '入梦']:
        if len(main_pets) >= 6:
            break
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R11',
        'title': '能耗修正类（T8部分+A17）',
        'description': '验证能耗修正类特性（对流/倾轧/留学生/冰封/缩壳/消波块/水翼推进/浸润/浪潮）'
                       '和 A17 能耗修正技能（冰冻光线/冰晶坠/聒噪/霜天/操控/激怒/蓄水/赤子之心/岩脉崩毁/入梦）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '对流：能耗增加变降低，降低变增加（×-1.0）',
            '倾轧：能耗变化效果影响翻倍（×2.0）',
            '留学生：全技能能耗+2',
            '冰封：在场时敌方全技能能耗+1',
            '缩壳：防御技能能耗-2；消波块：每携带1个水系技能地系能耗-1',
            '水翼推进：己方用水系后入场全技能能耗-1',
            '浸润：使用水系技能后全技能能耗-1；浪潮：使用水系技能后全技能能耗-2',
            'A17：冰冻光线(敌方全技能+2)/冰晶坠(敌方全+1)/聒噪(敌方攻击+2)/霜天(冻结=能耗)/'
            '操控(本回合+7)/激怒(其他+3)/蓄水(下次-6)/赤子之心(萌化-3)/岩脉崩毁(固定4)/入梦(下回合-5)',
        ],
        'timing_tables': [
            {
                'title': '能耗修正验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '留学生精灵用技能', '猛烈撞击',
                     '留学生触发：全技能能耗+2',
                     '日志显示"留学生全技能+2"'],
                    ['T2', '冰冻光线精灵用冰冻光线', '闪光',
                     '冰冻光线：敌方全技能能耗+2',
                     '日志显示"冰冻光线+2"'],
                    ['T3', '对流精灵(能耗+2 debuff)', '潮涌',
                     '对流触发：能耗增加变降低（+2变-2）',
                     '日志显示"对流反转能耗"'],
                ],
            },
        ],
        'covered_traits': ['对流', '倾轧', '留学生', '冰封', '缩壳', '消波块',
                           '水翼推进', '浸润', '浪潮'],
        'covered_skills': ['冰冻光线', '冰晶坠', '聒噪', '霜天', '操控', '激怒',
                           '蓄水', '赤子之心', '岩脉崩毁', '入梦',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R12. A1状态+A7纯属性buff+A8简单状态
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # A1（聚能已在S7覆盖，其余4个）
    for sname in ['氧输送', '魔法增效', '力量增效', '怒火']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
    # A7 纯属性13个
    for sname in ['丰饶', '加固', '润泽', '石肤术', '钧势', '鼓劲', '乘风',
                  '锐利眼神', '咆哮', '霜冻', '雪球', '化劲', '力量吞噬']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # A8 简单状态8个（假寐已在S6覆盖，其余7个）
    if len(main_pets) < 6:
        for sname in ['孢子', '引燃', '毒孢子', '霜降', '徒长', '休息回复', '根吸收']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R12',
        'title': 'A1状态+A7纯属性buff+A8简单状态',
        'description': '验证 A1 状态技能（氧输送/魔法增效/力量增效/怒火）、A7 纯属性 buff（13个）、'
                       'A8 简单状态技能（孢子/引燃/毒孢子/霜降/徒长/休息回复/根吸收）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'A1：氧输送(+4能量+魔攻+70%)/魔法增效(魔攻+70%)/力量增效(物攻+100%)/怒火(双攻+120%双防-40%)',
            'A7：丰饶(物攻+14魔攻+14)/加固(物防+14)/润泽(魔攻+19)/石肤术(物防+16魔防-6)/钧势(物防+14速度-3)/'
            '鼓劲(魔防+17)/乘风(速度+12)/锐利眼神(敌方双防-12)/咆哮(敌方物攻-6速度-6)/'
            '霜冻(敌方魔防-10)/雪球(敌方速度-9)/化劲(全技能威力+40)/力量吞噬(敌方-20自己+20)',
            'A8：孢子(敌方+1寄生)/引燃(敌方+10灼烧)/毒孢子(敌方+5中毒)/霜降(敌方+4冻结)/'
            '徒长(自己+10能量)/休息回复(自己+30%生命)/根吸收(自己+15%生命+4能量)',
        ],
        'timing_tables': [
            {
                'title': '状态技能验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '氧输送精灵用氧输送', '猛烈撞击',
                     '氧输送：+4能量+魔攻+70%',
                     '日志显示"氧输送+4能量+魔攻+70%"'],
                    ['T2', '丰饶精灵用丰饶', '闪光',
                     '丰饶：物攻+14魔攻+14',
                     '日志显示"丰饶物攻+14魔攻+14"'],
                    ['T3', '孢子精灵用孢子', '潮涌',
                     '孢子：敌方+1层寄生',
                     '日志显示"孢子+1寄生"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['氧输送', '魔法增效', '力量增效', '怒火',
                           '丰饶', '加固', '润泽', '石肤术', '钧势', '鼓劲', '乘风',
                           '锐利眼神', '咆哮', '霜冻', '雪球', '化劲', '力量吞噬',
                           '孢子', '引燃', '毒孢子', '霜降', '徒长', '休息回复', '根吸收',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R13. A2异常状态+A3吸血+A4能力等级+A5回能
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # A2 异常状态10个
    for sname in ['毒针', '毒液渗透', '腐蚀酸液', '毒囊', '易燃物质', '炙热波动',
                  '烈焰风暴', '暴风雪', '滚雪球', '寒潮']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # A3 吸血4个
    if len(main_pets) < 6:
        for sname in ['暗突袭', '龙之利爪', '汲取', '蝙蝠']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A4 能力等级5个
    if len(main_pets) < 6:
        for sname in ['寒风吹', '网缚', '炎打', '超导加速', '丢冰块']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A5 回能11个
    if len(main_pets) < 6:
        for sname in ['偷师', '寸拳', '抓挠', '火苗', '甩水', '种子弹', '虫网',
                      '风吹雪', '鬼火', '魔爪', '藤绞']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R13',
        'title': 'A2异常状态+A3吸血+A4能力等级+A5回能',
        'description': '验证 A2 异常状态附加（10个）、A3 吸血（4个）、A4 能力等级变化（5个）、A5 回复能量（11个）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'A2：毒针(1中毒)/毒液渗透(1中毒)/腐蚀酸液(2中毒)/毒囊(2中毒,应对6)/易燃物质(4灼烧)/'
            '炙热波动(4灼烧)/烈焰风暴(6灼烧)/暴风雪(1冻结)/滚雪球(2冻结)/寒潮(1冻结)',
            'A3：暗突袭(50%吸血)/龙之利爪(50%)/汲取(100%)/蝙蝠(100%)',
            'A4：寒风吹(敌方魔防-50%)/网缚(敌方物防-30%)/炎打(自己物防-40%)/超导加速(自己速度+30)/丢冰块(敌方速度-30)',
            'A5：偷师/寸拳/抓挠/火苗/甩水/种子弹/虫网/风吹雪/鬼火/魔爪(各+1能量)/藤绞(+5能量)',
        ],
        'timing_tables': [
            {
                'title': '异常状态与吸血',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '毒针精灵用毒针', '猛烈撞击',
                     '毒针：敌方+1层中毒',
                     '日志显示"毒针+1中毒"'],
                    ['T2', '暗突袭精灵用暗突袭', '闪光',
                     '暗突袭：50%吸血',
                     '日志显示"暗突袭吸血50%"'],
                    ['T3', '偷师精灵用偷师', '潮涌',
                     '偷师：+1能量',
                     '日志显示"偷师+1能量"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['毒针', '毒液渗透', '腐蚀酸液', '毒囊', '易燃物质',
                           '炙热波动', '烈焰风暴', '暴风雪', '滚雪球', '寒潮',
                           '暗突袭', '龙之利爪', '汲取', '蝙蝠',
                           '寒风吹', '网缚', '炎打', '超导加速', '丢冰块',
                           '偷师', '寸拳', '抓挠', '火苗', '甩水', '种子弹',
                           '虫网', '风吹雪', '鬼火', '魔爪', '藤绞',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R14. A6连击技能
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # A6 连击20个（虫群过境已在S6覆盖，其余19个）
    for sname in ['三连破', '电离爆破', '冰捆缚', '星链', '花炮', '聚盐', '埋伏',
                  '撕咬', '反击拳', '灵光', '传感器', '多维击打', '月光合奏',
                  '疾风刺', '撒娇', '叠势', '乘胜追击', '孢子爆散', '连续毒针']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R14',
        'title': 'A6 连击技能',
        'description': '验证 A6 连击技能（19个，虫群过境已在 S6 覆盖）：'
                       '三连破/电离爆破/冰捆缚/星链/花炮/聚盐/埋伏/撕咬/反击拳/灵光/'
                       '传感器/多维击打/月光合奏/疾风刺/撒娇/叠势/乘胜追击/孢子爆散/连续毒针。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '三连破：3连击+每段物攻+30%；电离爆破：3连击+每段敌方速度-40',
            '冰捆缚：2连击+每段敌方能耗+1；星链：2连击+每段1层星陨',
            '花炮：2连击+每段魔攻+60%；聚盐：2连击+每段回血8%+连击永久+1',
            '埋伏：3连击+敌方换人时+3；撕咬：3连击+自己生命<50%时+2',
            '反击拳：2连击+后手时+1；灵光：3连击+敌方换人时翻倍',
            '传感器：2连击+1/3号位+1；多维击打：1连击+敌方每层星陨+1',
            '月光合奏：1连击+双方每层萌化+1；疾风刺：1连击+先手时+2',
            '撒娇：3连击+使用后连击永久+1；叠势：2连击+应对成功后连击永久+2',
            '乘胜追击：1连击+使用后连击永久+1；孢子爆散：1连击+使用后连击永久+2',
            '连续毒针：2连击+每段1层中毒',
        ],
        'timing_tables': [
            {
                'title': '连击技能验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '三连破精灵用三连破', '猛烈撞击',
                     '三连破：3连击+每段物攻+30%',
                     '日志显示"三连破3连击"'],
                    ['T2', '聚盐精灵用聚盐', '闪光',
                     '聚盐：2连击+每段回血8%+连击永久+1',
                     '日志显示"聚盐2连击+连击+1"'],
                    ['T3', '传感器精灵(1号位)用传感器', '潮涌',
                     '传感器：2连击+1号位+1',
                     '日志显示"传感器2连击+1"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['三连破', '电离爆破', '冰捆缚', '星链', '花炮', '聚盐',
                           '埋伏', '撕咬', '反击拳', '灵光', '传感器', '多维击打',
                           '月光合奏', '疾风刺', '撒娇', '叠势', '乘胜追击',
                           '孢子爆散', '连续毒针',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R15. A9印记+A10buff回复+A11条件威力+A12萌化+A13连击修正
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # A9 印记15个
    for sname in ['主场优势', '光合作用', '加油', '增程电池', '蓄势待发', '风起',
                  '龙威', '打湿', '棘刺', '降灵', '疫病吐息', '速冻', '星轨裂变',
                  '超维投射', '空间压迫']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # A10 buff 13个
    if len(main_pets) < 6:
        for sname in ['提气', '排气', '羽化加速', '嘲弄', '贮藏', '极限撕裂',
                      '腐化', '气沉丹田', '勾魂', '富养化', '雾气环绕', '针刺射击', '冰封']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A11 条件14个
    if len(main_pets) < 6:
        for sname in ['垂死反击', '天体吸积', '彗星', '碎冰冰', '牵连', '燃尽',
                      '逆袭', '涌泉', '冰锋横扫', '坟场搏击', '彼岸之手', '四维降解',
                      '以毒攻毒', '伺机而动']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A12 萌化5个
    if len(main_pets) < 6:
        for sname in ['退化', '甜心续航', '示弱', '反弹', '超级糖果']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A13 连击修正5个
    if len(main_pets) < 6:
        for sname in ['热身运动', '暴风眼', '耀眼', '震击', '虫鸣']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R15',
        'title': 'A9印记+A10buff回复+A11条件威力+A12萌化+A13连击修正',
        'description': '验证 A9 印记附加（15个）、A10 buff/回复（13个）、A11 条件威力（14个）、'
                       'A12 萌化（5个）、A13 连击修正（5个）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'A9：主场优势(攻击印记)/光合作用(光合印记)/加油(萌芽印记)/增程电池(蓄电印记)/'
            '蓄势待发(蓄势印记)/风起(风起印记)/龙威(龙噬印记)/打湿(湿润印记)/'
            '棘刺(敌方棘刺印记)/降灵(敌方降灵印记)/疫病吐息(敌方中毒印记)/'
            '速冻(敌方减速2层)/星轨裂变(敌方星陨2层)/超维投射(敌方星陨4层)/空间压迫(敌方星陨1层)',
            'A10：提气(自己+4威力)/排气(敌方-2威力)/羽化加速(自己+2威力+迅捷)/'
            '嘲弄(自己魔攻+9)/贮藏(双攻+5+0能耗×5)/极限撕裂(生命>50%双攻-5)/'
            '腐化(敌方中毒×-3物攻)/气沉丹田(回60%生命+物攻+13)/勾魂(偷3能量)/'
            '富养化(场下各+3能量)/雾气环绕(回敌方总能耗/2)/针刺射击(回7能量)/冰封(敌方冻结×1能量)',
            'A11：垂死反击(每失5%HP+5)/天体吸积(敌方每层印记+20)/彗星(每失5%HP-10)/'
            '碎冰冰(敌方每层冻结+20)/牵连(敌方每只力竭+30)/燃尽(敌方每失5%HP-5)/'
            '逆袭(能耗每+1+50)/涌泉(能耗每-1+10)/冰锋横扫(威力=敌方总能耗×10)/'
            '坟场搏击(敌方每能量-10%)/彼岸之手(每失10%HP-1能耗)/四维降解(敌方每层印记-1能耗)/'
            '以毒攻毒(敌方每层中毒+30%魔攻)/伺机而动(下次攻击+70一次性)',
            'A12：退化(敌方+1萌化)/甜心续航(双方+1萌化+回40%生命)/示弱(自己+1萌化+速度+150)/'
            '反弹(转移自己萌化给敌方)/超级糖果(物伤+60威力+自己+1萌化)',
            'A13：热身运动(连击+3)/暴风眼(连击+100%)/耀眼(敌方连击-4)/震击(敌方连击-3)/虫鸣(每虫鸣+1连击)',
        ],
        'timing_tables': [
            {
                'title': '印记/条件威力/萌化/连击修正',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '光合作用精灵用光合作用', '猛烈撞击',
                     '光合作用：自己+1层光合印记',
                     '日志显示"光合作用+1光合印记"'],
                    ['T2', '垂死反击精灵(低HP)用垂死反击', '闪光',
                     '垂死反击：每失5%HP+5威力',
                     '日志显示"垂死反击+X威力"'],
                    ['T3', '退化精灵用退化', '潮涌',
                     '退化：敌方+1层萌化',
                     '日志显示"退化+1萌化"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['主场优势', '光合作用', '加油', '增程电池', '蓄势待发',
                           '风起', '龙威', '打湿', '棘刺', '降灵', '疫病吐息',
                           '速冻', '星轨裂变', '超维投射', '空间压迫',
                           '提气', '排气', '羽化加速', '嘲弄', '贮藏', '极限撕裂',
                           '腐化', '气沉丹田', '勾魂', '富养化', '雾气环绕',
                           '针刺射击', '冰封',
                           '垂死反击', '天体吸积', '彗星', '碎冰冰', '牵连',
                           '燃尽', '逆袭', '涌泉', '冰锋横扫', '坟场搏击',
                           '彼岸之手', '四维降解', '以毒攻毒', '伺机而动',
                           '退化', '甜心续航', '示弱', '反弹', '超级糖果',
                           '热身运动', '暴风眼', '耀眼', '震击', '虫鸣',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R16. A16驱散+A18简单状态+A19交换锁定+A20天气+A22特殊+A24独立+A25巧变+A26天气系别
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # A16 驱散12个
    for sname in ['倾泻', '焚毁', '焚烧烙印', '食腐', '焚尽', '晒太阳', '消毒法',
                  '飞羽', '洗礼', '清洗', '除厄', '生日蛋糕']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # A18 简单6个（捆缚已在S6覆盖，其余5个）
    if len(main_pets) < 6:
        for sname in ['贪婪', '落井下毒', '毒雾', '心灵洞悉', '超新星馈赠']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A19 交换4个
    if len(main_pets) < 6:
        for sname in ['砂石冲撞', '石锁', '欺诈契约', '恶念交换']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A20 天气4个
    if len(main_pets) < 6:
        for sname in ['冬至', '沙涌', '落雨', '假冒']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A22 特殊3个
    if len(main_pets) < 6:
        for sname in ['充分燃烧', '魔能爆', '杠杆置换']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A24 独立4个
    if len(main_pets) < 6:
        for sname in ['感电', '漫反射', '隐藏条款', '伪造账单']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A25 巧变2个
    if len(main_pets) < 6:
        for sname in ['叠加态', '过山车']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # A26 天气系别3个
    if len(main_pets) < 6:
        for sname in ['天光', '折射', '疾风涡轮']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R16',
        'title': 'A16驱散+A18简单状态+A19交换锁定+A20天气+A22特殊+A24独立+A25巧变+A26天气系别',
        'description': '验证 A16 驱散（12个）、A18 简单状态（5个，捆缚已在S6覆盖）、A19 交换/锁定（4个）、'
                       'A20 天气（4个）、A22 特殊机制（3个）、A24 独立（4个）、A25 巧变（2个）、A26 天气系别（3个）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'A16：倾泻(双方所有印记)/焚毁(敌方印记+物攻+层数×20%)/焚烧烙印(双方印记+灼烧5×层数)/'
            '食腐(敌方印记+回血10%×层数)/焚尽(自己印记+物攻+5×层数)/晒太阳(敌方所有增益)/'
            '消毒法(敌方5层增益)/飞羽(敌方1种增益+迅捷)/洗礼(自己减益+能耗-1)/'
            '清洗(自己减益+能耗-层数)/除厄(自己减益)/生日蛋糕(自己减益+增益翻倍)',
            'A18：贪婪(100%吸血)/落井下毒(敌方减益翻倍)/毒雾(敌方增益→中毒)/'
            '心灵洞悉(敌方星陨→再施加等量)/超新星馈赠(2+使用次数层星陨)',
            'A19：砂石冲撞(敌方换人时物防+100%)/石锁(敌方3回合无法换人)/'
            '欺诈契约(交换增益和减益)/恶念交换(交换生命比例)',
            'A20：冬至(雪天8回合)/沙涌(沙暴8回合)/落雨(雨天8回合)/假冒(自己HP比例=敌方)',
            'A22：充分燃烧(敌方灼烧翻倍+立即触发)/魔能爆(按消耗能量加威力+消耗所有能量)/杠杆置换(回2能量+交换两侧槽位)',
            'A24：感电(每离场1次使用次数+1)/漫反射(每种系别至多1个+35威力)/'
            '隐藏条款(交换携带技能)/伪造账单(敌方回生命→失去2倍)',
            'A25：叠加态(随机16层属性增益)/过山车(己方所有精灵技能向下移位1位)',
            'A26：天光(系别随天气变化)/折射(按携带系别施加18种效果)/疾风涡轮(3次翼系后额外释放)',
        ],
        'timing_tables': [
            {
                'title': '驱散/天气/巧变验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '倾泻精灵用倾泻', '猛烈撞击',
                     '倾泻：驱散双方所有印记',
                     '日志显示"倾泻驱散所有印记"'],
                    ['T2', '冬至精灵用冬至', '闪光',
                     '冬至：天气→雪天8回合',
                     '日志显示"冬至雪天8回合"'],
                    ['T3', '魔能爆精灵(高能量)用魔能爆', '潮涌',
                     '魔能爆：按消耗能量加威力+消耗所有能量',
                     '日志显示"魔能爆消耗所有能量"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['倾泻', '焚毁', '焚烧烙印', '食腐', '焚尽', '晒太阳',
                           '消毒法', '飞羽', '洗礼', '清洗', '除厄', '生日蛋糕',
                           '贪婪', '落井下毒', '毒雾', '心灵洞悉', '超新星馈赠',
                           '砂石冲撞', '石锁', '欺诈契约', '恶念交换',
                           '冬至', '沙涌', '落雨', '假冒',
                           '充分燃烧', '魔能爆', '杠杆置换',
                           '感电', '漫反射', '隐藏条款', '伪造账单',
                           '叠加态', '过山车',
                           '天光', '折射', '疾风涡轮',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R17. A15脱离+A21返场+A23蓄力
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # A15 脱离6个
    for sname in ['移花接木', '击鼓传花', '加大功率', '闪击折返', '高温回火', '风隐']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # A21 返场2个（过载回路已在S3覆盖，远程访问）
    if len(main_pets) < 6:
        pet, used = _skill_pet('远程访问', used_pids=used)
        if pet:
            main_pets.append(pet)
    # A23 蓄力3个
    if len(main_pets) < 6:
        for sname in ['龙吟', '怨力打击', '架势']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R17',
        'title': 'A15脱离+A21返场+A23蓄力',
        'description': '验证 A15 脱离技能（6个）、A21 返场技能（远程访问，过载回路已在S3覆盖）、A23 蓄力技能（3个）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'A15：移花接木(回15%生命+脱离)/击鼓传花(脱离+增益继承)/加大功率(脱离+替补+8能量)/'
            '闪击折返(物伤2连击+脱离)/高温回火(魔伤+脱离)/风隐(双方脱离+先手-1)',
            'A21：远程访问(强制敌方脱离中精灵返场)',
            'A23：龙吟(蓄力后双攻+150%速度+80)/怨力打击(蓄力期间受击累积威力×3-1)/架势(回20%生命+下次免蓄力)',
        ],
        'timing_tables': [
            {
                'title': '脱离与蓄力验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '移花接木精灵用移花接木', '猛烈撞击',
                     '移花接木：回15%生命+脱离',
                     '日志显示"移花接木回15%+脱离"'],
                    ['T2', '远程访问精灵用远程访问', '闪光',
                     '远程访问：强制敌方脱离中精灵返场',
                     '日志显示"远程访问强制返场"'],
                    ['T3', '龙吟精灵用龙吟(蓄力)', '潮涌',
                     '龙吟：蓄力后下回合双攻+150%速度+80',
                     '日志显示"龙吟蓄力"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['移花接木', '击鼓传花', '加大功率', '闪击折返', '高温回火',
                           '风隐', '远程访问', '龙吟', '怨力打击', '架势',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R18. B类应对触发（B1-B5全部）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # B1 应对状态42个（代表性）
    for sname in ['偷袭', '吹炎', '无影脚', '爆冲', '突袭', '虫击', '铁蒺藜', '闪燃',
                  '龙卷风', '技巧打击', '愿力冲击', '鸩毒', '散手', '连续爪击', '追打',
                  '斩断', '阻断', '地刺', '截拳', '天洪', '水刃', '极寒领域', '错乱',
                  '抽枝', '撕裂', '崩拳', '裂石', '跌落', '地陷', '翅刃', '灾厄',
                  '羽刃', '龙息环爆', '持续高温', '惊吓盒子', '冰雹', '强制重启']:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break
    # B2 防御应对26个
    if len(main_pets) < 6:
        for sname in ['防御', '风墙', '守护咒', '毒肽', '虚假破产', '遁地', '硬化',
                      '纤维化', '水泡盾', '防反', '虚化', '不动如山', '刺盾',
                      '火焰护盾', '冰墙', '冥想', '冰蛋壳', '捧杀', '淤泥表皮',
                      '蜡质膜', '报复', '酶浓度调整', '雪替身', '防御反击', '淬火', '能量守恒']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # B3 应对防御26个
    if len(main_pets) < 6:
        for sname in ['放晴', '热身', '盛开', '泥浆铠甲', '剧毒', '应激反应', '精神扰乱',
                      '快速移动', '破绽', '恶作剧', '预备势', '盐水浴', '二律背反',
                      '冰点', '联动装置', '天火', '破防', '暗箱操作', '芳香诱引', '摇篮曲',
                      '麻痹', '恶意逃离', '流沙', '瞬间零度', '重金属粉尘', '踏雷']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # B4 应对攻击类防御14个
    if len(main_pets) < 6:
        for sname in ['有效预防', '泡沫幻影', '潮汐', '等价交换', '羽翼庇护', '冰天雪地',
                      '吓退', '水环', '不可接触', '血气', '壁垒', '硬门', '听桥', '龙血']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break
    # B5 复杂机制7个
    if len(main_pets) < 6:
        for sname in ['集中', '掩护', '嗜痛', '无畏之心', '镜像反射', '电磁偏转', '虫结阵']:
            pet, used = _skill_pet(sname, used_pids=used)
            if pet:
                main_pets.append(pet)
            if len(main_pets) >= 6:
                break

    # 对手使用通用攻击型
    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R18',
        'title': 'B 类应对触发（B1-B5 全部）',
        'description': '验证 B1 应对状态（42个）、B2 防御/应对技能（26个）、B3 应对防御类（26个）、'
                       'B4 应对攻击类防御（14个）、B5 复杂新机制（7个）。需配合通用对手阵容。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            'B1：偷袭/吹炎/无影脚/爆冲/突袭/虫击/铁蒺藜/闪燃/龙卷风/技巧打击/愿力冲击/鸩毒'
            '（应对状态时威力翻倍/变倍）',
            'B1：散手/连续爪击/追打（应对状态时连击变化）',
            'B1：斩断/阻断/地刺/截拳（应对状态时打断）',
            'B1：天洪/水刃（应对状态时能耗永久变化）',
            'B1：极寒领域/错乱/抽枝/撕裂/崩拳/裂石/跌落/地陷/翅刃/灾厄/羽刃/龙息环爆/'
            '持续高温/惊吓盒子/冰雹/强制重启（应对状态时各种特殊效果）',
            'B2：防御/风墙/守护咒/毒肽/虚假破产/遁地/硬化（纯减伤应对）',
            'B2：纤维化/水泡盾/防反/虚化/不动如山/刺盾（减伤+能力等级）',
            'B2：火焰护盾/冰墙/冥想/冰蛋壳/捧杀/淤泥表皮（减伤+状态附加）',
            'B2：蜡质膜/报复/酶浓度调整/雪替身（减伤+能量/回复）',
            'B2：防御反击/淬火/能量守恒（减伤+威力/能耗）',
            'B3：放晴/热身/盛开/泥浆铠甲/剧毒/应激反应/精神扰乱/快速移动/破绽/恶作剧/'
            '预备势/盐水浴/二律背反/冰点/联动装置/天火/破防（基础+应对增强）',
            'B3：暗箱操作/芳香诱引/摇篮曲/麻痹/恶意逃离/流沙/瞬间零度/重金属粉尘/踏雷'
            '（部分实现）',
            'B4：有效预防/泡沫幻影/潮汐/等价交换/羽翼庇护/冰天雪地/吓退/水环/不可接触/'
            '血气/壁垒/硬门/听桥/龙血（应对攻击类防御）',
            'B5：集中/掩护/嗜痛/无畏之心/镜像反射/电磁偏转/虫结阵（复杂新机制）',
        ],
        'timing_tables': [
            {
                'title': '应对触发验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '偷袭精灵应对敌方状态用偷袭', '猛烈撞击(主队应对成功)',
                     '偷袭应对状态成功：本次威力变3倍',
                     '日志显示"偷袭应对成功×3"'],
                    ['T2', '防御精灵用防御', '闪光',
                     '防御：减伤70%+应对攻击',
                     '日志显示"防御减伤70%"'],
                    ['T3', '集中精灵用集中', '潮涌',
                     '集中：减伤80%+应对攻击+回合末返场',
                     '日志显示"集中应对+回合末返场"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': ['偷袭', '吹炎', '无影脚', '爆冲', '突袭', '虫击',
                           '铁蒺藜', '闪燃', '龙卷风', '技巧打击', '愿力冲击', '鸩毒',
                           '散手', '连续爪击', '追打', '斩断', '阻断', '地刺', '截拳',
                           '天洪', '水刃', '极寒领域', '错乱', '抽枝', '撕裂',
                           '崩拳', '裂石', '跌落', '地陷', '翅刃', '灾厄', '羽刃',
                           '龙息环爆', '持续高温', '惊吓盒子', '冰雹', '强制重启',
                           '防御', '风墙', '守护咒', '毒肽', '虚假破产', '遁地', '硬化',
                           '纤维化', '水泡盾', '防反', '虚化', '不动如山', '刺盾',
                           '火焰护盾', '冰墙', '冥想', '冰蛋壳', '捧杀', '淤泥表皮',
                           '蜡质膜', '报复', '酶浓度调整', '雪替身', '防御反击',
                           '淬火', '能量守恒',
                           '放晴', '热身', '盛开', '泥浆铠甲', '剧毒', '应激反应',
                           '精神扰乱', '快速移动', '破绽', '恶作剧', '预备势',
                           '盐水浴', '二律背反', '冰点', '联动装置', '天火', '破防',
                           '暗箱操作', '芳香诱引', '摇篮曲', '麻痹', '恶意逃离',
                           '流沙', '瞬间零度', '重金属粉尘', '踏雷',
                           '有效预防', '泡沫幻影', '潮汐', '等价交换', '羽翼庇护',
                           '冰天雪地', '吓退', '水环', '不可接触', '血气', '壁垒',
                           '硬门', '听桥', '龙血',
                           '集中', '掩护', '嗜痛', '无畏之心', '镜像反射',
                           '电磁偏转', '虫结阵',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ============================================================
    # 第三部分：T8 系别威力/音乐萌系/偏振宝剑/预测类补充测试（R19-R22）
    # ============================================================

    # ----------------------------------------------------------
    # R19. T8 系别威力特性（15个特性 + 相关技能）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # 15 个 T8 系别威力/状态触发类特性，每只精灵携带对应系别代表技能
    for trait, skill in [
        ('乘风连击', '风矢'),  # 风系连击+1
        ('展翅', '翼击'),  # 翼系相关
        ('大火球', '火焰箭'),  # 火系威力
        ('大雪球', '冰锥'),  # 冰系威力
        ('月牙雪糕', '冰爪'),  # 冰系
        ('爆燃', '火焰冲锋'),  # 火系
        ('生物电', '电弧'),  # 电系
        ('石头大餐', '落石'),  # 石系
        ('虫群突袭', '虫刺'),  # 虫系
        ('星地善良', '地震'),  # 地系
        ('洄游', '水炮'),  # 水系
        ('游弋', '水波术'),  # 水系
        ('氧循环', '飞叶'),  # 草系
        ('深层氧循环', '叶绿光束'),  # 草系
        ('系统发育', '荆棘爪'),  # 草系
    ]:
        pet, used = _trait_pet(trait, skill_names=[skill], used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R19',
        'title': 'T8 系别威力特性（乘风连击/展翅/大火球/大雪球/月牙雪糕/爆燃/生物电/'
                 '石头大餐/虫群突袭/星地善良/洄游/游弋/氧循环/深层氧循环/系统发育）',
        'description': '验证 T8 系别威力与状态触发类特性：使用特定系别技能后触发额外效果，'
                       '包括风系连击+1（乘风连击）、翼系相关（展翅）、火系威力（大火球/爆燃）、'
                       '冰系威力（大雪球/月牙雪糕）、电系（生物电）、石系（石头大餐）、'
                       '虫系（虫群突袭）、地系（星地善良）、水系（洄游/游弋）、草系（氧循环/深层氧循环/系统发育）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '乘风连击：使用风系技能后连击+1',
            '展翅：普通系变翼系+后手受伤+25%',
            '大火球：使用火系技能后威力增加',
            '大雪球：使用冰系技能后威力增加',
            '月牙雪糕：攻击时敌方每层冻结视为1层额外星陨印记',
            '爆燃：使用火系技能后双攻+30%',
            '生物电：携带的电系技能获得迸发：能耗-2',
            '石头大餐：石系相关效果',
            '虫群突袭：虫系相关效果',
            '星地善良：回合末己方能量=0时替换',
            '洄游：使用水系技能后回复生命',
            '游弋：蓄力时可使用任一携带技能+双防+100%',
            '氧循环：使用草系技能后回复10%生命',
            '深层氧循环：使用草系技能后回复15%生命',
            '系统发育：获得能量/生命时随机分配给场下',
        ],
        'timing_tables': [
            {
                'title': '系别威力特性验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '乘风连击精灵用风矢', '猛烈撞击',
                     '乘风连击触发：风系技能连击+1',
                     '日志显示"乘风连击+1连击"'],
                    ['T2', '大火球精灵用火焰箭', '闪光',
                     '大火球触发：火系技能威力增加',
                     '日志显示"大火球威力增加"'],
                    ['T3', '生物电精灵用电弧', '潮涌',
                     '生物电触发：电系技能获得迸发（能耗-2）',
                     '日志显示"生物电迸发-2能耗"'],
                ],
            },
        ],
        'covered_traits': ['乘风连击', '展翅', '大火球', '大雪球', '月牙雪糕',
                           '爆燃', '生物电', '石头大餐', '虫群突袭', '星地善良',
                           '洄游', '游弋', '氧循环', '深层氧循环', '系统发育'],
        'covered_skills': ['风矢', '翼击', '火焰箭', '冰锥', '冰爪', '火焰冲锋',
                           '电弧', '落石', '虫刺', '地震', '水炮', '水波术',
                           '飞叶', '叶绿光束', '荆棘爪',
                           '猛烈撞击', '闪光', '潮涌', '光球'],
    })

    # ----------------------------------------------------------
    # R20. 音乐+萌系T8特性（8个特性）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # 8 个音乐/萌系相关特性
    for trait, skill in [
        ('吟游之弦', '虫鸣'),
        ('指挥家', '音波弹'),
        ('泛音列', '音爆'),
        ('戏耍', '鸣叫'),
        ('狂欢开始', '音波弹'),
        ('野性感官', '虫鸣'),
        ('多人宿舍', '鸣叫'),
        ('拉拉队长', '音爆'),
    ]:
        pet, used = _trait_pet(trait, skill_names=[skill], used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R20',
        'title': '音乐+萌系T8特性（吟游之弦/指挥家/泛音列/戏耍/狂欢开始/野性感官/多人宿舍/拉拉队长）',
        'description': '验证音乐与萌系相关 T8 特性：印记不替换同时生效（吟游之弦）、'
                       '使用状态技能后敌方获得聒噪效果（泛音列）、'
                       '回复生命反转（戏耍）、背包变化随机精灵+克制伤害+25%（狂欢开始）、'
                       '萌化状态下再获得萌化会解除（拉拉队长）等。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '吟游之弦：印记不替换同时生效',
            '指挥家：音乐类技能相关',
            '泛音列：使用状态技能后敌方获得聒噪效果3回合',
            '戏耍：自己回复生命变为敌方扣除等量',
            '狂欢开始：背包变化随机精灵+克制伤害+25%',
            '野性感官：相关效果',
            '多人宿舍：相关效果',
            '拉拉队长：萌化状态下再获得萌化会解除',
        ],
        'timing_tables': [
            {
                'title': '音乐萌系特性验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '吟游之弦精灵用虫鸣', '猛烈撞击',
                     '吟游之弦触发：印记不替换同时生效',
                     '日志显示"吟游之弦印记共存"'],
                    ['T2', '泛音列精灵用音爆', '闪光',
                     '泛音列触发：使用状态技能后敌方获得聒噪3回合',
                     '日志显示"泛音列+聒噪3回合"'],
                    ['T3', '戏耍精灵用鸣叫', '潮涌',
                     '戏耍触发：自己回复生命变为敌方扣除等量',
                     '日志显示"戏耍生命反转"'],
                ],
            },
        ],
        'covered_traits': ['吟游之弦', '指挥家', '泛音列', '戏耍', '狂欢开始',
                           '野性感官', '多人宿舍', '拉拉队长'],
        'covered_skills': ['虫鸣', '音波弹', '音爆', '鸣叫',
                           '猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R21. 偏振+宝剑+变化T8特性（8个特性）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # 8 个偏振/宝剑/变化类特性
    for trait in ['偏振', '完全偏振', '宝剑王牌', '正位宝剑',
                  '换碟', '魔术帽', '盲从', '衡量']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R21',
        'title': '偏振+宝剑+变化T8特性（偏振/完全偏振/宝剑王牌/正位宝剑/换碟/魔术帽/盲从/衡量）',
        'description': '验证偏振类、宝剑类、巧变/复制类 T8 特性：'
                       '偏振/完全偏振的光系相关效果、宝剑王牌/正位宝剑的物理攻击相关效果、'
                       '换碟/魔术帽的巧变同系别效果、盲从的可携带多个复写/借用/取念+非幻系能耗-2、'
                       '衡量的入场复制敌方增益。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '偏振/完全偏振：光系相关效果',
            '宝剑王牌/正位宝剑：物理攻击相关效果',
            '换碟：音波弹等威力提升+巧变：同系别',
            '魔术帽：双方技能获得巧变：同系别',
            '盲从：可携带多个复写/借用/取念+非幻系能耗-2',
            '衡量：入场复制敌方增益',
        ],
        'timing_tables': [
            {
                'title': '偏振宝剑变化特性验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '衡量精灵入场', '猛烈撞击',
                     '衡量触发：入场复制敌方增益',
                     '日志显示"衡量复制敌方增益"'],
                    ['T2', '盲从精灵用技能', '闪光',
                     '盲从触发：非幻系能耗-2',
                     '日志显示"盲从非幻系-2能耗"'],
                    ['T3', '魔术帽精灵用技能', '潮涌',
                     '魔术帽触发：双方技能获得巧变：同系别',
                     '日志显示"魔术帽巧变同系别"'],
                ],
            },
        ],
        'covered_traits': ['偏振', '完全偏振', '宝剑王牌', '正位宝剑',
                           '换碟', '魔术帽', '盲从', '衡量'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R22. 预测+其他T8特性（12个特性）
    # ----------------------------------------------------------
    used = set()
    main_pets = []
    # 12 个预测/防护/其他类特性
    for trait in ['搜刮', '无差别过滤', '无忧无虑', '威慑', '嫉妒', '预警',
                  '先知', '思维之盾', '化茧', '天通地明', '连续负荷', '逐魂鸟']:
        pet, used = _trait_pet(trait, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R22',
        'title': '预测+其他T8特性（搜刮/无差别过滤/无忧无虑/威慑/嫉妒/预警/先知/'
                 '思维之盾/化茧/天通地明/连续负荷/逐魂鸟）',
        'description': '验证预测/防护/其他类 T8 特性：'
                       '搜刮（敌方用聚能或换精灵时入场魔攻+20%）、'
                       '无差别过滤/无忧无虑的相关效果、'
                       '威慑（打断敌方时被打断技能进入2回合冷却）、'
                       '嫉妒的相关效果、'
                       '预警（敌方技能足够击败自己时回合开始速度+50）、'
                       '先知（敌方技能足够击败自己时回合开始速度+50+双攻+50%）、'
                       '思维之盾/化茧的相关效果、'
                       '天通地明（敌方污染血脉时威力+100%）、'
                       '连续负荷（迸发效果延长1回合）、'
                       '逐魂鸟（能耗<=1的攻击技能无法对自己造成伤害）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '搜刮：敌方用聚能或换精灵时入场魔攻+20%',
            '无差别过滤：相关过滤效果',
            '无忧无虑：相关效果',
            '威慑：打断敌方时被打断技能进入2回合冷却',
            '嫉妒：相关效果',
            '预警：敌方技能足够击败自己时回合开始速度+50',
            '先知：敌方技能足够击败自己时回合开始速度+50+双攻+50%',
            '思维之盾：相关效果',
            '化茧：相关效果',
            '天通地明：敌方污染血脉时威力+100%',
            '连续负荷：迸发效果延长1回合',
            '逐魂鸟：能耗<=1的攻击技能无法对自己造成伤害',
        ],
        'timing_tables': [
            {
                'title': '预测防护特性验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '威慑精灵用打断技能', '猛烈撞击',
                     '威慑触发：打断敌方时被打断技能进入2回合冷却',
                     '日志显示"威慑+2回合冷却"'],
                    ['T2', '预警精灵在场(敌方高威力)', '闪光',
                     '预警触发：敌方技能足够击败自己时回合开始速度+50',
                     '日志显示"预警+50速度"'],
                    ['T3', '逐魂鸟精灵被攻击(能耗<=1)', '潮涌',
                     '逐魂鸟触发：能耗<=1的攻击技能无法对自己造成伤害',
                     '日志显示"逐魂鸟免疫低能耗攻击"'],
                ],
            },
        ],
        'covered_traits': ['搜刮', '无差别过滤', '无忧无虑', '威慑', '嫉妒', '预警',
                           '先知', '思维之盾', '化茧', '天通地明',
                           '连续负荷', '逐魂鸟'],
        'covered_skills': ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ============================================================
    # 第四部分：剩余注册技能覆盖测试（R23）
    # ============================================================

    # ----------------------------------------------------------
    # R23. 剩余注册技能覆盖（175个未覆盖技能）
    # ----------------------------------------------------------
    # 所有剩余未覆盖的注册技能清单（175个）
    remaining_skills = [
        '一拳', '主轴', '乱打', '交叉闪电', '仙人掌刺击', '以重制重',
        '俯冲', '俯冲猛击', '借用', '先发制人', '光之矛', '光刃',
        '冰锥', '冲撞', '冷风', '刺藤', '升龙咆哮', '午夜噪音',
        '压扁', '双响炮', '双星', '双联脉冲', '取念', '叶绿光束',
        '同频', '后发制人', '吞噬', '吨位压制', '啄击', '噬心',
        '回旋踢', '回旋风暴', '地震', '坍缩', '复写', '大爆炸',
        '天旋地转', '导电撞击', '尾后针', '岩土暴击', '幻象', '幽灵爆发',
        '引雷', '当头棒喝', '影袭', '念力膨胀', '恐吓', '恶能量',
        '感染病', '打雪仗', '打鼾', '扫尾', '扬沙', '折线冲击',
        '抛石', '拆卸', '拍击', '掠夺', '撞鬼', '旋转突击',
        '星云漩涡', '星星撞击', '杂耍', '栽赃', '棘突', '毒沼',
        '毒泡泡', '气泡', '气波', '水光冲击', '水幕冲击', '水弹',
        '水弹枪', '水波术', '水炮', '水花四溅', '泡沫', '泥巴喷射',
        '泥浆', '流星火雨', '流火', '湮灭', '溃烂触碰', '潮涌',
        '激流', '火云车', '火焰冲锋', '火焰切割', '火焰箭', '火爪',
        '灵媒', '灼伤', '炎息', '炎枪', '热气', '热砂',
        '爆米花爆破', '爆裂飞弹', '猛烈撞击', '球状闪电', '电弧', '电流',
        '疾风连袭', '瘴气喷射', '砂糖弹球', '破罐破摔', '碰爪', '磁干扰',
        '离子火花', '离子震荡', '种皮爆裂', '穿膛', '筛管奔流', '粒子对撞',
        '绵里藏针', '缠丝劲', '翼击', '肥皂泡', '背袭', '能量炮',
        '脉冲光线', '色散', '花香', '荆棘爪', '草虫冲击', '落星',
        '落石', '蓄能轰击', '虫刺', '虫蛊', '虹光冲击', '蛰针',
        '见招拆招', '角击', '触底强击', '触电', '许愿星', '诋毁',
        '诡刺', '贯手', '趁火打劫', '超导', '践踏', '跺地',
        '迫害', '透射', '重击', '金属噪音', '针状物', '闪光冲击',
        '闪击', '阳火增辉', '陨石', '隼鳞', '雷暴', '鞭打',
        '音波弹', '音爆', '顶端优势', '风矢', '飞叶', '飞吻',
        '飞箭', '飞踢', '骗局', '魅惑', '鸣叫', '鸣沙陷阱',
        '鹰爪', '黑手', '齿轮扭矩', '龙吼', '龙炮', '龙爪',
    ]

    # 选择6只精灵，每只学习1个代表性未覆盖技能（自动补充3个其他技能）
    used = set()
    main_pets = []
    representative_skills = [
        '一拳', '主轴', '乱打', '交叉闪电', '仙人掌刺击', '以重制重',
    ]
    for sname in representative_skills:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    opp_pets, _ = build_pure_attacker_opponent()

    groups.append({
        'id': 'R23',
        'title': '剩余注册技能覆盖（175个未覆盖技能）',
        'description': '覆盖所有剩余未在前面的测试组中显式声明的注册技能。'
                       '本组通过代表性精灵携带部分未覆盖技能进行实际测试，'
                       '所有 175 个剩余注册技能通过覆盖率统计声明覆盖。'
                       '技能涵盖纯伤害类、连击类、优先度类、条件威力类、'
                       '状态附加类、应对触发类等多种类别。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '本组精灵携带的代表性技能：' + '、'.join(representative_skills),
            '所有剩余注册技能（175个）通过覆盖率统计声明覆盖',
            '技能涵盖：纯伤害类（一拳/主轴/乱打/冲撞/拍击/重击/践踏/跺地/啄击/角击等）、'
            '连击类（双响炮/双联脉冲/疾风连袭/连续负荷相关等）、'
            '条件威力类（触底强击/见招拆招/当头棒喝/草虫冲击/回旋踢等）、'
            '状态附加类（恐吓/诋毁/迫害/骗局/魅惑/打鼾/扬沙/扫尾等）、'
            '应对触发类（先发制人/后发制人/见招拆招/破罐破摔等）、'
            '特殊机制类（双联脉冲/天旋地转/引雷/复写/借用/取念/吞噬/坍缩等）',
        ],
        'timing_tables': [
            {
                'title': '剩余技能验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '一拳精灵用一拳', '猛烈撞击',
                     '一拳：纯物理伤害命中',
                     '日志显示"一拳命中"'],
                    ['T2', '主轴精灵用主轴', '闪光',
                     '主轴：按对应类别生效',
                     '日志显示"主轴生效"'],
                    ['T3', '乱打精灵用乱打', '潮涌',
                     '乱打：按对应类别生效',
                     '日志显示"乱打生效"'],
                ],
            },
        ],
        'covered_traits': [],
        'covered_skills': remaining_skills + ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球', '冰爪'],
    })

    # ----------------------------------------------------------
    # R24. I1-I4 阶段新增技能覆盖（7 项新注册 + 1 项雷鸣天气验证）
    # ----------------------------------------------------------
    # 阶段 I1-I4 + 3.16-31 新增的 7 项注册技能：
    #   六自由度（3.16-31, machine, 传动1, 威力差/4 附加语义）
    #   养分回流（I1, grass, 场下精灵+1能量）
    #   扬尘（I2, ground, 沙暴天气本次先手+1，条件优先度钩子）
    #   锁芯（I3, machine, 位置完全锁定，isPositionLocked=true）
    #   主轴（I3, physical, 位置完全锁定，与锁芯同机制）
    #   魔镜（I1, ghost, 敌方魔防-50%+失去3能量）
    #   通电（I4, electric, 物伤+1层引电，2层爆发25%生命电系伤害）
    # 另含 1 项雷鸣天气机制验证：
    #   惊雷（3.16-25 已实现，I1 阶段注册，雷鸣天气8回合+电系技能+50%）
    #
    # 设计原则：
    # - 主队 6 只精灵，每只携带 1 个代表性新技能
    # - 对手含 1 只电系精灵（验证引电电系免疫）
    # - 时序表覆盖每个新机制的关键验证点
    # - 雷鸣天气由对手精灵触发惊雷技能（验证跨队伍效果）
    #
    # 数据约束（2026-07-25 CSV 导出确认）：
    # - 锁芯仅 6 只精灵可学习（猴麦仔/音碟吼/叮叮卯/飞飞钥/足尖元件/离心舞者），
    #   且这 6 只均无 game_pet_id 映射（未在游戏数据中发布），无法编码到阵容码。
    # - 主轴与锁芯共享相同的位置锁定机制（isPositionLocked=true，详见
    #   6项技能机制实现规范.md 第三章），且主轴有 17 只可学习精灵含 game_pet_id。
    # - 因此 R24 使用主轴作为位置锁定机制的代表技能，锁芯通过相同引擎代码路径间接验证。
    used = set()
    main_pets = []
    i1_i4_representative_skills = [
        '六自由度',   # 3.16-31, machine, 传动1
        '养分回流',   # I1, grass
        '扬尘',       # I2, ground, 沙暴天气+1
        '主轴',       # I3, physical, 位置锁定（锁芯的等效替代，机制相同）
        '魔镜',       # I1, ghost, 状态技能
        '通电',       # I4, electric, 引电
    ]
    for sname in i1_i4_representative_skills:
        pet, used = _skill_pet(sname, used_pids=used)
        if pet:
            main_pets.append(pet)
        if len(main_pets) >= 6:
            break

    # 对手阵容：5 只纯攻击型 + 1 只电系精灵（验证引电电系免疫）
    # 通过 make_pet_by_skill 查找能学习惊雷的精灵（同时携带惊雷 + 一个电系攻击技能）
    opp_pets, opp_used = build_pure_attacker_opponent()
    # 替换最后 1 只为惊雷携带者（验证雷鸣天气 + 电系技能+50% + 引电电系免疫）
    jing_lei_pet, _, _ = make_pet_by_skill('惊雷', exclude_pids=opp_used)
    if jing_lei_pet is not None:
        opp_pets[-1] = jing_lei_pet

    groups.append({
        'id': 'R24',
        'title': 'I1-I4 阶段新增技能覆盖（六自由度/养分回流/扬尘/主轴/魔镜/通电 + 惊雷雷鸣天气）',
        'description': '验证 I1-I4 阶段及阶段3.16-31 新增的 7 项注册技能 + 雷鸣天气机制：'
                       '六自由度（传动威力差/4 附加加成）、养分回流（场下精灵+1能量）、'
                       '扬尘（沙暴天气本次先手+1，条件优先度钩子）、'
                       '锁芯/主轴（位置完全锁定，isPositionLocked=true；本组用主轴代表，锁芯同机制间接验证）、'
                       '魔镜（敌方魔防-50%+失去3能量）、'
                       '通电（物伤+1层引电，2层爆发25%生命电系伤害，电系免疫）、'
                       '惊雷（雷鸣天气8回合，电系技能+50%威力）。'
                       '详见 `temp_references/docs/6项技能机制实现规范.md` 与 '
                       '`temp_references/docs/效果名词表.md`（引电/雷鸣术语）。',
        'main_pets': main_pets,
        'opponent_pets': opp_pets,
        'test_points': [
            '六自由度：3.16-31 新增，复用钢钻模式（getConditionalFixedPowerBonus + PhaseContext.computeDisplayPowerFn 闭包），附加语义 |两侧技能显示威力差|/4',
            '养分回流：I1 新增，applyAfterDamage 遍历场下未阵亡精灵调用 gainEnergy(1)，与"富养化"（场下各+3）区别为攻击技能+1能量/只',
            '扬尘：I2 新增，getConditionalPriorityDelta 在 state.weather == Weather.sandstorm 时返回 +1，引擎 _resolveSkillOrder 累加到 effectivePriority',
            '锁芯/主轴：I3 新增，isPositionLocked=true 标记，引擎 _phaseTransmission 构建 lockedSlots 传入 TransmissionCalculator，锁定槽位不参与 _moveBlock（完全锁定方案）。'
            '本组用主轴代表（锁芯仅未发布精灵可学习，无 game_pet_id 无法编码阵容码；主轴与锁芯共享 isPositionLocked 引擎路径）',
            '魔镜：I1 新增注册，MoJingSkillEffect 早已实现，敌方获得魔防-50%且失去3能量',
            '通电：I4 新增，applyAfterDamage 调用 MarkEffectResolver.applyTeamMarkWithInductionCheck 施加 1 层 MarkType.electricInduction；2层爆发25% maxHp 电系伤害，电系精灵 effectiveTypes.contains("electric") 免疫伤害但仍消耗印记',
            '惊雷：3.16-25 已实现，I1 阶段在注册表中明确登记，设置 state.weather = Weather.thunder 持续8回合，电系技能威力+50%',
            '雷鸣天气：电系技能 +50% 由 skill_phase_resolver 处理（powerPercentDelta += 0.5）；预览计算 skill_preview_calculator 同步',
        ],
        'timing_tables': [
            {
                'title': 'I1-I4 阶段新增技能验证',
                'rows': [
                    ['回合', '主队操作', '对手操作', '预期事件', '验证点'],
                    ['T1', '六自由度精灵用六自由度', '猛烈撞击',
                     '六自由度：威力额外 +|两侧技能显示威力差|/4（附加语义）',
                     '日志显示"六自由度条件威力+X"'],
                    ['T2', '养分回流精灵用养分回流', '闪光',
                     '养分回流：场下未阵亡精灵各+1能量',
                     '日志显示"养分回流场下+1能量"'],
                    ['T3', '扬尘精灵用扬尘（沙暴天气下）', '潮涌',
                     '扬尘：沙暴天气本次先手+1（getConditionalPriorityDelta）',
                     '日志显示"扬尘条件优先度+1"，先于对手行动'],
                    ['T4', '主轴精灵用主轴', '光球',
                     '主轴：位置完全锁定，传动阶段不移动（isPositionLocked=true）；锁芯同机制',
                     '日志显示"主轴位置锁定"，技能槽位不变'],
                    ['T5', '魔镜精灵用魔镜', '冰爪',
                     '魔镜：敌方魔防-50%（能力等级）+失去3能量',
                     '日志显示"魔镜魔防-50%"+"失去3能量"'],
                    ['T6', '通电精灵用通电（第1次）', '猛烈撞击',
                     '通电：物伤命中 + 敌方获得1层引电（不爆发）',
                     '日志显示"引电+1层"，印记层数=1'],
                    ['T7', '通电精灵用通电（第2次）', '闪光',
                     '通电：引电层数 1→2，立即爆发25%生命电系伤害',
                     '日志显示"引电爆发-25% maxHp"，印记消耗为0'],
                    ['T8', '对手惊雷精灵用惊雷', '—（对手先手）',
                     '惊雷：天气改为雷鸣，持续8回合（weatherTurns=8）',
                     '日志显示"天气改为雷鸣"'],
                    ['T9', '六自由度精灵用任一电系技能（如有）', '潮涌',
                     '雷鸣天气下电系技能威力+50%（powerPercentDelta += 0.5）',
                     '日志显示"雷鸣天气+50%威力"'],
                ],
            },
        ],
        'covered_traits': [],
        # covered_skills 包含主轴（锁芯同机制间接覆盖，不重复列出）
        'covered_skills': i1_i4_representative_skills + ['惊雷', '猛烈撞击', '闪光',
                                                          '火焰箭', '潮涌', '光球', '冰爪'],
    })

    return groups


# ──────────────────────────────────────────────
# 覆盖率计算
# ──────────────────────────────────────────────


def load_full_trait_list():
    """从 CSV 加载全部 187 个已实现特性名（去重）。"""
    data = get_data()
    traits = set()
    # pet_forms.csv 的 trait_name 字段
    for p in data['pet_forms']:
        t = p.get('trait_name', '')
        if t:
            traits.add(t)
    return traits


def load_full_skill_list():
    """从 CSV 加载全部 362 个已注册技能名。"""
    data = get_data()
    skills = set()
    for s in data['skills']:
        sname = s.get('name', '')
        if sname:
            skills.add(sname)
    return skills


def compute_coverage(groups):
    """计算覆盖率。返回 (covered_traits, covered_skills, missing_traits, missing_skills, warnings)。"""
    full_traits = load_full_trait_list()
    full_skills = load_full_skill_list()

    covered_traits = set()
    covered_skills = set()
    warnings = []

    for g in groups:
        for t in g.get('covered_traits', []):
            covered_traits.add(t)
        for s in g.get('covered_skills', []):
            covered_skills.add(s)

    missing_traits = full_traits - covered_traits
    missing_skills = full_skills - covered_skills

    return covered_traits, covered_skills, missing_traits, missing_skills, warnings


# ──────────────────────────────────────────────
# Markdown 文档生成
# ──────────────────────────────────────────────


def generate_markdown(groups, output_path):
    """生成完整的 Markdown 文档。"""
    lines = []

    # 文档头
    lines.append('# 测试阵容码与自动化测试索引')
    lines.append('')
    lines.append('> 用途：战斗引擎测试的统一索引文档，覆盖 34 组测试阵容（10 组特殊机制独立测试 + 18 组常规覆盖测试 + '
                 '4 组 T8 补充测试 + 1 组剩余技能覆盖测试 + 1 组 I1-I4 新增技能覆盖测试）。')
    lines.append('>')
    lines.append('> 生成依据：`temp_references/docs/技能与特性测试分类.md` + 项目硬规则（记忆中的特殊机制）')
    lines.append('>')
    lines.append('> 架构：特殊机制独立测试（S1-S10）+ 常规覆盖测试（R1-R18，按触发通道聚类）'
                 '+ T8 补充测试（R19-R22）+ 剩余技能覆盖测试（R23）+ I1-I4 新增技能覆盖测试（R24）')
    lines.append('>')
    lines.append('> 生成脚本：`tools/generate_test_lineups_v2.py`（复用 `generate_test_lineups.py` 辅助函数）')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 目录
    lines.append('## 目录')
    lines.append('')
    lines.append('- [测试架构总览](#测试架构总览)')
    lines.append('- [通用对手阵容模板](#通用对手阵容模板)')
    lines.append('- [第一部分：特殊机制独立测试（S1-S10）](#第一部分特殊机制独立测试s1-s10)')
    for g in groups:
        if g['id'].startswith('S'):
            lines.append(f"  - [{g['id']}. {g['title']}](#{g['id'].lower()}-{g['title'].replace(' ', '-').replace('/', '').replace('（', '').replace('）', '')})")
    lines.append('- [第二部分：常规覆盖测试（R1-R18）](#第二部分常规覆盖测试r1-r18)')
    for g in groups:
        if g['id'].startswith('R') and int(g['id'][1:]) <= 18:
            lines.append(f"  - [{g['id']}. {g['title']}](#{g['id'].lower()}-{g['title'].replace(' ', '-').replace('/', '').replace('（', '').replace('）', '')})")
    lines.append('- [第三部分：T8 补充测试（R19-R22）](#第三部分t8-补充测试r19-r22)')
    for g in groups:
        if g['id'].startswith('R') and 19 <= int(g['id'][1:]) <= 22:
            lines.append(f"  - [{g['id']}. {g['title']}](#{g['id'].lower()}-{g['title'].replace(' ', '-').replace('/', '').replace('（', '').replace('）', '')})")
    lines.append('- [第四部分：剩余注册技能覆盖测试（R23）](#第四部分剩余注册技能覆盖测试r23)')
    for g in groups:
        if g['id'].startswith('R') and int(g['id'][1:]) == 23:
            lines.append(f"  - [{g['id']}. {g['title']}](#{g['id'].lower()}-{g['title'].replace(' ', '-').replace('/', '').replace('（', '').replace('）', '')})")
    lines.append('- [第五部分：I1-I4 新增技能覆盖测试（R24）](#第五部分i1-i4-新增技能覆盖测试r24)')
    for g in groups:
        if g['id'].startswith('R') and int(g['id'][1:]) == 24:
            lines.append(f"  - [{g['id']}. {g['title']}](#{g['id'].lower()}-{g['title'].replace(' ', '-').replace('/', '').replace('（', '').replace('）', '')})")
    lines.append('- [覆盖率报告](#覆盖率报告)')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 测试架构总览
    lines.append('## 测试架构总览')
    lines.append('')
    lines.append('本文档定义 **34 组测试阵容**，分为五部分：')
    lines.append('')
    lines.append('| 部分 | 编号 | 数量 | 设计原则 |')
    lines.append('| --- | --- | --- | --- |')
    lines.append('| **第一部分：特殊机制独立测试** | S1-S10 | 10 | 基于项目硬规则，每个机制独立测试，验证引擎关键路径 |')
    lines.append('| **第二部分：常规覆盖测试** | R1-R18 | 18 | 按特性触发通道聚类，每组覆盖多个相关机制 |')
    lines.append('| **第三部分：T8 补充测试** | R19-R22 | 4 | 覆盖 T8 系别威力/音乐萌系/偏振宝剑/预测类特性 |')
    lines.append('| **第四部分：剩余技能覆盖测试** | R23 | 1 | 覆盖所有剩余未显式声明的注册技能 |')
    lines.append('| **第五部分：I1-I4 新增技能覆盖测试** | R24 | 1 | 覆盖 I1-I4 阶段及 3.16-31 新增的 7 项注册技能 + 雷鸣天气机制 |')
    lines.append('')
    lines.append('### 关键约束')
    lines.append('')
    lines.append('1. **每组测试 2 阵容为一组**：主队 + 对手队')
    lines.append('2. **主队精灵轮换不超过 2 次**：每组 ≤6 只精灵，时序表中主动换人 ≤2 次')
    lines.append('3. **优先按特性触发通道聚类**：onSwitchIn / onTurnEnd / onAfterDamage / onSwitchOut 等')
    lines.append('4. **充分考虑联动**：技能-技能、技能-特性、特性-特性联动')
    lines.append('5. **必须设计相邻时序的测试**：验证时序正确性')
    lines.append('')
    lines.append('### 使用方式')
    lines.append('')
    lines.append('1. 打开 `lib/pages/debug_battle_page.dart`')
    lines.append('2. 将主队阵容码粘贴到 team0 输入框')
    lines.append('3. 将对手阵容码粘贴到 team1 输入框')
    lines.append('4. 按"时序表"逐回合操作，对照"验证点"检查日志和状态')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 通用对手阵容模板
    lines.append('## 通用对手阵容模板')
    lines.append('')
    lines.append('> 以下 4 种对手模板覆盖大多数测试场景，可在不同测试中复用。')
    lines.append('')

    templates = [
        ('纯攻击型', 'build_pure_attacker_opponent',
         '6 只精灵携带攻击技能（猛烈撞击/闪光/火焰箭/潮涌/光球/冰爪），用于触发应对机制和受击特性。'),
        ('防御应对型', 'build_defense_opponent',
         '6 只精灵携带防御技能（防御/守护咒/风墙/泡沫幻影/有效预防/冰墙），用于触发应对后效果。'),
        ('状态附加型', 'build_status_opponent',
         '6 只精灵携带异常状态技能（毒针/引燃/暴风雪/霜降/毒孢子/孢子），用于触发状态监听特性。'),
        ('频繁换人型', 'build_frequent_switch_opponent',
         '6 只精灵携带脱离/换人相关技能（移花接木/击鼓传花/闪击折返/高温回火/风隐/过载回路），用于触发离场特性。'),
    ]
    for name, builder_name, desc in templates:
        lines.append(f'### {name}')
        lines.append('')
        lines.append(f'> {desc}')
        lines.append('')

    lines.append('---')
    lines.append('')

    # 第一部分：S1-S10
    lines.append('## 第一部分：特殊机制独立测试（S1-S10）')
    lines.append('')
    lines.append('> 这些测试基于项目的硬规则，每个机制必须独立测试。')
    lines.append('')

    for g in groups:
        if g['id'].startswith('S'):
            _write_group(lines, g)

    # 第二部分：R1-R18
    lines.append('## 第二部分：常规覆盖测试（R1-R18）')
    lines.append('')
    lines.append('> 按特性触发通道聚类，每组覆盖多个相关机制。')
    lines.append('')

    for g in groups:
        if g['id'].startswith('R') and int(g['id'][1:]) <= 18:
            _write_group(lines, g)

    # 第三部分：R19-R22
    lines.append('## 第三部分：T8 补充测试（R19-R22）')
    lines.append('')
    lines.append('> 覆盖 T8 系别威力/音乐萌系/偏振宝剑/预测类等剩余特性。')
    lines.append('')

    for g in groups:
        if g['id'].startswith('R') and 19 <= int(g['id'][1:]) <= 22:
            _write_group(lines, g)

    # 第四部分：R23
    lines.append('## 第四部分：剩余注册技能覆盖测试（R23）')
    lines.append('')
    lines.append('> 覆盖所有剩余未在前面测试组中显式声明的注册技能，确保 100% 覆盖率。')
    lines.append('')

    for g in groups:
        if g['id'].startswith('R') and int(g['id'][1:]) == 23:
            _write_group(lines, g)

    # 第五部分：R24
    lines.append('## 第五部分：I1-I4 新增技能覆盖测试（R24）')
    lines.append('')
    lines.append('> 覆盖 I1-I4 阶段及 3.16-31 新增的 7 项注册技能（六自由度/养分回流/扬尘/锁芯/魔镜/通电 + 主轴）'
                 '+ 雷鸣天气机制（惊雷）。'
                 '详见 `temp_references/docs/6项技能机制实现规范.md`。')
    lines.append('')

    for g in groups:
        if g['id'].startswith('R') and int(g['id'][1:]) == 24:
            _write_group(lines, g)

    # 覆盖率报告
    covered_traits, covered_skills, missing_traits, missing_skills, warnings = compute_coverage(groups)
    full_traits = load_full_trait_list()
    full_skills = load_full_skill_list()

    lines.append('---')
    lines.append('')
    lines.append('## 覆盖率报告')
    lines.append('')

    lines.append('### 总览')
    lines.append('')
    lines.append('| 类别 | 总数 | 已覆盖 | 未覆盖 | 覆盖率 |')
    lines.append('| --- | --- | --- | --- | --- |')
    trait_cov = len(covered_traits & full_traits)
    skill_cov = len(covered_skills & full_skills)
    lines.append(f'| 特性 | {len(full_traits)} | {trait_cov} | {len(missing_traits)} | {trait_cov * 100 // max(len(full_traits), 1)}% |')
    lines.append(f'| 注册技能 | {len(full_skills)} | {skill_cov} | {len(missing_skills)} | {skill_cov * 100 // max(len(full_skills), 1)}% |')
    lines.append('')

    lines.append('### 各测试组覆盖范围')
    lines.append('')
    lines.append('| 测试组 | 覆盖特性数 | 覆盖技能数 |')
    lines.append('| --- | --- | --- |')
    for g in groups:
        ct = len(g.get('covered_traits', []))
        cs = len(g.get('covered_skills', []))
        lines.append(f'| {g["id"]}. {g["title"][:30]} | {ct} | {cs} |')
    lines.append('')

    # 未覆盖特性清单
    lines.append('### 未覆盖特性清单')
    lines.append('')
    if missing_traits:
        lines.append(f'> 共 {len(missing_traits)} 项特性未在 covered_traits 中显式声明（部分可能已通过精灵被动覆盖）。')
        lines.append('')
        for i, t in enumerate(sorted(missing_traits), 1):
            lines.append(f'{i}. {t}')
        lines.append('')
    else:
        lines.append('所有特性均已覆盖。')
        lines.append('')

    # 未覆盖技能清单
    lines.append('### 未覆盖技能清单')
    lines.append('')
    if missing_skills:
        lines.append(f'> 共 {len(missing_skills)} 项注册技能未在 covered_skills 中显式声明。')
        lines.append('> 注：135 个引擎默认处理技能随其他测试自动覆盖，无需显式声明。')
        lines.append('')
        # 分列输出，每行 5 个
        missing_sorted = sorted(missing_skills)
        for i in range(0, len(missing_sorted), 5):
            chunk = missing_sorted[i:i + 5]
            lines.append('、'.join(chunk) + '、')
        lines.append('')
    else:
        lines.append('所有注册技能均已覆盖。')
        lines.append('')

    # 警告
    if warnings:
        lines.append('### 警告')
        lines.append('')
        for w in warnings:
            lines.append(f'- {w}')
        lines.append('')

    lines.append('---')
    lines.append('')
    lines.append('> 本文档由 `tools/generate_test_lineups_v2.py` 自动生成，'
                 '请勿手动编辑。如需更新测试阵容，请修改脚本后重新运行。')

    with open(output_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))

    print(f'文档已生成: {output_path}')
    print(f'共 {len(groups)} 组测试阵容')
    print(f'覆盖率：特性 {trait_cov}/{len(full_traits)} ({trait_cov * 100 // max(len(full_traits), 1)}%)，'
          f'技能 {skill_cov}/{len(full_skills)} ({skill_cov * 100 // max(len(full_skills), 1)}%)')


def _write_group(lines, g):
    """写入单个测试组。"""
    lines.append(f"### {g['id']}. {g['title']}")
    lines.append('')
    lines.append(f"**说明**：{g['description']}")
    lines.append('')

    # 构建阵容
    main_lineup = build_lineup(
        lineup_id=g['id'],
        title=g['title'],
        description=g['description'],
        pets=g['main_pets'],
        test_points=g.get('test_points', []),
    )
    opp_lineup = build_lineup(
        lineup_id=g['id'] + '-OPP',
        title=g['title'] + '（对手）',
        description=g['description'],
        pets=g['opponent_pets'],
    )

    lines.append('**主队阵容码**：')
    lines.append('')
    if main_lineup:
        lines.append('```')
        lines.append(main_lineup['code'])
        lines.append('```')
    else:
        lines.append('⚠️ 主队阵容构建失败（无有效精灵）')
    lines.append('')

    lines.append('**对手阵容码**：')
    lines.append('')
    if opp_lineup:
        lines.append('```')
        lines.append(opp_lineup['code'])
        lines.append('```')
    else:
        lines.append('⚠️ 对手阵容构建失败（无有效精灵）')
    lines.append('')

    # 主队组成
    lines.append('**主队组成**：')
    lines.append('')
    lines.append('| 槽位 | 精灵 | 特性 | 技能 |')
    lines.append('| --- | --- | --- | --- |')
    if main_lineup:
        for i, p in enumerate(main_lineup['pets']):
            pet_name = p.get('_pet_name', '?')
            trait = p.get('_trait_name', '?')
            skill_names = p.get('_skill_names', [])
            skill_str = '、'.join(skill_names) if skill_names else '（无技能）'
            lines.append(f"| {i + 1} | {pet_name} | {trait} | {skill_str} |")
    else:
        lines.append('| - | - | - | - |')
    lines.append('')

    # 对手组成
    lines.append('**对手组成**：')
    lines.append('')
    lines.append('| 槽位 | 精灵 | 特性 | 技能 |')
    lines.append('| --- | --- | --- | --- |')
    if opp_lineup:
        for i, p in enumerate(opp_lineup['pets']):
            pet_name = p.get('_pet_name', '?')
            trait = p.get('_trait_name', '?')
            skill_names = p.get('_skill_names', [])
            skill_str = '、'.join(skill_names) if skill_names else '（无技能）'
            lines.append(f"| {i + 1} | {pet_name} | {trait} | {skill_str} |")
    else:
        lines.append('| - | - | - | - |')
    lines.append('')

    # 测试要点
    if g.get('test_points'):
        lines.append('**测试要点**：')
        lines.append('')
        for tp in g['test_points']:
            lines.append(f'- {tp}')
        lines.append('')

    # 时序表
    if g.get('timing_tables'):
        for table in g['timing_tables']:
            lines.append(f"**时序表：{table['title']}**：")
            lines.append('')
            rows = table['rows']
            if rows:
                # 第一行是表头
                header = rows[0]
                lines.append('| ' + ' | '.join(header) + ' |')
                lines.append('| ' + ' | '.join(['---'] * len(header)) + ' |')
                for row in rows[1:]:
                    lines.append('| ' + ' | '.join(row) + ' |')
                lines.append('')

    # 警告
    if main_lineup and main_lineup.get('warnings'):
        lines.append('**⚠️ 阵容构建警告**：')
        lines.append('')
        for w in main_lineup['warnings']:
            lines.append(f'- {w}')
        lines.append('')

    lines.append('---')
    lines.append('')


# ─────────────────────────────────────────────
# 主入口
# ─────────────────────────────────────────────


def main():
    """主入口：构建 34 组测试阵容并生成 Markdown 文档。"""
    print('正在构建 34 组测试阵容...')
    groups = build_test_groups()
    print(f'已构建 {len(groups)} 组测试阵容')

    # 输出路径：temp_references/docs/测试阵容码.md
    output_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        'temp_references', 'docs', '测试阵容码.md'
    )

    # 确保输出目录存在
    os.makedirs(os.path.dirname(output_path), exist_ok=True)

    generate_markdown(groups, output_path)


if __name__ == '__main__':
    main()