#!/usr/bin/env python3
"""基于 skills.json + SkillEffectRegistry 信息生成完整技能实现文档。

输出：技能实现维度全量文档_按能耗排序.md
"""
import json
from pathlib import Path

src = Path('d:/VScodeWorkspace/loy_showdown/tools/docs_gen/_skills_with_cost.json')
dst = Path('d:/VScodeWorkspace/loy_showdown/temp_references/docs/技能实现维度全量文档_按能耗排序.md')

with src.open('r', encoding='utf-8') as f:
    skills = json.load(f)

# ── 引擎默认处理类别判定（与 tools/list_implemented_abilities.py 同规则）──
import re

PURE_DAMAGE_PATTERN = re.compile(r'^对敌方精灵造成(物理|魔法)伤害$|^造成物伤，此技能位置不会改变$')
PURE_COMBO_PATTERN = re.compile(r'^造成(物伤|魔伤)，(\d+)连击$')
PURE_PRIORITY_PATTERN = re.compile(r'^造成(物理伤害|物伤|魔法伤害|魔伤)，先手[+-]\d+$')
# 字段驱动机制：蓄力 / 迅捷 / 巧变 + 纯伤害/连击（机制由数据库字段驱动）
CHARGE_DESC_PATTERN = re.compile(r'^蓄力[，,]')

def classify_default(skill):
    """判定纯引擎默认处理技能的子类，返回 None 表示非默认处理。"""
    name = skill['name']
    desc = skill.get('description') or ''
    desc_stripped = desc.rstrip('。').strip()

    # 已注册技能不在默认处理范围
    if name in REGISTERED_NAMES:
        return None

    cat = skill['category']
    if cat not in ('physical', 'magical'):
        return None

    # 纯伤害
    if PURE_DAMAGE_PATTERN.match(desc_stripped):
        return '纯伤害'
    # 纯连击
    if PURE_COMBO_PATTERN.match(desc_stripped):
        return '纯连击'
    # 纯优先度
    if PURE_PRIORITY_PATTERN.match(desc_stripped):
        return '纯优先度'
    # 字段驱动机制：蓄力/迅捷/巧变 + 纯伤害/连击
    if skill.get('is_charge_skill') or skill.get('has_burst'):
        # 但已被注册的不算（如双联脉冲等迸发技能已注册）
        if CHARGE_DESC_PATTERN.match(desc_stripped) or '巧变' in desc or skill.get('is_charge_skill'):
            return '字段驱动机制'
    if '巧变' in desc:
        return '字段驱动机制'
    if skill.get('has_burst'):
        return '字段驱动机制'
    return None

