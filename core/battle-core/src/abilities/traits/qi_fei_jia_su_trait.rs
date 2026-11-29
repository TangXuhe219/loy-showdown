use crate::abilities::r#trait::Trait;
use crate::abilities::traits::swift_first_use::grant_permanent_swift_on_first_use;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 起飞加速 — 官方文本（200093）：「本场战斗首次使用的技能获得迅捷。」
///
/// 实际实现效果（2026-11-07 按官方文本 + 用户口径重写）：
/// - 本场**第一次使用**技能时，该技能名写入
///   `PetBattleState::permanent_swift_skill_names`（整场技能身份层，换人下场不清）；
/// - 此后每次主动换人入场，`check_swift` 都会把该技能当作迅捷技自动释放
///   （可多次；释放**不消费**）；
/// - 「首次」= 上述集合为空，整场只授予一次（与「相争」共用同一战斗级事实，
///   首领化换特性后不会二次授予）；
/// - **无先手加成**：官方文本只有「获得迅捷」，先手+1 是「相争」独有第二句。
///
/// 修复背景（群友报障「高脚鹬首领化没法迅捷风隐」，2026-11-07）：旧实现是
/// 「首次技能先手+1」，完全没接迅捷通道 ⇒ 风隐（`is_swift=false`，只能靠特性
/// 授予）永远进不了换入自动释放。
pub struct QiFeiJiaSuTrait;

impl QiFeiJiaSuTrait {
    /// 特性注册名（与 `trait_registry` 一致）。
    pub const TRAIT_NAME: &'static str = "起飞加速";
}

impl Trait for QiFeiJiaSuTrait {
    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        grant_permanent_swift_on_first_use(ctx, side_idx, skill, Self::TRAIT_NAME);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::BattleState;
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["flying".to_string()],
            level: 60,
            trait_name: Some(QiFeiJiaSuTrait::TRAIT_NAME.to_string()),
            skills: vec![
                BattleSkillSpec {
                    name: "风隐".to_string(),
                    category: "status".to_string(),
                    energy_cost: 1,
                    priority: -1,
                    ..Default::default()
                },
                BattleSkillSpec {
                    name: "翼击".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 3,
                    ..Default::default()
                },
            ],
            stats: PetStatsSpec {
                hp: 500,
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
                    pets: vec![PetBattleState::new(spec("高脚鹬"), 0, 500, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(spec("靶子"), 1, 500, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    /// 本场首次使用的技能永久获得迅捷；后续技能不再授予（整场一次）。
    #[test]
    fn first_used_skill_gets_permanent_swift_once() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            QiFeiJiaSuTrait.on_self_skill_used(&mut ctx, 0, &state_skill("风隐"));
        }
        let pet = state.sides[0].current_pet();
        assert!(
            pet.permanent_swift_skill_names.contains("风隐"),
            "首次使用的技能应获得永久迅捷（存整场技能身份层，跨换人存活）"
        );
        assert!(
            !pet.skill_overrides
                .get("风隐")
                .map(|o| o.is_swift_granted)
                .unwrap_or(false),
            "不应写成一次性授予（一次性会在释放后/换人时被清掉）"
        );

        // 第二次使用另一个技能：不再授予
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            QiFeiJiaSuTrait.on_self_skill_used(&mut ctx, 0, &state_skill("翼击"));
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(
            pet.permanent_swift_skill_names.len(),
            1,
            "「本场首次」只授予一次，第二个技能不应获得迅捷"
        );
        assert!(!pet.permanent_swift_skill_names.contains("翼击"));
    }

    /// 官方文本只有「获得迅捷」，没有先手加成（旧实现错给 +1）。
    #[test]
    fn no_priority_bonus() {
        let state = make_state();
        assert_eq!(
            QiFeiJiaSuTrait.get_priority_modifier(&state, 0, Some(0)),
            0,
            "起飞加速不得给先手加成（先手+1 属相争第二句）"
        );
    }

    fn state_skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            ..Default::default()
        }
    }
}
