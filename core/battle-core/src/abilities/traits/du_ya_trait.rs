use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// The unversioned entry keeps the original poison-only rule. A versioned
/// catalog may instead apply physical/speed or magic/magic-defense stages.
pub struct DuYaTrait;

impl DuYaTrait {
    /// 额外追加的中毒层?
    pub const EXTRA_STACKS: i32 = 2;
}

impl Trait for DuYaTrait {
    fn on_opponent_status_applied(&self, ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        status_type: StatusType,
        _stacks: i32,
    ) {
        // 仅中毒触发
        if status_type != StatusType::Poison {
            return;
        }

        let opponent_idx = ctx.opponent_index(my_side_idx);

        // 防守方阵亡则不追加
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }

        let rules = ctx.battle_rules();
        match rules.param_i32(920, 0) {
            0 => ctx.add_status(opponent_idx, StatusType::Poison, rules.param_i32(507, Self::EXTRA_STACKS)),
            mode => {
                let (first, second) = if mode == 1 {
                    ("attack", "speed")
                } else {
                    ("magicAttack", "magicDefense")
                };
                let a = rules.param_i32(921, 4);
                let b = rules.param_i32(922, 4);
                ctx.apply_buff(opponent_idx, first, -a);
                ctx.apply_buff(opponent_idx, second, -b);
            }
        }
    }
}
