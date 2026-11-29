use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 地脉馈赠 ?地脉的首领化形态，首领化瞬?+10 能量?///
/// 通知型特性：引擎在首领化/技能阶段调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际能量累积逻辑?
pub struct DiMaiKuiZengTrait;

impl DiMaiKuiZengTrait {
    /// 每次触发回复的能量?
    pub const ENERGY_GAIN_PER_TRIGGER: i32 = 3;
}

impl Trait for DiMaiKuiZengTrait {
    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 首领化瞬间回复 10 能量（上限 energy_cap）
        let before = ctx.get_energy(side_idx);
        let target = before + 10;
        let energy_cap = 10;
        let clamped = target.min(energy_cap);
        let gained = clamped - before;
        if gained > 0 {
            ctx.gain_energy(side_idx, gained);
        }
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

        // 给场下所有非阵亡精灵回复能量（引擎通过 AbilityHooks 过滤仅地脉馈赠精灵）
        ctx.gain_energy_backup(attacker_idx, Self::ENERGY_GAIN_PER_TRIGGER);
    }
}