# ── 已注册技能的实现维度信息（来自 SkillEffectRegistry._registry）──
# 格式: 技能名 -> {
#   'category': '已注册|引擎默认',
#   'subclass': 子类名/默认子类,
#   'hooks': [触发钩子列表],
#   'impl_channel': [实现通道路径],
#   'passive_watcher': bool 是否注册到 _passiveWatcherNames,
#   'effect_category': 效果分类（如 '状态/防御技能', '异常状态附加', '吸血' 等）,
#   'notes': 额外说明
# }
REGISTERED = {
    # ── 阶段1：状态/防御技能（5 个）──
    '聚能': ('GatherEnergySkillEffect', ['applyStatusEffect'], ['状态技能直接施加（gainEnergy）'], False, '状态/防御技能', '通用技能 isCommon=true，能耗修正免疫，固定 0 能耗回复 5 能量'),
    '氧输送': ('OxygenTransportSkillEffect', ['applyStatusEffect'], ['状态技能直接施加（gainEnergy + applyStatBuff magicAttack +7 层）'], False, '状态/防御技能', '回复 4 能量 + 魔攻+70%'),
    '魔法增效': ('MagicBoostSkillEffect', ['applyStatusEffect'], ['状态技能直接施加（applyStatBuff magicAttack +7 层）'], False, '状态/防御技能', '魔攻+70%'),
    '力量增效': ('PowerBoostSkillEffect', ['applyStatusEffect'], ['状态技能直接施加（applyStatBuff attack +10 层）'], False, '状态/防御技能', '物攻+100%'),
    '怒火': ('FurySkillEffect', ['applyStatusEffect'], ['状态技能直接施加（applyStatBuff +12/-4 层）'], False, '状态/防御技能', '双攻+120%、双防-40%'),

    # ── 阶段2：异常状态附加（10 个，含多效果替换）──
    '毒针': ('PoisonStatusEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatus poison 1 层）'], False, '异常状态附加', '基础 1 层中毒'),
    '毒液渗透': ('PoisonStatusEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatus poison 1 层）'], False, '异常状态附加', '基础 1 层中毒'),
    '腐蚀酸液': ('PoisonStatusEffect(2)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatus poison 2 层）'], False, '异常状态附加', '基础 2 层中毒'),
    '毒囊': ('DuNangSkillEffect', ['applyAfterDamage', 'applyOnCounterSuccess'], ['攻击技能后置效果', '应对成功后置效果（状态附加变化）'], False, '异常状态附加+应对', '基础 2 层中毒 + 应对成功时改为 6 层'),
    '易燃物质': ('BurnStatusEffect(4)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatus burn 4 层）'], False, '异常状态附加', '2连击×2层=4层总灼烧'),
    '炙热波动': ('ZhiReBoDongSkillEffect', ['applyAfterDamage', 'applyOnCounterSuccess'], ['攻击技能后置效果', '应对成功后置效果'], False, '异常状态附加+应对', '基础 4 层灼烧 + 应对时额外 4 层 + 威力翻倍'),
    '烈焰风暴': ('BurnStatusEffect(6)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatus burn 6 层）'], False, '异常状态附加', '基础 6 层灼烧'),
    '暴风雪': ('FreezeStatusEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatus freeze 1 层）'], False, '异常状态附加', '基础 1 层冻结'),
    '滚雪球': ('GunXueQiuSkillEffect', ['applyAfterDamage', 'applyOnCounterSuccess'], ['攻击技能后置效果', '应对成功后置效果'], False, '异常状态附加+应对', '基础 2 层冻结 + 应对时额外 2 层 + 威力翻倍'),
    '寒潮': ('HanChaoSkillEffect', ['applyAfterDamage', 'applyOnCounterSuccess'], ['攻击技能后置效果', '应对成功后置效果'], False, '异常状态附加+应对', '基础 1 层冻结 + 应对时额外 4 层'),

    # ── 阶段2：吸血（4 个）──
    '暗突袭': ('AnTuXiSkillEffect', ['applyAfterDamage', 'applyOnCounterSuccess'], ['攻击技能后置效果（lifesteal 0.5）', '应对成功后置效果（威力翻倍）'], False, '吸血+应对', '50% 吸血 + 应对成功时威力翻倍'),
    '龙之利爪': ('LifestealSkillEffect(0.5)', ['applyAfterDamage'], ['攻击技能后置效果（lifesteal 0.5）'], False, '吸血', '50% 吸血'),
    '汲取': ('LifestealSkillEffect(1.0)', ['applyAfterDamage'], ['攻击技能后置效果（lifesteal 1.0）'], False, '吸血', '100% 吸血'),
    '蝙蝠': ('LifestealSkillEffect(1.0)', ['applyAfterDamage'], ['攻击技能后置效果（lifesteal 1.0）'], False, '吸血', '100% 吸血'),

    # ── 阶段2：能力等级变化（5 个）──
    '寒风吹': ('StatBuffAttackSkillEffect(magicDefense -5)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatBuff defender -5 层）'], False, '能力等级变化', '敌方魔防-50%'),
    '网缚': ('StatBuffAttackSkillEffect(defense -3)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatBuff defender -3 层）'], False, '能力等级变化', '敌方物防-30%'),
    '炎打': ('StatBuffAttackSkillEffect(defense -4 attacker)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatBuff attacker -4 层）'], False, '能力等级变化', '自己物防-40%（副作用）'),
    '超导加速': ('StatBuffAttackSkillEffect(speed +3 attacker)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatBuff attacker +3 层）'], False, '能力等级变化', '自己速度+30'),
    '丢冰块': ('StatBuffAttackSkillEffect(speed -3 defender)', ['applyAfterDamage'], ['攻击技能后置效果（applyStatBuff defender -3 层）'], False, '能力等级变化', '敌方速度-30'),

    # ── 阶段3.4：应对状态效果（42 个，多效果叠加已在上方替换）──
    '偷袭': ('CounterPowerPercentSkillEffect(2.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+200%，3倍威力）'], False, '应对-威力倍率', '应对成功时威力 3 倍'),
    '吹炎': ('CounterPowerPercentSkillEffect(1.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+100%，翻倍）'], False, '应对-威力倍率', '应对成功时威力翻倍'),
    '无影脚': ('CounterPowerPercentSkillEffect(1.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+100%）'], False, '应对-威力倍率', '应对成功时威力 2 倍'),
    '爆冲': ('CounterPowerPercentSkillEffect(4.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+400%，5倍威力）'], False, '应对-威力倍率', '应对成功时威力 5 倍'),
    '突袭': ('CounterPowerPercentSkillEffect(2.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+200%）'], False, '应对-威力倍率', '应对成功时威力 3 倍'),
    '虫击': ('CounterPowerIgnoreResistanceSkillEffect(1.0)', ['getCounterSuccessPowerPercentDelta', 'counterSuccessIgnoresResistance'], ['应对成功时威力百分比修正', '应对成功时无视抵抗'], False, '应对-威力倍率+无视抵抗', '应对成功时威力 2 倍 + 无视抵抗'),
    '铁蒺藜': ('CounterPowerPercentSkillEffect(1.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正'], False, '应对-威力倍率', '应对成功时威力翻倍'),
    '闪燃': ('CounterPowerPercentSkillEffect(3.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+300%，4倍威力）'], False, '应对-威力倍率', '应对成功时威力 4 倍'),
    '龙卷风': ('CounterPowerPercentSkillEffect(0.5)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+50%）'], False, '应对-威力倍率', '应对成功时威力 1.5 倍'),
    '技巧打击': ('CounterPowerPercentSkillEffect(9.0)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+900%，10倍威力）'], False, '应对-威力倍率', '应对成功时威力 10 倍'),
    '愿力冲击': ('CounterPowerPercentSkillEffect(1.5)', ['getCounterSuccessPowerPercentDelta'], ['应对成功时威力百分比修正（+150%）'], False, '应对-威力倍率', '共鸣魔法"愿力强化"生成的血脉技能'),
    '鸩毒': ('ZhenDuCounterSkillEffect', ['getCounterSuccessFixedPowerBonus'], ['应对成功时固定威力加成（每层中毒 +20）'], False, '应对-固定威力', '应对成功时每层中毒 +20 固定威力'),
    '散手': ('CounterFixedHitCountSkillEffect(6)', ['getCounterSuccessHitCount'], ['应对成功时连击数覆写（6）'], False, '应对-连击变化', '应对成功时连击数覆写为 6'),
    '连续爪击': ('CounterDoubleHitCountSkillEffect', ['getCounterSuccessHitCount'], ['应对成功时连击数翻倍'], False, '应对-连击变化', '应对成功时连击数翻倍'),
    '追打': ('CounterFixedHitCountSkillEffect(3)', ['getCounterSuccessHitCount'], ['应对成功时连击数覆写（3）'], False, '应对-连击变化', '应对成功时连击数覆写为 3'),
    '斩断': ('CounterInterruptSkillEffect', ['counterSuccessInterrupts'], ['应对成功时打断标记'], False, '应对-打断', '应对成功时打断被应对技能'),
    '阻断': ('CounterInterruptSkillEffect', ['counterSuccessInterrupts'], ['应对成功时打断标记'], False, '应对-打断', '应对成功时打断被应对技能'),
    '地刺': ('CounterInterruptSkillEffect', ['counterSuccessInterrupts'], ['应对成功时打断标记'], False, '应对-打断', '应对成功时打断被应对技能'),
    '截拳': ('JieQuanCounterSkillEffect', ['counterSuccessInterrupts', 'applyOnCounterSuccess'], ['应对成功时打断标记', '应对成功后置效果（gainEnergy 3）'], False, '应对-打断+回复', '应对成功时打断 + 回复 3 能量'),
    '天洪': ('CounterPermanentCostReductionSkillEffect(6)', ['applyOnCounterSuccess'], ['应对成功后置效果（skillOverrides.costDelta -6 永久）'], False, '应对-能耗永久', '应对成功后能耗永久 -6'),
    '水刃': ('CounterPermanentCostReductionSkillEffect(3)', ['applyOnCounterSuccess'], ['应对成功后置效果（skillOverrides.costDelta -3 永久）'], False, '应对-能耗永久', '应对成功后能耗永久 -3'),
    '极寒领域': ('JiHanLingYuSkillEffect', ['getConditionalFixedPowerBonus', 'applyOnCounterSuccess'], ['本次使用固定威力', '应对成功后置效果（翻倍敌方冻结层数）'], False, '应对-状态附加', '应对成功时翻倍敌方已有冻结层数'),
    '错乱': ('CuoLuanSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（applyMark star 3 层）'], False, '应对-印记操作', '应对成功时施加 3 层星陨印记'),
    '抽枝': ('ChouZhiSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（heal 50% maxHp + gainEnergy 5）'], False, '应对-回复', '应对成功时回复 50% 最大 HP + 5 能量'),
    '撕裂': ('SiLieSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（lifesteal 1.0）'], False, '应对-吸血', '应对成功时 100% 吸血'),
    '崩拳': ('CounterStatBuffSkillEffect(attack +10)', ['applyOnCounterSuccess'], ['应对成功后置效果（applyStatBuff attacker +10 层）'], False, '应对-能力等级', '应对成功时自己物攻+100%'),
    '裂石': ('CounterStatBuffSkillEffect(defense -8 defender)', ['applyOnCounterSuccess'], ['应对成功后置效果（applyStatBuff defender -8 层）'], False, '应对-能力等级', '应对成功时敌方物防-80%'),
    '跌落': ('CounterStatBuffSkillEffect(attack +5)', ['applyOnCounterSuccess'], ['应对成功后置效果（applyStatBuff attacker +5 层）'], False, '应对-能力等级', '应对成功时自己物攻+50%'),
    '地陷': ('DiXianSkillEffect', ['getCounterSuccessPowerPercentDelta', 'applyOnCounterSuccess'], ['应对成功时威力百分比修正', '应对成功后置效果（applyStatBuff +7 层）'], False, '应对-多效果', '应对成功时威力翻倍 + 物防+70%'),
    '翅刃': ('ChiRenSkillEffect', ['applyAfterDamage', 'applyOnCounterSuccess'], ['攻击后置效果（驱散印记）', '应对成功后置效果（偷取印记）'], False, '应对-印记操作', '应对成功时偷取所有印记'),
    '灾厄': ('ZaiESkillEffect', ['getCounterSuccessFixedPowerBonus'], ['应对成功时固定威力加成（+120）'], False, '应对-固定威力', '应对成功时 +120 固定威力（改目标效果待实现）'),
    '羽刃': ('YuRenSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（pendingSwitchOut 紧急脱离）'], False, '应对-特殊', '应对成功时紧急脱离'),
    '龙息环爆': ('LongXiHuanBaoSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（无需蓄力 TODO）'], False, '应对-特殊', '应对成功时无需蓄力（待实现）'),
    '持续高温': ('ChiXuGaoWenSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（nextAttackPowerMultiplier = 2.0 一次性）'], False, '应对-特殊', '应对成功后下次攻击威力翻倍'),
    '惊吓盒子': ('JingXiaHeZiSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（defender energy -= 6）'], False, '应对-能量剥夺', '应对成功时防守方 -6 能量'),
    '冰雹': ('BingBaoSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（CostIncreaseKey +3 层）'], False, '应对-能耗修正', '应对成功时防守方 +3 能耗'),
    '强制重启': ('QiangZhiChongQiSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（返场 TODO）'], False, '应对-特殊', '应对成功时返场（待实现）'),

    # ── 阶段3.6：永久威力提升（8 个，被动监听钩子）──
    '光能聚集': ('GuangNengJuJiSkillEffect', ['onAfterSkillUsed'], ['被动监听-使用其他草系技能后写入 skillOverrides.powerDelta +60'], True, '永久威力提升', '使用其他草系技能后威力永久+60'),
    '吹火': ('ChuiHuoSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后写入 skillOverrides.powerDelta +20'], True, '永久威力提升', '本技能使用后威力永久+20'),
    '山火': ('ShanHuoSkillEffect', ['onAfterSkillUsed'], ['被动监听-使用其他火系技能后写入 skillOverrides.powerMultiplier ×2'], True, '永久威力提升', '使用其他火系技能后威力永久翻倍'),
    '过曝': ('GuoBaoSkillEffect', ['onAfterSkillUsed'], ['被动监听-使用其他系别技能后写入 skillOverrides.powerDelta +30'], True, '永久威力提升', '使用其他系别技能后威力永久+30'),
    '迫近攻击': ('PoJinGongJiSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后写入 skillOverrides.powerDelta +45'], True, '永久威力提升', '本技能使用后威力永久+45'),
    '微型斥候': ('WeiXingChiHouSkillEffect', ['onAfterTakenDamage'], ['被动监听-受到抵抗伤害后写入 skillOverrides.powerDelta +20'], True, '永久威力提升', '受到抵抗伤害后威力永久+20'),
    '能量刃': ('NengLiangRenSkillEffect', ['onAnyCounterSuccess'], ['被动监听-己方任意应对成功后写入 skillOverrides.powerDelta +90'], True, '永久威力提升', '己方任意应对成功后威力永久+90'),
    '落雷': ('LuoLeiSkillEffect', ['onInitialEntry', 'onSwitchOut'], ['被动监听-入场时记录标记', '被动监听-下场时叠加威力+40 并清除标记'], True, '永久威力提升', '入场→下场完整周期：入场记录标记，下场叠加威力+40'),

    # ── 阶段3.7：永久能耗变化（6 个，被动监听钩子）──
    '冲撞': ('ChongZhuangSkillEffect', ['onTurnEnd'], ['被动监听-回合结束时写入 skillOverrides.costDelta -1'], True, '永久能耗变化', '回合结束时能耗永久-1'),
    '抛石': ('PaoShiSkillEffect', ['onTurnEnd'], ['被动监听-回合结束时写入 skillOverrides.costDelta -5'], True, '永久能耗变化', '回合结束时能耗永久-5'),
    '岩土暴击': ('YanTuBaoJiSkillEffect', ['onAfterTakenDamage'], ['被动监听-每被攻击1次写入 skillOverrides.costDelta -1'], True, '永久能耗变化', '每被攻击1次能耗永久-1'),
    '水炮': ('ShuiPaoSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后写入 skillOverrides.costDelta -1'], True, '永久能耗变化', '本技能使用后能耗永久-1'),
    '蓄能轰击': ('XuNengHongJiSkillEffect', ['onAfterSkillUsed'], ['被动监听-使用普通系技能后写入 skillOverrides.costDelta -2'], True, '永久能耗变化', '使用普通系技能后能耗永久-2'),
    '重击': ('ZhongJiSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后写入 skillOverrides.costDelta +1（惩罚型）'], True, '永久能耗变化', '本技能使用后能耗永久+1'),

    # ── 阶段3.8：攻击后回复能量（11 个）──
    '偷师': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '寸拳': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '抓挠': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '火苗': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '甩水': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '种子弹': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '虫网': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '风吹雪': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '鬼火': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '魔爪': ('EnergyRecoverySkillEffect(1)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 1）'], False, '攻击后回复能量', '回复 1 能量'),
    '藤绞': ('EnergyRecoverySkillEffect(5)', ['applyAfterDamage'], ['攻击技能后置效果（gainEnergy 5）'], False, '攻击后回复能量', '回复 5 能量'),

    # ── 阶段3.9：条件威力（12 个）──
    '水波术': ('ShuiBoShuSkillEffect', ['onTurnEnd'], ['被动监听-回合结束时写入 skillOverrides.powerDelta +20'], True, '条件威力-永久型', '回合结束时威力永久+20'),
    '绵里藏针': ('MianLiCangZhenSkillEffect', ['onTurnEnd'], ['被动监听-本回合未使用攻击技能时回合末写入 skillOverrides.powerDelta +20'], True, '条件威力-永久型', '本回合未使用攻击技能时威力永久+20'),
    '齿轮扭矩': ('ChiLunNiuJuSkillEffect', ['onTransmissionChanged'], ['被动监听-本技能位置变化时写入 skillOverrides.powerDelta +20'], True, '条件威力-永久型', '本技能位置变化时威力永久+20'),
    '破罐破摔': ('PoGuanPoShuaiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（+60 当自己有减益时）'], False, '条件威力-本次使用型', '自己有减益时 +60'),
    '筛管奔流': ('ShaiGuanBenLiuSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（+75 当 HP>80% 时）'], False, '条件威力-本次使用型', '自己生命>80%时 +75'),
    '触底强击': ('ChuDiQiangJiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（+120 当使用后能量耗尽时）'], False, '条件威力-本次使用型', '使用后能量耗尽时 +120'),
    '当头棒喝': ('DangTouBangHeSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（+100 当敌方本回合换人时）'], False, '条件威力-本次使用型', '敌方本回合换人时 +100'),
    '气势一击': ('QiShiYiJiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（+180 当上回合应对成功时）'], False, '条件威力-本次使用型', '上回合应对成功时 +180'),
    '见招拆招': ('JianZhaoChaiZhaoSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（+55 当上回合使用状态技能时）'], False, '条件威力-本次使用型', '上回合使用状态技能时 +55'),
    '扇风': ('ShanFengSkillEffect', ['getConditionalPowerPercentDelta'], ['本次使用百分比威力（+50% 当先于敌方攻击时）'], False, '条件威力-本次使用型', '先于敌方攻击时 +50%'),
    '回旋踢': ('HuiXuanTiSkillEffect', ['getConditionalPowerPercentDelta'], ['本次使用百分比威力（+100% 当敌方本回合换人时）'], False, '条件威力-本次使用型', '敌方本回合换人时威力翻倍'),
    '草虫冲击': ('CaoChongChongJiSkillEffect', ['getConditionalFixedPowerBonus', 'conditionalIgnoresResistance'], ['本次使用固定威力', '本次使用时无视抵抗'], False, '条件威力-本次使用型', '敌方本回合换人时 +50 且无视抵抗'),

    # ── 阶段3.10：迸发（6 个）──
    '双联脉冲': ('ShuangLianMaiChongSkillEffect', ['triggersExtraBurstExecution'], ['迸发时本回合额外释放一次（递归调用 _executeSkillForSide）'], False, '迸发-额外释放', '迸发时本回合额外释放一次'),
    '天旋地转': ('TianXuanDiZhuanSkillEffect', ['getBurstFixedPowerBonus'], ['迸发时本次固定威力加成（+30）'], False, '迸发-威力加成', '迸发时本次威力+30'),
    '引雷': ('YinLeiSkillEffect', ['getBurstFixedPowerBonus'], ['迸发时本次固定威力加成（+20）'], False, '迸发-威力加成', '迸发时本次威力+20'),
    '电弧': ('DianHuSkillEffect', ['getBurstFixedPowerBonus'], ['迸发时本次固定威力加成（+40）'], False, '迸发-威力加成', '迸发时本次威力+40'),
    '超导': ('ChaoDaoSkillEffect', ['getBurstCostDelta'], ['迸发时本次能耗变化（-1）'], False, '迸发-能耗变化', '迸发时本次能耗-1'),
    '雷暴': ('LeiBaoSkillEffect', ['getBurstCostDelta', 'getBurstFixedPowerBonus'], ['迸发时本次能耗变化（+N）', '迸发时本次固定威力加成（+N×10）'], False, '迸发-聚合查询', '迸发时获得 N 种已生效迸发，能耗+N、威力+N×10'),

    # ── 阶段3.11：击败触发（6 个）──
    '吞噬': ('TunShiSkillEffect', ['applyOnDefeatEnemy'], ['击败敌方后触发（gainEnergy 6）'], False, '击败触发', '击败敌方回复 6 能量'),
    '坍缩': ('TanSuoSkillEffect', ['applyOnDefeatEnemy'], ['击败敌方后触发（applyStatBuff magicAttack +7 层）'], False, '击败触发', '击败敌方自己魔攻+70%'),
    '感染病': ('GanRanBingSkillEffect', ['applyOnDefeatEnemy'], ['击败敌方后触发（applyMark 中毒印记）'], False, '击败触发', '击败敌方对敌方队伍施加中毒印记'),
    '流星火雨': ('LiuXingHuoYuSkillEffect', ['applyOnDefeatEnemy'], ['击败敌方后触发（skillOverrides.powerDelta +75）'], False, '击败触发', '击败敌方本技能威力永久+75'),
    '趁火打劫': ('ChenHuoDaJieSkillEffect', ['applyOnDefeatEnemy'], ['击败敌方后触发（skillOverrides.hitCountDelta +2）'], False, '击败触发', '击败敌方连击数永久+2'),
    '阳火增辉': ('YangHuoZengHuiSkillEffect', ['applyOnDefeatEnemy'], ['击败敌方后触发（skillOverrides.powerMultiplier ×2）'], False, '击败触发', '击败敌方本技能威力永久翻倍'),

    # ── 阶段3.12：连击（20 个）──
    '三连破': ('SanLianPoSkillEffect', ['applyStatusEffect'], ['状态类连击-引擎按 maxHits 循环调用（每段物攻+3层）'], False, '连击-状态类', '3连击状态技能，每段自己物攻+30%'),
    '电离爆破': ('DianLiBaoPoSkillEffect', ['applyStatusEffect'], ['状态类连击（每段速度-4层）'], False, '连击-状态类', '3连击状态技能，每段敌方速度-40'),
    '冰捆缚': ('BingKunFuSkillEffect', ['applyStatusEffect'], ['状态类连击（每段 CostIncreaseKey +1）'], False, '连击-状态类', '2连击状态技能，每段敌方全技能能耗+1'),
    '星链': ('XingLianSkillEffect', ['applyStatusEffect'], ['状态类连击（每段 star 1 层）'], False, '连击-状态类', '2连击状态技能，每段敌方1层星陨印记'),
    '花炮': ('HuaPaoSkillEffect', ['applyStatusEffect'], ['状态类连击（每段 magicAttack +6 层）'], False, '连击-状态类', '2连击状态技能，每段自己魔攻+60%'),
    '聚盐': ('JuYanSkillEffect', ['applyStatusEffect', 'onAfterSkillUsed'], ['状态类连击（每段 heal 8% maxHp）', '被动监听-本技能使用后 hitCountDelta +1'], True, '连击-状态类+永久连击', '2连击状态技能，每段回复8%生命 + 使用后连击数永久+1'),
    '埋伏': ('MaiFuSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+3 当敌方本回合换人时）'], False, '连击-条件型', '敌方本回合换人时 +3'),
    '撕咬': ('SiYaoSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+2 当自己生命<50%时）'], False, '连击-条件型', '自己生命<50%时 +2'),
    '反击拳': ('FanJiQuanSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+1 当后手攻击时）'], False, '连击-条件型', '后手攻击时 +1（改为3连击）'),
    '灵光': ('LingGuangSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（翻倍 当敌方本回合换人时）'], False, '连击-条件型', '敌方本回合换人时翻倍'),
    '传感器': ('ChuanGanQiSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+1 当位于1/3号位时）'], False, '连击-条件型', '位于1或3号位时 +1'),
    '多维击打': ('DuoWeiJiDaSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+N 当敌方每有1层星陨印记）'], False, '连击-条件型', '敌方每有1层星陨印记 +1'),
    '月光合奏': ('YueGuangHeZouSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+N 当双方每有1层萌化）'], False, '连击-条件型', '双方所有精灵每有1层萌化 +1'),
    '疾风刺': ('JiFengCiSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（+2 当先于敌方攻击时）'], False, '连击-条件型', '先于敌方攻击时 +2（改为3连击）'),
    '撒娇': ('SaJiaoSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后 addMoe + powerDelta +20'], True, '连击-永久型', '自己获得萌化 + 本技能威力永久+20'),
    '叠势': ('DieShiSkillEffect', ['onAnyCounterSuccess'], ['被动监听-己方任意应对成功后 hitCountDelta +2'], True, '连击-永久型', '本技能连击数永久+2'),
    '乘胜追击': ('ChengShengZhuiJiSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后 hitCountDelta +1'], True, '连击-永久型', '本技能连击数永久+1'),
    '孢子爆散': ('BaoZiBaoSanSkillEffect', ['onAfterSkillUsed'], ['被动监听-本技能使用后 hitCountDelta +2'], True, '连击-永久型', '本技能连击数永久+2'),
    '连续毒针': ('PoisonStatusEffect(2)', ['applyAfterDamage'], ['每段效果-2连击×1层中毒=2层总中毒'], False, '连击-每段效果', '2连击×1层中毒=2层总中毒'),
    '虫群过境': ('ChongQunGuoJingSkillEffect', ['applyAfterDamage'], ['特殊-2连击，每段获得奉献 devotionCombo 1 次'], False, '连击-特殊', '2连击，己方获得1次连击奉献（指定型）'),

    # ── 阶段3.13：传动（9 个）──
    '钢铁洪流': ('GangTieHongLiuSkillEffect', ['getConditionalFixedPowerBonus'], ['条件威力-基于槽位（1号位 +90）'], False, '传动-条件威力', '位于1号位时 +90 固定威力'),
    '械斗': ('XieDouSkillEffect', ['getConditionalFixedPowerBonus'], ['条件威力-基于槽位（1号位 +60）'], False, '传动-条件威力', '位于1号位时 +60 固定威力'),
    '磁暴': ('CiBaoSkillEffect', ['getConditionalFixedPowerBonus'], ['条件威力-基于槽位（1/3号位 +30）'], False, '传动-条件威力', '位于1或3号位时 +30 固定威力'),
    '钢钻': ('GangZuanSkillEffect', ['getConditionalFixedPowerBonus'], ['动态威力-替换语义（两侧技能威力和/3）'], False, '传动-动态威力', '威力 = 两侧技能威力和/3（环绕语义）'),
    '齿轮切开': ('ChiLunQieKaiSkillEffect', ['getConditionalCostDelta'], ['条件能耗（1/3号位 -2）'], False, '传动-条件能耗', '位于1或3号位时本次能耗-2'),
    '啮合传递': ('NieHeChuanDiSkillEffect', ['applyStatusEffect'], ['状态buff（速度+3层 + 1/3号位额外 attack +8 层）'], False, '传动-状态buff', '速度+30 + 1/3号位额外物攻+80%'),
    '减压阀': ('JianYaFaSkillEffect', ['applyStatusEffect'], ['永久威力（skillOverrides.powerDelta 本技能+20 + 两侧+10）'], False, '传动-永久威力', '本技能威力永久+20 + 两侧技能威力+10'),
    '轴承支撑': ('ZhouChengZhiChengSkillEffect', ['applyStatusEffect'], ['永久能耗（skillOverrides.costDelta 本技能-1 + 两侧-1）'], False, '传动-永久能耗', '本技能能耗永久-1 + 两侧技能能耗-1'),
    '相位移动': ('XiangWeiYiDongSkillEffect', ['applyStatusEffect'], ['防御减伤（incomingDamageMultiplierThisTurn ×0.5 + 1/3号位 ×0.6）'], False, '传动-防御减伤', '本回合减伤 ×0.5 + 1/3号位额外 ×0.6'),

    # ── 阶段3.14a：防御/应对技能（26 个）──
    '防御': ('FangYuSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect（incomingDamageMultiplierThisTurn）'], False, '防御-纯减伤应对', '减伤70%'),
    '风墙': ('FengQiangSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect'], False, '防御-纯减伤应对', '减伤50%，迅捷'),
    '守护咒': ('ShouHuZhouSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect'], False, '防御-纯减伤应对', '减伤90%，巧变：龙系状态'),
    '毒肽': ('DuTaiSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect'], False, '防御-纯减伤应对', '减伤70%，巧变：毒系状态'),
    '虚假破产': ('XuJiaPoChanSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect'], False, '防御-纯减伤应对', '减伤80%（能量替代 TODO）'),
    '遁地': ('DunDiSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect（脱离 TODO）'], False, '防御-纯减伤应对', '减伤50%并脱离'),
    '硬化': ('YingHuaSkillEffect', ['applyStatusEffect'], ['减伤基类 DefenseSkillEffect（条件能耗 TODO）'], False, '防御-纯减伤应对', '减伤90%（上次攻击技则能耗-2）'),
    '纤维化': ('XianWeiHuaSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatBuff +7 层）'], False, '防御-减伤+能力等级', '减伤80% + 应对自己物防+70%'),
    '水泡盾': ('ShuiPaoDunSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatBuff magicAttack +7 层）'], False, '防御-减伤+能力等级', '减伤80% + 应对自己魔攻+70%'),
    '防反': ('FangFanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatBuff attack/magicAttack +7 层）'], False, '防御-减伤+能力等级', '减伤70% + 应对自己物攻和魔攻+70%'),
    '虚化': ('XuHuaSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatBuff magicDefense +7 层）'], False, '防御-减伤+能力等级', '减伤80% + 应对自己魔防+70%'),
    '不动如山': ('BuDongRuShanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatBuff attack +5 层）'], False, '防御-减伤+能力等级', '减伤90% + 应对自己物攻+50%'),
    '刺盾': ('CiDunSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatBuff defender attack -7 层）'], False, '防御-减伤+能力等级', '减伤70% + 应对敌方物攻-70%'),
    '火焰护盾': ('HuoYanHuDunSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatus burn 6 层）'], False, '防御-减伤+状态附加', '减伤70% + 应对敌方6层灼烧'),
    '冰墙': ('BingQiangSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyStatus freeze 2 层）'], False, '防御-减伤+状态附加', '减伤80% + 应对敌方2层冻结'),
    '冥想': ('MingXiangSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyMark star 2 层）'], False, '防御-减伤+状态附加', '减伤80% + 应对敌方2层星陨印记'),
    '冰蛋壳': ('BingDanKeSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyMark slow 2 层）'], False, '防御-减伤+状态附加', '减伤70% + 应对敌方2层减速印记'),
    '捧杀': ('PengShaSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（addMoe 1 层）'], False, '防御-减伤+状态附加', '减伤90% + 应对敌方1层萌化'),
    '淤泥表皮': ('YuNiBiaoPiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（连击数-3 TODO）'], False, '防御-减伤+状态附加', '减伤80% + 应对敌方连击数-3（待实现）'),
    '蜡质膜': ('LaZhiMoSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（gainEnergy 3）'], False, '防御-减伤+能量回复', '减伤80% + 应对回复3能量'),
    '报复': ('BaoFuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（defender energy -= 3）'], False, '防御-减伤+能量剥夺', '减伤70% + 应对敌方失去3能量'),
    '酶浓度调整': ('MeiNongDuTiaoZhengSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（heal 20% maxHp）'], False, '防御-减伤+生命回复', '减伤80% + 应对回复20%生命'),
    '雪替身': ('XueTiShenSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（gainEnergy = 被应对技能能耗×2）'], False, '防御-减伤+能量回复', '减伤70% + 应对回复能量（被应对技能能耗×2）'),
    '防御反击': ('FangFanFanJiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（skillOverrides.powerDelta +4 遍历所有技能）'], False, '防御-减伤+威力', '减伤80% + 应对自己全技能威力+40'),
    '淬火': ('CuiHuoSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（nextAttackPowerMultiplier = 2.0）'], False, '防御-减伤+威力', '减伤80% + 应对下次攻击威力翻倍'),
    '能量守恒': ('NengLiangShouHengSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（skillOverrides.costDelta 两侧技能-1）'], False, '防御-减伤+能耗', '减伤80% + 应对两侧技能能耗-1'),

    # ── 阶段3.14b：应对防御类技能（26 个）──
    '放晴': ('FangQingSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值替换（光系 +50%→+100%）'], False, '应对防御-数值替换', '光系威力永久+50%，应对时改为+100%'),
    '热身': ('ReShenSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值替换（威力×2→×4）'], False, '应对防御-数值替换', '下次攻击威力翻倍，应对时改为4倍'),
    '盛开': ('ShengKaiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（+30→+60）'], False, '应对防御-数值追加', '全技能威力+30，应对时+60'),
    '泥浆铠甲': ('NiJiangKaiJiaSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（增益翻倍）'], False, '应对防御-数值追加', '物攻物防+60%，应对时翻倍'),
    '剧毒': ('JuDuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（3→8 层中毒）'], False, '应对防御-数值追加', '敌方3层中毒，应对时8层'),
    '应激反应': ('YingJiFanYingSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（25%→50% 回复）'], False, '应对防御-数值追加', '回复25%生命，应对时50%'),
    '精神扰乱': ('JingShenRaoLuanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（+1→+3 能耗）'], False, '应对防御-数值追加', '敌方能耗+1，应对时+3'),
    '快速移动': ('KuaiSuYiDongSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（+80→+160 速度）'], False, '应对防御-数值追加', '速度+80，应对时+160'),
    '破绽': ('PoZhanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（+敌方物攻）'], False, '应对防御-数值追加', '敌方双防-70%，应对时额外自己物攻+70%'),
    '恶作剧': ('EZuoJuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（-3→-6 能量）'], False, '应对防御-数值追加', '敌方失去3能量，应对时6能量'),
    '预备势': ('YuBeiShiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（+敌方物防 -8 层）'], False, '应对防御-数值追加', '自己物攻+80%，应对时敌方物防-80%'),
    '盐水浴': ('YanShuiYuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（-2→-3 能耗）'], False, '应对防御-数值追加', '全技能能耗-2，应对时-3'),
    '二律背反': ('ErLvBeiFanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（星陨翻倍）'], False, '应对防御-数值追加', '敌方3层星陨印记，应对时翻倍'),
    '冰点': ('BingDianSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（5→10 层冻结）'], False, '应对防御-数值追加', '敌方5层冻结，应对时10层'),
    '联动装置': ('LianDongZhuangZhiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（两侧威力+20→+30）'], False, '应对防御-数值追加', '两侧技能威力+20，应对时+30'),
    '天火': ('TianHuoSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-数值追加（10→30 层灼烧）'], False, '应对防御-数值追加', '敌方10层灼烧，应对时30层'),
    '破防': ('PoFangSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-冷却2回合（skillCooldowns + counteredSkillSpecs）'], False, '应对防御-冷却', '敌方双防-70%，应对时被应对技能冷却2回合'),
    '暗箱操作': ('AnXiangCaoZuoSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-目标替换（自己→敌方）'], False, '应对防御-目标替换', '双攻双防-100%，应对时改为敌方'),
    '芳香诱引': ('FangXiangYouYinSkillEffect', ['applyStatusEffect', 'counterSuccessInterrupts', 'applyOnCounterSuccess'], ['基础效果', '应对成功时打断', '应对成功后置效果（applyStatus stun）'], False, '应对防御-打断+眩晕', '连击+2，应对时打断+敌方眩晕'),
    '摇篮曲': ('YaoLanQuSkillEffect', ['applyStatusEffect', 'counterSuccessInterrupts', 'applyOnCounterSuccess'], ['基础效果', '应对成功时打断', '应对成功后置效果（applyStatus stun）'], False, '应对防御-打断+眩晕', '敌方能耗+3，应对时打断+敌方眩晕'),
    '麻痹': ('MaBiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果', '应对增强-双攻-70%（StatusType.paralysis）'], False, '应对防御-部分实现', '先手-1，应对时敌方双攻-70%'),
    '恶意逃离': ('EYiLiKaiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果-脱离（pendingSwitchOut）', '应对增强-AttackCostIncreaseKey +4'], False, '应对防御-部分实现', '脱离，应对时敌方攻击技能能耗+4'),
    '流沙': ('LiuShaSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果-switchLockTurns 3', '应对增强-敌方双防-60%'], False, '应对防御-部分实现', '敌方3回合无法换人，应对时双防-60%'),
    '瞬间零度': ('ShunJianLingDuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果-selectedSkillsThisTurn +3', '应对增强-全技能+3'], False, '应对防御-部分实现', '本回合敌方技能能耗+3，应对时全技能+3'),
    '重金属粉尘': ('ZhongJinShuFenChenSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果-additionalStatusOnHit 3', '应对增强-6 层'], False, '应对防御-部分实现', '附加中毒3，应对时6层'),
    '踏雷': ('TaLeiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['基础效果-isOffField + pendingReturnThisTurn', '应对增强-applyBurstEffectToTarget 复制所有'], False, '应对防御-部分实现', '返场+迸发复制，应对时复制所有'),

    # ── 阶段3.14c：应对攻击类防御技能（14 个）──
    '有效预防': ('YouXiaoYuFangSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（pendingPriorityDelta = 1）'], False, '应对攻击防御-简单新机制', '减伤50% + 应对下回合先手+1'),
    '泡沫幻影': ('PaoMoHuanYingSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（pendingSwitchOut）'], False, '应对攻击防御-简单新机制', '减伤80% + 应对自己脱离'),
    '潮汐': ('ChaoXiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（applyMark wet 1 层）'], False, '应对攻击防御-直接实现', '减伤60% + 应对自己湿润印记'),
    '等价交换': ('DengJiaJiaoHuanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（buffs[TraitBuffKey("等价交换")] 5 层 50% 吸血）'], False, '应对攻击防御-直接实现', '减伤90% + 应对自己50%吸血'),
    '羽翼庇护': ('YuYiBiHuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（hitCountDelta += 2 遍历 isCombo 技能）'], False, '应对攻击防御-直接实现', '减伤70% + 应对自己连击+2'),
    '冰天雪地': ('BingTianXueDiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（buffs[TypedBuffKey(costIncrease)]）'], False, '应对攻击防御-直接实现', '减伤80% + 应对被应对技能能耗+3'),
    '吓退': ('XiaTuiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（敌方 pendingSwitchOut）'], False, '应对攻击防御-简单新机制', '减伤60% + 应对敌方脱离'),
    '水环': ('ShuiHuanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（遍历所有技能 costDelta -= 2）'], False, '应对攻击防御-直接实现', '减伤60% + 应对自己全技能能耗-2'),
    '不可接触': ('BuKeJieChuSkillEffect', ['applyStatusEffect'], ['减伤基类 + dynamicMultiplier 读取敌方中毒层数'], False, '应对攻击防御-简单新机制', '减伤50% + 敌方每层中毒减伤+10%'),
    '血气': ('XueQiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（retainHpThisTurn）'], False, '应对攻击防御-简单新机制', '减伤60% + 应对免疫致死保留1HP'),
    '壁垒': ('BiLeiSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（遍历 isDefense 技能 skillCooldowns -= 1）'], False, '应对攻击防御-直接实现', '减伤90% + 应对防御技能冷却-1'),
    '硬门': ('YingMenSkillEffect', ['counterSuccessInterrupts', 'applyOnCounterSuccess'], ['应对成功时打断', '应对成功后置效果（反击 90 威力武系物伤）'], False, '应对攻击防御-简单新机制', '应对时打断+反击90威力物伤'),
    '听桥': ('TingQiaoSkillEffect', ['applyOnCounterSuccess'], ['应对成功后置效果（从 counteredSkillSpecs 查询威力反击）'], False, '应对攻击防御-简单新机制', '应对时反击（威力=被应对技能）'),
    '龙血': ('LongXueSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（nextSkillNoCharge）'], False, '应对攻击防御-简单新机制', '减伤70% + 应对下次免蓄力'),

    # ── 阶段3.14d：应对攻击类防御·复杂新机制（7 个）──
    '集中': ('JiZhongSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（isOffField + pendingReturnThisTurn）'], False, '应对攻击防御-复杂新机制', '减伤80% + 应对自己回合末返场'),
    '掩护': ('YanHuSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（集中机制 + inheritedDamageReduction）'], False, '应对攻击防御-复杂新机制', '减伤70% + 应对下个入场精灵减伤'),
    '嗜痛': ('ShiTongSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess', 'onAfterTakenDamage'], ['减伤基类', '应对成功后置效果（activeSkillMarks 标记）', '被动监听-期间受到伤害双攻+40%'], True, '应对攻击防御-复杂新机制', '减伤80% + 应对期间受击双攻+40%'),
    '无畏之心': ('WuWeiZhiXinSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（回复 rawDamage + costDelta += 2）'], False, '应对攻击防御-复杂新机制', '减伤100% + 应对减免转回复+能耗+2'),
    '镜像反射': ('JingXiangFanSheSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（pendingSkillReplacements 写入 counteredSkillSpec）'], False, '应对攻击防御-复杂新机制', '减伤70% + 应对变身为被应对技能'),
    '电磁偏转': ('DianCiPianZhuanSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（pendingExtraCastNextTurn）'], False, '应对攻击防御-复杂新机制', '减伤70% + 应对下回合所选技能额外释放一次'),
    '虫结阵': ('ChongJieZhenSkillEffect', ['applyStatusEffect', 'applyOnCounterSuccess'], ['减伤基类', '应对成功后置效果（grantRandomDevotion）'], False, '应对攻击防御-复杂新机制', '减伤80% + 应对己方获得随机奉献'),

    # ── 阶段3.15：纯属性 buff/debuff（13 个）──
    '丰饶': ('FengRaoSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff attack/magicAttack +14 层）'], False, '纯属性 buff', '物攻魔攻+140%'),
    '加固': ('JiaGuSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff defense +14 层）'], False, '纯属性 buff', '物防+140%'),
    '润泽': ('RunZeSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff magicAttack +19 层）'], False, '纯属性 buff', '魔攻+190%'),
    '石肤术': ('ShiFuShuSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff defense +16 层 + magicDefense -6 层）'], False, '纯属性 buff', '物防+160% + 魔防-60%'),
    '钧势': ('JunShiSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff defense +14 层 + speed -3 层）'], False, '纯属性 buff', '物防+140% + 速度-30'),
    '鼓劲': ('GuJinSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff magicDefense +17 层）'], False, '纯属性 buff', '魔防+170%'),
    '乘风': ('ChengFengSkillEffect', ['applyStatusEffect'], ['自己 buff（applyStatBuff speed +12 层）'], False, '纯属性 buff', '速度+120'),
    '锐利眼神': ('RuiLiYanShenSkillEffect', ['applyStatusEffect'], ['敌方 debuff（applyStatBuff defense/magicDefense -12 层）'], False, '纯属性 debuff', '敌方物防魔防-120%'),
    '咆哮': ('PaoXiaoSkillEffect', ['applyStatusEffect'], ['敌方 debuff（applyStatBuff attack -6 层 + speed -6 层）'], False, '纯属性 debuff', '敌方物攻-60% + 速度-60'),
    '霜冻': ('ShuangDongSkillEffect', ['applyStatusEffect'], ['敌方 debuff（applyStatBuff magicDefense -10 层）'], False, '纯属性 debuff', '敌方魔防-100%'),
    '雪球': ('XueQiuSkillEffect', ['applyStatusEffect'], ['敌方 debuff（applyStatBuff speed -9 层）'], False, '纯属性 debuff', '敌方速度-90'),
    '化劲': ('HuaJinSkillEffect', ['applyStatusEffect'], ['全技能威力 buff（StatStage.power +4 层）'], False, '纯属性-威力通道', '自己全技能威力+40'),
    '力量吞噬': ('LiLiangTunShiSkillEffect', ['applyStatusEffect'], ['全技能威力 buff/debuff（power ±2 层）'], False, '纯属性-威力通道', '敌方-20 + 自己+20'),

    # ── 阶段3.15-2：简单状态技能（8 个）──
    '孢子': ('BaoZiSkillEffect', ['applyStatusEffect'], ['异常状态附加-寄生 1 层（parasitedBy）'], False, '简单状态-异常附加', '敌方1层寄生'),
    '引燃': ('YinRanSkillEffect', ['applyStatusEffect'], ['异常状态附加-灼烧 10 层'], False, '简单状态-异常附加', '敌方10层灼烧'),
    '毒孢子': ('DuBaoZiSkillEffect', ['applyStatusEffect'], ['异常状态附加-中毒 5 层'], False, '简单状态-异常附加', '敌方5层中毒'),
    '霜降': ('ShuangJiangSkillEffect', ['applyStatusEffect'], ['异常状态附加-冻结 4 层'], False, '简单状态-异常附加', '敌方4层冻结'),
    '徒长': ('TuZhangSkillEffect', ['applyStatusEffect'], ['能量回复（gainEnergy 10）'], False, '简单状态-能量回复', '自己+10能量'),
    '休息回复': ('XiuXiHuiFuSkillEffect', ['applyStatusEffect'], ['生命回复（heal 30% maxHp）'], False, '简单状态-生命回复', '自己+30%生命'),
    '根吸收': ('GenXiShouSkillEffect', ['applyStatusEffect'], ['生命+能量回复（heal 15% + gainEnergy 4）'], False, '简单状态-回复', '自己+15%生命 +4能量'),
    '假寐': ('JiaMeiSkillEffect', ['applyStatusEffect'], ['能量回复+奉献（gainEnergy 2 + grantDevotion devotionCost 1）'], False, '简单状态-回复+奉献', '自己+2能量 + 己方获得1次能耗减免奉献'),

    # ── 阶段3.16：纯印记附加（15 个）──
    '主场优势': ('ZhuChangYouShiSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark attack 1 层）'], False, '纯印记附加-正面', '自己1层攻击印记'),
    '光合作用': ('GuangHeZuoYongSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark photo 1 层）'], False, '纯印记附加-正面', '自己1层光合印记'),
    '加油': ('JiaYouSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark sprout 1 层）'], False, '纯印记附加-正面', '自己1层萌芽印记'),
    '增程电池': ('ZengChengDianChiSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark charge 1 层）'], False, '纯印记附加-正面', '自己1层蓄电印记'),
    '蓄势待发': ('XuShiDaiFaSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark ready 1 层）'], False, '纯印记附加-正面', '自己1层蓄势印记'),
    '风起': ('FengQiSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark wind 1 层）'], False, '纯印记附加-正面', '自己1层风起印记'),
    '龙威': ('LongWeiSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark dragon 1 层）'], False, '纯印记附加-正面', '自己1层龙噬印记'),
    '打湿': ('DaShiSkillEffect', ['applyStatusEffect'], ['正面印记（applyTeamMark wet 1 层）'], False, '纯印记附加-正面', '自己1层湿润印记'),
    '棘刺': ('JiCiSkillEffect', ['applyStatusEffect'], ['负面印记（applyTeamMark thorn 1 层）'], False, '纯印记附加-负面', '敌方1层棘刺印记'),
    '降灵': ('JiangLingSkillEffect', ['applyStatusEffect'], ['负面印记（applyTeamMark descend 1 层）'], False, '纯印记附加-负面', '敌方1层降灵印记'),
    '疫病吐息': ('YiBingTuXiSkillEffect', ['applyStatusEffect'], ['负面印记（applyTeamMark poisonMark 1 层）'], False, '纯印记附加-负面', '敌方1层中毒印记'),
    '速冻': ('SuDongSkillEffect', ['applyStatusEffect'], ['负面印记（applyTeamMark slow 2 层）'], False, '纯印记附加-负面', '敌方2层减速印记'),
    '星轨裂变': ('XingGuiLieBianSkillEffect', ['applyStatusEffect'], ['负面印记（applyTeamMark star 2 层）'], False, '纯印记附加-负面', '敌方2层星陨印记'),
    '超维投射': ('ChaoWeiTouSheSkillEffect', ['applyStatusEffect'], ['负面印记（applyTeamMark star 4 层）'], False, '纯印记附加-负面', '敌方4层星陨印记'),
    '空间压迫': ('KongJianYaPoSkillEffect', ['applyAfterDamage'], ['攻击后置效果-印记附加（applyTeamMark star 1 层）'], False, '纯印记附加-攻击+印记', '物伤 + 敌方1层星陨印记'),

    # ── 阶段3.16-2：buff/回复（13 个）──
    '提气': ('TiQiSkillEffect', ['applyStatusEffect'], ['自己 power +4 层（敌方换人额外+5 TODO）'], False, 'buff/回复-属性 buff', '自己 power+40（敌方换人额外+50 待实现）'),
    '排气': ('PaiQiSkillEffect', ['applyStatusEffect'], ['敌方 power -2 层（抵抗伤害额外-2 TODO）'], False, 'buff/回复-属性 debuff', '敌方 power-20（抵抗伤害额外-20 待实现）'),
    '羽化加速': ('YuHuaJiaSuSkillEffect', ['applyStatusEffect'], ['自己 power +2 层（迅捷由 isSwift 自动触发）'], False, 'buff/回复-属性 buff', '自己 power+20，迅捷'),
    '嘲弄': ('ChaoNongSkillEffect', ['applyStatusEffect'], ['自己 magicAttack +9 层（敌方换人额外 speed +7 TODO）'], False, 'buff/回复-属性 buff', '自己魔攻+90%（敌方换人额外速度+70 待实现）'),
    '贮藏': ('ZhuCangSkillEffect', ['applyStatusEffect'], ['自己 attack/magicAttack +5 层 + 0能耗技能数×5'], False, 'buff/回复-属性 buff', '双攻+50% + 0能耗技能数×5'),
    '极限撕裂': ('JiXianSiLieSkillEffect', ['applyAfterDamage'], ['攻击后置效果-条件副作用（HP>50% 时双攻-5 层）'], False, 'buff/回复-条件副作用', '物伤 + HP>50%时双攻-50%'),
    '腐化': ('FuHuaSkillEffect', ['applyStatusEffect'], ['敌方 attack -N 层（N = 中毒层数×3）'], False, 'buff/回复-动态 debuff', '敌方中毒层数×-3 attack'),
    '气沉丹田': ('QiChenDanTianSkillEffect', ['applyStatusEffect'], ['回复+buff（heal 60% + attack +13 层，应对能耗-3 TODO）'], False, 'buff/回复-回复+buff', '回复60%生命 + 物攻+130%（应对能耗-3 待实现）'),
    '勾魂': ('GouHunSkillEffect', ['applyStatusEffect'], ['偷取能量（defender energy -= 3 + attacker gainEnergy 3）'], False, 'buff/回复-能量偷取', '偷取敌方3能量'),
    '富养化': ('FuYangHuaSkillEffect', ['applyStatusEffect'], ['场下回复（遍历 bench 各 gainEnergy 3）'], False, 'buff/回复-场下回复', '场下精灵各+3能量'),
    '雾气环绕': ('WuQiHuanRaoSkillEffect', ['applyStatusEffect'], ['回复能量（= 敌方技能总能耗/2）'], False, 'buff/回复-动态回复', '回复敌方技能总能耗/2'),
    '针刺射击': ('ZhenCiSheJiSkillEffect', ['applyAfterDamage'], ['攻击后置效果-回复（gainEnergy 7，敌方换人条件 TODO）'], False, 'buff/回复-攻击后回复', '物伤 + 回复7能量（敌方换人条件 待实现）'),
    '冰封': ('BingFengSkillEffect', ['applyAfterDamage'], ['攻击后置效果-动态回复（敌方冻结层数×1 能量）'], False, 'buff/回复-攻击后动态回复', '物伤 + 敌方每层冻结回复1能量'),

    # ── 阶段3.16-3：条件威力/能耗（14 个）──
    '垂死反击': ('ChuiSiFanJiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（每失去5%生命 +5）'], False, '条件威力-本次使用型', '自己每失去5%生命 +5'),
    '天体吸积': ('TianTiXiJiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（敌方每层印记 +20）'], False, '条件威力-本次使用型', '敌方每层印记 +20'),
    '彗星': ('HuiXingSkillEffect', ['getConditionalFixedPowerBonus', 'applyAfterDamage'], ['本次使用固定威力（每失去5%生命 -10）', '攻击后置效果-消耗全部生命'], False, '条件威力+副作用', '每失去5%生命-10 + 使用后消耗全部生命'),
    '碎冰冰': ('SuiBingBingSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（敌方每层冻结 +20）'], False, '条件威力-本次使用型', '敌方每层冻结 +20'),
    '牵连': ('QianLianSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（敌方每只力竭精灵 +30）'], False, '条件威力-本次使用型', '敌方每只力竭精灵 +30'),
    '燃尽': ('RanJinSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（敌方每失去5%生命 -5）'], False, '条件威力-本次使用型', '敌方每失去5%生命 -5'),
    '逆袭': ('NiXiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（本技能能耗每+1 +50）'], False, '条件威力-本次使用型', '本技能能耗每+1 +50'),
    '涌泉': ('YongQuanSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（本技能能耗每-1 +10）'], False, '条件威力-本次使用型', '本技能能耗每-1 +10'),
    '冰锋横扫': ('BingFengHengSaoSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用动态威力-替换语义（= 敌方总能耗×10）'], False, '条件威力-替换型', '威力=敌方总能耗×10'),
    '坟场搏击': ('FenChangBoJiSkillEffect', ['getConditionalPowerPercentDelta'], ['本次使用百分比威力（敌方每有1能量 -10%）'], False, '条件威力-本次使用型', '敌方每有1能量 -10%'),
    '彼岸之手': ('BiAnZhiShouSkillEffect', ['getConditionalCostDelta'], ['本次使用能耗变化（每失去10%生命 -1）'], False, '条件能耗-本次使用型', '自己每失去10%生命 -1能耗'),
    '四维降解': ('SiWeiJiangJieSkillEffect', ['getConditionalCostDelta'], ['本次使用能耗变化（敌方每层印记 -1）'], False, '条件能耗-本次使用型', '敌方每层印记 -1能耗'),
    '以毒攻毒': ('YiDuGongDuSkillEffect', ['applyStatusEffect'], ['状态技能-动态 buff（敌方每层中毒 → 魔攻+30%）'], False, '条件威力-状态型', '敌方每层中毒 → 自己魔攻+30%'),
    '伺机而动': ('SiJiErDongSkillEffect', ['applyStatusEffect'], ['状态技能-一次性威力（nextAttackPowerFlatBonus = 70）'], False, '条件威力-状态型', '下次攻击威力+70（一次性）'),

    # ── 阶段3.16-4：萌化相关（5 个）──
    '退化': ('TuiHuaSkillEffect', ['applyStatusEffect'], ['状态技能-addMoe（敌方 1 层萌化）'], False, '萌化相关', '敌方1层萌化'),
    '甜心续航': ('TianXinXuHangSkillEffect', ['applyStatusEffect'], ['状态技能-addMoe + heal（双方 1 层萌化 + 回复40%生命）'], False, '萌化相关', '双方1层萌化 + 回复40%生命'),
    '示弱': ('ShiRuoSkillEffect', ['applyStatusEffect'], ['状态技能-addMoe（自己 1 层萌化，速度永久+150 TODO）'], False, '萌化相关', '自己1层萌化（速度永久+150 待实现）'),
    '反弹': ('FanTanSkillEffect', ['applyStatusEffect'], ['状态技能-转移萌化（自己 → 敌方）'], False, '萌化相关', '转移自己萌化给敌方'),
    '超级糖果': ('ChaoJiTangGuoSkillEffect', ['getConditionalFixedPowerBonus', 'applyAfterDamage'], ['本次使用固定威力（+60）', '攻击后置效果-addMoe（自己 1 层）'], False, '萌化相关', '物伤+60 + 自己1层萌化'),

    # ── 阶段3.16-5：连击数修正（5 个）──
    '热身运动': ('ReShenYunDongSkillEffect', ['applyStatusEffect'], ['状态技能-TraitKey buff（连击+3）'], False, '连击数修正', '自己连击+3'),
    '暴风眼': ('BaoFengYanSkillEffect', ['applyStatusEffect'], ['状态技能-TraitKey buff（连击翻倍）'], False, '连击数修正', '自己连击+100%'),
    '耀眼': ('YaoYanSkillEffect', ['applyStatusEffect'], ['状态技能-TraitKey debuff（敌方连击-4）'], False, '连击数修正', '敌方连击-4'),
    '震击': ('ZhenJiSkillEffect', ['applyAfterDamage'], ['攻击后置效果-TraitKey debuff（敌方连击-3）'], False, '连击数修正', '物伤 + 敌方连击-3'),
    '虫鸣': ('ChongMingSkillEffect', ['getConditionalHitCountDelta'], ['本次使用连击数增量（队伍每携带1个虫鸣 +1）'], False, '连击数修正', '队伍每携带1个虫鸣 +1连击'),

    # ── 阶段3.16-6：奉献相关（5 个）──
    '虫群智慧': ('ChongQunZhiHuiSkillEffect', ['applyStatusEffect'], ['状态技能-grantRandomDevotion（2 次随机奉献）'], False, '奉献相关', '己方获得2次随机奉献'),
    '虫茧': ('ChongJianSkillEffect', ['applyStatusEffect'], ['状态技能-heal + grantDevotion（回复20% + 1次虫茧奉献）'], False, '奉献相关', '回复20%生命 + 己方获得1次虫茧奉献'),
    '飞断': ('FeiDuanSkillEffect', ['applyAfterDamage'], ['攻击后置效果-grantDevotion（1次飞断奉献）'], False, '奉献相关', '物伤 + 己方获得1次飞断奉献'),
    '虫群': ('ChongQunSkillEffect', ['applyAfterDamage'], ['攻击后置效果-受奉献影响（消费奉献，无副作用）'], False, '奉献相关', '物伤 + 受奉献影响'),
    '啃咬': ('KenYaoSkillEffect', ['applyAfterDamage'], ['攻击后置效果-受奉献影响 + 每被影响1次能耗永久+1'], False, '奉献相关', '物伤 + 受奉献影响 + 每被影响1次能耗永久+1'),

    # ── 阶段3.16-7：脱离相关（6 个）──
    '移花接木': ('YiHuaJieMuSkillEffect', ['applyStatusEffect'], ['状态技能-heal + pendingSwitchOut（回复15% + 脱离）'], False, '脱离相关', '回复15%生命 + 脱离'),
    '击鼓传花': ('JiGuChuanHuaSkillEffect', ['applyStatusEffect'], ['状态技能-pendingSwitchOut + 增益继承'], False, '脱离相关', '脱离 + 下个入场精灵继承增益'),
    '加大功率': ('JiaDaGongLvSkillEffect', ['applyStatusEffect'], ['状态技能-pendingSwitchOut（新精灵回复8能量 TODO）'], False, '脱离相关', '脱离（新精灵回复8能量 待实现）'),
    '闪击折返': ('ShanJiZheFanSkillEffect', ['applyAfterDamage'], ['攻击后置效果-pendingSwitchOut（2连击 + 脱离）'], False, '脱离相关', '物伤2连击 + 脱离'),
    '高温回火': ('GaoWenHuiHuoSkillEffect', ['applyAfterDamage'], ['攻击后置效果-pendingSwitchOut'], False, '脱离相关', '魔伤 + 脱离'),
    '风隐': ('FengYinSkillEffect', ['applyStatusEffect'], ['状态技能-双方脱离（先手-1 由数据库 priority=-1 驱动）'], False, '脱离相关', '双方脱离'),

    # ── 阶段3.16-8：驱散类（12 个）──
    '倾泻': ('QingXieSkillEffect', ['applyAfterDamage'], ['攻击后置效果-clearAllMarks（双方印记，需未被应对）'], False, '驱散-印记', '魔伤 + 驱散双方所有印记'),
    '焚毁': ('FenHuiSkillEffect', ['applyAfterDamage'], ['攻击后置效果-clearAllMarks + applyStatBuff（每层+物攻20%）'], False, '驱散-印记', '魔伤 + 驱散敌方印记 + 每层物攻+20%'),
    '焚烧烙印': ('FenShaoLaoYinSkillEffect', ['applyStatusEffect'], ['状态技能-clearAllMarks + applyStatus burn（每层5层灼烧）'], False, '驱散-印记', '驱散双方印记 + 每层敌方5层灼烧'),
    '食腐': ('ShiFuSkillEffect', ['applyStatusEffect'], ['状态技能-clearAllMarks + heal（每层10%生命）'], False, '驱散-印记', '驱散敌方印记 + 每层回复10%生命'),
    '焚尽': ('FenJinSkillEffect', ['applyStatusEffect'], ['状态技能-clearAllMarks + applyStatBuff（每层物攻+50%）'], False, '驱散-印记', '驱散自己印记 + 每层物攻+50%，巧变：火系攻击'),
    '晒太阳': ('ShaiTaiYangSkillEffect', ['applyStatusEffect'], ['状态技能-clearPositiveBuffs（敌方所有增益）'], False, '驱散-增益', '驱散敌方所有增益'),
    '消毒法': ('XiaoDuFaSkillEffect', ['applyAfterDamage'], ['攻击后置效果-reducePositiveStatBuffs（敌方 5 层）'], False, '驱散-增益', '魔伤 + 驱散敌方5层增益'),
    '飞羽': ('FeiYuSkillEffect', ['applyStatusEffect'], ['状态技能-clearOnePositiveStatBuff（1种，迅捷）'], False, '驱散-增益', '迅捷 + 驱散敌方1种增益'),
    '洗礼': ('XiLiSkillEffect', ['applyStatusEffect'], ['状态技能-clearAllDebuffs + 遍历 costDelta -1'], False, '驱散-减益', '驱散自己减益 + 全技能能耗-1'),
    '清洗': ('QingXiSkillEffect', ['applyStatusEffect'], ['状态技能-clearAllDebuffs + costDelta=-层数（巧变由引擎）'], False, '驱散-减益', '驱散自己减益 + 每层减益能耗-1，巧变：水系攻击'),
    '除厄': ('ChuESkillEffect', ['applyAfterDamage'], ['攻击后置效果-clearAllDebuffs'], False, '驱散-减益', '魔伤 + 驱散自己减益'),
    '生日蛋糕': ('ShengRiDanGaoSkillEffect', ['applyStatusEffect'], ['状态技能-clearAllDebuffs + doublePositiveStatBuffs'], False, '驱散-减益', '驱散自己减益 + 增益翻倍'),

    # ── 阶段3.16-9：能耗修正类（10 个）──
    '冰冻光线': ('BingDongGuangXianSkillEffect', ['applyAfterDamage'], ['攻击后置效果-CostIncreaseKey +2'], False, '能耗修正-敌方全技能', '魔伤 + 敌方全技能能耗+2'),
    '冰晶坠': ('BingJingZhuiSkillEffect', ['applyAfterDamage'], ['攻击后置效果-CostIncreaseKey +1'], False, '能耗修正-敌方全技能', '物伤 + 敌方全技能能耗+1'),
    '聒噪': ('GuoZaoSkillEffect', ['applyStatusEffect'], ['状态技能-AttackCostIncreaseKey +2（3回合限制 TODO）'], False, '能耗修正-敌方攻击技能', '敌方全攻击技能能耗+2（3回合限制 待实现）'),
    '霜天': ('ShuangTianSkillEffect', ['applyStatusEffect'], ['状态技能-applyStatus freeze 1 + CostIncreaseKey 动态（动态更新 TODO）'], False, '能耗修正-动态', '冻结1层 + 全技能能耗=冻结层数（动态更新 待实现）'),
    '操控': ('CaoKongSkillEffect', ['applyStatusEffect'], ['状态技能-selectedSkillsThisTurn + skillOverrides +7（3回合限制 TODO）'], False, '能耗修正-特定技能', '敌方本回合技能能耗+7（3回合限制 待实现）'),
    '激怒': ('JiNuSkillEffect', ['applyStatusEffect'], ['状态技能-selectedSkillsThisTurn + skillOverrides +3（3回合限制 TODO）'], False, '能耗修正-特定技能', '敌方其他技能能耗+3（3回合限制 待实现）'),
    '蓄水': ('XuShuiSkillEffect', ['applyStatusEffect'], ['状态技能-nextSkillCostDelta = -6（一次性）'], False, '能耗修正-自身', '下次技能能耗-6（一次性）'),
    '赤子之心': ('ChiZiZhiXinSkillEffect', ['applyStatusEffect'], ['状态技能-addMoe + 遍历 costDelta -3（永久到换人）'], False, '能耗修正-自身', '萌化1层 + 全技能能耗-3'),
    '岩脉崩毁': ('YanMaiBengHuiSkillEffect', ['applyStatusEffect'], ['状态技能-costImmune = true（能耗固定4）'], False, '能耗修正-自身', '能耗固定为4（首次后生效）'),
    '入梦': ('RuMengSkillEffect', ['applyStatusEffect'], ['状态技能-TODO（需能量回复减少机制）'], False, '能耗修正-未实现', '敌方下回合能量回复-5（待实现）'),

    # ── 阶段3.16-10：简单状态/印记类（6 个）──
    '贪婪': ('TanLanSkillEffect', ['applyStatusEffect'], ['状态技能-TraitBuffKey("贪婪") 1层（100%吸血）'], False, '简单状态-100%吸血', '自己100%吸血'),
    '落井下毒': ('LuoJingXiaDuSkillEffect', ['applyStatusEffect'], ['状态技能-doubleAllDebuffs（敌方减益翻倍）'], False, '简单状态-减益翻倍', '敌方减益层数翻倍'),
    '毒雾': ('DuWuSkillEffect', ['applyStatusEffect'], ['状态技能-countPositiveStatBuffStacks + clearPositiveBuffs + applyStatus poison N'], False, '简单状态-增益转中毒', '敌方增益层数N → 清除增益 → 施加N层中毒'),
    '心灵洞悉': ('XinLingDongXiSkillEffect', ['applyStatusEffect'], ['状态技能-applyMark star N（敌方星陨 N 层 → 再施加 N 层）'], False, '简单状态-星陨印记', '敌方星陨N层 → 再施加N层'),
    '超新星馈赠': ('ChaoXinXingKuiZengSkillEffect', ['applyStatusEffect'], ['状态技能-applyMark star 2+useCount（skillUseCounts 递增）'], False, '简单状态-星陨印记', '施加2+useCount层星陨'),
    '捆缚': ('KunFuSkillEffect', ['applyStatusEffect'], ['状态技能-grantDevotion devotionPoison 1（中毒奉献）'], False, '简单状态-中毒奉献', '己方获得1次中毒奉献'),

    # ── 阶段3.16-11：条件威力·第二批（4 个）──
    '穿膛': ('ChuanTangSkillEffect', ['getConditionalPowerPercentDelta'], ['本次使用百分比威力（敌方能量<=2 → +400%）'], False, '条件威力-能量条件', '敌方能量<=2 → 5倍伤害'),
    '背袭': ('BeiXiSkillEffect', ['getConditionalPowerPercentDelta'], ['本次使用百分比威力（敌方能量=0 → +1900%）'], False, '条件威力-能量条件', '敌方能量=0 → 20倍伤害'),
    '色散': ('SeSanSkillEffect', ['getConditionalPowerPercentDelta'], ['本次使用百分比威力（敌方混血 → +50%）'], False, '条件威力-属性条件', '敌方混血（双属性） → +50%'),
    '离子震荡': ('LiZiZhenDangSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力（3号位 +40）'], False, '条件威力-槽位条件', '3号位 +40威力'),

    # ── 阶段3.16-12：交换/锁定类（4 个）──
    '砂石冲撞': ('ShaShiChongZhuangSkillEffect', ['applyAfterDamage'], ['攻击后置效果-换人触发 buff（switchedInThisTurn）'], False, '交换/锁定-换人触发', '敌方本回合换人 → 自己物防+100%'),
    '石锁': ('ShiSuoSkillEffect', ['applyAfterDamage'], ['攻击后置效果-switchLockTurns 3（敌方3回合无法换人）'], False, '交换/锁定-换人锁定', '敌方3回合无法主动换人'),
    '欺诈契约': ('QiZhaQiYueSkillEffect', ['applyStatusEffect'], ['状态技能-swap buffs（直接交换引用）'], False, '交换/锁定-增益减益交换', '与敌方交换增益和减益'),
    '恶念交换': ('ENianJiaoHuanSkillEffect', ['applyStatusEffect'], ['状态技能-swap HP ratio'], False, '交换/锁定-生命比例交换', '与敌方交换生命比例'),

    # ── 阶段3.16-13：天气切换+HP比例（4 个）──
    '冬至': ('DongZhiSkillEffect', ['applyStatusEffect'], ['状态技能-天气切换（weather=snow, weatherTurns=8）'], False, '天气切换', '天气改为雪天，持续8回合'),
    '沙涌': ('ShaYongSkillEffect', ['applyStatusEffect'], ['状态技能-天气切换（weather=sand）'], False, '天气切换', '天气改为沙暴，持续8回合'),
    '落雨': ('LuoYuSkillEffect', ['applyStatusEffect'], ['状态技能-天气切换（weather=rain）'], False, '天气切换', '天气改为雨天，持续8回合'),
    '假冒': ('JiaMaoSkillEffect', ['applyStatusEffect'], ['状态技能-单向 HP 比例设置（巧变由引擎）'], False, 'HP 比例设置', '自己比例变为敌方比例，巧变：恶系攻击'),

    # ── 阶段3.16-14：返场类（2 个）──
    '过载回路': ('GuoZaiHuiLuSkillEffect', ['applyStatusEffect'], ['状态技能-分离式脱离+返场（pendingOverloadSwitchOut + isOffField + pendingReturnThisTurn）'], False, '返场-自己脱离+返场', '自己脱离战场，回合末返场（分离式，使用次数+1 待实现）'),
    '远程访问': ('YuanChengFangWenSkillEffect', ['applyStatusEffect'], ['状态技能-反脱离（清除 isOffField）'], False, '返场-反脱离', '强制敌方脱离中的精灵返场'),

    # ── 阶段3.16-15：属性差条件威力（2 个）──
    '闪击': ('ShanJiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力-速度差分段表'], False, '条件威力-属性差', '速度差分段加成（基础60，最高200）'),
    '鸣沙陷阱': ('MingShaXianJingSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力-物防差分段表'], False, '条件威力-属性差', '物防差分段加成（基础60，最高200）'),

    # ── 阶段3.16-16：特殊机制（3 个）──
    '充分燃烧': ('ChongFenRanShaoSkillEffect', ['applyStatusEffect'], ['状态技能-灼烧翻倍 + 立即 tick 1 次（偏振减免 TODO）'], False, '特殊机制-灼烧翻倍', '敌方灼烧翻倍 + 立即触发1次灼烧伤害'),
    '魔能爆': ('MoNengBaoSkillEffect', ['getConditionalFixedPowerBonus', 'applyAfterDamage', 'applyOnDefeatEnemy'], ['本次使用固定威力-能量查表（0~10→45~210）', '攻击后置效果-消耗所有能量', '击败触发兜底-消耗能量'], False, '特殊机制-消耗能量加威力', '消耗所有能量 + 加成威力（0~10→45~210）'),
    '杠杆置换': ('GangGanZhiHuanSkillEffect', ['applyStatusEffect'], ['状态技能-gainEnergy 2 + 交换槽位 skillSlotOrder'], False, '特殊机制-槽位交换', '回复2能量 + 交换当前槽位左右两侧技能槽位'),

    # ── 阶段3.16-17：蓄力技能（3 个）──
    '龙吟': ('LongYinSkillEffect', ['applyStatusEffect'], ['状态技能-蓄力后 applyStatBuff（attack/magicAttack +15 层 + speed +8 层）'], False, '蓄力-状态 buff', '蓄力后双攻+150% + 速度+80'),
    '怨力打击': ('YuanLiDaJiSkillEffect', ['onAfterTakenDamage', 'getConditionalFixedPowerBonus', 'applyAfterDamage', 'applyOnDefeatEnemy'], ['被动监听-蓄力期间受击累积威力', '本次使用固定威力（累积×3-1）', '攻击后置效果-清空累积', '击败触发兜底-清空累积'], True, '蓄力-累积威力', '蓄力期间受击累积敌方最终威力，释放时威力=累积×3-1'),
    '架势': ('JiaShiSkillEffect', ['applyStatusEffect'], ['状态技能-heal + nextSkillNoCharge（一次性标志）'], False, '蓄力-回复+免蓄力', '回复20%生命 + 下次技能免蓄力'),

    # ── 阶段3.16-18：能量不足钩子（1 个）──
    '骗局': ('PianJuSkillEffect', ['onEnergyShortfall'], ['能量不足时 HP 替代（shortfall × 5% × maxHp）'], False, '能量不足-HP替代', '能量不足时每缺少1点消耗5%最大HP'),

    # ── 阶段3.16-19：相对独立技能（4 个）──
    '感电': ('GanDianSkillEffect', ['onInitialEntry', 'getConditionalHitCountDelta'], ['被动监听-每次入场离场次数+1', '本次使用连击数增量（ganDianLeaveCount）'], True, '相对独立-每次连击独立扣能量', '每离场1次使用次数永久+1（costPerHit 独立扣能量）'),
    '漫反射': ('ManFanSheSkillEffect', ['applyStatusEffect'], ['状态技能-persistentPowerBonuses（每种系别至多1个+35）'], False, '相对独立-永久威力加成', '每种系别至多1个技能威力+35'),
    '隐藏条款': ('YinCangTiaoKuanSkillEffect', ['applyStatusEffect'], ['状态技能-permanentSkillReplacements（与敌方交换技能）'], False, '相对独立-永久技能替换', '与敌方交换携带的技能（永久）'),
    '伪造账单': ('WeiZaoZhangDanSkillEffect', ['applyStatusEffect'], ['状态技能-healedThisTurn 检测（敌方回复 → 失去2倍）'], False, '相对独立-回复检测', '若敌方本回合回复生命，改为失去2倍'),

    # ── 阶段3.16-20：技能复制批次（3 个）──
    '借用': ('JieYongSkillEffect', ['onTurnStart'], ['被动监听-回合开始变形（skillMorphs：己方其他精灵技能）'], True, '技能复制-回合开始变形', '每回合随机变成己方队伍中其他精灵的技能'),
    '取念': ('QuNianSkillEffect', ['onTurnStart'], ['被动监听-回合开始变形 + costDelta -2（敌方任意精灵技能）'], True, '技能复制-回合开始变形', '每回合随机变成敌方任意精灵的技能，能耗-2'),
    '复写': ('FuXieSkillEffect', ['onTurnStart'], ['被动监听-回合开始变形 + costDelta -2（自己未携带技能）'], True, '技能复制-回合开始变形', '每回合随机变成自己未携带的技能，能耗-2'),

    # ── 阶段3.16-21：体重批次（3 个）──
    '以重制重': ('YiZhongZhiZhongSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力-体重挡位（敌方体重越高威力越高）'], False, '体重-挡位威力', '敌方体重越高威力越高（6挡位）'),
    '吨位压制': ('DunWeiYaZhiSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力-体重挡位（敌方体重越低威力越高）'], False, '体重-挡位威力', '敌方体重越低威力越高（6挡位，反向）'),
    '砂糖弹球': ('ShaTangTanQiuSkillEffect', ['getConditionalFixedPowerBonus'], ['本次使用固定威力-体重差挡位（双方体重差）'], False, '体重-挡位威力', '双方体重差越大威力越高（6挡位）'),

    # ── 阶段3.16-22：迅捷批次（1 个）──
    '疾风连袭': ('JiFengLianXiSkillEffect', ['getConditionalCostDelta', 'getExtraSkillReleases'], ['本次使用动态能耗（已释放迅捷技能能耗和/2 + 使用次数）', '额外释放其他技能（getExtraSkillReleases）'], False, '迅捷-动态能耗+额外释放', '释放所有已释放过的迅捷技能 + 动态能耗 + 每次使用后能耗+1'),

    # ── 阶段3.16-23：巧变批次（2 个）──
    '叠加态': ('DieJiaTaiSkillEffect', ['applyStatusEffect'], ['状态技能-随机属性增益（16次随机+1层）'], False, '巧变-随机属性增益', '随机16层属性增益，巧变：幻系攻击'),
    '过山车': ('GuoShanCheSkillEffect', ['applyStatusEffect'], ['状态技能-携带技能跨精灵移位（carriedSkillsOverride 环形向下1位）'], False, '巧变-技能移位', '己方所有精灵携带技能跨精灵向下移动1位，巧变：机械系'),

    # ── 阶段3.16-24：天气+携带系别+翼系计数批次（3 个）──
    '天光': ('TianGuangSkillEffect', ['getConditionalType'], ['本次使用动态系别（按天气覆盖 type）'], False, '动态系别-天气', '系别随天气变化（无→光、雪→冰、沙→地、雨→水）'),
    '折射': ('ZheSheSkillEffect', ['applyAfterDamage'], ['攻击后置效果-携带系别检测（18种系别效果）'], False, '携带系别检测', '魔伤后遍历携带技能系别，对每种系别施加对应效果'),
    '疾风涡轮': ('JiFengWoLunSkillEffect', ['onAfterSkillUsed'], ['被动监听-翼系技能使用计数（3次后引擎额外释放）'], True, '翼系计数-被动监听', '使用3次翼系技能后引擎额外释放本技能（cost=0）'),
}
REGISTERED_NAMES = set(REGISTERED.keys())

