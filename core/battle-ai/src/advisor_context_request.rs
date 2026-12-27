//! 会话态 → LLM 军师上下文分块请求组装器（B/C/D/F 的引擎侧；ADR-071 D3 单点实现）。
//!
//! 2026-10-04 由 `core/wasm` 的 `advisor_context_extract` 下沉（L1-016 单源）：wasm 与
//! FFI 两个绑定层共用同一提取逻辑（Android 经 FFI JSON 通道消费，ADR-071 Android
//! `[PENDING]` 能力层补齐）。会话依赖抽象为三参数（state / battle_log / enemy_model），
//! 不依赖任何绑定层会话结构——保持纯逻辑可独立单测（L2-004）。

use crate::enemy_model::{EnemyModel, TacticalStyle};
use crate::llm_context::{
    BenchPet, Chain, DynamicInput, LlmContextRequest, Mode, PetDynamic, PetSlice, Provenance,
    RevealedInfo, SkillSlice, StatsSlice,
};
use battle_core::calibration::{
    CalibratedBattleState, CalibrationProvenance, FieldSource, SideCalibrationProvenance,
    StateCalibrationView,
};
use battle_core::engine::BattleEngine;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::buff::BuffPolarity;
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::models::snapshot::{buff_key_str, status_type_str, weather_str};
use battle_core::models::battle_state::BattleState;
use std::collections::BTreeMap;

/// 军师上下文组装入参（绑定层方言无关：wasm 经 serde-wasm-bindgen、FFI 经 JSON 解析）。
///
/// 只有**调用方已持有**的会话外语料从这里传入（协议行文 / 已揭示信息 / 环境统计 /
/// 最近一次建议）；引擎会话态（B/C/D/F 的引擎侧）一律由 Rust 直接提取——禁止前端
/// 拼装上下文（V42 跨窗口径 / ADR-071 D3）。
#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct AdvisorContextRequestInput {
    /// 敌方配置来源："seed_default"（默认·推测补全）| "protocol"（协议/手动确认真值）。
    pub enemy_config_source: String,
    /// 参与档位："explain"（默认）/ "deep"（S3 深度参与 opt-in）。
    pub mode: String,
    /// 深度档先验注入开关（D2：默认 false = MCTS/value_net 先验不进上下文）。
    pub include_engine_prior: bool,
    /// E 块：最近一次 `session_advice()` 输出（透传避免重算）。
    pub engine_advice: Option<serde_json::Value>,
    /// F 块覆写（缺省用会话 `enemy_model` 后验构造）。
    pub opponent_prior: Option<serde_json::Value>,
    /// 已揭示敌方技能名（协议 0x1324 真值 / 手动记录揭示集）。
    pub revealed_skills: Vec<String>,
    /// 已揭示敌方特性名。
    pub revealed_traits: Vec<String>,
    /// 热门配置（`{ 精灵名: {…} }`；环境统计先验，非真值）。
    pub popular_builds: Option<serde_json::Value>,
    /// 协议行动行文（V42c 中文行文；非空则优先于引擎 battle_log，来源 = Protocol）。
    pub history_lines: Vec<String>,
    /// D 块行数上限（F-99 文档瘦身：24→12 行，约 4~6 回合；更早历史边际价值递减）。
    pub max_history: usize,
    /// RM-LINEUP-007 B：我方队卡剧本原文（`team_gamescript/v1` 原始 JSON；缺省不渲染）。
    pub my_gamescript: Option<String>,
}

impl Default for AdvisorContextRequestInput {
    fn default() -> Self {
        Self {
            enemy_config_source: "seed_default".to_string(),
            mode: "explain".to_string(),
            include_engine_prior: false,
            engine_advice: None,
            opponent_prior: None,
            revealed_skills: Vec::new(),
            revealed_traits: Vec::new(),
            popular_builds: None,
            history_lines: Vec::new(),
            max_history: 12,
            my_gamescript: None,
        }
    }
}

