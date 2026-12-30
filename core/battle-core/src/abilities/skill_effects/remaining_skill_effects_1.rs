//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
use crate::abilities::rule_capability::RuleCapability;
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::devotion_type::DevotionType;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;
/// 丰饶 — 物攻+14、魔攻+14。
pub struct FengRaoSkillEffect;
impl SkillEffect for FengRaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(90, 14));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(91, 14));
    }
}
/// 加固 — 物防+14。
pub struct JiaGuSkillEffect;
impl SkillEffect for JiaGuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(139, 14));
    }
}
/// 润泽 — 魔攻+19。
pub struct RunZeSkillEffect;
impl SkillEffect for RunZeSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(261, 19));
    }
}
/// 石肤术 — 物防+16、魔防-6。
pub struct ShiFuShuSkillEffect;
impl SkillEffect for ShiFuShuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(281, 16));
        ctx.apply_buff(attacker_idx, "magicDefense", -ctx.battle_rules().param_i32(282, 6));
    }
}
/// 钧势 — 物防+14、速度-3。
pub struct JunShiSkillEffect;
impl SkillEffect for JunShiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(156, 14));
        ctx.apply_buff(attacker_idx, "speed", -ctx.battle_rules().param_i32(157, 3));
    }
}
/// 鼓劲 — 魔防+17。
pub struct GuJinSkillEffect;
impl SkillEffect for GuJinSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "magicDefense", ctx.battle_rules().param_i32(104, 17));
    }
}
/// 乘风 — 速度+12。
pub struct ChengFengSkillEffect;
impl SkillEffect for ChengFengSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(32, 12));
    }
}
/// 锐利眼神 — 敌方物防-12、魔防-12。
pub struct RuiLiYanShenSkillEffect;
impl SkillEffect for RuiLiYanShenSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "defense", -ctx.battle_rules().param_i32(259, 12));
        ctx.apply_buff(def_idx, "magicDefense", -ctx.battle_rules().param_i32(260, 12));
    }
}
/// 咆哮 — 敌方物攻-6、速度-6。
pub struct PaoXiaoSkillEffect;
impl SkillEffect for PaoXiaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "attack", -ctx.battle_rules().param_i32(221, 6));
        ctx.apply_buff(def_idx, "speed", -ctx.battle_rules().param_i32(222, 6));
    }
}
/// 霜冻 — 敌方魔防-10。
pub struct ShuangDongSkillEffect;
impl SkillEffect for ShuangDongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "magicDefense", -ctx.battle_rules().param_i32(289, 10));
    }
}
/// 雪球 — 敌方速度-9。
pub struct XueQiuSkillEffect;
impl SkillEffect for XueQiuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "speed", -ctx.battle_rules().param_i32(401, 9));
    }
}
/// 化劲 — 自己全技能威力+40。
pub struct HuaJinSkillEffect;
impl SkillEffect for HuaJinSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "power", ctx.battle_rules().param_i32(118, 4));
    }
}
/// 力量吞噬 — 敌方-20、自己+20。
pub struct LiLiangTunShiSkillEffect;
impl SkillEffect for LiLiangTunShiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "power", -ctx.battle_rules().param_i32(171, 2));
        ctx.apply_buff(attacker_idx, "power", ctx.battle_rules().param_i32(172, 2));
    }
}
/// 孢子 — 敌方+3层寄生。
pub struct BaoZiSkillEffect;
impl SkillEffect for BaoZiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        // 寄生带来源（heal_parasiter 按 spec.id 回复；审计 P0-4）
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::Spore);
        ctx.add_status_with_source(def_idx, StatusType::Parasite, amount, attacker_idx);
    }
}
/// 引燃 — 敌方+10层灼烧。
pub struct YinRanSkillEffect;
impl SkillEffect for YinRanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::Ignite);
        ctx.add_status(def_idx, StatusType::Burn, amount);
    }
}
/// 毒孢子 — 敌方+5层中毒。
pub struct DuBaoZiSkillEffect;
impl SkillEffect for DuBaoZiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::PoisonSpore);
        ctx.add_status(def_idx, StatusType::Poison, amount);
    }
}
/// 霜降 — 敌方+4层冻结。
pub struct ShuangJiangSkillEffect;
impl SkillEffect for ShuangJiangSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_status(def_idx, StatusType::Freeze, ctx.battle_rules().param_i32(290, 4));
    }
}
/// 徒长 — 自己+10能量。
pub struct TuZhangSkillEffect;
impl SkillEffect for TuZhangSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(352, 10));
    }
}
/// 休息回复 — 自己+30%生命。
pub struct XiuXiHuiFuSkillEffect;
impl SkillEffect for XiuXiHuiFuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let max_hp = ctx.get_max_hp(attacker_idx);
        let heal = (max_hp as f64 * ctx.battle_rules().param_f64(101, 0.30)) as i32;
        ctx.heal(attacker_idx, heal);
    }
}
/// 根吸收 — 自己+15%生命+4能量。
pub struct GenXiShouSkillEffect;
impl SkillEffect for GenXiShouSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(102, 4));
        let max_hp = ctx.get_max_hp(attacker_idx);
        let heal = (max_hp as f64 * ctx.battle_rules().param_f64(41, 0.15)) as i32;
        ctx.heal(attacker_idx, heal);
    }
}
/// 假寐 — 自己+2能量+己方获得1次能耗减免奉献。
///
/// 官方文本：「自己回复2能量，己方队伍获得1次奉献：能耗-2。」
/// ADR-389：补上此前缺失的奉献授予（旧实现只加了能量）。
pub struct JiaMeiSkillEffect;
impl SkillEffect for JiaMeiSkillEffect {
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::devotion(&["energy"], "fixed")]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(142, 2));
        ctx.add_devotion(attacker_idx, DevotionType::Doze, ctx.battle_rules().param_i32(141, 1));
    }
}
/// 主场优势 — 自己获得1层攻击印记。
pub struct ZhuChangYouShiSkillEffect;
impl SkillEffect for ZhuChangYouShiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Attack, ctx.battle_rules().param_i32(454, 1));
    }
}
/// 光合作用 — 自己获得1层光合印记。
pub struct GuangHeZuoYongSkillEffect;
impl SkillEffect for GuangHeZuoYongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Photo, ctx.battle_rules().param_i32(106, 1));
    }
}
/// 加油 — 自己获得1层萌芽印记。
pub struct JiaYouSkillEffect;
impl SkillEffect for JiaYouSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Sprout, ctx.battle_rules().param_i32(143, 1));
    }
}
/// 增程电池 — 自己获得1层蓄电印记。
pub struct ZengChengDianChiSkillEffect;
impl SkillEffect for ZengChengDianChiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Electric, ctx.battle_rules().param_i32(434, 1));
    }
}
/// 蓄势待发 — 自己获得1层蓄势印记。
pub struct XuShiDaiFaSkillEffect;
impl SkillEffect for XuShiDaiFaSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Charge, ctx.battle_rules().param_i32(398, 1));
    }
}
/// 风起 — 自己获得1层风起印记。
pub struct FengQiSkillEffect;
impl SkillEffect for FengQiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Wind, ctx.battle_rules().param_i32(89, 1));
    }
}
/// 龙威 — 自己获得1层龙噬印记。
pub struct LongWeiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LongWeiSkillEffect);
impl SkillEffect for LongWeiSkillEffect {
    crate::balance::bind_handler!();
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Dragon, ctx.battle_rules().param_i32(186, 1));
    }

    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::SelfMark {
            mark: "dragon".to_string(),
            stacks: self.bound_rules().param_i32(651, 1),
            timing: "on_use".to_string(),
        }]
    }
}
/// 打湿 — 自己获得1层湿润印记。
pub struct DaShiSkillEffect;
impl SkillEffect for DaShiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(attacker_idx, MarkType::Wet, ctx.battle_rules().param_i32(53, 1));
    }
}
/// 棘刺 — 敌方获得1层棘刺印记。
pub struct JiCiSkillEffect;
impl SkillEffect for JiCiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Thorn, ctx.battle_rules().param_i32(129, 1));
    }
}
/// 降灵 — 敌方获得1层降灵印记。
pub struct JiangLingSkillEffect;
impl SkillEffect for JiangLingSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Spirit, ctx.battle_rules().param_i32(147, 1));
    }
}
/// 疫病吐息 — 敌方获得1层中毒印记。
pub struct YiBingTuXiSkillEffect;
impl SkillEffect for YiBingTuXiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Poison, ctx.battle_rules().param_i32(414, 1));
    }
}
/// 速冻 — 敌方获得2层减速印记。
pub struct SuDongSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SuDongSkillEffect);
impl SkillEffect for SuDongSkillEffect {
    crate::balance::bind_handler!();
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        vec![crate::abilities::rule_capability::RuleCapability::EnemyMark {
            mark: "slow".to_string(),
            stacks: self.bound_rules().param_i32(701, 2),
            per_stack: self.bound_rules().param_i32(702, 10),
            timing: "on_use".to_string(),
        }]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Slow, ctx.battle_rules().param_i32(329, 2));
    }
}
/// 星轨裂变 — 敌方获得2层星陨印记。
pub struct XingGuiLieBianSkillEffect;
impl SkillEffect for XingGuiLieBianSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Meteor, ctx.battle_rules().param_i32(391, 2));
    }
}
/// 超维投射 — 敌方获得4层星陨印记。
pub struct ChaoWeiTouSheSkillEffect;
impl SkillEffect for ChaoWeiTouSheSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Meteor, ctx.battle_rules().param_i32(27, 4));
    }
}
/// 空间压迫 — 物伤+敌方星陨印记1层。
///
/// 攻击技能，印记在伤害结算后施加。
pub struct KongJianYaPoSkillEffect;
impl SkillEffect for KongJianYaPoSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_mark(defender_idx, MarkType::Meteor, ctx.battle_rules().param_i32(158, 1));
    }
}
/// 提气 — 自己power+4。
pub struct TiQiSkillEffect;
impl SkillEffect for TiQiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let switched = ctx.has_switched_in_this_turn(ctx.opponent_index(attacker_idx));
        ctx.apply_buff(attacker_idx, "power", if switched { ctx.battle_rules().param_i32(334, 9) } else { ctx.battle_rules().param_i32(335, 4) });
    }
}
/// 排气 — 敌方威力-20（-2层）；若自己受到过抵抗伤害，敌方**额外**威力-20（-2层），
/// 使用后重置抵抗标记。
///
/// 官方语义（对齐参考端，用户确认 2B）：写点在技能阶段（受击方
/// `type_modifier < 1.0` 时置 `resisted_since_last_reset`，跨回合持久、换人清除）。
/// 此前 Rust 只落基础 -2 层、标记**只写不读**（DBT-ENGINE-008 A 类）。
pub struct PaiQiSkillEffect;
impl SkillEffect for PaiQiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "power", -ctx.battle_rules().param_i32(219, 2));
        if ctx.get_resisted_since_last_reset(attacker_idx) {
            let count = ctx.get_trait_buff_stacks(attacker_idx, "排气计数").max(1);
            ctx.apply_buff(def_idx, "power", -ctx.battle_rules().param_i32(218, 2) * count);
            ctx.remove_trait_buff(attacker_idx, "排气计数");
            ctx.reset_resisted_since_last_reset(attacker_idx);
        }
    }
}
/// 羽化加速 — 自己power+2（迅捷）。
pub struct YuHuaJiaSuSkillEffect;
impl SkillEffect for YuHuaJiaSuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "power", ctx.battle_rules().param_i32(427, 2));
    }
}
/// 嘲弄 — 自己魔攻+9。
pub struct ChaoNongSkillEffect;
impl SkillEffect for ChaoNongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(24, 9));
        if ctx.has_switched_in_this_turn(ctx.opponent_index(attacker_idx)) {
            ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(25, 7));
        }
    }
}
/// 贮藏 — 自己双攻+5+0能耗技能数×5。
pub struct ZhuCangSkillEffect;
impl SkillEffect for ZhuCangSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let zero_cost = ctx.get_zero_cost_skill_count(attacker_idx);
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(450, 5) + zero_cost * ctx.battle_rules().param_i32(452, 5));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(451, 5) + zero_cost * ctx.battle_rules().param_i32(453, 5));
    }
}
/// 极限撕裂 — 物伤+生命>50%自己双攻-5。
pub struct JiXianSiLieSkillEffect;
impl SkillEffect for JiXianSiLieSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let max_hp = ctx.get_max_hp(attacker_idx);
        let current_hp = ctx.get_current_hp(attacker_idx);
        if current_hp > max_hp / ctx.battle_rules().param_i32(134, 2) {
            ctx.apply_buff(attacker_idx, "attack", -ctx.battle_rules().param_i32(135, 5));
            ctx.apply_buff(attacker_idx, "magicAttack", -ctx.battle_rules().param_i32(136, 5));
        }
    }
}
/// 腐化 — 敌方中毒层数×-3 attack。
///
/// 实际实现效果（对齐 Dart `FuHuaSkillEffect`）：
/// - 状态技能，读取敌方中毒层数 N，对敌方物攻施加 -3×N 层（每层 -10%）
/// - Dart 实现仅作用于 StatStage.attack（物攻通道），非双攻
pub struct FuHuaSkillEffect;
impl SkillEffect for FuHuaSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let poison = ctx.get_poison_stacks(def_idx);
        if poison > 0 {
            ctx.apply_buff(def_idx, "attack", -ctx.battle_rules().param_i32(92, 3) * poison);
        }
    }
}
/// 气沉丹田 — 回复60%生命+物攻+13。
///
/// 扩展效果（CORR-BATTLE-012 补接，对齐 Dart simple_buff_recovery_skill_effects
/// `QiChenDanTianSkillEffect`，用户确认 3B + Q4 修订）：每次应对成功（攻击/
/// 防御/状态三种）后本技能能耗-3（累加 counter_cost_delta）；使用本体后重置。
/// 需配合 skill_effect_registry 的 register_passive_watcher("气沉丹田")。
pub struct QiChenDanTianSkillEffect;
impl SkillEffect for QiChenDanTianSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let max_hp = ctx.get_max_hp(attacker_idx);
        let heal = (max_hp as f64 * ctx.battle_rules().param_f64(64, 0.60)) as i32;
        ctx.heal(attacker_idx, heal);
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(233, 13));
        // 使用本体即消耗累积的应对能耗减免（对齐 Dart「使用气沉丹田后重置为 0」；
        // 本次的减免已在能耗计算阶段生效，此处重置影响的是后续回合）
        ctx.reset_skill_counter_cost_delta(attacker_idx, &skill.name);
    }

    fn on_any_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _counter_skill: &BattleSkillSpec,
        _countered_side: usize,
    ) {
        ctx.add_skill_counter_cost_delta(side_idx, &own_skill.name, -ctx.battle_rules().param_i32(234, 3));
    }
}
/// 勾魂 — 偷取敌方3能量。
pub struct GouHunSkillEffect;
impl SkillEffect for GouHunSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.steal_energy_from(attacker_idx, def_idx, ctx.battle_rules().param_i32(103, 3));
    }
}
/// 富养化 — 场下精灵各+3能量。
pub struct FuYangHuaSkillEffect;
impl SkillEffect for FuYangHuaSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.gain_energy_backup(attacker_idx, ctx.battle_rules().param_i32(93, 3));
    }
}
/// 雾气环绕 — 回复敌方技能总能耗/2。
pub struct WuQiHuanRaoSkillEffect;
impl SkillEffect for WuQiHuanRaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let total_cost = ctx.get_skill_energy_cost_sum(def_idx);
        ctx.gain_energy(attacker_idx, total_cost / ctx.battle_rules().param_i32(359, 2));
    }
}
/// 针刺射击 — 物伤+回复7能量。
pub struct ZhenCiSheJiSkillEffect;
impl SkillEffect for ZhenCiSheJiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(438, 7));
    }
}
/// 冰封 — 物伤+敌方冻结层数×1能量。
pub struct BingFengSkillEffect;
impl SkillEffect for BingFengSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let freeze_stacks = ctx.get_freeze_stacks(defender_idx);
        ctx.gain_energy(attacker_idx, freeze_stacks);
    }
}
