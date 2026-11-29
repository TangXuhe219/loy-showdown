use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::skill_choice::SkillChoice;
/// 有求必应 — 使用选择技能后额外触发相反choice + 技能冷却1回合。
pub struct YouQiuBiYingTrait;
impl Trait for YouQiuBiYingTrait {
    /// 额外触发 1 次**相反** choice 的选择效果（明→暗，暗→明）。
    fn get_extra_choice_to_trigger(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) -> Option<SkillChoice> {
        Some(match choice {
            SkillChoice::Light => SkillChoice::Dark,
            SkillChoice::Dark => SkillChoice::Light,
        })
    }

    /// 使用任意技能后，该技能冷却 1 回合（对所有技能生效）。
    fn should_cooldown_skill(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> bool {
        true
    }
}