# ── 文档生成 ──
CATEGORY_LABEL = {
    'physical': '物理',
    'magical': '魔法',
    'status': '状态',
    'defense': '防御',
}

TYPE_LABEL = {
    'normal': '普通', 'fire': '火', 'water': '水', 'grass': '草', 'electric': '电',
    'ice': '冰', 'fighting': '武', 'poison': '毒', 'ground': '地', 'flying': '翼',
    'psychic': '幻', 'bug': '虫', 'rock': '岩', 'ghost': '幽', 'dragon': '龙',
    'dark': '恶', 'steel': '机械', 'light': '光', 'cute': '萌', 'phantom': '幻',
}

def type_label(t):
    return TYPE_LABEL.get(t, t or '')

def cat_label(c):
    return CATEGORY_LABEL.get(c, c or '')

def hooks_label(hooks):
    """触发钩子中文名"""
    M = {
        'applyStatusEffect': '状态技能释放时',
        'applyAfterDamage': '攻击造成伤害后',
        'applyOnCounterSuccess': '应对成功后置',
        'getCounterSuccessPowerPercentDelta': '应对成功时威力百分比',
        'getCounterSuccessFixedPowerBonus': '应对成功时固定威力',
        'getCounterSuccessHitCount': '应对成功时连击数覆写',
        'counterSuccessInterrupts': '应对成功时打断',
        'counterSuccessIgnoresResistance': '应对成功时无视抵抗',
        'onAfterSkillUsed': '使用任意技能后（被动监听）',
        'onAfterTakenDamage': '受到伤害后（被动监听）',
        'onAnyCounterSuccess': '己方任意应对成功（被动监听）',
        'onInitialEntry': '入场时（被动监听）',
        'onSwitchOut': '下场时（被动监听）',
        'onTurnEnd': '回合结束时（被动监听）',
        'onTurnStart': '回合开始时（被动监听）',
        'onTransmissionChanged': '传动阶段后位置变化（被动监听）',
        'getConditionalPowerPercentDelta': '本次使用百分比威力',
        'getConditionalFixedPowerBonus': '本次使用固定威力',
        'conditionalIgnoresResistance': '本次使用无视抵抗',
        'getConditionalHitCountDelta': '本次使用连击数增量',
        'getConditionalCostDelta': '本次使用能耗变化',
        'getConditionalType': '本次使用动态系别',
        'getBurstFixedPowerBonus': '迸发时本次固定威力',
        'getBurstCostDelta': '迸发时本次能耗变化',
        'applyBurstEffect': '迸发时持久化效果（预留）',
        'applyBurstEffectToTarget': '迸发效果复制到目标技能',
        'triggersExtraBurstExecution': '迸发时额外释放标志',
        'applyOnDefeatEnemy': '击败敌方后',
        'onEnergyShortfall': '能量不足时',
        'getExtraSkillReleases': '主技能释放后额外释放其他技能',
    }
    return '、'.join(M.get(h, h) for h in hooks)

