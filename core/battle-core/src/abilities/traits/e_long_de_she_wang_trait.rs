//! 身份锚点（勿以拼音文件名猜特性名）：官方名「恶龙的奢望」。
//! 来源：S5 爆料图鉴·小冥龙家族（冥古龙），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §1）。
//! 官方文本：「初始等级+39，回合结束时等级-10，低于80级时受到伤害+40%。」
//!
//! 实现（ADR-202 B3 → **ADR-338 三通道修订**，2026-11-10 实测回炉）：
//! - **② 永久加成**：本特性**首次入场一次性** +39（任意入场类型——非首发同样生效，
//!   CORR-BATTLE-066 D2；协议实测回场不重复加）。判据 = `level_override` 仍为 None
//!   （该通道只有本族/圣龙系特性写入）。协议真值（`level_truth` f91）在场时压过本通道。
//! - **③ 降级层**：回合末 `level_down_stacks += 1`（每层 −10 级；换人不清除、
//!   场下不衰减——协议一手）。**ADR-344（2026-11-14 官方修复）：降级不再算减益**
//!   （协议 `23032730` 的 `buff_type` 由 2 改为 3）⇒ 驱散/欺诈契约/灰色肖像/
//!   孤傲/减益翻倍/清洗能耗**均不再触碰**本通道。
//!   双向光速 ×2 / 陨落 ×0 由回合末触发次数循环自然覆盖。
//! - `battle_level()` 钳 [1, 99]（下限 1 协议一手；上限 99 = 用户 2026-11-22
//!   阿布实机，DBT-ENGINE-044 ① 收敛）。
//! - 「低于80级受伤+40%」走 [Trait::get_incoming_damage_modifier]（×1.4）。
use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

pub struct ELongDeSheWangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ELongDeSheWangTrait);

impl ELongDeSheWangTrait {
    /// 入场初始加成。
    pub const INITIAL_BONUS: i32 = 39;
    /// 受伤加成阈值（低于该等级受伤 +40%）。
    pub const DAMAGE_TAKEN_THRESHOLD: i32 = 80;
    /// 受伤加成倍率。
    pub const DAMAGE_TAKEN_MULTIPLIER: f64 = 1.4;
}