/// 从会话态组装 LlmContextRequest（B/C/D/F 引擎侧提取 + 档位分流）。
///
/// [deep_preview_json] / [enemy_preview_json]：深度档双侧伤害预览（调用方**先于会话锁**
/// 取得——preview 自持锁，与本函数调用方的锁不可重入）；explain 档传空串。
pub fn build_session_request(
    state: &BattleState,
    battle_log: &[String],
    enemy_model: &EnemyModel,
    inp: &AdvisorContextRequestInput,
    deep_preview_json: &str,
    enemy_preview_json: &str,
) -> LlmContextRequest {
    build_session_request_inner(
        state,
        None,
        None,
        battle_log,
        enemy_model,
        inp,
        deep_preview_json,
        enemy_preview_json,
    )
}

/// 带引擎的上下文组装：深度档合法动作能耗用 effective 值（与合法性闸同源，ADR-459 P1-3）。
pub fn build_session_request_with_engine(
    state: &BattleState,
    engine: &BattleEngine,
    battle_log: &[String],
    enemy_model: &EnemyModel,
    inp: &AdvisorContextRequestInput,
    deep_preview_json: &str,
    enemy_preview_json: &str,
) -> LlmContextRequest {
    build_session_request_inner(
        state,
        None,
        Some(engine),
        battle_log,
        enemy_model,
        inp,
        deep_preview_json,
        enemy_preview_json,
    )
}

/// **ADR-497**：从校准态组装 LlmContextRequest（军师 LLM 讲解档 / 深度档统一入口）。
///
/// 与旧 [`build_session_request`] 的差异 = 额外携带 `calibration`（逐字段来源）：
/// - C 块动态局面按**字段级表面来源**渲染（协议已校准 / 引擎推演），不再拿
///   `enemy_config_source`（配置来源）冒充动态状态来源；
/// - `Blocks.state_calibration` 机器可读输出同一份来源视图。
pub fn build_session_request_with_calibration(
    calibrated: &CalibratedBattleState,
    battle_log: &[String],
    enemy_model: &EnemyModel,
    inp: &AdvisorContextRequestInput,
    deep_preview_json: &str,
    enemy_preview_json: &str,
) -> LlmContextRequest {
    build_session_request_inner(
        &calibrated.state,
        Some(&calibrated.provenance),
        None,
        battle_log,
        enemy_model,
        inp,
        deep_preview_json,
        enemy_preview_json,
    )
}

/// 校准态 + 引擎的上下文组装（wasm/FFI 生产入口：provenance 与 effective 能耗同时生效）。
pub fn build_session_request_with_calibration_and_engine(
    calibrated: &CalibratedBattleState,
    engine: &BattleEngine,
    battle_log: &[String],
    enemy_model: &EnemyModel,
    inp: &AdvisorContextRequestInput,
    deep_preview_json: &str,
    enemy_preview_json: &str,
) -> LlmContextRequest {
    build_session_request_inner(
        &calibrated.state,
        Some(&calibrated.provenance),
        Some(engine),
        battle_log,
        enemy_model,
        inp,
        deep_preview_json,
        enemy_preview_json,
    )
}

fn summarize_enemy_dynamic_source(
    view: &StateCalibrationView,
    fallback: Provenance,
) -> Provenance {
    let fields = [
        view.enemy_active.active,
        view.enemy_active.hp,
        view.enemy_active.energy,
        view.enemy_active.fainted,
    ];
    if fields.iter().all(|s| *s == FieldSource::Protocol) {
        Provenance::Protocol
    } else if fields.iter().all(|s| *s == FieldSource::Engine) {
        Provenance::Engine
    } else if fields.iter().any(|s| *s == FieldSource::Protocol) {
        Provenance::Mixed
    } else {
        fallback
    }
}

