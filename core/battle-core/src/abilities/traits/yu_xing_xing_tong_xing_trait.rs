use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::team_mark::MarkType;

/// 与星星同行 — 攻击时，将敌方所有印记变为相同层数的星陨印记。
///
/// 描述来源：seed.db `traits` 表（ADR-042 批次 2；旧债特性补全，当前无普通精灵携带，
/// 推测为 Boss/首领特性，按名注册供配置消费）。
///
/// 实现口径（ADR-042 D6，待实测校正）：
/// - 「攻击时」= `on_before_skill_damage`（引擎仅对攻击技能派发，状态/防御不走此路径）；
/// - 「所有印记变为相同层数的星陨印记」= 敌方 side 级全部印记（正/负、含既有星陨）
///   合并为**单个**星陨印记，总层数不变（多印记合并口径，待实测校正）；
/// - 转换经由带事件的 `clear_all_marks` 漏斗（战报可见清除过程），随后补加星陨。
pub struct YuXingXingTongXingTrait;

/// 全部印记类型（枚举清单，用于逐类型盘点敌方印记层数）。
const ALL_MARK_TYPES: [MarkType; 15] = [
    MarkType::Wet,
    MarkType::Dragon,
    MarkType::Charge,
    MarkType::Wind,
    MarkType::Electric,
    MarkType::Photo,
    MarkType::Attack,
    MarkType::Sprout,
    MarkType::Slow,
    MarkType::Spirit,
    MarkType::Meteor,
    MarkType::Poison,
    MarkType::Thorn,
    MarkType::ElectricInduction,
    MarkType::DarkSurge,
];

impl Trait for YuXingXingTongXingTrait {
    fn on_before_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 盘点敌方全部印记总层数（含既有星陨；星陨转换后仍为星陨，层数保留）
        let total: i32 = ALL_MARK_TYPES
            .iter()
            .map(|m| ctx.get_mark_stacks(defender_idx, *m))
            .sum();
        if total <= 0 {
            return;
        }
        let cleared = ctx.clear_all_marks(defender_idx);
        ctx.add_mark(defender_idx, MarkType::Meteor, total);
        ctx.add_log(format!(
            "    [与星星同行] 敌方 {} 层印记（清除 {}）转为星陨印记 {} 层",
            total, cleared, total
        ));
        let _ = attacker_idx;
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
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("攻击方")],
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
    fn test_converts_all_marks_to_meteor_preserving_stacks() {
        let mut state = make_state();
        // 敌方：风起 2 + 中毒 3（正负两类）
        state.sides[1].add_mark(MarkType::Wind, 2);
        state.sides[1].add_mark(MarkType::Poison, 3);
        let t = YuXingXingTongXingTrait;
        let skill = BattleSkillSpec::default();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_before_skill_damage(&mut ctx, 0, 1, &skill);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 5, "全部印记合并为星陨 5 层");
        assert_eq!(state.sides[1].stacks_of(MarkType::Wind), 0, "原风起印记已转换");
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 0, "原中毒印记已转换");
    }

    #[test]
    fn test_no_marks_noop() {
        let mut state = make_state();
        let t = YuXingXingTongXingTrait;
        let skill = BattleSkillSpec::default();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_before_skill_damage(&mut ctx, 0, 1, &skill);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0, "无敌方印记时不产生星陨");
    }

    #[test]
    fn test_keeps_existing_meteor_stacks() {
        let mut state = make_state();
        // 既有星陨 2 层 + 其他印记 1 层 → 合并后星陨 3 层
        state.sides[1].add_mark(MarkType::Meteor, 2);
        state.sides[1].add_mark(MarkType::Sprout, 1);
        let t = YuXingXingTongXingTrait;
        let skill = BattleSkillSpec::default();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_before_skill_damage(&mut ctx, 0, 1, &skill);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 3, "既有星陨层数保留并合并");
    }
}
