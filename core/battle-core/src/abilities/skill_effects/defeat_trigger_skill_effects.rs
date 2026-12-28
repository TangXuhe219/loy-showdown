//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 6 个技能效果官方名：
//! - 官方名「吞噬」，种子库 skill_uid=59d253b2306d3a17。
//! - 官方名「坍缩」，种子库 skill_uid=cf978fbe25b83361。
//! - 官方名「感染病」，种子库 skill_uid=37a4943880effe09。
//! - 官方名「流星火雨」，种子库 skill_uid=bcbf53a1273ddc0b。
//! - 官方名「趁火打劫」，种子库 skill_uid=96197b15d8066318。
//! - 官方名「阳火增辉」，种子库 skill_uid=819f78b15fb76d54。
//! 击败触发技能效果（组 4，对齐 Dart 冻结参考 `defeat_trigger_skill_effects.dart`）。
//!
//! 覆盖 6 个"击败敌方后触发额外效果"的技能（吞噬/坍缩 已有实现，勿动）：
//! - 感染病（poison）：击败敌方将被击败精灵的中毒状态层数转化为敌方队伍的中毒印记
//! - 流星火雨（fire）：击败敌方本技能威力永久+85
//! - 趁火打劫（dark）：击败敌方本技能连击数永久+2
//! - 阳火增辉（fire）：击败敌方本技能威力永久翻倍
//!
//! 触发条件由引擎统一判定（6.7 块：defenderDefeated && 攻击方存活），
//! 本文件只提供效果；调用时防守方 current_pet 已被 process_faints 换为新精灵。
//!
//! 存储通道（对齐 Dart `skillOverrides`，Rust 以技能名为 key）：
//! - 流星火雨 → `skill_overrides[name].power_delta`（线性累加）
//! - 阳火增辉 → `skill_overrides[name].power_multiplier`（指数累乘）
//! - 趁火打劫 → `skill_overrides[name].hit_count_delta`（线性累加）

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::team_mark::MarkType;

/// 吞噬 — 击败敌方回复6能量。
pub struct TunShiSkillEffect;
impl SkillEffect for TunShiSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(354, 6));
    }
}
/// 坍缩 — 击败敌方自己魔攻+70%。
pub struct TanSuoSkillEffect;
impl SkillEffect for TanSuoSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(332, 7));
    }
}

/// 感染病 — 击败敌方将被击败精灵的中毒状态层数转化为敌方队伍的中毒印记。
///
/// Dart 语义（defeat_trigger_skill_effects.dart `GanRanBingSkillEffect`）：
/// - 钩子：applyOnDefeatEnemy
/// - 数据源：`PhaseContext.defeatedPetPoisonStacks`（引擎在 6a 阵亡结算前捕获，
///   因为结算换人后 currentPet 再也读不到原精灵）
/// - 效果：层数 > 0 时对敌方队伍施加等量中毒印记（队伍级，换人不消失）；
///   无中毒（null/0）时不触发
///
/// 生效通道：引擎在 6a 阵亡判定捕获块写入 `phase_context.defeated_pet_poison_stacks`
/// （结算换人前快照，因为换人后 current_pet 再也读不到原精灵），本实现经
/// [EffectContext::get_defeated_pet_poison_stacks] 读取该快照，完全对齐 Dart
/// 数据源（不受"替补自带中毒"误转化影响）。
pub struct GanRanBingSkillEffect;
impl SkillEffect for GanRanBingSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 引擎在阵亡结算换人前捕获的快照（对齐 Dart defeatedPetPoisonStacks）
        let poison_stacks = ctx.get_defeated_pet_poison_stacks().unwrap_or(0);
        let _ = attacker_idx;
        if poison_stacks <= 0 {
            // 被击败精灵无中毒状态：不转化印记
            return;
        }
        // 按中毒状态层数对敌方队伍施加中毒印记（队伍级，换人不消失）
        ctx.add_mark(defender_idx, MarkType::Poison, poison_stacks);
    }
}

/// 流星火雨 — 每次击败敌方，本技能威力永久+85。
///
/// Dart 语义（defeat_trigger_skill_effects.dart `LiuXingHuoYuSkillEffect`）：
/// - 钩子：applyOnDefeatEnemy
/// - 效果：skillOverrides.powerDelta += 85；击败 2 个敌方 → +170（线性累积）
pub struct LiuXingHuoYuSkillEffect;
impl SkillEffect for LiuXingHuoYuSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_skill_power_delta(attacker_idx, &skill.name, ctx.battle_rules().param_i32(183, 85));
    }
}

