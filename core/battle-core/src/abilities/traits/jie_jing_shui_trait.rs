use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 结晶水 — 初始能量为 0；入场前己方精灵每放 1 次冰系技能，回复 3 能量。
///
/// 描述来源：seed.db `traits` 表（Bwiki 实页核验 2026-09-15，ADR-042 批次 1）。
///
/// 实现口径（ADR-042 D6）：
/// - `initial_energy()` 覆写为 0（对齐"盘根木"初始生命覆写同款静态通道）；
/// - 冰系计数 = `skill_type_use_counts[己方侧]["ice"]`（ADR-042 基建累计值，
///   覆盖 status/defense/attack 全类别）；
/// - 「首次入场」判定 = `ever_entered_battle`（ADR-042 引擎级字段，跨换人持久；
///   不用 trait_buffs——换人时会被清空导致重复回能）；
/// - "入场前每放 1 次回 3 能量" 实现**首次入场时点一次性结算**：
///   首次 `on_switch_in` 时按当时累计次数一次回满 3×n。与逐次实时回能
///   在「入场时点能量值」上等价（精灵在场外时能量不参与任何结算），
///   且覆盖状态类冰系技能（bench 视角的 `on_ally_after_skill_damage`
///   仅覆盖伤害类，会漏计）。
pub struct JieJingShuiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JieJingShuiTrait);

impl JieJingShuiTrait {
    /// 初始能量覆写值。
    const INITIAL_ENERGY: i32 = 0;
    /// 每次冰系技能对应的回能量。
    const ENERGY_PER_ICE_SKILL: i32 = 3;
    /// 受益计数系别：冰系。
    const COUNT_ELEMENT: &str = "ice";
}

impl Trait for JieJingShuiTrait {
    crate::balance::bind_handler!();
    fn initial_energy(&self) -> i32 {
        self.bound_rules().param_i32(539, Self::INITIAL_ENERGY)
    }

    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 仅首次入场结算（后续入场不再回复；引擎在分发后才置 ever_entered_battle）
        if ctx.has_pet_ever_entered(side_idx, pet_idx) {
            return;
        }
        let ice_count = ctx.get_skill_type_use_count(side_idx, Self::COUNT_ELEMENT);
        if ice_count > 0 {
            let energy = ice_count * ctx.battle_rules().param_i32(538, Self::ENERGY_PER_ICE_SKILL);
            ctx.gain_energy_by_pet_idx(side_idx, pet_idx, energy);
            if let Some(name) = ctx.get_pet_name(side_idx, pet_idx) {
                ctx.add_log(format!(
                    "    [结晶水] {} 入场，按入场前己方 {} 次冰系技能回复 {} 能量",
                    name, ice_count, energy
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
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
            // 派生 Default 的 energy/energy_cap 均为 0，需显式给上限否则回能被吞
            energy: 0,
            energy_cap: 10,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("雪豆丁"), make_pet("结晶水持有者")],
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

    #[test]
    fn test_initial_energy_is_zero() {
        let t = JieJingShuiTrait;
        assert_eq!(t.initial_energy(), 0, "结晶水初始能量应为 0");
    }

    #[test]
    fn test_entry_grants_energy_per_ice_skill_used() {
        let mut state = make_state();
        // 入场前己方使用过 2 次冰系技能
        state.skill_type_use_counts[0].insert("ice".to_string(), 2);
        let t = JieJingShuiTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 1, EntryType::Active);
        }
        // 精灵 pet[1]（bench 位）应回复 2×3=6 能量
        assert_eq!(
            state.sides[0].pets[1].energy, 6,
            "首次入场按 2 次冰系 ×3 回能"
        );
    }

    #[test]
    fn test_only_first_entry_grants() {
        let mut state = make_state();
        state.skill_type_use_counts[0].insert("ice".to_string(), 1);
        let t = JieJingShuiTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 1, EntryType::Active);
        }
        let after_first = state.sides[0].pets[1].energy;
        // 模拟引擎在分发后置位 ever_entered_battle（真实置位点在 TraitAwareHooks::on_switch_in）
        state.sides[0].pets[1].ever_entered_battle = true;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 1, EntryType::Active);
        }
        assert_eq!(
            state.sides[0].pets[1].energy, after_first,
            "第二次入场不再结算"
        );
    }

    #[test]
    fn test_no_grant_without_ice_skills() {
        let mut state = make_state();
        let t = JieJingShuiTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 1, EntryType::Initial);
        }
        assert_eq!(state.sides[0].pets[1].energy, 0, "无冰系使用记录 → 不回能");
    }
}
