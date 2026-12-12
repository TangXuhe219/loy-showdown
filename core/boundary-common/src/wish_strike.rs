//! 愿力冲击呈现视图（ADR-313 D1/D2/D3/D4 · FFI/WASM 同名同义单点）。
//!
//! ## 为什么需要
//!
//! 愿力冲击是**决策期授予技**（`runtime_skills_for_side` 末位追加），其伤害早已在
//! `preview_skill_damages_v2` 里算出，但两端浮窗此前都无法把它当作「一行技能」消费：
//! Android 按槽位索引写回 `skills`（末位无槽可落 ⇒ 静默丢弃），Web 行只有名/能耗。
//! 本模块把「该不该显示、显示哪个系别、两条伤害曲线、可用态、排除原因」收敛为**一个
//! 纯函数**，三端只渲染（L1-003 / L1-016）。
//!
//! ## 两条通道（互斥）
//!
//! - **确证通道（我方）**：[`WishStrikeInputs::confirmed`] —— 引擎/协议已确认「携带愿力
//!   强化 + 系别血脉」。系别取协议血脉优先、引擎配置兜底；两条伤害 =
//!   未应对（基础威力 80）+ 应对成功（对手使用状态技，威力 +150%，`counterStatus`）。
//! - **威胁投影（敌方）**：[`WishStrikeInputs::threat`] —— 敌方共鸣不可知（
//!   `0x131a f44.f8` 已证伪，CORR-RECOG-016），按「打我当前场上精灵伤害最高的系别」
//!   投影，标 `possible`。**不使用敌方血脉**（ADR-313 D5：可观测 ≠ 可呈现）。
//!
//! ## 观测升级（D3）
//!
//! 一旦观测到敌方实际施放愿力冲击（`7700012..7700020` / 应对版 `7700101..7700119`），
//! 调用方把系别放进 [`WishStrikeInputs::observed_element`] ⇒ `carried` 升级为
//! `observed`、`element_source = observed_cast`，不再走投影。
//!
//! ## 合规
//!
//! ✅ L1-003（判定下沉、UI 只渲染）/ L1-016（单点）/ L1-018（威力、应对倍率、次数冷却
//! 均取自引擎单一实现）/ L1-019（未知显式、不猜）/ L2-004（可脱离平台单测）。

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::resonance_type_key;
use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use battle_core::models::pet_battle_state::PetBattleState;

use crate::parse::type_multiplier;
use crate::preview;

/// 愿力冲击展示名（引擎 `BattleSkillSpec::willpower_strike` 同名；仅展示键，不参与计算）。
pub const WISH_STRIKE_NAME: &str = "愿力冲击";

/// 调用方给的事实（客户端只传观测，不传推导结果）。
#[derive(Debug, Clone, Default)]
pub struct WishStrikeInputs {
    /// 我方：协议血脉系别（creature `f47` → 元素名）。敌方**必须传 None**（D5）。
    pub blood_element: Option<String>,
    /// 我方：共鸣魔法名（队伍带入 / `0x132c f35` 协议）；None ⇒ 回落引擎侧配置。
    pub resonance: Option<String>,
    /// 敌方：已观测到首领化（同 entity 形态变更）⇒ 共鸣 = 进化之力 ⇒ 排除愿力强化。
    pub evolution_observed: bool,
    /// 敌方：已观测到光合治愈签名（回合末 ≈15% 最大生命回升）⇒ 排除（推定）。
    pub heal_observed: bool,
    /// 敌方：已观测到实际施放的愿力冲击系别（`wish_strike_dam_type` 解析结果）。
    pub observed_element: Option<String>,
    /// 并列随机种子（同一决策点内稳定：turn + side + 攻击方 instance_id）。
    pub tie_seed: u64,
}

impl WishStrikeInputs {
    /// 我方确证通道（协议血脉优先、配置兜底）。
    pub fn confirmed(blood_element: Option<String>, resonance: Option<String>) -> Self {
        Self { blood_element, resonance, ..Default::default() }
    }

    /// 敌方威胁投影（血脉不参与；只允许公开信息 + 排除证据）。
    pub fn threat(tie_seed: u64) -> Self {
        Self { tie_seed, ..Default::default() }
    }
}

/// 系别血脉候选（愿力强化 `target_blood_limit` = 1..18 ⇒ 只取 2..=18 的系别；
/// 排除首领 19 与奇遇血脉 20..=24）。元素名唯一源 = `lineup-code` 血脉表。
fn bloodline_elements() -> Vec<&'static str> {
    loy_showdown_lineup_code::tables::bloodline_table()
        .iter()
        .filter(|(id, _, _)| (2..=18).contains(id))
        .map(|(_, _, element)| *element)
        .collect()
}

