//! 身份锚点（勿以拼音文件名猜特性名）：官方名「圣龙的守护」。
//! 来源：种子库 `traits` 300085（uid=40f633e1c7d6b04d，超能阿布，2026-11-05 Bwiki 批）。
//! 官方文本：「在战斗中每提升1级，获得物攻+5%，低于80级时受到伤害+30%。」
//!
//! 实现（2026-11-22 用户实机确认，ADR-381 修订 ADR-304）：
//! - **升级数 = 当前战斗内有效等级 − 静态等级**（`battle_level() - spec.level`，
//!   下限 0）。按**结果**算：包含「圣龙的心愿」入场前一次性转化的 +2/次 3 耗计数
//!   （入场时特性还是心愿，事件通知通道收不到），也包含任何经 `EffectContext::add_level`
//!   的增量升级（S5 击败+20 等）；上限由 `battle_level()` 钳 99 自动覆盖。
//! - **物攻 +5%/级**：查询型 `get_conditional_stat_bonus_with_state`，通道
//!   `physicalAttack`（单侧物攻）返回 0.05 × 升级数。
//! - **受伤 +30%**：`battle_level() < 80` 时 ×1.3（与心愿同阈）。
//! - 剩余未知（DBT-ENGINE-041）：等级回落后是否扣减——现按结果，回落即减少；
//!   用户实机样本只覆盖上升段。
use crate::abilities::r#trait::Trait;
use crate::abilities::ability_hooks::DamageSource;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

pub struct ShengLongDeShouHuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShengLongDeShouHuTrait);

impl ShengLongDeShouHuTrait {
    /// 特性展示名。
    pub const TRAIT_NAME: &'static str = "圣龙的守护";
    /// 每级物攻增幅。
    pub const ATK_PER_LEVEL: f64 = 0.05;
    /// 受伤加成阈值（低于此等级受伤 +30%）。
    pub const FRAGILE_LEVEL_THRESHOLD: i32 = 80;
    /// 受伤倍率。
    pub const FRAGILE_MULTIPLIER: f64 = 1.3;
}

impl Trait for ShengLongDeShouHuTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalAttack" {
            return 0.0;
        }
        // 2026-11-22 用户实机确认：+5% 吃「圣龙的心愿」入场前加的等级。
        // 不读事件计数（那时特性还是心愿，通知通道收不到），直接按当前战斗内
        // 有效等级与静态等级的差算；`battle_level()` 已钳 [1, 99]。
        let gained = (pet.battle_level() - pet.spec.level).max(0);
        self.bound_rules().param_f64(209, Self::ATK_PER_LEVEL) * gained as f64
    }

    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        _attack_type: &str,
        _source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        let pet = state.sides[defender_idx].current_pet();
        if pet.battle_level() < self.bound_rules().param_i32(805, Self::FRAGILE_LEVEL_THRESHOLD) {
            self.bound_rules().param_f64(210, Self::FRAGILE_MULTIPLIER)
        } else {
            self.bound_rules().param_f64(180, 1.0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::traits::sheng_long_de_xin_yuan_trait::ShengLongDeXinYuanTrait;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};

    fn make_state(level: i32, trait_name: &str) -> BattleState {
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
            name: "超能阿布".to_string(),
            types: vec!["normal".to_string()],
            level,
            trait_name: Some(trait_name.to_string()),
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
                    pets: vec![PetBattleState::new(
                        BattlePetSpec {
                            id: "e1".to_string(),
                            name: "靶子".to_string(),
                            level: 60,
                            ..Default::default()
                        },
                        1,
                        100,
                        10,
                        10,
                    )],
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
    fn physical_attack_scales_with_battle_level_gain() {
        let mut state = make_state(60, "圣龙的守护");
        // +3 级 → +15%；按「当前战斗内等级 − 静态等级」算。
        state.sides[0].current_pet_mut().level_override = Some(63);
        let t = ShengLongDeShouHuTrait;
        let bonus = t.get_conditional_stat_bonus_with_state(
            &state, 0, state.sides[0].current_pet(), "physicalAttack",
        );
        assert!((bonus - 0.15).abs() < 1e-9, "3 级 → +15%：{bonus}");
        let magic = t.get_conditional_stat_bonus_with_state(
            &state, 0, state.sides[0].current_pet(), "magicAttack",
        );
        assert!((magic - 0.0).abs() < 1e-9, "物攻单侧通道，魔攻不受");
    }

    /// 2026-11-22 用户实机确认的核心 combo：
    /// 心愿（入场前 3 次 3 耗 → +6 级）→ 进化之力首领化 → 守护 +5% 吃这 6 级。
    #[test]
    fn pre_entry_wish_levels_count_after_leader_transform() {
        let mut state = make_state(60, "圣龙的守护");
        {
            let spec = &mut state.sides[0].pets[0].spec;
            // 模拟阿布：入场时是「圣龙的心愿」，首领化后切「圣龙的守护」。
            spec.trait_name = Some("圣龙的心愿".to_string());
            spec.has_leader_form = true;
            spec.leader_trait_name = Some("圣龙的守护".to_string());
        }
        state.cost3_skill_use_count[0] = 3;
        ShengLongDeXinYuanTrait::apply_entry_level_gain(&mut state, 0, 0);
        assert_eq!(state.sides[0].current_pet().battle_level(), 66, "60 + 2×3");

        assert!(state.sides[0].current_pet_mut().transform_to_leader());
        assert_eq!(
            state.sides[0].current_pet().spec.trait_name.as_deref(),
            Some("圣龙的守护"),
            "首领化切到守护特性"
        );
        let bonus = ShengLongDeShouHuTrait.get_conditional_stat_bonus_with_state(
            &state, 0, state.sides[0].current_pet(), "physicalAttack",
        );
        assert!((bonus - 0.30).abs() < 1e-9, "66-60=6 级 → +30%：{bonus}");
    }

    #[test]
    fn bonus_capped_by_battle_level_99() {
        let mut state = make_state(60, "圣龙的守护");
        // 心愿/其他通道可写入 >99 的 override，读时钳 99（用户 2026-11-22 实机）。
        state.sides[0].current_pet_mut().level_override = Some(100);
        assert_eq!(state.sides[0].current_pet().battle_level(), 99);
        let bonus = ShengLongDeShouHuTrait.get_conditional_stat_bonus_with_state(
            &state, 0, state.sides[0].current_pet(), "physicalAttack",
        );
        assert!((bonus - 1.95).abs() < 1e-9, "39 级 → +195%：{bonus}");
    }

    #[test]
    fn level_below_static_yields_no_bonus() {
        let mut state = make_state(60, "圣龙的守护");
        state.sides[0].current_pet_mut().level_override = Some(40);
        let bonus = ShengLongDeShouHuTrait.get_conditional_stat_bonus_with_state(
            &state, 0, state.sides[0].current_pet(), "physicalAttack",
        );
        assert!((bonus - 0.0).abs() < 1e-9, "低于静态等级不给负加成：{bonus}");
    }

    #[test]
    fn incoming_damage_threshold_by_battle_level() {
        let mut state = make_state(75, "圣龙的守护");
        let t = ShengLongDeShouHuTrait;
        assert!((t.get_incoming_damage_modifier(&state, 0, "normal", DamageSource::MainSkill, 0) - 1.3).abs() < 1e-9);
        state.sides[0].current_pet_mut().level_override = Some(85);
        assert!((t.get_incoming_damage_modifier(&state, 0, "normal", DamageSource::MainSkill, 0) - 1.0).abs() < 1e-9);
    }
}
