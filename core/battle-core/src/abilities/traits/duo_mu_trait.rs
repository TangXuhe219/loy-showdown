use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 夺目 — 首领化形态特性。首领化时额外获得 3 个随机技能，非光系技能威力 +25%。
///
/// 通知+查询型：on_leader_transform 触发（授予额外技能 + 触发技能重选暂停），
/// get_power_percent_delta 返回非光系加成（对齐 Dart 117_duo_mu_trait）。
///
/// 授技逻辑委托 [EffectContext::grant_extra_skills_on_leader]（共用机制）：
/// 从技能池选取最多 3 个未装备技能（按 name 去重、排除 is_common、优先未携带系别、
/// 系别互斥、web-time 伪随机），写入 extra_skills 并设置 needs_skill_reselection
/// （引擎在 execute_turn 检测后暂停，等待玩家重新选择本回合技能）。
pub struct DuoMuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DuoMuTrait);

/// 非光系技能威力加成比例：+25%（与"目空"一致）。
const POWER_BONUS: f64 = 0.25;

impl Trait for DuoMuTrait {
    crate::balance::bind_handler!();
    /// 首领化瞬间触发（2.1 阶段 transformToLeader 完成后，引擎调用）。
    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let granted = ctx.grant_extra_skills_on_leader(side_idx);
        if granted > 0 {
            ctx.add_log(format!("  [夺目] 已授予 {granted} 个额外技能，等待重新选择本回合技能"));
        }
    }

    /// 非光系技能威力 +25%（光系技能不享受加成）。
    fn get_power_percent_delta(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        if skill.r#type == "light" {
            return 0.0;
        }
        self.bound_rules().param_f64(143, POWER_BONUS)
    }
}