impl Trait for ELongDeSheWangTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // ADR-338 D2：首次入场一次性（任意入场类型，修「非首发拿不到 +39」缺口）。
        // 已初始化（override 非 None）⇒ 跳过——协议实测回场 39 层不变，不重复加。
        if ctx.get_level_override(side_idx).is_some() {
            return;
        }
        ctx.set_level(side_idx, ctx.get_battle_level(side_idx) + ctx.battle_rules().param_i32(509, Self::INITIAL_BONUS));
        ctx.add_log(format!(
            "  [恶龙的奢望] 初始等级+{}（当前{}级）",
            ctx.battle_rules().param_i32(509, Self::INITIAL_BONUS),
            ctx.get_battle_level(side_idx)
        ));
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // ADR-338 ③：降级 = +1 层（每层 −10 级），不直写标量；ADR-344 起该通道
        // 与 buff 减益管线完全解绑（官方修复后降级不再算减益）。
        ctx.add_level_down(side_idx, ctx.battle_rules().param_i32(605, 1));
        ctx.add_log(format!("  [恶龙的奢望] 回合结束降级层+{v0}（当前{}级）",
            ctx.get_battle_level(side_idx),
                v0 = ctx.battle_rules().param_i32(605, 1)));
    }

    /// 低于 80 级受到伤害 +40%。
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        _attack_type: &str,
        _source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        if state.sides[defender_idx].current_pet().battle_level() < self.bound_rules().param_i32(508, Self::DAMAGE_TAKEN_THRESHOLD) {
            self.bound_rules().param_f64(144, Self::DAMAGE_TAKEN_MULTIPLIER)
        } else {
            self.bound_rules().param_f64(172, 1.0)
        }
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let level = pet.battle_level();
        if level < self.bound_rules().param_i32(508, Self::DAMAGE_TAKEN_THRESHOLD) {
            Some(format!("等级{}（受伤+{}%）", level, ((self.bound_rules().param_f64(144, Self::DAMAGE_TAKEN_MULTIPLIER) - 1.0) * 100.0).round() as i64))
        } else {
            Some(format!("等级{}", level))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};

    fn make_state(level: i32) -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["ghost".to_string()],
            level,
            trait_name: Some("恶龙的奢望".to_string()),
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
                    pets: vec![PetBattleState::new(spec("冥古龙"), 0, 100, 10, 10)],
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

    #[test]
    fn initial_entry_grants_39_decay_10_per_turn() {
        let mut state = make_state(60);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            assert_eq!(ctx.get_battle_level(0), 99, "60+39");
            // 已初始化后再次入场不重复加（协议实测回场 39 层不变）。
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
            assert_eq!(ctx.get_battle_level(0), 99);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            assert_eq!(ctx.get_battle_level(0), 89);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            assert_eq!(ctx.get_battle_level(0), 79);
        }
        // 低于 80 级受伤 +40%。
        assert_eq!(
            ELongDeSheWangTrait.get_incoming_damage_modifier(&state, 0, "physical", DamageSource::MainSkill, 3),
            1.4
        );
        // 覆写不落 spec（静态规格不可变）；ADR-338：永久加成不动，降级走层。
        assert_eq!(state.sides[0].current_pet().spec.level, 60);
        assert_eq!(state.sides[0].current_pet().level_override, Some(99));
        assert_eq!(state.sides[0].current_pet().level_down_stacks, 2);
    }

    /// ADR-338 D2：首次入场 = 任意入场类型（非首发同样拿到 +39）。
    #[test]
    fn first_entry_via_active_switch_also_grants_39() {
        let mut state = make_state(60);
        let mut ctx = EngineContext::new_status(&mut state, 0);
        // 场下冥古龙经主动换入（EntryType::Active）——旧实现拿不到 +39。
        ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        assert_eq!(ctx.get_battle_level(0), 99);
        // 阵亡换入同理（首次仍未初始化）。
        ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Faint);
        assert_eq!(ctx.get_battle_level(0), 99, "已初始化不重复加");
    }

    /// ADR-344（官方修复后）：降级层**不再算减益**——驱散不恢复等级。
    #[test]
    fn dispel_does_not_clear_level_down() {
        let mut state = make_state(60);
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
        ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
        ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
        assert_eq!(ctx.get_battle_level(0), 79);
        ctx.keep_only_positive_buffs(0);
        assert_eq!(ctx.get_battle_level(0), 79, "驱散不清降级（不再是减益）");
        assert_eq!(state.sides[0].current_pet().level_down_stacks, 2);
    }

    /// ADR-344：灰色肖像「已有减益层数+3」不再放大降级层。
    #[test]
    fn gray_portrait_does_not_amplify_level_down() {
        let mut state = make_state(60);
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
        ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
        assert_eq!(ctx.get_battle_level(0), 89);
        let count = ctx.amplify_negative_buffs(0, 3);
        assert_eq!(count, 0, "降级层不再计入被放大的减益条数");
        assert_eq!(ctx.get_battle_level(0), 89, "降级层不被加层");
        assert_eq!(state.sides[0].current_pet().level_down_stacks, 1);
    }

    /// ADR-344：欺诈契约不再交换降级层（永久加成同样不交换——口径一致）。
    #[test]
    fn fraud_contract_does_not_swap_level_down() {
        let mut state = make_state(60);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.swap_buffs_with_opponent(0);
        }
        let my = state.sides[0].current_pet();
        let opp = state.sides[1].current_pet();
        assert_eq!(my.level_down_stacks, 2, "降级层留在原精灵");
        assert_eq!(opp.level_down_stacks, 0, "不换给对面");
        assert_eq!(my.level_override, Some(99), "+39 永久加成不随交换");
        assert_eq!(opp.battle_level(), 60, "对面 60 级不吃降级");
        assert_eq!(my.battle_level(), 79);
    }

    /// ADR-338 ①：协议真值（f91）压过引擎规则通道，并同样钳界。
    #[test]
    fn level_truth_overrides_rule_channels() {
        let mut state = make_state(60);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet_mut();
        assert_eq!(pet.battle_level(), 89);
        pet.level_truth = Some(59);
        assert_eq!(pet.battle_level(), 59, "真值压过规则通道");
        pet.level_truth = Some(0);
        assert_eq!(pet.battle_level(), 1, "真值同样钳下限");
        pet.level_truth = None;
        assert_eq!(pet.battle_level(), 89, "真值撤除回落规则通道");
    }

    /// ADR-344：孤傲继承不再移交降级层（降级层随原精灵保留）。
    #[test]
    fn gu_ao_does_not_transfer_level_down() {
        let mut state = make_state(60);
        let mut bench = state.sides[0].current_pet().clone();
        bench.instance_id = 99;
        state.sides[0].pets.push(bench);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            let n = ctx.transfer_buffs(0, 0, 0, 1);
            assert_eq!(n, 0, "降级层不再计入继承条目");
        }
        assert_eq!(state.sides[0].pets[0].level_down_stacks, 2, "源保留");
        assert_eq!(state.sides[0].pets[1].level_down_stacks, 0, "换入者不继承");
        assert_eq!(state.sides[0].pets[0].battle_level(), 79);
    }

    /// ADR-344：减益翻倍族不再连带降级层。
    #[test]
    fn double_negative_buffs_does_not_double_level_down() {
        let mut state = make_state(60);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            assert_eq!(ctx.get_battle_level(0), 89);
            ctx.double_negative_buffs(0);
            assert_eq!(ctx.get_battle_level(0), 89);
        }
        assert_eq!(state.sides[0].current_pet().level_down_stacks, 1, "层数不翻倍");
    }

    #[test]
    fn high_level_clamped_at_99_and_floor_at_1() {
        let mut state = make_state(100);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ELongDeSheWangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            // 2026-11-22 用户阿布实机：战斗内等级上限 99（协议层 override 仍记 139，
            // 读时钳制；培养等级仍 60）。
            assert_eq!(ctx.get_battle_level(0), 99);
            // 连续衰减钳 1 级（协议一手：f91 层 10 起恒 1）。
            for _ in 0..20 {
                ELongDeSheWangTrait.on_turn_end(&mut ctx, 0);
            }
            assert_eq!(ctx.get_battle_level(0), 1, "下限钳1级");
        }
        assert_eq!(
            ELongDeSheWangTrait.get_incoming_damage_modifier(&state, 0, "physical", DamageSource::MainSkill, 3),
            1.4,
            "衰减至 <80 级后受伤加成生效"
        );
    }
}
