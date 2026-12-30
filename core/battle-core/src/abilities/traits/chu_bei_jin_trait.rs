//! 身份锚点（勿以拼音文件名猜特性名）：官方名「储备金」。
//! 来源：S5 爆料图鉴·沉金兽家族（龙嵴金豚），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §3）。
//! 官方文本：「自己每使用1次聚能，回合结束时获得物攻+50%。」
//!
//! 实现（ADR-202 B1；2026-11-10 用户裁定收敛 DBT-ENGINE-028-③）：
//! `on_self_skill_used`（按技能名「聚能」计数，聚能为状态类技能，走状态路径
//! 早返回分支的广播点）累积待结算计数 → `on_turn_end` 落层数；物攻加成走
//! [Trait::get_conditional_stat_bonus] 的 `physicalAttack` 单独通道（**特性通道**）。
//! **通道与持续口径（用户 2026-11-10 裁定）**：走特性通道；**换人不保留**
//! ⇒ 不覆写 `is_permanent`（默认 false = 换人时 `clear_trait_buffs` 清除
//! `储备金`/`储备金_待结算` 两个 trait_buff）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

pub struct ChuBeiJinTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChuBeiJinTrait);

impl ChuBeiJinTrait {
    /// traitBuffs 已结算层数 key。
    pub const BUFF_KEY: &'static str = "储备金";
    /// traitBuffs 本回合待结算次数 key。
    pub const PENDING_KEY: &'static str = "储备金_待结算";
    /// 触发技能名（聚能，见 `gather_energy_skill_effect.rs` 身份锚点）。
    pub const GATHER_SKILL_NAME: &'static str = "聚能";
    /// 每次物攻加成（+50%）。
    pub const BONUS_PER_STACK: f64 = 0.50;
    /// 层数上限（防无限对局累积，对齐爆燃 50 层口径）。
    pub const MAX_STACKS: i32 = 50;
}

impl Trait for ChuBeiJinTrait {
    crate::balance::bind_handler!();
    // 不覆写 is_permanent（默认 false）：用户 2026-11-10 裁定「换人不保留」
    // ⇒ 换人时 trait_buffs 全清（含已累积层数与待结算次数），见文件头。

    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if skill.name != Self::GATHER_SKILL_NAME {
            return;
        }
        let pending = ctx.get_trait_buff_stacks(side_idx, Self::PENDING_KEY);
        ctx.add_trait_buff(side_idx, Self::PENDING_KEY, pending + ctx.battle_rules().param_i32(581, 1));
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let pending = ctx.get_trait_buff_stacks(side_idx, Self::PENDING_KEY);
        if pending <= 0 {
            return;
        }
        let stacks = (ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY) + pending)
            .min(ctx.battle_rules().param_i32(483, Self::MAX_STACKS));
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, stacks);
        ctx.add_trait_buff(side_idx, Self::PENDING_KEY, 0);
        ctx.add_log(format!(
            "  [储备金] 本回合聚能×{pending} → 物攻+{}%（累计+{}%）",
            pending as i32 * ctx.battle_rules().param_i32(789, 50),
            stacks * ctx.battle_rules().param_i32(789, 50)
        ));
    }

    /// 物攻加成通道（`physicalAttack` 仅物攻）：每层 +50%。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "physicalAttack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0).max(0);
        stacks as f64 * self.bound_rules().param_f64(135, Self::BONUS_PER_STACK)
    }

    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);
        if stacks <= 0 {
            return None;
        }
        Some(format!("物攻+{}%（聚能×{stacks}）", stacks * self.bound_rules().param_i32(789, 50)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};

    fn make_state(trait_name: Option<&str>) -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["electric".to_string()],
            level: 60,
            trait_name: trait_name.map(|s| s.to_string()),
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![PetBattleState::new(spec("龙嵴金豚"), 0, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(spec("靶子"), 1, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    fn skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn gather_energy_grants_physical_attack_at_turn_end() {
        let mut state = make_state(Some("储备金"));
        // 结算前不加成（官方文本「回合结束时获得」）。
        assert_eq!(
            ChuBeiJinTrait.get_conditional_stat_bonus(state.sides[0].current_pet(), "physicalAttack"),
            0.0
        );
        // 回合内使用聚能 → 待结算；回合末落层。
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChuBeiJinTrait.on_self_skill_used(&mut ctx, 0, &skill("聚能"));
            assert_eq!(
                ctx.get_trait_buff_stacks(0, ChuBeiJinTrait::PENDING_KEY),
                1,
                "聚能使用后应先记待结算"
            );
            ChuBeiJinTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(ChuBeiJinTrait::BUFF_KEY), Some(&1));
        assert_eq!(
            ChuBeiJinTrait.get_conditional_stat_bonus(pet, "physicalAttack"),
            0.5
        );
        assert_eq!(ChuBeiJinTrait.get_conditional_stat_bonus(pet, "attack"), 0.0);
        assert_eq!(ChuBeiJinTrait.get_conditional_stat_bonus(pet, "magicAttack"), 0.0);
    }

    #[test]
    fn non_gather_skill_does_not_count() {
        let mut state = make_state(Some("储备金"));
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChuBeiJinTrait.on_self_skill_used(&mut ctx, 0, &skill("交叉闪电"));
            ChuBeiJinTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get(ChuBeiJinTrait::BUFF_KEY),
            None,
            "非聚能技能不应计数"
        );
    }

    #[test]
    fn two_gathers_stack_quadratic_layers() {
        let mut state = make_state(Some("储备金"));
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChuBeiJinTrait.on_self_skill_used(&mut ctx, 0, &skill("聚能"));
            ChuBeiJinTrait.on_self_skill_used(&mut ctx, 0, &skill("聚能"));
            ChuBeiJinTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(ChuBeiJinTrait::BUFF_KEY), Some(&2));
        assert_eq!(
            ChuBeiJinTrait.get_conditional_stat_bonus(pet, "physicalAttack"),
            1.0
        );
    }
}