def build_skill_row(skill):
    name = skill['name']
    cost = skill['cost']
    cat = cat_label(skill['category'])
    typ = type_label(skill['type'])
    power = skill.get('power') if skill.get('power') is not None else '—'
    desc = (skill.get('description') or '').replace('|', '\\|')
    max_hits = skill.get('max_hits') or 1

    if name in REGISTERED:
        info = REGISTERED[name]
        subclass, hooks, channels, passive, effect_cat, notes = info
        reg_status = '已注册'
        hooks_str = hooks_label(hooks)
        channels_str = '；'.join(channels)
        return {
            'name': name,
            'cost': cost,
            'category': cat,
            'type': typ,
            'power': power,
            'max_hits': max_hits,
            'desc': desc,
            'reg_status': reg_status,
            'subclass': subclass,
            'hooks': hooks_str,
            'channels': channels_str,
            'passive': '是' if passive else '否',
            'effect_cat': effect_cat,
            'notes': notes,
        }
    else:
        # 引擎默认处理
        default_cat = classify_default(skill)
        if default_cat is None:
            default_cat = '未实现'
        return {
            'name': name,
            'cost': cost,
            'category': cat,
            'type': typ,
            'power': power,
            'max_hits': max_hits,
            'desc': desc,
            'reg_status': '引擎默认',
            'subclass': f'NoSkillEffect（{default_cat}）',
            'hooks': '—（由引擎基础逻辑结算）',
            'channels': '引擎 _resolveSkill 基础逻辑（伤害/连击/优先度由数据库字段驱动）',
            'passive': '否',
            'effect_cat': default_cat,
            'notes': '无需注册 SkillEffect',
        }