/// 稳定伪随机（splitmix64 尾段）：同一 `seed` 恒返回同一值 ⇒ 同一决策点内不抖动。
fn stable_pick(seed: u64, count: usize) -> usize {
    if count <= 1 {
        return 0;
    }
    let mut z = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    (z % count as u64) as usize
}

fn base_stats_of(pet: &PetBattleState) -> damage_core::PetBaseStats {
    let b = &pet.spec.base_stats;
    damage_core::PetBaseStats::new(
        b.hp,
        b.attack,
        b.magic_attack,
        b.defense,
        b.magic_defense,
        b.speed,
    )
}

/// 该技能的伤害区间（未应对 / 应对成功）。未知侧逐变体枚举，已知侧单值。
///
/// 未知侧判定与 `preview_skill_damages_v2` 同口径：`home` 的对立侧 = 配置未知侧。
/// 枚举为空（快照未注入种族值）⇒ 退回单值，min = max = most。
fn damage_range(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skill: &BattleSkillSpec,
) -> (f64, f64, f64, f64) {
    let base = preview::one_skill(state, engine, attacker_side, attacker, defender, skill, None);
    let (mut min, mut max) = (base.hp_percent, base.hp_percent);
    let (mut cmin, mut cmax) = (base.counter_hp_percent, base.counter_hp_percent);
    let unknown_side = state.opponent_index(state.home_side_idx.unwrap_or(0));
    let mut variants: Vec<PetStatsSpec> = Vec::new();
    if attacker_side == unknown_side {
        for v in battle_core::engine::battle_engine::dedupe_stat_variants(
            battle_core::engine::battle_engine::enumerate_attacker_stat_variants(
                &base_stats_of(attacker),
                &attacker.spec.stats,
                std::slice::from_ref(&attacker.spec.trait_name),
                // ADR-341：按实战等级枚举（敌方降级精灵的面板区间随之下移）。
                attacker.battle_level(),
            ),
        ) {
            variants.push(v.stats);
        }
    } else {
        for v in battle_core::engine::battle_engine::dedupe_stat_variants(
            battle_core::engine::battle_engine::enumerate_defender_stat_variants(
                &base_stats_of(defender),
                &defender.spec.stats,
                std::slice::from_ref(&defender.spec.trait_name),
                // ADR-341：守方（可能是降级精灵）按其实战等级枚举面板区间。
                defender.battle_level(),
            ),
        ) {
            variants.push(v.stats);
        }
    }
    for stats in variants {
        let (mut a, mut d) = (attacker.clone(), defender.clone());
        if attacker_side == unknown_side {
            a.spec.stats = stats;
        } else {
            d.max_hp = stats.hp.max(1);
            d.spec.stats = stats;
        }
        let o = preview::one_skill(state, engine, attacker_side, &a, &d, skill, None);
        if o.hp_percent > 0.0 {
            min = min.min(o.hp_percent);
            max = max.max(o.hp_percent);
            cmin = cmin.min(o.counter_hp_percent);
            cmax = cmax.max(o.counter_hp_percent);
        }
    }
    (min, max, cmin, cmax)
}