/// 趁火打劫 — 击败敌方本技能连击数永久+2。
///
/// Dart 语义（defeat_trigger_skill_effects.dart `ChenHuoDaJieSkillEffect`）：
/// - 钩子：applyOnDefeatEnemy
/// - 效果：skillOverrides.hitCountDelta += 2（本技能 2 连击，击败 2 个敌方 → +4）
///
/// 生效通道：Rust 引擎连击聚合已消费 `skill_overrides.hit_count_delta`
/// （skill_phase_resolver.rs 连击数修正处：条件增量之后叠加、不限连击技能，
/// 对齐 Dart hitCountDelta()），本效果只写不读，无双通道重复计数。
pub struct ChenHuoDaJieSkillEffect;
impl SkillEffect for ChenHuoDaJieSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_skill_hit_count_delta(attacker_idx, &skill.name, ctx.battle_rules().param_i32(30, 2));
    }
}

/// 阳火增辉 — 每次击败敌方，本技能威力永久翻倍。
///
/// Dart 语义（defeat_trigger_skill_effects.dart `YangHuoZengHuiSkillEffect`）：
/// - 钩子：applyOnDefeatEnemy
/// - 效果：skillOverrides.powerMultiplier ×= 2（指数累积：×2 → ×4 → ×8）
/// - 与流星火雨（powerDelta 线性+85）的区别：走 powerMultiplier 乘区通道
pub struct YangHuiZengHuiSkillEffect;
impl SkillEffect for YangHuiZengHuiSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.double_skill_power_multiplier(attacker_idx, &skill.name);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_state::BattleState;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn make_skill(id: &str, name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            power: 40,
            r#type: "fire".to_string(),
            category: "physical".to_string(),
            energy_cost: 5,
            ..Default::default()
        }
    }

    fn override_of<F: Fn(&crate::models::skill_override::SkillOverride) -> i32>(
        state: &BattleState,
        skill_name: &str,
        f: F,
    ) -> i32 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(&f)
            .unwrap_or(0)
    }

    #[test]
    fn test_gan_ran_bing_converts_poison_to_team_mark() {
        let own = make_skill("s1", "感染病", );
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = GanRanBingSkillEffect;

        // 负例：被击败精灵无中毒（引擎快照 None）→ 不施加印记
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_defeat_enemy(&mut ctx, 0, 1, &own, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 0);

        // 被击败精灵带 3 层中毒（引擎阵亡结算前快照）→ 敌方队伍获得 3 层中毒印记
        state.phase_context.defeated_pet_poison_stacks = Some(3);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_defeat_enemy(&mut ctx, 0, 1, &own, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 3);

        // 转化量随层数：再击败一只 2 层中毒的 → 累计 5 层印记
        state.phase_context.defeated_pet_poison_stacks = Some(2);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_defeat_enemy(&mut ctx, 0, 1, &own, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 5);
    }

    #[test]
    fn test_liu_xing_huo_yu_permanent_power_per_defeat() {
        let own = make_skill("s1", "流星火雨");
        let other = make_skill("s2", "其他技能");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        let effect = LiuXingHuoYuSkillEffect;

        // 击败 2 次：+85 × 2 = +170
        for _ in 0..2 {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_defeat_enemy(&mut ctx, 0, 1, &own, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(override_of(&state, "流星火雨", |o| o.power_delta), 170);
        // 负例：其他技能不受影响；倍率通道未被触碰（保持 1.0）
        assert_eq!(override_of(&state, "其他技能", |o| o.power_delta), 0);
        assert_eq!(
            state.sides[0].pets[0]
                .skill_overrides
                .get("流星火雨")
                .map(|o| o.power_multiplier)
                .unwrap_or(1.0),
            1.0
        );
    }

    #[test]
    fn test_chen_huo_da_jie_permanent_hit_count_per_defeat() {
        let own = make_skill("s1", "趁火打劫");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = ChenHuoDaJieSkillEffect;

        // 负例：未击败时 skill_overrides 无写入（基础连击不变）
        assert!(state.sides[0].pets[0].skill_overrides.get("趁火打劫").is_none());

        // 击败 2 次：+2 × 2 = +4（引擎连击聚合消费 skill_overrides.hit_count_delta，
        // 2 连击 → 6 连击；效果本体只写不读）
        for _ in 0..2 {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_defeat_enemy(&mut ctx, 0, 1, &own, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(override_of(&state, "趁火打劫", |o| o.hit_count_delta), 4);
    }

    #[test]
    fn test_yang_huo_zeng_hui_doubles_power_multiplier_per_defeat() {
        let own = make_skill("s1", "阳火增辉");
        let other = make_skill("s2", "其他技能");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        let effect = YangHuiZengHuiSkillEffect;

        // 击败 2 次：×2 → ×4（指数累积）
        for _ in 0..2 {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_defeat_enemy(&mut ctx, 0, 1, &own, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        let mult_of = |name: &str| -> f64 {
            state.sides[0].pets[0]
                .skill_overrides
                .get(name)
                .map(|o| o.power_multiplier)
                .unwrap_or(1.0)
        };
        assert_eq!(mult_of("阳火增辉"), 4.0);
        // 负例：其他技能倍率不受影响；线性通道未被触碰
        assert_eq!(mult_of("其他技能"), 1.0);
        assert_eq!(override_of(&state, "阳火增辉", |o| o.power_delta), 0);
    }
}