fn build_session_request_inner(
    state: &BattleState,
    calibration: Option<&CalibrationProvenance>,
    engine: Option<&BattleEngine>,
    battle_log: &[String],
    enemy_model: &EnemyModel,
    inp: &AdvisorContextRequestInput,
    deep_preview_json: &str,
    enemy_preview_json: &str,
) -> LlmContextRequest {
    let enemy_source = match inp.enemy_config_source.as_str() {
        "protocol" => Provenance::Protocol,
        _ => Provenance::SeedDefault,
    };
    let popular_of = |name: &str| {
        inp.popular_builds
            .as_ref()
            .and_then(|m| m.get(name).cloned())
    };

    let (my_side, enemy_side) = (&state.sides[0], &state.sides[1]);
    let my_team: Vec<PetSlice> = my_side
        .pets
        .iter()
        .filter(|p| !p.is_placeholder)
        .map(|p| pet_slice(p, Provenance::Engine, &popular_of))
        .collect();
    // F-111：敌方未揭示技能先验（参考使用率，剔除已知/已揭示；内嵌/热更先验表，无网关依赖）。
    // `skill_prior_for` 返回 Top-K **配置组**（每组=一套 4 技）——取各组技能并集按组序
    // 去重，剔除已知后截前 4。
    let revealed: std::collections::HashSet<&str> = inp
        .revealed_skills
        .iter()
        .map(|s| s.as_str())
        .collect();
    // ADR-141 / ADR-534：热更先验优先（完整先验包 > 热更先验表 > 内嵌使用率表），
    // 纯内存读、无网关依赖；热更先验表安装后下一回合即生效。
    let prior_db = crate::perception::belief::BuildPriorDB::current();
    let enemy_team: Vec<PetSlice> = enemy_side
        .pets
        .iter()
        .filter(|p| !p.is_placeholder)
        .map(|p| {
            let db = prior_db.as_deref();
            let prior = db.and_then(|db| {
                let mut exclude: std::collections::HashSet<&str> = revealed.clone();
                for s in &p.spec.skills {
                    exclude.insert(s.name.as_str());
                }
                db.prior_skill_hints(&p.spec.name, &exclude, 4)
            });
            let prior_build = db.and_then(|db| db.prior_build_hints(&p.spec.name));
            pet_slice_with_prior(p, enemy_source, &popular_of, prior, prior_build)
        })
        .collect();

    let weather_label = weather_str(state.weather);
    // ADR-497：校准视图（双方在场宠逐字段来源）；缺省 None = 旧调用方兼容路径。
    let calibration_view = calibration.map(|p| p.view(my_side.current_idx, enemy_side.current_idx));
    // `DynamicInput.enemy_state_source` 保留为兼容摘要：有校准时按实际动态字段汇总
    // （绝不再拿配置来源冒充 dynamic 来源）；无校准时回退旧口径。
    let enemy_state_source = match calibration_view.as_ref() {
        Some(view) => summarize_enemy_dynamic_source(view, enemy_source),
        None => enemy_source,
    };
    let dynamic = DynamicInput {
        turn: state.turn,
        weather: (weather_label != "none").then(|| weather_label.to_string()),
        weather_turns: state.weather_turns,
        my_active: pet_dynamic(&my_side.pets[my_side.current_idx], state.turn),
        enemy_active: pet_dynamic(&enemy_side.pets[enemy_side.current_idx], state.turn),
        my_bench: bench(
            &my_side.pets,
            my_side.current_idx,
            calibration.map(|c| &c.my),
        ),
        enemy_bench: bench(
            &enemy_side.pets,
            enemy_side.current_idx,
            calibration.map(|c| &c.enemy),
        ),
        my_lives: my_side.lives,
        enemy_lives: enemy_side.lives,
        revealed: RevealedInfo {
            enemy_skills_seen: inp.revealed_skills.clone(),
            enemy_traits_revealed: inp.revealed_traits.clone(),
        },
        enemy_state_source,
    };

    // D 块：协议行文优先（同窗口显式传入），否则引擎战报尾部。
    let (history, history_source) = if inp.history_lines.is_empty() {
        let start = battle_log.len().saturating_sub(inp.max_history);
        (battle_log[start..].to_vec(), Provenance::Engine)
    } else {
        let start = inp.history_lines.len().saturating_sub(inp.max_history);
        (
            inp.history_lines[start..].to_vec(),
            Provenance::Protocol,
        )
    };

    // F 块：覆写优先，否则会话敌方博弈模型后验（TacticalStyle::ALL 同序）。
    let opponent_prior = inp.opponent_prior.clone().or_else(|| {
        let mut styles: Vec<(String, f64)> = TacticalStyle::ALL
            .iter()
            .zip(enemy_model.posterior().iter())
            .map(|(s, &p)| (s.label().to_string(), (p * 10000.0).round() / 10000.0))
            .collect();
        styles.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let rows: Vec<serde_json::Value> = styles
            .into_iter()
            .map(|(label, p)| serde_json::json!({ "style": label, "probability": p }))
            .collect();
        Some(serde_json::json!({
            "source": "engine_enemy_model",
            "observed_turns": enemy_model.observed_turns(),
            "styles": rows,
        }))
    });

    // P 块：我方队卡剧本（用户手写先验；只读我方技能 id → 名称，不碰隐藏真值）。
    let my_plan = inp
        .my_gamescript
        .as_deref()
        .and_then(|raw| crate::team_plan::parse_team_plan(raw, Some(state)));

    // E 块档位分流（D2）：讲解档 = 建议全量；深度档 = 事实层必供 + 先验仅显式注入。
    let (mode, engine_eval, fact_layer, prior_layer) = if inp.mode == "deep" {
        let mut legal = crate::deep_advisor::legal_actions(state, 0);
        if let Some(engine) = engine {
            crate::deep_advisor::apply_effective_energy_costs(&mut legal, state, engine, 0);
        }
        let preview = serde_json::from_str::<serde_json::Value>(deep_preview_json)
            .unwrap_or(serde_json::Value::Null);
        let enemy_preview = serde_json::from_str::<serde_json::Value>(enemy_preview_json)
            .unwrap_or(serde_json::Value::Null);
        // K 段快照（ADR-071 §51 事实层「击杀线」补齐）：与 value_net K 段同源
        // （battle-core 单点实现），G 指令禁止 LLM 自行推算数值 ⇒ 击杀回合/竞赛差
        // 必须显式给出。我方视角（side 0）。
        let kill_race = battle_core::state_encoder::StateEncoder::kill_race_snapshot(state, 0);
        let mut kr = serde_json::to_value(&kill_race).unwrap_or(serde_json::Value::Null);
        if let Some(obj) = kr.as_object_mut() {
            obj.insert(
                "kill_race_margin_turns".into(),
                match kill_race.kill_race_margin_turns() {
                    Some(m) => serde_json::json!(m),
                    None => serde_json::Value::Null,
                },
            );
            obj.insert(
                "backup_margin_turns".into(),
                match kill_race.backup_margin_turns() {
                    Some(m) => serde_json::json!(m),
                    None => serde_json::Value::Null,
                },
            );
        }
        let fact = serde_json::json!({
            // ADR-421 P2（2026-11-28）：深度档瘦身投影——prefill 是延迟主因（13~15K tokens），
            // 预览/动作里的默认值字段（全零 counter_*、三胞胎 hp_percent、空 note、false 标记）
            // 对决策无信息量却占体量；投影只保留决策必需字段与**非默认值**。
            "legal_actions": slim_legal_actions(&legal),
            "static_damage_preview_vs_enemy_active": slim_preview(&preview),
            "enemy_damage_preview_vs_my_active": slim_preview(&enemy_preview),
            "kill_race": kr,
        });
        let prior = if inp.include_engine_prior {
            inp.engine_advice.clone()
        } else {
            None
        };
        (Mode::Deep, None, Some(fact), prior)
    } else {
        (Mode::Explain, inp.engine_advice.clone(), None, None)
    };

    LlmContextRequest {
        chain: Chain::InBattle,
        mode,
        my_team,
        enemy_team,
        // F-99（2026-10-16 文档瘦身）：在场宠名单（双方各一）——B 块材料分级注入判据
        //（在场宠保留技能材料；后备宠省略材料文本）。
        active_pet_names: vec![
            my_side
                .pets
                .get(my_side.current_idx)
                .map(|p| p.spec.name.clone())
                .unwrap_or_default(),
            enemy_side
                .pets
                .get(enemy_side.current_idx)
                .map(|p| p.spec.name.clone())
                .unwrap_or_default(),
        ]
        .into_iter()
        .filter(|n| !n.is_empty())
        .collect(),
        dynamic: Some(dynamic),
        history,
        history_source: Some(history_source),
        engine_eval,
        fact_layer,
        prior_layer,
        opponent_prior,
        plan: my_plan,
        // ADR-487 Batch C：信念快照由宿主（wasm/FFI）在组装后附加；此处缺省不渲染。
        belief_snapshot: None,
        trait_materials: BTreeMap::new(),
        skill_materials: BTreeMap::new(),
        trait_tags: BTreeMap::new(),
        skill_tags: BTreeMap::new(),
        state_calibration: calibration_view,
    }
}

