use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 盗魂铃 — 初始能量为 0；首次入场前敌方每聚能 1 次，回复 5 能量（可突破上限）；
/// 在场时自己回复的能量 -4。
///
/// 描述来源：seed.db `traits` 表（幽铃/摇铃魔偶特性，Bwiki 实页核验 2026-09-15，ADR-042 批次 2）。
///
/// 实现口径（ADR-042 D6）：
/// - 初始能量 0：`initial_energy()` 覆写；
/// - 「敌方每聚能 1 次」= 敌方使用名为「聚能」的技能；持有者在 bench 期经
///   `on_opponent_skill_used_from_bench` 监听（引擎派发范围 = 同侧全部场下存活精灵），
///   每次经 `add_energy_uncapped_by_pet_idx` 直加 5（不受上限钳制，「可突破上限」）；
/// - 「首次入场前」= `ever_entered_battle == false`（引擎级标记）；
/// - 「在场时回复能量 -4」：在 `EffectContext::gain_energy` 集中入口按
///   特性名 + 已入场检查削减（引擎侧直查，见该方法 TODO，待统一能量漏斗迁移）。
pub struct DaoHunLingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DaoHunLingTrait);

impl DaoHunLingTrait {
    /// 初始能量覆写值。
    const INITIAL_ENERGY: i32 = 0;
    /// 敌方每次聚能回复的能量。
    const ENERGY_PER_ENEMY_CHARGE: i32 = 5;
    /// 在场时每次回复能量的削减量。
    const GAIN_REDUCTION_ON_FIELD: i32 = 4;
    /// 触发监听的敌方技能名。
    const CHARGE_SKILL_NAME: &str = "聚能";
}

impl Trait for DaoHunLingTrait {
    crate::balance::bind_handler!();
    fn initial_energy(&self) -> i32 {
        self.bound_rules().param_i32(495, Self::INITIAL_ENERGY)
    }

    fn on_opponent_skill_used_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _opponent_side_idx: usize,
        skill: &crate::models::battle_skill_spec::BattleSkillSpec,
    ) {
        // 仅敌方「聚能」触发
        if skill.name != Self::CHARGE_SKILL_NAME {
            return;
        }
        // 仅首次入场前累积
        if ctx.has_pet_ever_entered(my_side_idx, my_pet_idx) {
            return;
        }
        ctx.add_energy_uncapped_by_pet_idx(my_side_idx, my_pet_idx, ctx.battle_rules().param_i32(493, Self::ENERGY_PER_ENEMY_CHARGE));
        if let Some(name) = ctx.get_pet_name(my_side_idx, my_pet_idx) {
            ctx.add_log(format!(
                "    [盗魂铃] 敌方聚能，{} 积累 {} 能量（可突破上限）",
                name,
                ctx.battle_rules().param_i32(493, Self::ENERGY_PER_ENEMY_CHARGE)
            ));
        }
    }

    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 入场提示（能量削减在 EngineContext::gain_energy 生效）
        if let Some(name) = ctx.get_pet_name(side_idx, pet_idx) {
            ctx.add_log(format!(
                "    [盗魂铃] {} 在场，回复能量 -{}",
                name,
                ctx.battle_rules().param_i32(494, Self::GAIN_REDUCTION_ON_FIELD)
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let make_pet = |name: &str| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("己方"), make_pet("幽铃")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn charge_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "聚能".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn test_initial_energy_zero() {
        assert_eq!(DaoHunLingTrait.initial_energy(), 0);
    }

    #[test]
    fn test_bench_listens_enemy_charge_uncapped() {
        let mut state = make_state();
        let t = DaoHunLingTrait;
        // bench 幽铃（pet_idx=1）能量推到 12（超过上限 10）后仍可继续 +5
        state.sides[0].pets[1].energy = 12;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_opponent_skill_used_from_bench(&mut ctx, 0, 1, 1, &charge_skill());
        }
        assert_eq!(state.sides[0].pets[1].energy, 17, "bench 累积不受上限钳制（12+5）");
    }

    #[test]
    fn test_no_listen_after_first_entry() {
        let mut state = make_state();
        state.sides[0].pets[1].ever_entered_battle = true;
        let t = DaoHunLingTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_opponent_skill_used_from_bench(&mut ctx, 0, 1, 1, &charge_skill());
        }
        assert_eq!(state.sides[0].pets[1].energy, 0, "已入场过 → 不再累积");
    }

    #[test]
    fn test_non_charge_skill_ignored() {
        let mut state = make_state();
        let t = DaoHunLingTrait;
        let other = BattleSkillSpec {
            name: "冲击".to_string(),
            ..Default::default()
        };
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_opponent_skill_used_from_bench(&mut ctx, 0, 1, 1, &other);
        }
        assert_eq!(state.sides[0].pets[1].energy, 0, "非聚能技能不触发");
    }
}
