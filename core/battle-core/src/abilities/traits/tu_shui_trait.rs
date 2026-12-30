//! 身份锚点（勿以拼音文件名猜特性名）：官方名「吐水」。
//! 来源：种子库 `traits` 300070（uid=2a88dc7083e1beaf，云梦豚/长江豚）。
//! 官方文本：「使用技能水弹后，敌方获得双攻+10%，双防-10%。」
//!
//! 实现（ADR-304 · 直读语义，待实机验证 [TODO·DBT-ENGINE-041]）：
//! - 触发 = holder 使用名为「水弹」的技能（`on_self_skill_used`，ADR-202 全类别广播）；
//! - 效果 = 对方当前出战精灵写常规能力等级 buff：物攻+1 层 / 魔攻+1 层（各 +10%）、
//!   物防-1 层 / 魔防-1 层（各 -10%）——「获得」按常规 buff 通道（换人清除），
//!   经 `apply_buff` 漏斗（萌芽印记联动 + StatStageChanged 事件自动生效）。
//! - 直读歧义 [TODO]：①双攻/双防是否指单侧通道（现按 物攻+魔攻 / 物防+魔防 四通道
//!   直读）；②可否随多次水弹叠加（apply_buff 同 key 叠层，现按可叠加）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

pub struct TuShuiTrait;

impl TuShuiTrait {
    /// 触发技能名（官方文本指名）。
    pub const TRIGGER_SKILL: &'static str = "水弹";
    /// 特性展示名。
    pub const TRAIT_NAME: &'static str = "吐水";
}

impl Trait for TuShuiTrait {
    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if skill.name != Self::TRIGGER_SKILL {
            return;
        }
        let opp = 1 - side_idx;
        // 双攻 +10% / 双防 -10%（±1 层 = ±10%，apply_buff 漏斗统一写 buffs）
        ctx.apply_buff(opp, "attack", ctx.battle_rules().param_i32(348, 1));
        ctx.apply_buff(opp, "magicAttack", ctx.battle_rules().param_i32(349, 1));
        ctx.apply_buff(opp, "defense", -ctx.battle_rules().param_i32(350, 1));
        ctx.apply_buff(opp, "magicDefense", -ctx.battle_rules().param_i32(351, 1));
        let v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(348, 1));
        let v1 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(349, 1));
        let v2 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(350, 1));
        let v3 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(351, 1));
        ctx.add_log(format!(
            "  [{}] {} 使用水弹：{} 物攻+{v0}%、魔攻+{v1}%、物防-{v2}%、魔防-{v3}%",
            Self::TRAIT_NAME,
            ctx.get_current_pet_name(side_idx).unwrap_or_default(),
            ctx.get_current_pet_name(opp).unwrap_or_default()
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::r#trait::EntryType;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::buff::{BuffKey, BuffType};
    use crate::models::pet_battle_state::PetBattleState;

    fn skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power: 40,
            r#type: "water".to_string(),
            category: "magical".to_string(),
            energy_cost: 2,
            ..Default::default()
        }
    }

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["water".to_string()],
            trait_name: Some("吐水".to_string()),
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
                    pets: vec![PetBattleState::new(spec("云梦豚"), 0, 100, 10, 10)],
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

    fn typed_stacks(state: &BattleState, side: usize, bt: BuffType) -> i32 {
        state.sides[side]
            .current_pet()
            .buffs
            .iter()
            .filter_map(|(k, e)| match k {
                BuffKey::Typed { buff_type, .. } if *buff_type == bt => Some(e.stacks),
                _ => None,
            })
            .sum()
    }

    #[test]
    fn shui_dan_grants_enemy_dual_atk_up_dual_def_down() {
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        TuShuiTrait.on_self_skill_used(&mut ctx, 0, &skill("水弹"));
        assert_eq!(typed_stacks(&state, 1, BuffType::Attack), 1, "敌物攻 +1 层");
        assert_eq!(typed_stacks(&state, 1, BuffType::MagicAttack), 1, "敌魔攻 +1 层");
        assert_eq!(typed_stacks(&state, 1, BuffType::Defense), -1, "敌物防 -1 层");
        assert_eq!(typed_stacks(&state, 1, BuffType::MagicDefense), -1, "敌魔防 -1 层");
        // 自己不受
        assert_eq!(typed_stacks(&state, 0, BuffType::Attack), 0);
    }

    #[test]
    fn other_skills_do_not_trigger() {
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        TuShuiTrait.on_self_skill_used(&mut ctx, 0, &skill("冲击"));
        assert_eq!(typed_stacks(&state, 1, BuffType::Attack), 0, "非水弹不触发");
    }

    #[test]
    fn repeated_shui_dan_stacks() {
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        TuShuiTrait.on_self_skill_used(&mut ctx, 0, &skill("水弹"));
        TuShuiTrait.on_self_skill_used(&mut ctx, 0, &skill("水弹"));
        assert_eq!(typed_stacks(&state, 1, BuffType::Attack), 2, "同 key 叠层 [TODO 语义]");
    }

    #[test]
    fn entry_broadcast_does_nothing() {
        // on_self_skill_used 只管「使用技能」；入场等其他钩子不触发
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        TuShuiTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
        assert_eq!(typed_stacks(&state, 1, BuffType::Attack), 0);
    }
}
