use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::ball_type::BallType;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 契约的形状 — 入场时根据咕噜球类型获得不同效果（14 种球 + 棱镜随机减半）。
///
/// 持有者：星尘虫/落星虫/陨星虫（图鉴 317-319，对应 3398/3399/3400）。
/// 触发时机：onSwitchIn（全部入场：主动换人 / 阵亡换人 / 首回合初始）。
/// 数据来源：[crate::models::battle_pet_spec::BattlePetSpec::ball_type]（组队时指定）。
///
/// 效果映射（对齐 Flutter `QiYueDeXingZhuangTrait` 2026-07-17 阶段5 语义）：
/// - 普通球/高级球/国王球：攻防速 +5%/+10%/+15%（特性增益通道 trait_buffs，
///   [Self::get_conditional_stat_bonus] 聚合；不被"清除增益"清除）
/// - 单属性百分比增益 / 对手 debuff：Rust buffs 通道（每层 ±10%）
/// - 固定值速度（绝缘 +50 / 淘沙对手 -40）：trait_buffs['契约的形状-speedFlat']
///   （[PetBattleState::effective_stats] 聚合）
/// - 全技能威力（美妙 +20）：trait_buffs['契约的形状-威力']（[Self::get_fixed_power_modifier]）
/// - 吸血（暗星球 30%）：trait_buffs['契约的形状-暗星球']（[PetBattleState::life_steal_rate]）
/// - 能耗 -1 / 连击 +1（网兜球）：trait_buffs['costReduction'/'hitCount']（引擎已有消费通道）
/// - 对手状态/印记/能量/回血：add_status / add_mark / lose_energy / heal
/// - 棱镜球：从其他 13 种有效果的球中随机选一种，所有数值分别减半（向下取整）
pub struct QiYueDeXingZhuangTrait;

/// trait_buffs 通道 key 前缀（普通/高级/国王球攻防速 + 固定值速度/威力/吸血）。
const KEY_PREFIX: &str = "契约的形状-";
/// 减半后缀（普通/高级/国王球 trait_buffs key；其余球通过 halved 参数分支）。
const HALVED_SUFFIX: &str = "-halved";
/// 固定值速度通道 key（绝缘球 +50 / 淘沙球对手 -40；有符号）。
const SPEED_FLAT_KEY: &str = "契约的形状-speedFlat";
/// 全技能威力固定值通道 key（美妙球 +20）。
const POWER_FLAT_KEY: &str = "契约的形状-威力";
/// 吸血率通道 key（暗星球 30%，整数百分比）。
const VAMPIRISM_KEY: &str = "契约的形状-暗星球";

impl QiYueDeXingZhuangTrait {
    /// 攻防速百分比（普通/高级/国王球；halved 减半）。
    fn attack_defense_speed_pct(rules: &crate::balance::BattleRules, key: &str, halved: bool) -> Option<f64> {
        let base = match key {
            "普通球" => rules.param_f64(241, 0.05),
            "高级球" => rules.param_f64(242, 0.10),
            "国王球" => rules.param_f64(243, 0.15),
            _ => return None,
        };
        Some(if halved { base / rules.param_f64(244, 2.0) } else { base })
    }

    /// 棱镜球随机选球（确定性伪随机，CORR-BATTLE-001；调用点传入站点种子）。
    fn random_prism_ball(seed: u64) -> BallType {
        const CANDIDATES: [BallType; 13] = [
            BallType::Normal,
            BallType::Advanced,
            BallType::King,
            BallType::Beautiful,
            BallType::Thermo,
            BallType::Photo,
            BallType::Net,
            BallType::Insulated,
            BallType::SandWashing,
            BallType::Transform,
            BallType::DarkStar,
            BallType::Bellicose,
            BallType::LightCatching, // 实际不含此球，仅占位；下方 filter 排除
        ];
        let candidates: Vec<BallType> = CANDIDATES
            .into_iter()
            .filter(|b| b.has_effect() && *b != BallType::Prism)
            .collect();
        let idx = crate::engine::pseudo_random::pick_index_from_seed(seed, candidates.len());
        candidates[idx]
    }