rows = [build_skill_row(s) for s in skills]

# ── 生成 Markdown ──
md = []
md.append('# 技能实现维度全量文档（按能耗由低到高排序）')
md.append('')
md.append('> 本文档由 `_build_skills_doc.py` 自动生成，数据源：')
md.append('> - `data_packet_v2/skills.json`（技能能耗、分类、字段标志）')
md.append('> - `packages/battle_core/lib/src/abilities/skill_effect_registry.dart`（SkillEffect 注册表）')
md.append('> - `packages/battle_core/lib/src/abilities/skill_effect.dart`（SkillEffect 接口/触发钩子定义）')
md.append('')
md.append(f'**总技能数**：{len(rows)}  ｜  **已注册 SkillEffect**：{sum(1 for r in rows if r["reg_status"]=="已注册")}  ｜  **引擎默认处理**：{sum(1 for r in rows if r["reg_status"]=="引擎默认")}')
md.append('')

# 实现通道路径总览
md.append('---')
md.append('')
md.append('## 一、实现通道路径总览')
md.append('')
md.append('所有技能效果通过两条通道路径实现：')
md.append('')
md.append('### 路径 A：注册到 `SkillEffectRegistry._registry`（已注册技能）')
md.append('')
md.append('- **入口**：引擎在技能释放流程中通过 `SkillEffectRegistry.resolve(skillName)` 查询，未注册名回退到 `NoSkillEffect`（仅输出"暂未实现"日志）。')
md.append('- **触发钩子**：`SkillEffect` 抽象类定义 26 个触发点（默认空实现），子类按需覆写。注册时若覆写了被动监听钩子，还需在 `_passiveWatcherNames` Set 中登记技能名，否则不会被 `invoke*` 方法遍历。')
md.append('- **实现文件**：`packages/battle_core/lib/src/abilities/skill_effects/*.dart`（按效果类型分文件）。')
md.append('')
md.append('### 路径 B：引擎默认处理（无需注册 `SkillEffect`）')
md.append('')
md.append('- **入口**：引擎 `_resolveSkill` 基础逻辑直接结算伤害/连击/优先度。')
md.append('- **数据来源**：`skills` 表字段（`power`、`max_hits`、`priority`、`is_charge_skill`、`is_swift`、`qiaoBianScope`、`transmission` 等）。')
md.append('- **判定规则**：纯伤害/纯连击/纯优先度/字段驱动机制（蓄力/迅捷/巧变 + 纯伤害/连击）。')
md.append('')
md.append('### `SkillEffect` 触发钩子全量清单（26 个）')
md.append('')
md.append('| 钩子方法 | 触发时机 | 引擎调用点 | 用途 |')
md.append('| --- | --- | --- | --- |')
md.append('| `applyStatusEffect` | 状态/防御技能释放时 | `_applyNonAttackSkillEffects`（按 maxHits 循环调用） | 状态/防御技能效果主体 |')
md.append('| `applyAfterDamage` | 攻击造成伤害后 | `_executeSkillForSide` 步骤6.6 之后 | 异常状态附加/吸血/减益 buff/印记 |')
md.append('| `applyOnCounterSuccess` | 应对成功后置（主伤害后） | `_executeSkillForSide` 步骤6.6 | 应对成功后的回复/状态/属性变化 |')
md.append('| `getCounterSuccessPowerPercentDelta` | 应对成功时威力计算 | `_resolveSkill` 中 `counterSuccessSide == attackerIdx` 时查询 | 应对威力百分比修正 |')
md.append('| `getCounterSuccessFixedPowerBonus` | 应对成功时威力计算 | `_resolveSkill` 中查询 | 应对固定威力加成 |')
md.append('| `getCounterSuccessHitCount` | 应对成功时连击计算 | `_resolveSkill` 中查询 | 应对连击数覆写 |')
md.append('| `counterSuccessInterrupts` | 应对成功时打断判定 | `_phaseSkill` 应对判定 | 应对成功时打断被应对技能 |')
md.append('| `counterSuccessIgnoresResistance` | 应对成功时抵抗判定 | `_resolveSkill` 中 typeModifier 下限提升 | 应对成功时无视抵抗 |')
md.append('| `onAfterSkillUsed` | 使用任意技能后（被动监听） | `invokeAfterSkillUsed`（步骤9 后） | 跨技能联动：使用其他技能后本技能威力/能耗永久变化 |')
md.append('| `onAfterTakenDamage` | 受到伤害后（被动监听） | `invokeAfterTakenDamage`（步骤6 主伤害后） | 跨技能联动：受到伤害后本技能威力永久变化 |')
md.append('| `onAnyCounterSuccess` | 己方任意应对成功（被动监听） | `invokeAnyCounterSuccess`（步骤7 后） | 跨技能联动：己方任意应对成功后本技能变化 |')
md.append('| `onInitialEntry` | 入场时（被动监听） | `invokeInitialEntry`（首发/换人/阵亡换入） | 入场时记录标记/累积威力 |')
md.append('| `onSwitchOut` | 下场时（被动监听） | `invokeSwitchOut`（onSwitchOut 特性后、清 buff 前） | 下场时叠加威力/清除标记 |')
md.append('| `onTurnEnd` | 回合结束时（被动监听） | `invokeTurnEnd`（阶段2.5） | 回合末永久威力/能耗变化 |')
md.append('| `onTurnStart` | 回合开始时（被动监听） | `invokeTurnStart`（阶段2.2） | 回合开始变形（如借用/取念/复写） |')
md.append('| `onTransmissionChanged` | 传动阶段后位置变化（被动监听） | `invokeTransmissionChanged`（2.0 传动后） | 本技能位置变化时永久威力变化 |')
md.append('| `getConditionalPowerPercentDelta` | 本次使用威力计算 | `_resolveSkill` 中无条件查询 | 本次使用百分比威力修正 |')
md.append('| `getConditionalFixedPowerBonus` | 本次使用威力计算 | `_resolveSkill` 中无条件查询 | 本次使用固定威力加成 |')
md.append('| `conditionalIgnoresResistance` | 本次使用抵抗判定 | `_resolveSkill` 中 typeModifier 下限提升 | 本次使用时无视抵抗 |')
md.append('| `getConditionalHitCountDelta` | 本次使用连击计算 | `_resolveSkill` 中查询（应对覆写之前） | 本次使用连击数增量 |')
md.append('| `getConditionalCostDelta` | 本次使用能耗计算 | `_executeSkillForSide` effectiveCost 后查询 | 本次使用能耗变化 |')
md.append('| `getConditionalType` | 本次使用属性判定 | `_resolveSkill` 计算属性克制前查询 | 本次使用动态系别 |')
md.append('| `getBurstFixedPowerBonus` | 迸发时威力计算 | `_resolveSkill` 中查询 | 迸发时本次固定威力加成 |')
md.append('| `getBurstCostDelta` | 迸发时能耗计算 | `_executeSkillForSide` 迸发判定块 | 迸发时本次能耗变化 |')
md.append('| `applyBurstEffect` | 迸发时持久化效果（预留） | `_executeSkillForSide` 迸发块 | 预留钩子，无技能使用 |')
md.append('| `applyBurstEffectToTarget` | 迸发效果复制到目标技能 | `TaLeiSkillEffect._applyBurstCopy` 调用 | 踏雷复制迸发效果 |')
md.append('| `triggersExtraBurstExecution` | 迸发时额外释放标志 | `_executeSkillForSide` 主技能结算后 | 双联脉冲：本回合额外释放一次 |')
md.append('| `applyOnDefeatEnemy` | 击败敌方后 | `_executeSkillForSide` 步骤6.6 后、步骤7 前 | 击败触发：能量/属性/永久效果 |')
md.append('| `onEnergyShortfall` | 能量不足时 | `_executeSkillForSide` 能量检查点 | HP 替代能量（如骗局） |')
md.append('| `getExtraSkillReleases` | 主技能释放后 | `_executeSkillForSide` 步骤12 后 | 额外释放其他技能（疾风连袭） |')
md.append('')

