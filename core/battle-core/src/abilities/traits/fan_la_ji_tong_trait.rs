use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 翻垃圾桶 — 入场时自己未携带的技能位置会变为敌方最近使用过的技能，且能耗 -2。
///
/// 描述来源：seed.db `traits` 表（小浣蛋/黑手浣熊特性，Bwiki 实页核验 2026-09-15，ADR-042 批次 2）。
///
/// 实现口径（ADR-042 D6）：
/// - 「敌方最近使用过的技能」= `last_used_skill_by_side[敌方]`（ADR-042 基建，
///   技能解析入口单点追踪，跨回合持久、全类别）；
/// - 「未携带的技能位置」= 携带数之外直至 4 号槽的空位，经 `skill_replacements`
///   写入（与镜像反射同层，`resolve_skill_at` 与合法动作生成器均已消费）；
/// - 「能耗 -2」= 填充副本能耗 -2（下限 0）；
/// - 每次入场按当时「敌方最近技能」重填；敌方未使用过任何技能时不填。
pub struct FanLaJiTongTrait;

impl FanLaJiTongTrait {
    /// 空槽填充的能耗减免。
    const COST_REDUCTION: i32 = 2;
    /// 战斗技能槽总数。
    const SLOT_CAP: usize = 4;
}

impl Trait for FanLaJiTongTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let enemy_idx = 1 - side_idx;
        let Some(source) = ctx.get_last_used_skill_of(enemy_idx) else {
            return;
        };
        let filled = ctx.fill_empty_skill_slots(side_idx, pet_idx, &source, ctx.battle_rules().param_i32(513, Self::COST_REDUCTION));
        if filled > 0 {
            if let Some(name) = ctx.get_pet_name(side_idx, pet_idx) {
                ctx.add_log(format!(
                    "    [翻垃圾桶] {} 入场，{} 个空槽变为「{}」（能耗-{}）",
                    name, filled, source.name, ctx.battle_rules().param_i32(513, Self::COST_REDUCTION)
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
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_pet(name: &str, skill_count: usize) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                skills: (0..skill_count)
                    .map(|i| BattleSkillSpec {
                        id: format!("s{i}"),
                        name: format!("{}技能{i}", name),
                        energy_cost: 3,
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn make_state() -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("小浣蛋", 2)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", 4)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn enemy_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            id: "enemy_s".to_string(),
            name: "星火".to_string(),
            energy_cost: 5,
            ..Default::default()
        }
    }

    #[test]
    fn test_fills_two_empty_slots_with_cost_reduction() {
        let mut state = make_state();
        state.last_used_skill_by_side[1] = Some(enemy_skill());
        let t = FanLaJiTongTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let replacements = state.sides[0].pets[0].skill_replacements.clone().unwrap();
        assert_eq!(replacements.len(), 2, "携带 2/4 → 填 2 个空槽（2、3 号）");
        assert!(replacements.contains_key(&2) && replacements.contains_key(&3));
        for (_, spec) in &replacements {
            assert_eq!(spec.name, "星火", "填充为敌方最近技能");
            assert_eq!(spec.energy_cost, 3, "能耗 5-2=3");
        }
        // 原携带槽不受影响
        assert_eq!(state.sides[0].pets[0].spec.skills.len(), 2);
    }

    #[test]
    fn test_no_fill_without_enemy_skill_history() {
        let mut state = make_state();
        let t = FanLaJiTongTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert!(state.sides[0].pets[0].skill_replacements.is_none(), "敌方无使用记录 → 不填");
    }

    #[test]
    fn test_full_slots_noop() {
        let mut state = make_state();
        state.sides[0].pets[0] = make_pet("满槽", 4);
        state.last_used_skill_by_side[1] = Some(enemy_skill());
        let t = FanLaJiTongTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert!(state.sides[0].pets[0].skill_replacements.is_none(), "满槽无可填");
    }
}
