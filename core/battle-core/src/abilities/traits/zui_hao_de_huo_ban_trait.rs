use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 最好的伙伴 — 造成克制伤害后获得攻防速+20%（上限99层），并回复 2 能量。
///
/// 数值真源 = 官方描述文本「造成克制伤害后，获得攻防速+20%，并回复2能量」。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack`（双攻）/
/// `defense`（双防）/ `speed`（速度百分比）三通道；换人清空（非永久）。
pub struct ZuiHaoDeHuoBanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZuiHaoDeHuoBanTrait);

impl ZuiHaoDeHuoBanTrait {
    pub const MAX_STACKS: i32 = 99;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "最好的伙伴";
    /// 本回合触发、待回合末才生效的层数（实际实现：克制伤害后层数下回合才计入属性）。
    pub const PENDING_KEY: &'static str = "最好的伙伴_待结算";
    /// 每层攻防速加成倍率（0.20 = +20%）。
    pub const BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for ZuiHaoDeHuoBanTrait {
    crate::balance::bind_handler!();
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if type_modifier <= 1.0 { return; }
        // ADR-571 D32：克制伤害后**立即**获得 1 层（攻防速 +20%）并回 2 能量。
        // 旧实现记为「待结算」延迟到回合末，源自 311152 T5 的误读（实际观测顺序是
        // 愿力冲击先、折射后，未证明延迟）；129706 T6 铁证：连连先手棘突克制命中
        // 405 后，同回合对方灵媒承伤按 3 层（防御 ×1.6）结算 225；引擎延迟仍按
        // 2 层（×1.4）算 257。即时入账后同回合后续攻防均生效，回合末协议快照继续校正。
        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(
            attacker_idx,
            Self::BUFF_KEY,
            (current + ctx.battle_rules().param_i32(886, 1)).min(ctx.battle_rules().param_i32(887, Self::MAX_STACKS)),
        );
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(459, 2));
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 兼容旧态：若仍有历史路径写入待结算层，回合末并入主层后清空。
        let pending = ctx.get_trait_buff_stacks(side_idx, Self::PENDING_KEY);
        if pending > 0 {
            let current = ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY);
            ctx.add_trait_buff(
                side_idx,
                Self::BUFF_KEY,
                (current + pending).min(ctx.battle_rules().param_i32(887, Self::MAX_STACKS)),
            );
            ctx.remove_trait_buff(side_idx, Self::PENDING_KEY);
        }
    }

    /// 攻防速三通道（`attack` 双攻 / `defense` 双防 / `speed` 速度百分比）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if !matches!(stat, "attack" | "defense" | "speed") {
            return 0.0;
        }
        let stacks = pet
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0);
        stacks as f64 * self.bound_rules().param_f64(240, Self::BONUS_PER_STACK)
    }
}