    /// 应用咕噜球效果（核心分发；棱镜球递归调用 halved=true + override_ball）。
    fn apply_ball_effect(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        halved: bool,
        override_ball: Option<BallType>,
    ) {
        let Some(ball) = override_ball.or_else(|| ctx.get_ball_type(side_idx, pet_idx)) else {
            return;
        };
        let pet_name = ctx
            .get_pet_name(side_idx, pet_idx)
            .unwrap_or_else(|| "未知精灵".to_string());
        let opp_idx = ctx.opponent_index(side_idx);
        let opponent_name = ctx
            .get_pet_name(opp_idx, ctx.get_current_pet_idx(opp_idx))
            .unwrap_or_else(|| "对手".to_string());

        // 未指定 / 捕光球（无效果）
        if ball == BallType::None || ball == BallType::LightCatching {
            if ball == BallType::None {
                ctx.add_log(format!(
                    "  [契约的形状] {pet_name} 入场，未指定咕噜球，特性不触发（需在队伍编辑页配置咕噜球）"
                ));
            }
            return;
        }

        // 棱镜球：随机选一种有效果的球递归（halved=true）
        if override_ball.is_none() && ball == BallType::Prism {
            let selected = Self::random_prism_ball(ctx.pseudo_seed(0x51A0_0010));
            ctx.add_log(format!(
                "  [契约的形状-棱镜球] {pet_name} 入场，随机选中 {}（效果减半）",
                selected.label()
            ));
            self.apply_ball_effect(ctx, side_idx, pet_idx, true, Some(selected));
            return;
        }

        // Only scale units that the upstream handler halves. The attack and
        // defense buffs for Photo, Transform and Bellicose keep their full stacks. The
        // healing fraction is scaled before HP rounding, not after it.
        let divisor = if halved { ctx.battle_rules().param_f64(244, 2.0) } else { 1.0 };
        let scaled = |value: i32| (f64::from(value) / divisor) as i32;
        let unit = ctx.battle_rules().param_f64(177, 0.10);
        let stat = |stages: i32| (unit * f64::from(stages) * 100.0).round() as i64;
        let halved_suffix = if halved { HALVED_SUFFIX } else { "" };
        match ball {
            BallType::Normal | BallType::Advanced | BallType::King => {
                // 攻防速复合增益（特性增益通道，key 编码球名 + 可选 -halved）
                let key = format!("{KEY_PREFIX}{}{halved_suffix}", ball.label());
                ctx.add_trait_buff(side_idx, &key, 1);
                let pct = Self::attack_defense_speed_pct(ctx.battle_rules(), ball.label(), halved)
                    .unwrap_or(0.05)
                    * 100.0;
                ctx.add_log(format!(
                    "  [契约的形状-{}] {pet_name} 入场，攻防速 +{pct}%",
                    ball.label()
                ));
            }
            BallType::Beautiful => {
                let power = scaled(ctx.battle_rules().param_i32(242, 20));
                let loss = scaled(ctx.battle_rules().param_i32(243, 3));
                if power > 0 { ctx.add_trait_buff(side_idx, POWER_FLAT_KEY, power); }
                if loss > 0 {
                    ctx.apply_buff(opp_idx, "attack", -loss);
                    ctx.apply_buff(opp_idx, "magicAttack", -loss);
                }
                ctx.add_log(format!("  [契约的形状-美妙球] {pet_name} 入场，自身技能威力 +{power}，{opponent_name} 双攻 -{}%", stat(loss)));
            }
            BallType::Thermo => {
                let burn = scaled(ctx.battle_rules().param_i32(244, 4));
                let freeze = scaled(ctx.battle_rules().param_i32(462, 1));
                if burn > 0 { ctx.add_status(opp_idx, StatusType::Burn, burn); }
                if freeze > 0 { ctx.add_status(opp_idx, StatusType::Freeze, freeze); }
                ctx.add_log(format!("  [契约的形状-调温球] {pet_name} 入场，{opponent_name} 获得 {burn} 层灼烧 + {freeze} 层冻结"));
            }
            BallType::Photo => {
                let attack = ctx.battle_rules().param_i32(246, 4);
                if attack > 0 { ctx.apply_buff(side_idx, "magicAttack", attack); }
                let heal = (ctx.get_max_hp(side_idx) as f64 * (ctx.battle_rules().param_f64(65, 0.10) / divisor)).floor() as i32;
                if heal > 0 { ctx.heal(side_idx, heal); }
                ctx.add_log(format!("  [契约的形状-光合球] {pet_name} 入场，魔攻 +{}%，回复 {heal} HP", stat(attack)));
            }
            BallType::Net => {
                let cost = scaled(ctx.battle_rules().param_i32(461, 1));
                let hits = scaled(ctx.battle_rules().param_i32(463, 1));
                if cost > 0 { ctx.add_trait_buff(side_idx, "costReduction", cost); }
                if hits > 0 { ctx.add_trait_buff(side_idx, "hitCount", hits); }
                ctx.add_log(format!("  [契约的形状-网兜球{halved_suffix}] {pet_name} 入场，全技能能耗 -{cost}，连击技能 +{hits} 连击"));
            }
            BallType::Insulated => {
                let speed = scaled(ctx.battle_rules().param_i32(245, 50));
                if speed != 0 { ctx.add_trait_buff(side_idx, SPEED_FLAT_KEY, speed); }
                let poison = scaled(ctx.battle_rules().param_i32(465, 1));
                if poison > 0 { ctx.add_status(opp_idx, StatusType::Poison, poison); }
                ctx.add_log(format!("  [契约的形状-绝缘球] {pet_name} 入场，速度 +{speed}"));
                if poison > 0 { ctx.add_log(format!("（{opponent_name } 获得 {poison} 层中毒）"));}
            }
            BallType::SandWashing => {
                let speed = -scaled(ctx.battle_rules().param_i32(238, 40));
                let loss = scaled(ctx.battle_rules().param_i32(239, 4));
                let hits = -scaled(ctx.battle_rules().param_i32(240, 2));
                if speed != 0 { ctx.add_trait_buff(opp_idx, SPEED_FLAT_KEY, speed); }
                if loss > 0 { ctx.apply_buff(opp_idx, "defense", -loss); }
                if hits < 0 { ctx.add_trait_buff(opp_idx, "hitCount", hits); }
                ctx.add_log(format!("  [契约的形状-淘沙球] {pet_name} 入场，{opponent_name} 速度 {speed}、物防 -{}%、连击 {hits}", stat(loss)));
            }
            BallType::Transform => {
                let d = ctx.battle_rules().param_i32(247, 3);
                let m = ctx.battle_rules().param_i32(248, 3);
                if d > 0 { ctx.apply_buff(side_idx, "defense", d); }
                if m > 0 { ctx.apply_buff(side_idx, "magicDefense", m); }
                let meteor = scaled(ctx.battle_rules().param_i32(464, 1));
                if meteor > 0 { ctx.add_mark(opp_idx, MarkType::Meteor, meteor); }
                ctx.add_log(format!("  [契约的形状-变幻球] {pet_name} 入场，物防 +{}%、魔防 +{}%", stat(d), stat(m)));
                if meteor > 0 { ctx.add_log(format!("（{opponent_name } 获得 {meteor} 层星陨印记）"));}
            }
            BallType::DarkStar => {
                let steal = scaled(ctx.battle_rules().param_i32(662, 30));
                let loss = scaled(ctx.battle_rules().param_i32(250, 1));
                if steal > 0 { ctx.add_trait_buff(side_idx, VAMPIRISM_KEY, steal); }
                if loss > 0 { ctx.lose_energy(opp_idx, loss); }
                ctx.add_log(format!("  [契约的形状-暗星球{halved_suffix}] {pet_name} 入场，获得 {steal}% 吸血，{opponent_name} 失去 {loss} 能量"));
            }
            BallType::Bellicose => {
                let attack = ctx.battle_rules().param_i32(249, 4);
                let loss = scaled(ctx.battle_rules().param_i32(241, 4));
                if attack > 0 { ctx.apply_buff(side_idx, "attack", attack); }
                if loss > 0 { ctx.apply_buff(opp_idx, "magicDefense", -loss); }
                ctx.add_log(format!("  [契约的形状-好战球] {pet_name} 入场，物攻 +{}%，{opponent_name} 魔防 -{}%", stat(attack), stat(loss)));
            }
            BallType::None | BallType::LightCatching | BallType::Prism => {
                // 入口已处理，理论不可达
            }
        }
    }
}

impl Trait for QiYueDeXingZhuangTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side_idx: usize, pet_idx: usize, _entry_type: EntryType) {
        self.apply_ball_effect(ctx, side_idx, pet_idx, false, None);
    }

    /// 攻防速复合增益（普通/高级/国王球）：仅 attack/defense/speed 通道，
    /// 从 trait_buffs 读取对应 key 返回百分比（对齐 Flutter traitBuffMultiplier）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" && stat != "defense" && stat != "speed" {
            return 0.0;
        }
        for ball in ["普通球", "高级球", "国王球"] {
            if let Some(&stacks) = pet.trait_buffs.get(&format!("{KEY_PREFIX}{ball}")) {
                if stacks > 0 {
                    return Self::attack_defense_speed_pct(pet.parameter_rules(), ball, false).unwrap_or(0.0);
                }
            }
            if let Some(&stacks) = pet.trait_buffs.get(&format!("{KEY_PREFIX}{ball}{HALVED_SUFFIX}")) {
                if stacks > 0 {
                    return Self::attack_defense_speed_pct(pet.parameter_rules(), ball, true).unwrap_or(0.0);
                }
            }
        }
        0.0
    }

    /// 全技能威力固定值（美妙球 +20/halved +10）。
    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get(POWER_FLAT_KEY)
            .copied()
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;

    /// 构造对战状态：己方 1 只精灵（已配置咕噜球，最大生命 1000 / 当前 500），
    /// 对方 1 只精灵（未配置咕噜球）。固定数值便于用整数断言回复比例。
    fn make_state(ball: BallType) -> BattleState {
        let make_pet = |name: &str, ball: Option<BallType>| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ball_type: ball,
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 1000,
            current_hp: 500,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("星尘虫", Some(ball))],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("对手", None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    /// 光合球：入场回复 10% 最大生命（2026-09-15 按 Bwiki nrc 修正，原实现 9%）。
    #[test]
    fn test_photo_ball_heals_ten_percent_max_hp() {
        let mut state = make_state(BallType::Photo);
        let t = QiYueDeXingZhuangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert_eq!(
            state.sides[0].current_pet().current_hp, 600,
            "500 + 1000×10%（100）应为 600"
        );
    }

    /// 光合球经棱镜球减半：回复 5% 最大生命（原实现 4.5%）。
    #[test]
    fn test_photo_ball_halved_heals_five_percent() {
        let mut state = make_state(BallType::Photo);
        let t = QiYueDeXingZhuangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            // 直接以 halved=true + 指定球调用，绕开棱镜球随机选球（保证可复现）
            t.apply_ball_effect(&mut ctx, 0, 0, true, Some(BallType::Photo));
        }
        assert_eq!(
            state.sides[0].current_pet().current_hp, 550,
            "500 + 1000×5%（50）应为 550"
        );
    }

    #[test]
    fn versioned_insulated_ball_shares_preview_and_scales_odd_values() {
        let (mut ints, mut rates) = crate::parameters::tests::inputs();
        ints[245].1 = 75;
        ints[465].1 = 5;
        rates[244].1 = 2.0;
        let p = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
        let rules = crate::balance::sample("prism", 3, "", 0.0, 0).with_parameters(p).unwrap();
        let preview = crate::abilities::trait_speed_preview::trait_speed_bonus_preview_for_ball_with_rules(
            "契约的形状", "insulated", &rules);
        assert_eq!(preview[0].flat_value, Some(75));
        assert!(preview[0].description.contains("+75"));
        let mut state = make_state(BallType::Insulated);
        let mut ctx = EngineContext::new(&mut state, 0, 1).with_rules(&rules);
        QiYueDeXingZhuangTrait.apply_ball_effect(&mut ctx, 0, 0, true, Some(BallType::Insulated));
        assert_eq!(state.sides[0].current_pet().trait_buffs.get(SPEED_FLAT_KEY), Some(&37));
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Poison), 2);
    }

    #[test]
    fn prism_preserves_the_four_original_buff_arguments() {
        use crate::models::buff::{BuffKey, BuffType};
        for (ball, buff_type, expected) in [
            (BallType::Photo, BuffType::MagicAttack, 4),
            (BallType::Transform, BuffType::Defense, 3),
            (BallType::Transform, BuffType::MagicDefense, 3),
            (BallType::Bellicose, BuffType::Attack, 4),
        ] {
            let mut state = make_state(ball);
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            QiYueDeXingZhuangTrait.apply_ball_effect(&mut ctx, 0, 0, true, Some(ball));
            let key = BuffKey::Typed { buff_type, halved: false, source: None, from_trait: false };
            assert_eq!(state.sides[0].current_pet().buffs[&key].stacks, expected);
        }
    }
}