# 按能耗分组输出技能表
md.append('---')
md.append('')
md.append('## 二、技能实现维度全量清单（按能耗由低到高）')
md.append('')

# 按能耗分组
from itertools import groupby
costs = sorted(set(r['cost'] for r in rows))
for cost in costs:
    group = [r for r in rows if r['cost'] == cost]
    group.sort(key=lambda r: r['name'])
    md.append(f'### 能耗 {cost}（{len(group)} 个）')
    md.append('')
    md.append('| # | 技能名 | 能耗 | 分类 | 属性 | 威力 | 连击 | 注册状态 | 效果分类 | 触发时机 | 实现通道路径 | 被动监听 | 子类/实现 | 备注 |')
    md.append('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for i, r in enumerate(group, 1):
        md.append(f'| {i} | {r["name"]} | {r["cost"]} | {r["category"]} | {r["type"]} | {r["power"]} | {r["max_hits"]} | {r["reg_status"]} | {r["effect_cat"]} | {r["hooks"]} | {r["channels"]} | {r["passive"]} | {r["subclass"]} | {r["notes"]} |')
    md.append('')

# 写入文件
dst.write_text('\n'.join(md), encoding='utf-8')
print(f'Written {len(rows)} skills to {dst}')
print(f'  Registered: {sum(1 for r in rows if r["reg_status"]=="已注册")}')
print(f'  Default:    {sum(1 for r in rows if r["reg_status"]=="引擎默认")}')