fn pet_slice(
    pet: &PetBattleState,
    config_source: Provenance,
    popular_of: &dyn Fn(&str) -> Option<serde_json::Value>,
) -> PetSlice {
    pet_slice_with_prior(pet, config_source, popular_of, None, None)
}

/// F-111（2026-10-16 用户拍板）：[prior_skills] = 敌方**未揭示技能先验**——参考使用率
/// top-N（`BuildPriorDB::current`：先验包/热更先验表/内嵌表，不依赖网关），剔除该宠当前
/// 已知技能与调用方传入的已揭示集。仅敌方侧填充（我方配置已知，无先验必要）。
/// [prior_build]（ADR-534）：参考配装先验（常见性格/天分，非真值）。
fn pet_slice_with_prior(
    pet: &PetBattleState,
    config_source: Provenance,
    popular_of: &dyn Fn(&str) -> Option<serde_json::Value>,
    prior_skills: Option<Vec<String>>,
    prior_build: Option<Vec<String>>,
) -> PetSlice {
    let spec = &pet.spec;
    PetSlice {
        name: spec.name.clone(),
        form_name: None,
        types: spec.types.clone(),
        trait_name: spec.trait_name.clone(),
        base_stats: StatsSlice {
            hp: spec.stats.hp,
            attack: spec.stats.attack,
            magic_attack: spec.stats.magic_attack,
            defense: spec.stats.defense,
            magic_defense: spec.stats.magic_defense,
            speed: spec.stats.speed,
        },
        config_source,
        skills: spec.skills.iter().map(skill_slice).collect(),
        popular: popular_of(&spec.name),
        prior_skills,
        prior_build,
    }
}

