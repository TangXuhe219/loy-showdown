use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 地脉 ?己方放地系技能时，场下地脉精?+3 能量（上?10?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际场下能量累积逻辑?
pub struct DiMaiTrait;

impl DiMaiTrait {
    /// 每次触发回复的能量?
    pub const ENERGY_GAIN_PER_TRIGGER: i32 = 3;

    /// 地脉精灵初始能量?0（覆盖默?10?
    pub const INITIAL_ENERGY: i32 = 0;
}

impl Trait for DiMaiTrait {
    fn initial_energy(&self) -> i32 {
        Self::INITIAL_ENERGY
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅在地系技能时触发
        if skill.r#type != "ground" {
            return;
        }

        // 给场下所有非阵亡精灵回复能量（引擎通过 AbilityHooks 过滤仅地脉精灵）
        ctx.gain_energy_backup(attacker_idx, Self::ENERGY_GAIN_PER_TRIGGER);
    }
}