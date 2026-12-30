use crate::abilities::r#trait::Trait;
use crate::abilities::traits::swift_first_use::grant_permanent_swift_on_first_use;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 相争 — 官方文本（280029，高鹬家族首领形态 高帽鹬者）：
/// 「本场战斗首次使用的技能获得迅捷。拥有迅捷效果的技能先手+1。」
///
/// 实际实现效果（2026-11-07 按官方文本 + 用户/朋友实机口径重写）：
/// - 第一句：本场**第一次使用**技能时该技能名写入
///   `PetBattleState::permanent_swift_skill_names`（与「起飞加速」共用
///   [grant_permanent_swift_on_first_use]），之后每次主动换入自动释放；
/// - 第二句：`get_priority_modifier` **只对「本场第一次使用的那个技能」**返回 +1
///   （即获得迅捷的那一个，`permanent_swift_skill_names` 命中）。实机口径
///   （2026-11-07 朋友实测）：**技能自带迅捷（如飞羽）或别的来源授予的迅捷都不加**，
///   否则「全部迅捷技 +1」强度过高；非该技能**零修正**；
/// - 该 +1 整场常驻（不是仅换入当回合、也不仅是迅捷释放那一次）。
///
/// 修复背景（2026-11-07）：旧实现无条件 `return 1`（所有技能整场 +1）且完全没有
/// 迅捷通道，注释自认「仅首次使用的技能限定未接线」——既漏「获得迅捷」，又把
/// 「拥有迅捷效果的技能先手+1」错做成全技能 +1（风隐 -1 被抬成 0，防御技全部 +1）。
pub struct XiangZhengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XiangZhengTrait);

impl XiangZhengTrait {
    /// 特性注册名（与 `trait_registry` 一致）。
    pub const TRAIT_NAME: &'static str = "相争";
}

impl Trait for XiangZhengTrait {
    crate::balance::bind_handler!();
    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        grant_permanent_swift_on_first_use(ctx, side_idx, skill, Self::TRAIT_NAME);
    }

    fn get_priority_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill_index: Option<i32>,
    ) -> i32 {
        // 「拥有迅捷效果的技能先手+1」→ 实机口径（2026-11-07 朋友实测）：**只有本场
        // 第一次使用的技能**（= 获得迅捷的那一个）吃到 +1；技能自带迅捷（飞羽/风墙等）
        // 与其它来源授予的迅捷**都不加**。
        // 判定对象 = 本次实际出手的技能（索引空间 = runtime_skills：携带 + 聚能 +
        // 授予技能，与 resolve_skill_at 一致）。
        let Some(idx) = skill_index.and_then(|i| usize::try_from(i).ok()) else {
            return 0;
        };
        let pet = state.sides[side_idx].current_pet();
        let skills = pet.runtime_skills_refs();
        let Some(skill) = skills.get(idx) else {
            return 0;
        };
        if pet.permanent_swift_skill_names.contains(&skill.name) {
            self.bound_rules().param_i32(713, 1)
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["flying".to_string()],
            level: 60,
            trait_name: Some(XiangZhengTrait::TRAIT_NAME.to_string()),
            skills: vec![
                // 0：普通技能（无迅捷）
                BattleSkillSpec {
                    name: "普通攻击".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                },
                // 1：风隐（数据 is_swift=false，priority=-1，只能靠授予）
                BattleSkillSpec {
                    name: "风隐".to_string(),
                    category: "status".to_string(),
                    energy_cost: 1,
                    priority: -1,
                    ..Default::default()
                },
                // 2：自带迅捷
                BattleSkillSpec {
                    name: "风墙".to_string(),
                    category: "defense".to_string(),
                    energy_cost: 2,
                    is_swift: true,
                    ..Default::default()
                },
            ],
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
                    pets: vec![PetBattleState::new(spec("高帽鹬者"), 0, 100, 10, 10)],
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

    /// 第一句：本场首次使用的技能永久获得迅捷（与起飞加速同源），整场一次。
    #[test]
    fn first_used_skill_gets_permanent_swift_once() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            XiangZhengTrait.on_self_skill_used(
                &mut ctx,
                0,
                &BattleSkillSpec {
                    name: "风隐".to_string(),
                    ..Default::default()
                },
            );
        }
        let pet = state.sides[0].current_pet();
        assert!(
            pet.permanent_swift_skill_names.contains("风隐"),
            "本场首次使用的技能应永久获得迅捷"
        );
    }

    /// 第二句实机口径（2026-11-07 朋友实测）：只有**本场第一次使用的技能**
    /// （=获得迅捷的那一个）先手+1；自带迅捷/其它来源授予的都不加。
    #[test]
    fn priority_bonus_only_for_first_used_skill() {
        let mut state = make_state();
        // 普通技能：无修正
        assert_eq!(
            XiangZhengTrait.get_priority_modifier(&state, 0, Some(0)),
            0,
            "非首个技能不得 +1（旧实现无条件 +1 是错的）"
        );
        // 风隐：本场还没用过 → 无修正
        assert_eq!(
            XiangZhengTrait.get_priority_modifier(&state, 0, Some(1)),
            0,
            "风隐自身 is_swift=false，未成为「首个技能」前不得 +1"
        );
        // 风墙：**自带迅捷也不加**（实机口径：飞羽这类「本来带迅捷但没用过」没有先手）
        assert_eq!(
            XiangZhengTrait.get_priority_modifier(&state, 0, Some(2)),
            0,
            "自带迅捷的技能不享有相争 +1（只有第一个使用的技能有）"
        );
        // 越界 / 无索引：不 panic、不修正
        assert_eq!(XiangZhengTrait.get_priority_modifier(&state, 0, None), 0);
        assert_eq!(
            XiangZhengTrait.get_priority_modifier(&state, 0, Some(99)),
            0
        );

        // 风隐成为「本场第一个使用的技能」后（-1 + 1 = 0）
        state.sides[0]
            .current_pet_mut()
            .permanent_swift_skill_names
            .insert("风隐".to_string());
        assert_eq!(
            XiangZhengTrait.get_priority_modifier(&state, 0, Some(1)),
            1,
            "首个使用技能（获迅捷的那一个）应吃到 +1（先手 -1 → 0）"
        );
        // 一次性授予（月影交错等）不享受相争 +1
        state.sides[0]
            .current_pet_mut()
            .skill_overrides
            .entry("普通攻击".to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new)
            .is_swift_granted = true;
        assert_eq!(
            XiangZhengTrait.get_priority_modifier(&state, 0, Some(0)),
            0,
            "其它来源的一次性迅捷授予不得蹭相争 +1"
        );
    }
}
