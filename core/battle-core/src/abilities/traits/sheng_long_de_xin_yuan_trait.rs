//! 身份锚点（勿以拼音文件名猜特性名）：官方名「圣龙的心愿」。
//! 来源：种子库 `traits` 300084（uid=28255f43e0946751，阿布，2026-11-05 Bwiki 批）。
//! 官方文本：「己方精灵每使用1次能耗为3的技能，自己入场前等级+2。低于80级时
//! 受到伤害+30%。」
//!
//! 实现（ADR-304 · 直读语义；2026-11-22 用户实机确认，ADR-381 补守护联动）：
//! - **计数**：`BattleState.cost3_skill_use_count[side]`（side 级，己方**任意**精灵
//!   使用 `skill.energy_cost == 3` 的技能 +1，含额外释放；技能阶段两条执行路径
//!   尾部统一计数，见 skill_phase_resolver）。
//! - **入场消费**：`on_switch_in` 分发器调用 [`Self::apply_entry_level_gain`] ——
//!   携带者入场时把累计次数一次性转成战斗内等级（`level_override += 2 × 次数`，
//!   经 `battle_level()` 通道，持久整场）并清零计数。计数累计期间 holder 可在
//!   场下（「入场前」语义）。
//! - **受伤 +30%**：查询型 `get_incoming_damage_modifier`，`battle_level() < 80`
//!   时 ×1.3（**含入场消费后的等级**——等级到位即脱阀）。
//! - **与圣龙的守护联动**（ADR-381）：首领化后「每提升1级 +5% 物攻」按
//!   `battle_level() - spec.level` 的结果算，本特性入场前转化的 +2/次全部计入
//!   （用户 2026-11-22 实机确认）。对局中查看阿布时可先用
//!   `当前等级 + 2 × cost3_skill_use_count[side]`（钳 99）预估入场等级。
//! - 直读歧义 [TODO]：①计数是否排除 holder 自己的使用（现按「己方精灵」全计）；
//!   ②聚能（0 耗）天然不计；③等级增益是否被等级重置类效果回收未考。
use crate::abilities::r#trait::Trait;
use crate::abilities::ability_hooks::DamageSource;
use crate::models::battle_state::BattleState;

pub struct ShengLongDeXinYuanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShengLongDeXinYuanTrait);

impl ShengLongDeXinYuanTrait {
    /// 特性展示名。
    pub const TRAIT_NAME: &'static str = "圣龙的心愿";
    /// 每次计数转换的等级增量。
    pub const LEVEL_PER_COUNT: i32 = 2;
    /// 受伤加成阈值（低于此等级受伤 +30%）。
    pub const FRAGILE_LEVEL_THRESHOLD: i32 = 80;
    /// 受伤倍率。
    pub const FRAGILE_MULTIPLIER: f64 = 1.3;

    /// 入场消费：累计 3 耗使用次数 → 战斗内等级 +2/次，清零计数。
    ///
    /// 由 `on_switch_in` 分发器调用（state 侧，读 `cost3_skill_use_count`）。
    pub fn apply_entry_level_gain(state: &mut BattleState, side_idx: usize, _pet_idx: usize) {
        let holder = state.sides[side_idx].current_pet();
        if holder.spec.trait_name.as_deref() != Some(Self::TRAIT_NAME) {
            return;
        }
        let count = state.cost3_skill_use_count[side_idx];
        if count <= 0 {
            return;
        }
        let name = holder.spec.name.clone();
        let before = holder.battle_level();
        let pet = state.sides[side_idx].current_pet_mut();
        let after = before.saturating_add(pet.parameter_rules().param_i32(889, Self::LEVEL_PER_COUNT).saturating_mul(count));
        pet.level_override = Some(after);
        state.cost3_skill_use_count[side_idx] = 0;
        state.add_log(format!(
            "  [{}] {} 入场：消耗 {} 次 3 耗技能计数，等级 {before} → {}",
            Self::TRAIT_NAME,
            name,
            count,
            after
        ));
    }
}

impl Trait for ShengLongDeXinYuanTrait {
    crate::balance::bind_handler!();
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        _attack_type: &str,
        _source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        let pet = state.sides[defender_idx].current_pet();
        if pet.battle_level() < self.bound_rules().param_i32(806, Self::FRAGILE_LEVEL_THRESHOLD) {
            self.bound_rules().param_f64(211, Self::FRAGILE_MULTIPLIER)
        } else {
            self.bound_rules().param_f64(181, 1.0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state(level: i32) -> BattleState {
        let stats = PetStatsSpec {
            hp: 100,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let spec = BattlePetSpec {
            id: "a1".to_string(),
            name: "阿布".to_string(),
            types: vec!["normal".to_string()],
            level,
            trait_name: Some("圣龙的心愿".to_string()),
            stats,
            base_stats: stats,
            ..Default::default()
        };
        let enemy_spec = BattlePetSpec {
            id: "e1".to_string(),
            name: "靶子".to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            stats,
            base_stats: stats,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![PetBattleState::new(spec, 0, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(enemy_spec, 1, 100, 10, 10)],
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
    fn entry_consumes_count_into_level() {
        let mut state = make_state(60);
        state.cost3_skill_use_count[0] = 3;
        ShengLongDeXinYuanTrait::apply_entry_level_gain(&mut state, 0, 0);
        assert_eq!(
            state.sides[0].current_pet().level_override,
            Some(66),
            "60 + 2×3 = 66"
        );
        assert_eq!(state.cost3_skill_use_count[0], 0, "计数消费清零");
    }

    #[test]
    fn zero_count_noop() {
        let mut state = make_state(60);
        ShengLongDeXinYuanTrait::apply_entry_level_gain(&mut state, 0, 0);
        assert_eq!(state.sides[0].current_pet().level_override, None, "无计数不写 override");
    }

    #[test]
    fn non_holder_noop() {
        let mut state = make_state(60);
        state.cost3_skill_use_count[1] = 2;
        // 方 1 的精灵不是携带者 → 不消费
        ShengLongDeXinYuanTrait::apply_entry_level_gain(&mut state, 1, 0);
        assert_eq!(state.cost3_skill_use_count[1], 2, "非携带者计数保留");
    }

    #[test]
    fn incoming_damage_below_80_and_above() {
        // 60 级 → ×1.3；入场消费到 66 仍 <80 → ×1.3；注入到 85 → 1.0
        let mut state = make_state(60);
        let t = ShengLongDeXinYuanTrait;
        assert!((t.get_incoming_damage_modifier(&state, 0, "normal", DamageSource::MainSkill, 0) - 1.3).abs() < 1e-9);
        state.cost3_skill_use_count[0] = 3;
        ShengLongDeXinYuanTrait::apply_entry_level_gain(&mut state, 0, 0);
        assert!((t.get_incoming_damage_modifier(&state, 0, "normal", DamageSource::MainSkill, 0) - 1.3).abs() < 1e-9,
            "66 级仍低于 80 → ×1.3");
        state.sides[0].current_pet_mut().level_override = Some(85);
        assert!((t.get_incoming_damage_modifier(&state, 0, "normal", DamageSource::MainSkill, 0) - 1.0).abs() < 1e-9,
            "85 级脱阀");
    }
}