/// 构建视图。`confirmed` = true 走确证通道（我方），false 走威胁投影（敌方）。
pub fn view(
    state: &BattleState,
    engine: &BattleEngine,
    side_idx: usize,
    confirmed: bool,
    inputs: &WishStrikeInputs,
) -> serde_json::Value {
    let side_idx = side_idx.min(1);
    let defender_side = state.opponent_index(side_idx);
    let Some(side) = state.sides.get(side_idx) else {
        return serde_json::json!({ "available": false, "reason": "no_side" });
    };
    let Some(attacker) = side.pets.get(side.current_idx) else {
        return serde_json::json!({ "available": false, "reason": "no_active_pet" });
    };
    let Some(defender) = state
        .sides
        .get(defender_side)
        .and_then(|s| s.pets.get(s.current_idx))
    else {
        return serde_json::json!({ "available": false, "reason": "no_defender" });
    };
    let index = battle_core::engine::runtime_skills_for_side(state, side_idx).len();

    // ── 携带态判定 ────────────────────────────────────────────────
    let (carried, element_source, element, usable, excluded_reason) = if confirmed {
        let resonance_raw = inputs
            .resonance
            .clone()
            .or_else(|| side.team_spec.resonance_magic.clone());
        let resonance_key = resonance_raw
            .as_deref()
            .map(resonance_type_key)
            .unwrap_or("unknown");
        if resonance_key != "willpower_enhance" {
            let reason = if resonance_key == "unknown" {
                "resonance_unknown"
            } else if resonance_key == "evolution_power" {
                "resonance_is_evolution_power"
            } else if resonance_key == "photosynthesis_heal" {
                "resonance_is_photosynthesis_heal"
            } else {
                "resonance_unknown"
            };
            ("excluded", "none", None, None, Some(reason))
        } else {
            // 血脉：协议优先（type 系别），配置兜底；首领/无血脉 ⇒ 排除（规则只对系别血脉生效）。
            let engine_type = attacker.spec.bloodline_type.as_deref();
            let (blood_type, element) = match inputs.blood_element.as_deref() {
                Some(el) if !el.is_empty() => ("type", Some(el.to_string())),
                _ => (
                    engine_type.unwrap_or("none"),
                    attacker.spec.bloodline_element.clone(),
                ),
            };
            if blood_type == "leader" {
                ("excluded", "none", None, None, Some("leader_bloodline"))
            } else if blood_type != "type" || element.is_none() {
                ("excluded", "none", None, None, Some("no_bloodline"))
            } else {
                let from_protocol = inputs
                    .blood_element
                    .as_deref()
                    .map(|e| !e.is_empty())
                    .unwrap_or(false);
                // 可用态只在「引擎侧真有该共鸣」时可判（次数/冷却）；仅协议给出时未知。
                let engine_has = side
                    .team_spec
                    .resonance_magic
                    .as_deref()
                    .map(|r| resonance_type_key(r) == "willpower_enhance")
                    .unwrap_or(false);
                let usable = if engine_has {
                    Some(side.resonance_uses_left > 0 && side.resonance_cooldown <= 0)
                } else {
                    None
                };
                (
                    "confirmed",
                    if from_protocol { "protocol_blood" } else { "config_blood" },
                    element,
                    usable,
                    None,
                )
            }
        }
    } else if inputs.evolution_observed {
        // 敌方已观测首领化 ⇒ 共鸣 = 进化之力（一队一种）⇒ 排除愿力强化（硬证据）。
        ("excluded", "none", None, None, Some("resonance_is_evolution_power"))
    } else if inputs.heal_observed {
        ("excluded", "none", None, None, Some("resonance_is_photosynthesis_heal"))
    } else if let Some(observed) = inputs.observed_element.as_deref().filter(|e| !e.is_empty()) {
        // 观测升级：对手自己打出来的系别 = 可呈现事实（D3）。
        ("observed", "observed_cast", Some(observed.to_string()), None, None)
    } else {
        // 威胁投影：只取「打我当前场上伤害最高」的系别（并列按 seed 稳定随机）。
        let candidates = bloodline_elements();
        let mut best_mult = 0.0f64;
        let mut best: Vec<(&'static str, i32, f64, f64)> = Vec::new();
        for el in candidates {
            let mult = type_multiplier(el, &defender.spec.types);
            if mult <= 0.0 {
                continue;
            }
            if mult > best_mult + 1e-9 {
                best_mult = mult;
                best.clear();
            }
            if (mult - best_mult).abs() <= 1e-9 {
                let spec = BattleSkillSpec::willpower_strike(
                    "resonance_willpower_strike".to_string(),
                    el,
                    attacker.spec.stats.attack,
                    attacker.spec.stats.magic_attack,
                );
                let o = preview::one_skill(state, engine, side_idx, attacker, &defender, &spec, None);
                best.push((el, o.damage, o.hp_percent, o.counter_hp_percent));
            }
        }
        let top_damage = best.iter().map(|(_, d, _, _)| *d).max().unwrap_or(0);
        let tied: Vec<usize> = best
            .iter()
            .enumerate()
            .filter(|(_, (_, d, _, _))| *d == top_damage)
            .map(|(i, _)| i)
            .collect();
        let pick = tied.get(stable_pick(inputs.tie_seed, tied.len())).copied().unwrap_or(0);
        let chosen = best.get(pick).map(|(el, _, _, _)| *el);
        match chosen {
            Some(el) => ("possible", "counter_projection", Some(el.to_string()), None, None),
            None => ("excluded", "none", None, None, Some("no_candidate")),
        }
    };

    let Some(element) = element else {
        return serde_json::json!({
            "side": side_idx,
            "available": false,
            "index": index,
            "carried": carried,
            "element_source": element_source,
            "excluded_reason": excluded_reason,
        });
    };

    // ── 伤害（两条曲线 + 区间）──────────────────────────────────
    let spec = BattleSkillSpec::willpower_strike(
        "resonance_willpower_strike".to_string(),
        &element,
        attacker.spec.stats.attack,
        attacker.spec.stats.magic_attack,
    );
    let most = preview::one_skill(state, engine, side_idx, attacker, &defender, &spec, None);
    let (min, max, cmin, cmax) = damage_range(state, engine, side_idx, attacker, &defender, &spec);

    serde_json::json!({
        "side": side_idx,
        "available": true,
        "index": index,
        "name": WISH_STRIKE_NAME,
        "power": spec.power,
        "energy_cost": spec.energy_cost,
        "type": element,
        "category": spec.category,
        "carried": carried,
        "element_source": element_source,
        "excluded_reason": excluded_reason,
        "usable": usable,
        // ★ ADR-451 修正（2026-12-03 用户口径）：共鸣冷却/剩余次数由引擎直出，
        // 供前端在「冷却中」灰显愿力格（灰显 = 真在冷却，不是所有技能恒定灰）。
        // 只在引擎可用态已知（usable=Some）时给值；None ⇒ null，消费端不得据此灰显/隐藏。
        "resonance_uses_left": usable.map(|_| side.resonance_uses_left),
        "resonance_cooldown": usable.map(|_| side.resonance_cooldown),
        "assumed": !confirmed,
        "damage": most.damage,
        "hp_percent": most.hp_percent,
        "hp_percent_min": (min * 10.0).round() / 10.0,
        "hp_percent_max": (max * 10.0).round() / 10.0,
        "counter_damage": most.counter_damage,
        "counter_hp_percent": most.counter_hp_percent,
        "counter_hp_percent_min": (cmin * 10.0).round() / 10.0,
        "counter_hp_percent_max": (cmax * 10.0).round() / 10.0,
        "counter_condition": "opponent_status_skill",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_state::BattleSide;

    fn make_pet(name: &str, instance_id: i32, types: &[&str], hp: i32) -> PetBattleState {
        let stats = PetStatsSpec {
            hp,
            attack: 120,
            magic_attack: 80,
            defense: 100,
            magic_defense: 100,
            speed: 90,
        };
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                types: types.iter().map(|t| t.to_string()).collect(),
                stats: stats.clone(),
                skills: vec![BattleSkillSpec {
                    name: "撞击".to_string(),
                    r#type: "normal".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                }],
                ..Default::default()
            },
            instance_id,
            max_hp: hp,
            current_hp: hp,
            ..Default::default()
        }
    }

    fn make_state() -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("己方", 1, &["grass"], 300)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", 2, &["fire"], 320)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn engine() -> BattleEngine {
        BattleEngine::new(None, None, crate::parse::type_multiplier)
    }

    #[test]
    fn stable_pick_is_deterministic_and_in_range() {
        for seed in [0u64, 1, 42, u64::MAX] {
            let a = stable_pick(seed, 5);
            let b = stable_pick(seed, 5);
            assert_eq!(a, b, "同 seed 必须稳定（同一决策点不抖动）");
            assert!(a < 5);
        }
        assert_eq!(stable_pick(7, 1), 0, "单候选恒 0");
        assert_eq!(stable_pick(7, 0), 0, "空候选不 panic");
    }

    #[test]
    fn bloodline_elements_cover_type_bloodlines_only() {
        let els = bloodline_elements();
        assert_eq!(els.len(), 17, "17 个系别血脉（2..=18）");
        assert!(els.contains(&"fire"));
        assert!(!els.contains(&"leader"), "首领血脉不参与投影（愿力强化不生效）");
        assert!(!els.contains(&"polluted"), "奇遇血脉不参与投影");
    }

    /// 我方确证通道：携带愿力强化 + 系别血脉 ⇒ 两条伤害曲线（应对 = 威力 +150%）。
    #[test]
    fn confirmed_our_side_has_two_damage_curves() {
        let mut state = make_state();
        state.sides[0].team_spec.resonance_magic = Some("愿力强化".into());
        state.sides[0].resonance_uses_left = 2;
        {
            let pet = state.sides[0].current_pet_mut();
            pet.spec.bloodline_type = Some("type".into());
            pet.spec.bloodline_element = Some("fire".into());
        }
        let inputs = WishStrikeInputs::confirmed(Some("fire".into()), Some("愿力强化".into()));
        let v = view(&state, &engine(), 0, true, &inputs);
        assert_eq!(v["available"], true);
        assert_eq!(v["carried"], "confirmed");
        assert_eq!(v["element_source"], "protocol_blood");
        assert_eq!(v["type"], "fire");
        assert_eq!(v["usable"], true);
        let base = v["hp_percent"].as_f64().unwrap_or(0.0);
        let counter = v["counter_hp_percent"].as_f64().unwrap_or(0.0);
        assert!(base > 0.0, "未应对伤害应 > 0（实际 {base}）");
        assert!(
            counter > base * 1.8,
            "应对成功 = 威力 +150%（约 2.5 倍），实际 base={base} counter={counter}"
        );
        assert_eq!(v["counter_condition"], "opponent_status_skill");
    }

    /// 首领血脉 / 无血脉 / 共鸣不是愿力强化 ⇒ 显式排除（不静默消失）。
    #[test]
    fn confirmed_exclusions_are_explicit() {
        let mut state = make_state();
        state.sides[0].team_spec.resonance_magic = Some("愿力强化".into());
        {
            let pet = state.sides[0].current_pet_mut();
            pet.spec.bloodline_type = Some("leader".into());
        }
        let v = view(&state, &engine(), 0, true, &WishStrikeInputs::default());
        assert_eq!(v["available"], false);
        assert_eq!(v["excluded_reason"], "leader_bloodline");

        let mut state2 = make_state();
        state2.sides[0].team_spec.resonance_magic = Some("进化之力".into());
        {
            let pet = state2.sides[0].current_pet_mut();
            pet.spec.bloodline_type = Some("type".into());
            pet.spec.bloodline_element = Some("fire".into());
        }
        let v2 = view(&state2, &engine(), 0, true, &WishStrikeInputs::default());
        assert_eq!(v2["excluded_reason"], "resonance_is_evolution_power");

        // 协议给了血脉但共鸣未知（引擎也无）⇒ 不冒充已确认
        let state3 = make_state();
        let v3 = view(&state3, &engine(), 0, true, &WishStrikeInputs::confirmed(Some("fire".into()), None));
        assert_eq!(v3["excluded_reason"], "resonance_unknown");
    }

    /// 敌方威胁投影：系别必须能克制我方当前场上（grass ⇒ 2x），且同 seed 稳定。
    #[test]
    fn threat_picks_counter_element_and_is_stable() {
        let state = make_state();
        let eng = engine();
        let inputs = WishStrikeInputs::threat(12345);
        let a = view(&state, &eng, 1, false, &inputs);
        let b = view(&state, &eng, 1, false, &inputs);
        assert_eq!(a["available"], true);
        assert_eq!(a["carried"], "possible");
        assert_eq!(a["element_source"], "counter_projection");
        assert_eq!(a["usable"], serde_json::Value::Null, "敌方可否使用未知");
        let element = a["type"].as_str().unwrap_or("");
        assert_eq!(a, b, "同一决策点内多次刷新必须一致（不抖动）");
        assert!(
            (type_multiplier(element, &state.sides[0].current_pet().spec.types) - 2.0).abs() < 1e-9,
            "投影系别必须克制我方当前场上（实际 {element}）"
        );
        assert!(a["hp_percent"].as_f64().unwrap_or(0.0) > 0.0);
    }

    /// 敌方排除证据：首领化（硬）/ 光合治愈（推定）⇒ 不出投影行。
    #[test]
    fn threat_exclusions() {
        let state = make_state();
        let eng = engine();
        let mut evo = WishStrikeInputs::threat(1);
        evo.evolution_observed = true;
        let v = view(&state, &eng, 1, false, &evo);
        assert_eq!(v["available"], false);
        assert_eq!(v["excluded_reason"], "resonance_is_evolution_power");

        let mut heal = WishStrikeInputs::threat(1);
        heal.heal_observed = true;
        let v2 = view(&state, &eng, 1, false, &heal);
        assert_eq!(v2["excluded_reason"], "resonance_is_photosynthesis_heal");
    }

    /// 观测升级：对手实际打出的系别 ⇒ 不再投影（observed / observed_cast）。
    #[test]
    fn observed_cast_upgrades_projection() {
        let state = make_state();
        let mut inputs = WishStrikeInputs::threat(999);
        inputs.observed_element = Some("water".into());
        let v = view(&state, &engine(), 1, false, &inputs);
        assert_eq!(v["carried"], "observed");
        assert_eq!(v["element_source"], "observed_cast");
        assert_eq!(v["type"], "water");
    }
}