fn skill_slice(sk: &BattleSkillSpec) -> SkillSlice {
    SkillSlice {
        name: sk.name.clone(),
        type_: sk.r#type.clone(),
        power: sk.power,
        energy_cost: sk.energy_cost,
        priority: sk.priority,
        transmission: sk.transmission,
        has_additional_effects: sk.has_additional_effects,
        material: None,
    }
}

fn pet_dynamic(pet: &PetBattleState, turn: i32) -> PetDynamic {
    let statuses: Vec<String> = pet
        .status_effects
        .iter()
        .map(|s| format!("{}×{}", status_type_str(s.r#type), s.stacks))
        .collect();
    // 增减益合并（临时 + 永久 + 永久减益），BTreeMap 排序保确定性。
    let mut merged: BTreeMap<String, (BuffPolarity, i32)> = BTreeMap::new();
    let mut push = |map: &std::collections::HashMap<
        battle_core::models::buff::BuffKey,
        battle_core::models::buff::BuffEntry,
    >| {
        for (k, e) in map {
            merged.insert(buff_key_str(k), (e.polarity, e.stacks));
        }
    };
    push(&pet.buffs);
    push(&pet.permanent_buffs);
    push(&pet.permanent_debuffs);
    let buffs: Vec<String> = merged
        .into_iter()
        .map(|(k, (polarity, stacks))| {
            let sign = match polarity {
                BuffPolarity::Negative => "-",
                _ => "+",
            };
            format!("{k}{sign}{stacks}")
        })
        .collect();
    let slot_names: Vec<String> = if pet.skill_slot_order.is_empty() {
        pet.spec.skills.iter().map(|s| s.name.clone()).collect()
    } else {
        pet.skill_slot_order
            .iter()
            .filter_map(|&idx| pet.spec.skills.get(idx as usize).map(|s| s.name.clone()))
            .collect()
    };
    let mut cooldowns: Vec<(String, i32)> = pet
        .skill_cooldowns
        .iter()
        .map(|(n, t)| (n.clone(), *t))
        .collect();
    cooldowns.sort();
    // 特性累积层数（超级电池/蓄电池/专注力…）：旧 PetDynamic 只带 statuses/buffs，
    // 特性层数对纯 LLM 完全不可见（2026-12-26 反馈）。过滤内部标记键（`_activeSwitchEntry` 等），
    // BTreeMap 排序保确定性。
    let trait_buffs: Vec<String> = {
        let mut items: Vec<String> = pet
            .trait_buffs
            .iter()
            .filter(|(k, v)| **v > 0 && !k.starts_with('_'))
            .map(|(k, v)| format!("{k}×{v}"))
            .collect();
        items.sort();
        items
    };
    // 技能永久覆写（落雷等入场成长）：对纯 LLM 可见，避免只看到图鉴基础威力。
    let mut skill_overrides: Vec<String> = pet
        .skill_overrides
        .iter()
        .filter_map(|(name, ov)| {
            let mut parts: Vec<String> = Vec::new();
            if ov.power_delta != 0 {
                parts.push(format!("威力{:+}", ov.power_delta));
            }
            if ov.cost_delta != 0 {
                parts.push(format!("能耗{:+}", ov.cost_delta));
            }
            if (ov.power_multiplier - 1.0).abs() > 1e-9 {
                parts.push(format!("威力×{}", ov.power_multiplier));
            }
            (!parts.is_empty()).then(|| format!("{name} {}", parts.join("/")))
        })
        .collect();
    skill_overrides.sort();
    // 迸发入场窗口（电弧等本次使用会带 +固定威力；与 SkillPhaseResolver::burst_active_for 同判据）。
    let burst_extend = if pet.trait_buffs.get("连续负荷").copied() == Some(1) {
        1
    } else {
        0
    };
    let burst_window =
        pet.burst_entry_turn >= 0 && turn <= pet.burst_entry_turn + burst_extend;
    PetDynamic {
        hp: pet.current_hp,
        max_hp: pet.max_hp,
        energy: pet.energy,
        fainted: pet.fainted,
        statuses,
        buffs,
        skill_slot_order: slot_names,
        cooldowns,
        trait_buffs,
        skill_overrides,
        burst_window,
    }
}

fn bench(
    pets: &[PetBattleState],
    current_idx: usize,
    provenance: Option<&SideCalibrationProvenance>,
) -> Vec<BenchPet> {
    pets.iter()
        .enumerate()
        .filter(|(i, p)| *i != current_idx && !p.is_placeholder)
        .map(|(idx, p)| BenchPet {
            name: p.spec.name.clone(),
            hp_percent: if p.max_hp > 0 {
                p.current_hp * 100 / p.max_hp
            } else {
                0
            },
            fainted: p.fainted,
            statuses: p
                .status_effects
                .iter()
                .map(|s| status_type_str(s.r#type).to_string())
                .collect(),
            hp_source: provenance.and_then(|p| p.pets.get(idx)).map(|p| p.hp),
            fainted_source: provenance
                .and_then(|p| p.pets.get(idx))
                .map(|p| p.fainted),
        })
        .collect()
}

// ══════════════════════ 深度档事实层瘦身投影（ADR-421 P2） ══════════════════════
//
// 背景：深度档 13~15K tokens 的 prefill 是延迟主因（2026-11-28 实测 68–132s）。
// 事实层 preview 条目带大量默认值字段（counter_* 全零、hp_percent 三胞胎、空 note、
// false 标记、0 power_delta），对决策无信息量却占体量。以下投影只保留决策必需字段与
// **非默认值**；合法动作集/伤害/击杀线仍是引擎真值（L1-018 口径不变）。

fn slim_preview(raw: &serde_json::Value) -> serde_json::Value {
    let Some(arr) = raw.as_array() else {
        return raw.clone();
    };
    serde_json::Value::Array(arr.iter().map(slim_preview_entry).collect())
}

fn slim_preview_entry(e: &serde_json::Value) -> serde_json::Value {
    let Some(src) = e.as_object() else {
        return e.clone();
    };
    let mut out = serde_json::Map::new();
    for key in [
        "name",
        "index",
        "category",
        "type",
        "power",
        "effective_power",
        "damage",
        "hit_count",
    ] {
        if let Some(v) = src.get(key) {
            if !v.is_null() {
                out.insert(key.to_string(), v.clone());
            }
        }
    }
    insert_percent_series(&mut out, src, "hp_percent");
    if src.get("is_choice_skill").and_then(|v| v.as_bool()) == Some(true) {
        out.insert("is_choice_skill".to_string(), true.into());
    }
    if src.get("counter_capable").and_then(|v| v.as_bool()) == Some(true) {
        out.insert("counter_capable".to_string(), true.into());
        if let Some(v) = src.get("counter_damage") {
            out.insert("counter_damage".to_string(), v.clone());
        }
        insert_percent_series(&mut out, src, "counter_hp_percent");
    }
    if let Some(v) = src.get("power_delta") {
        // 保留原值类型（整数/浮点不归一），仅丢弃 0。
        if v.as_f64().map(|d| d != 0.0).unwrap_or(true) {
            out.insert("power_delta".to_string(), v.clone());
        }
    }
    serde_json::Value::Object(out)
}

/// `<base>` 三态合一：base/min/max 全等只留 base；否则三者都留（区间有信息量）。
fn insert_percent_series(
    out: &mut serde_json::Map<String, serde_json::Value>,
    src: &serde_json::Map<String, serde_json::Value>,
    base: &str,
) {
    let v = src.get(base);
    let min = src.get(&format!("{base}_min"));
    let max = src.get(&format!("{base}_max"));
    if v == min && v == max {
        if let Some(v) = v {
            out.insert(base.to_string(), v.clone());
        }
        return;
    }
    if let Some(v) = v {
        out.insert(base.to_string(), v.clone());
    }
    if let Some(v) = min {
        out.insert(format!("{base}_min"), v.clone());
    }
    if let Some(v) = max {
        out.insert(format!("{base}_max"), v.clone());
    }
}

/// 合法动作瘦身：保留 `action_id/label/energy_cost` + 非默认的 `note/is_forced_switch`；
/// 丢弃 `skill_index`（action_id 已编码）与 `slot`（训练侧坐标，LLM 不需要）。
fn slim_legal_actions(actions: &[crate::deep_advisor::LegalAction]) -> serde_json::Value {
    serde_json::Value::Array(
        actions
            .iter()
            .map(|a| {
                let mut o = serde_json::Map::new();
                o.insert("action_id".to_string(), a.action_id.clone().into());
                o.insert("label".to_string(), a.label.clone().into());
                o.insert("energy_cost".to_string(), a.energy_cost.into());
                if a.is_forced_switch {
                    o.insert("is_forced_switch".to_string(), true.into());
                }
                if !a.note.is_empty() {
                    o.insert("note".to_string(), a.note.clone().into());
                }
                serde_json::Value::Object(o)
            })
            .collect(),
    )
}

#[cfg(test)]
mod slim_tests {
    use super::*;

    fn entry(v: serde_json::Value) -> serde_json::Value {
        slim_preview(&serde_json::Value::Array(vec![v]))[0].clone()
    }

    /// 默认值字段（全零 counter_*、三胞胎相等、空 note、false、0 delta）全部丢弃。
    #[test]
    fn slim_preview_drops_default_fields() {
        let out = entry(serde_json::json!({
            "name": "冰墙", "index": 0, "category": "defense", "type": "ice",
            "power": 0, "damage": 0, "hp_percent": 0.0,
            "hp_percent_min": 0.0, "hp_percent_max": 0.0,
            "counter_capable": false, "counter_damage": 0,
            "counter_hp_percent": 0.0, "counter_hp_percent_min": 0.0, "counter_hp_percent_max": 0.0,
            "hit_count": 1, "is_choice_skill": false, "power_delta": 0
        }));
        let o = out.as_object().unwrap();
        assert!(!o.contains_key("counter_capable"));
        assert!(!o.contains_key("counter_damage"));
        assert!(!o.contains_key("hp_percent_min"));
        assert!(!o.contains_key("power_delta"));
        assert_eq!(o["hp_percent"], serde_json::json!(0.0));
        assert_eq!(o["name"], serde_json::json!("冰墙"));
    }

    /// counter 有效时保留 counter 段；区间有差异时三态全留。
    #[test]
    fn slim_preview_keeps_counter_and_ranges() {
        let out = entry(serde_json::json!({
            "name": "反击", "index": 1, "category": "physical", "type": "normal",
            "power": 80, "damage": 120,
            "hp_percent": 30.0, "hp_percent_min": 20.0, "hp_percent_max": 40.0,
            "counter_capable": true, "counter_damage": 60,
            "counter_hp_percent": 20.0, "counter_hp_percent_min": 20.0, "counter_hp_percent_max": 20.0,
            "hit_count": 1, "is_choice_skill": true, "power_delta": 10
        }));
        let o = out.as_object().unwrap();
        assert_eq!(o["counter_capable"], serde_json::json!(true));
        assert_eq!(o["counter_damage"], serde_json::json!(60));
        assert_eq!(o["hp_percent_min"], serde_json::json!(20.0));
        assert_eq!(o["hp_percent_max"], serde_json::json!(40.0));
        assert_eq!(o["is_choice_skill"], serde_json::json!(true));
        assert_eq!(o["power_delta"], serde_json::json!(10));
    }

    /// 合法动作丢弃训练字段，保留必需字段与强制换人标记。
    #[test]
    fn slim_legal_drops_training_fields() {
        use crate::deep_advisor::LegalAction;
        let a = LegalAction {
            action_id: "use_skill:0".into(),
            label: "偷袭".into(),
            energy_cost: 3,
            skill_index: Some(0),
            note: String::new(),
            is_forced_switch: false,
            slot: Some(0),
        };
        let b = LegalAction {
            action_id: "switch_pet:1".into(),
            label: "换上·X".into(),
            energy_cost: 0,
            skill_index: None,
            note: "补位".into(),
            is_forced_switch: true,
            slot: None,
        };
        let v = slim_legal_actions(&[a, b]);
        let arr = v.as_array().unwrap();
        let o = arr[0].as_object().unwrap();
        assert!(!o.contains_key("skill_index"));
        assert!(!o.contains_key("slot"));
        assert_eq!(o["energy_cost"], serde_json::json!(3));
        let p = arr[1].as_object().unwrap();
        assert_eq!(p["is_forced_switch"], serde_json::json!(true));
        assert_eq!(p["note"], serde_json::json!("补位"));
    }
}
