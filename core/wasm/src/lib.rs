// Loy Showdown · WASM 通道（wasm-bindgen 接口）
//
// 本 crate 是 Rust Core → Web (React/TS) 的 WASM 边界层。
// 所有跨语言调用经此 crate 收敛，禁止散落式跨语言调用（L1-012）。
//
// 设计原则：
// - 前端禁止直接访问数据库 / 文件系统 / 网络，所有 IO 经 Rust Core 接口（L1-013）。
// - 边界避免频繁 Rust↔JS 大对象传递（L1-015）：函数入参/出参均为轻量 JSON 对象，
//   经 serde-wasm-bindgen 序列化，单次调用只传必要字段。
// - 与 core/ffi（UniFFI → Kotlin）保持同一套业务语义，DTO 字段命名对齐 FFI wrapper。
// - 所有公开函数标注 #[wasm_bindgen] 供 wasm-pack 生成 JS 绑定。
//
// ✅ 符合 L1-001~003（Rust Core 纯逻辑层，WASM 边界隔离）
// ✅ 符合 L1-012（WASM 边界显式隔离，集中于本 crate）
// ✅ 符合 L1-013（前端 IO 经 Rust Core 接口）
// ✅ 符合 L1-015（避免频繁大对象传递，JSON 轻量传参）

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

/// ADR-264 D3：跨语言契约指纹（FFI/WASM 导出面合并哈希）。
///
/// 前端启动时与本地上次成功运行的指纹比对：不一致 ⇒「引擎契约已变更，建议重启」
/// （降级警告，不阻断）。解决「wasm 陈旧与 TS 消费面错配运行时不可判定」的问题。
///
/// 值来自 `boundary_common::contract_hash_generated`（生成物，与 FFI 同源）。
#[wasm_bindgen]
pub fn contract_hash() -> String {
    boundary_common::contract_hash_generated::CONTRACT_HASH.to_string()
}

/// 构建取证标记（ADR-347）：每次构建由 `core/wasm/build.ps1` 经
/// `LOY_BUILD_CANARY` 注入（形如 `loy-<commit7>-<UTC>`）；开发构建为 `dev`。
///
/// 用途：被整包复制/再分发时可按标记追溯构建身份；**不构成防抄机制**，
/// 只能证明「某个二进制出自哪次构建」。
#[wasm_bindgen]
pub fn build_canary() -> String {
    option_env!("LOY_BUILD_CANARY")
        .unwrap_or("dev")
        .to_string()
}

/// ADR-320 §6.1：协议段位星 → 段位显示视图（段位名唯一真相源）。
///
/// `star` = 累计星（`0x132c` f22 old/new、`0x3bc` f21、`MatchSuccInfo` f5 三者同空间）；
/// `0` ⇒ `None`（无段位 / 未定级，**不得**渲染成「见习决斗家I」）。
/// 返回 JSON：`{"star":12,"name":"见习决斗家IV","starNum":3,"starTotal":3,"beyondTable":false}`。
/// 实现单点 = `boundary_common::rank_view`（与 FFI 同源；三端禁止自造映射，L1-016）。
#[wasm_bindgen]
pub fn pvp_rank_view_json(star: u64) -> Option<String> {
    boundary_common::rank_view::pvp_rank_view_json(star)
}

/// ADR-141：安装/热替换动态先验包（`prior_bundle/v1`），返回安装序号。
///
/// 失败语义：解析/校验失败时返回错误，当前先验包保持不变（旧包继续服务）。
#[wasm_bindgen]
pub fn install_prior_bundle(json: &str) -> Result<u32, JsValue> {
    battle_ai::perception::belief::PriorStore::global()
        .install_json(json, "wasm")
        .map(|generation| generation as u32)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// 当前先验包安装序号（0 = 从未安装，消费方回退内嵌 wiki 快照）。
#[wasm_bindgen]
pub fn prior_bundle_generation() -> u32 {
    battle_ai::perception::belief::PriorStore::global().generation() as u32
}

/// ADR-487：安装/热替换信念世界合法域（`belief_domain/v1`），返回安装序号。
///
/// 失败语义：解析/校验/构建失败时返回错误，当前域保持不变（旧域继续服务）。
/// 合法域只含宿主数据（形态/种族值/特性/学习面 + 技能规格）；引擎规则推导值
/// （初始能量 / 上限 / 初始生命%）由 Rust `TraitRegistry` 单点计算（L1-018）。
#[wasm_bindgen]
pub fn install_belief_world_domain(json: &str) -> Result<u32, JsValue> {
    battle_ai::perception::belief::BeliefDomainStore::global()
        .install_json(json)
        .map(|generation| generation as u32)
        .map_err(|e| JsValue::from_str(&e))
}

/// 当前信念世界合法域安装序号（0 = 从未安装，信念作业按 `domain_missing` 显式回退单世界）。
#[wasm_bindgen]
pub fn belief_world_domain_generation() -> u32 {
    battle_ai::perception::belief::BeliefDomainStore::global().generation() as u32
}

/// ADR-487：设置产品军师作业的信念多世界配置（`advisor_belief_config/v1` JSON）。
///
/// 缺省 `enabled=false`（旧单世界行为不变）；显式开启后 `k` 缺省 3。返回配置序号；
/// 解析失败返回错误且旧配置保持不变。
#[wasm_bindgen]
pub fn set_advisor_belief_config(json: &str) -> Result<u32, JsValue> {
    boundary_common::advisor::set_advisor_belief_host_config(json)
        .map_err(|e| JsValue::from_str(&e))
}

/// 当前军师信念配置 JSON（`{generation, config}`；诊断/日志用）。
#[wasm_bindgen]
pub fn advisor_belief_config_json() -> String {
    boundary_common::advisor::advisor_belief_host_config_json()
}

// ══════════════════════════════════════════════
//  DTO 类型（ADR-047 O-1：单点定义于 boundary-common，此处按线上契约名重导出）
// ══════════════════════════════════════════════
//
// 历史：本 crate 曾自定义 WasmXxx DTO 并与 core/ffi 的 FfiXxx 逐字镜像重复。
// 现收敛为 boundary-common 的共享 DTO 中间表示（字段/serde 形状与既有线上契约
// 逐字段一致；枚举小写字符串与未知值兜底语义由 serde(rename_all)+serde(other)
// 保持），类型别名维持 WasmXxx 命名，既有导出函数与前端消费零改动。
pub use boundary_common::{
    BattleContextDto as WasmBattleContext,
    BeliefExtremesDto as WasmBeliefExtremes,
    BothDirectionsDamageResultDto as WasmBothDirectionsDamageResult,
    DamageBreakdownDto as WasmDamageBreakdown, DamageResultDto as WasmDamageResult,
    IndividualValuesDto as WasmIndividualValues, NatureDirectionDto as WasmNatureDirection,
    NatureModifierDto as WasmNatureModifier, NatureSolutionDto as WasmNatureSolution,
    PetBaseStatsDto as WasmPetBaseStats, PetStatsDto as WasmPetStats,
    StarfallMarkBreakdownDto as WasmStarfallMarkBreakdown,
    StarfallMarkResultDto as WasmStarfallMarkResult, SkillDto as WasmSkill,
    StatCandidateDto as WasmStatCandidate,
};

// 共享边界工具（元素/属性名解析、克制倍率）：ffi / wasm / team-advisor 三处
// 漂移实现的单点收敛（L1-016 / L2-011），语义取 ffi 侧超集（to_lowercase）。
use boundary_common::parse::{
    parse_element_type, parse_rounding_mode, parse_skill_category, parse_stat_type,
    stat_type_name, type_multiplier,
};
// MCTS Agent 构造共享单点（原 crate 内 build_mcts_agent 删除）。
use boundary_common::agent::build_mcts_agent;

// 阵容码编解码契约单一实现（ADR-064 D1/D3）：本 crate 只做 WASM 边界转换，
// 协议语义（Base64 / 整码编解码 / 哈希 / 备注解析 / 枚举表）全在该 crate。
// 别名与 `core/ffi` 一致（`lineup_code::…`），便于两端逐函数交叉核对（L1-012）。
use loy_showdown_lineup_code as lineup_code;

// ADR-094：回合状态机（决策单源）——纯实现在 protocol-wire，本 crate 只做 wasm 边界。
// ADR-218 D5.1：决策**入参**同样单源（derive_round_action_input 等）。
use protocol_wire::round_assembly::{RoundAssembler, RoundActionKind, RoundSide};

// ══════════════════════════════════════════════
//  WASM 导出函数
// ══════════════════════════════════════════════
//
// 入参/出参统一为 JsValue（JSON 对象），由 serde-wasm-bindgen 编解码。
// 错误统一返回 Err(JsValue::from_str(msg))，前端 catch 后降级到 TS 实现。

/// 序列化辅助：任意可序列化值 → JsValue。
fn to_js<T: Serialize>(value: T) -> Result<JsValue, JsValue> {
    serde_wasm_bindgen::to_value(&value).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// 序列化辅助（map → 普通对象）：供 `serde_json::json!` 构造的动态对象导出
/// （cultivation_rules / infer_wild_nature 等）——serde-wasm-bindgen 默认把
/// serialize_map 输出为 JS Map，前端按 plain object 消费更顺（DTO 结构体不受影响）。
#[allow(dead_code)]
fn to_js_object<T: Serialize + ?Sized>(value: &T) -> Result<JsValue, JsValue> {
    value
        .serialize(&serde_wasm_bindgen::Serializer::new().serialize_maps_as_objects(true))
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// 反序列化辅助：JsValue → 任意可反序列化值。
fn from_js<T: for<'de> Deserialize<'de>>(value: JsValue) -> Result<T, JsValue> {
    serde_wasm_bindgen::from_value(value).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// 队伍编辑建议（ADR-040）：委托 team_advisor::suggest_edit（EditProposal 确定性大脑）。
///
/// 入参：`AdvisorInput`（members/candidates 属性摘要 + 排除集 + intent，属性名 = 引擎英文小写）。
/// 出参：`EditProposal`（version/intent/basis/uncovered/ops）。纯本地计算、零 IO、零计费。
#[wasm_bindgen]
pub fn suggest_team_edit(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: team_advisor::AdvisorInput = from_js(input)?;
    to_js(team_advisor::suggest_edit(&parsed))
}

/// 反制推荐（ADR-060 v1.4 M3/M4 · AD-6/AD-10）：委托 team_advisor::suggest_counter_pick
/// 四维打分（克热门/抗热门/六维端针对/补打击面），针对热门威胁精灵清单。
///
/// 入参：`CounterPickInput`（members 摘要 + offenders 威胁清单〔V0 curated / V1 usage /
/// V2 usage×winrate，source 字段即口径戳〕 + candidates 候选池 + exclude/top_n）。
/// 出参：`CounterPickProposal`（分维得分 + 克制链理由 + beats）。纯本地计算、零 IO、零计费。
#[wasm_bindgen]
pub fn suggest_counter_pick(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: team_advisor::CounterPickInput = from_js(input)?;
    to_js(team_advisor::suggest_counter_pick(&parsed))
}

/// 阵容感知威胁推导（ADR-060 v2.0 · AD-11「综合」）：对全图鉴池逐只算其攻击面对
/// 我方任一成员的最大克制倍率（≥2 入围），按（倍率−1）×usage_weight 排序取 Top-N。
/// **威胁清单随阵容变化**（弱什么属性、主打该属性的高权重精灵浮上来）——
/// 废除「全局固定清单」主位；usage_weight 由端侧装配（实战数据可用时=归一使用率）。
///
/// 入参：`DeriveThreatsInput`（members + pool 图鉴池摘要 + top_n）。
/// 出参：`DerivedThreat[]`（threatens/beaten_by_labels 交叉数据 + threat_score）。
#[wasm_bindgen]
pub fn derive_threats(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: team_advisor::DeriveThreatsInput = from_js(input)?;
    to_js(team_advisor::derive_threats(&parsed))
}

/// 伤害实证反制推荐 v2（ADR-060 v2.0 · AD-12「对策」标准）：技能池威胁感知配装 +
/// damage_core 权威公式双向伤害实证（对威胁确1/确2、能接几发）→ 实证分排序 →
/// Top-N（缺省 1 只）。输出含逐威胁明细与人话理由；端侧按 direction 配性格/个体/血脉。
///
/// 入参：`CounterPickV2Input`（members + threats〔含六维与代表技能〕 + candidates
/// 〔含六维与学习面高威力攻击技〕 + exclude + top_n）。
/// 出参：`CounterPickV2Proposal`（candidates[].evidence/reasons/skills/direction）。
#[wasm_bindgen]
pub fn suggest_counter_pick_v2(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: team_advisor::CounterPickV2Input = from_js(input)?;
    to_js(team_advisor::suggest_counter_pick_v2(&parsed))
}

/// 配队分析（ADR-368）：入参 = `LineupAnalysisInput`，出参 = `LineupAnalysis`。
///
/// 纯本地计算、零 IO、零计费；解析失败返回 `degraded:true` 的空报告（不抛异常）。
#[wasm_bindgen]
pub fn lineup_analyze(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: lineup_analysis::LineupAnalysisInput = match from_js(input) {
        Ok(v) => v,
        Err(_) => return to_js(lineup_analysis::degraded("输入解析失败", "unknown")),
    };
    // patch 是 serde_json::Value（对象）：默认 to_js 会把 map 序列化成 JS Map，
    // 前端 `patch.slot` 读成 undefined ⇒ 应用时报「槽位 NaN」。这里强制 map→plain object。
    to_js_object(&lineup_analysis::analyze(&parsed))
}

/// 单条 patch 的引擎复算（ADR-368 D3 / LLM 补充建议校验）。
#[wasm_bindgen]
pub fn lineup_evaluate_patch(input: JsValue, patch: JsValue) -> Result<JsValue, JsValue> {
    let parsed: lineup_analysis::LineupAnalysisInput = match from_js(input) {
        Ok(v) => v,
        Err(_) => {
            return to_js(serde_json::json!({
                "accepted": false, "improved": false, "reason": "输入解析失败"
            }))
        }
    };
    let patch: serde_json::Value = match from_js(patch) {
        Ok(v) => v,
        Err(_) => {
            return to_js(serde_json::json!({
                "accepted": false, "improved": false, "reason": "patch 解析失败"
            }))
        }
    };
    to_js(lineup_analysis::evaluate_patch(&parsed, &patch))
}

// ── 阵容卡扫图识别（2026-11-20 Windows 扫图批 · ADR 分期 A/B）──
//
// 桌面/Web 复用 Android 同一 Rust 识别器（名称锚点反推卡片 + 图标 pHash/OCR 双投票）。
// Android 走 FFI 结构体；wasm 侧装配 JSON 字符串 + OCR 文字块 JSON（桌面 OCR 引擎为
// rec-only，文字块由布局模板（A）/det（B）产出后传入）。识别器全局单例惰性构造
// （语义对齐 FFI 侧 LineupRecognizerService 的「惰性 + 幂等」）。

static LINEUP_RECOGNIZER: std::sync::OnceLock<
    std::sync::Mutex<Option<battle_ai::image_recognition::LineupRecognizer>>,
> = std::sync::OnceLock::new();

fn lineup_recognizer_cell(
) -> &'static std::sync::Mutex<Option<battle_ai::image_recognition::LineupRecognizer>> {
    LINEUP_RECOGNIZER.get_or_init(|| std::sync::Mutex::new(None))
}

/// 装配识别引擎（幂等：已构造直接返回 Ok；数据更新后先 `_reset`）。
///
/// 七个装配 JSON 与 FFI 侧同形（pets 展平目录 / skills 目录〔名字按 id 正名后传入〕/
/// natures / resonance / sprite·bloodline·skillIcon pHash）。任一解析失败返回 Err
/// （前端提示「扫图识别暂不可用」，不静默）。
#[wasm_bindgen]
pub fn lineup_recognizer_ensure(
    pets_json: &str,
    skills_json: &str,
    natures_json: &str,
    resonance_json: &str,
    sprite_phash_json: &str,
    bloodline_phash_json: &str,
    skill_icon_phash_json: &str,
) -> Result<(), JsValue> {
    let cell = lineup_recognizer_cell();
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_some() {
        return Ok(());
    }
    let engine = battle_ai::image_recognition::LineupRecognizer::new(
        pets_json,
        skills_json,
        natures_json,
        resonance_json,
        sprite_phash_json,
        bloodline_phash_json,
        skill_icon_phash_json,
    )
    .map_err(|e| JsValue::from_str(&e))?;
    *guard = Some(engine);
    Ok(())
}

/// 识别引擎是否已装配（前端据此区分「未装配」与「装配失败」）。
#[wasm_bindgen]
pub fn lineup_recognizer_ready() -> bool {
    lineup_recognizer_cell()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some()
}

/// 丢弃已装配引擎（种子数据热更后重建用）。
#[wasm_bindgen]
pub fn lineup_recognizer_reset() {
    let cell = lineup_recognizer_cell();
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    *guard = None;
}

/// 游戏导出卡布局模板 ROI（像素坐标；A 路线）——前端拿到后逐 ROI 调桌面 OCR。
#[wasm_bindgen]
pub fn lineup_scan_template(width: u32, height: u32) -> Result<JsValue, JsValue> {
    to_js(battle_ai::image_recognition::game_card_layout_regions(width, height))
}

/// 执行阵容卡识别（引擎未装配 / blocks 解析失败 → `overall_status=failed` 形结果，
/// 不抛异常打断 UI，对齐 FFI 侧兜底语义）。
///
/// `blocks_json` = `[{text,left,top,width,height,confidence?}]`（桌面 OCR 文字块）。
#[wasm_bindgen]
pub fn lineup_recognizer_scan(
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    blocks_json: &str,
) -> JsValue {
    let failed = |msg: &str| -> JsValue {
        // 与 LineupScanResult::failed 同形的兜底（不抛异常，前端按 status 分支）
        to_js(serde_json::json!({
            "team_name": null,
            "resonance_magic": null,
            "slots": [],
            "overall_status": "failed",
            "warnings": [msg],
        }))
        .unwrap_or(JsValue::NULL)
    };
    let cell = lineup_recognizer_cell();
    let guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    let Some(engine) = guard.as_ref() else {
        return failed("识别引擎未装配");
    };
    let blocks: Vec<battle_ai::image_recognition::OcrTextBox> =
        match serde_json::from_str(blocks_json) {
            Ok(v) => v,
            Err(e) => return failed(&format!("OCR 文字块解析失败: {e}")),
        };
    let input = battle_ai::image_recognition::LineupScanInput {
        image_width: width,
        image_height: height,
        image_rgba: rgba,
        ocr_blocks: blocks,
    };
    let result = engine.recognize(&input);
    to_js(&result).unwrap_or_else(|_| failed("结果序列化失败"))
}

/// 出场序剧本建议（ADR-068 β③ · 军师「敌方首发 X → 建议首发槽 N」）：
/// 任意双阵容现场引擎接地贪心规划（贪心构造 + 邻域精修 + 配对种子评估，
/// 敌方规则策略），单线程数秒级——赛前一次性调用。
///
/// 入参：`myTeam` / `enemyTeam` = TeamsFileEntry 快照（与 --teams-file 同构）。
/// 出参：`LeadSuggestion`（best_order〔首发+阵亡换人序〕/ leadSlot / 双胜率 /
/// delta / elapsedMs）。纯本地引擎结算、零 IO、零计费。
/// 口径注记：巧变全局池在 wasm 消费面为空（安全降级；native 侧为种子库全表）。
#[wasm_bindgen]
pub fn suggest_lead(my_team: JsValue, enemy_team: JsValue) -> Result<JsValue, JsValue> {
    let t0: self_play::sampler::TeamsFileEntry = from_js(my_team)?;
    let t1: self_play::sampler::TeamsFileEntry = from_js(enemy_team)?;
    let team0 = self_play::sampler::sourced_from_entry(t0)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let team1 = self_play::sampler::sourced_from_entry(t1)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let cfg = self_play::kill_graph::EnginePlanConfig {
        seed: 424242,
        threads: 1,
        eval_seeds: 10,
    };
    let empty_pool: std::collections::HashMap<String, battle_core::models::battle_skill_spec::BattleSkillSpec> =
        std::collections::HashMap::new();
    to_js(self_play::kill_graph::suggest_lead(
        &team0,
        &team1,
        &empty_pool,
        &cfg,
    ))
}

/// 弱点 × 热门威胁交叉视图数据（ADR-060 AD-10 落地面 1）：对全队弱点属性，
/// 列出各威胁精灵的克制关系（威胁精灵会否用该属性打我 / 我方会否被它克制）。
///
/// 入参：`members` = `[{defensive_types, attack_skill_types}]`、`offenders` = `OffenderInput[]`。
/// 出参：`{ cross: [{ offender, threatens: [{typeLabel, multiplier}], beatenByLabels }] }`——
/// threatens = 该威胁精灵攻击面对我方全队的最大克制倍率（>1 才列，按倍率降序）；
/// beatenByLabels = 我方全队攻击面可 2x 克它的属性中文标签。
#[wasm_bindgen]
pub fn threat_cross_view(members: JsValue, offenders: JsValue) -> Result<JsValue, JsValue> {
    #[derive(serde::Serialize)]
    struct ThreatEntry {
        #[serde(rename = "typeLabel")]
        type_label: String,
        multiplier: f64,
    }
    #[derive(serde::Serialize)]
    struct OffenderCross {
        offender: String,
        threatens: Vec<ThreatEntry>,
        #[serde(rename = "beatenByLabels")]
        beaten_by_labels: Vec<String>,
    }
    #[derive(serde::Serialize)]
    struct CrossView {
        cross: Vec<OffenderCross>,
    }

    let members: Vec<team_advisor::MemberInput> = from_js(members)?;
    let offenders: Vec<team_advisor::OffenderInput> = from_js(offenders)?;
    let chart = damage_core::type_chart::full_type_chart();
    let parse = |n: &str| damage_core::element_type::ElementType::from_name(n.trim().to_lowercase().as_str());
    let label = |et: damage_core::element_type::ElementType| et.label().to_string();

    let mut cross = Vec::with_capacity(offenders.len());
    for off in &offenders {
        let off_defs: Vec<_> = off.defensive_types.iter().filter_map(|n| parse(n)).collect();
        let off_atks: Vec<_> = off.attack_types.iter().filter_map(|n| parse(n)).collect();
        // 威胁攻击面 × 我方任一成员的最大倍率（属性去重，>1 才算威胁）
        let mut per_type: std::collections::BTreeMap<String, f64> = std::collections::BTreeMap::new();
        for atk in &off_atks {
            let mut best = 1.0f64;
            for m in &members {
                let defs: Vec<_> = m.defensive_types.iter().filter_map(|n| parse(n)).collect();
                if defs.is_empty() {
                    continue;
                }
                best = best.max(chart.multiplier_against(*atk, &defs));
            }
            let e = per_type.entry(label(*atk)).or_insert(1.0);
            *e = e.max(best);
        }
        let mut threatens: Vec<ThreatEntry> = per_type
            .into_iter()
            .filter(|(_, m)| *m > 1.0)
            .map(|(k, m)| ThreatEntry { type_label: k, multiplier: m })
            .collect();
        threatens.sort_by(|a, b| b.multiplier.partial_cmp(&a.multiplier).unwrap_or(std::cmp::Ordering::Equal));
        // 我方全队攻击面可 2x 克它的属性
        let mut beaten: Vec<String> = Vec::new();
        for m in &members {
            for atk_name in &m.attack_skill_types {
                let Some(atk) = parse(atk_name) else { continue };
                if off_defs.is_empty() || chart.multiplier_against(atk, &off_defs) < 2.0 {
                    continue;
                }
                let l = label(atk);
                if !beaten.contains(&l) {
                    beaten.push(l);
                }
            }
        }
        cross.push(OffenderCross {
            offender: off.pet_name.clone(),
            threatens,
            beaten_by_labels: beaten,
        });
    }
    to_js(CrossView { cross })
}

/// 引擎规则素材（总纲 §12 方案 E-2 · CORR-BATTLE-005）：效果词汇表 + 流程事实 +
/// 状态/天气表（客户端军师/分析消费，与服务端 T7 同一真相源）。
#[wasm_bindgen]
pub fn rule_facts() -> Result<JsValue, JsValue> {
    to_js(battle_core::rule_export::rule_facts())
}

/// 初始生命格（命格）规则查询（L1-018：目标端禁止硬编码规则值，唯一真源 battle-core）。
#[wasm_bindgen]
pub fn initial_lives() -> i32 {
    battle_core::rule_export::initial_lives()
}

/// 已实现特性名单（总纲 §12 方案 E-3 首期）：引擎特性注册表运行时枚举（零漂移）。
#[wasm_bindgen]
pub fn implemented_trait_names() -> Result<JsValue, JsValue> {
    to_js(battle_core::rule_export::implemented_trait_names())
}

/// 奉献相关的技能 / 特性名单（ADR-404 D；L1-018：唯一真源 = battle-core
/// `rule_export::devotion_related_names`——引擎里声明了 Devotion 规则能力的实现）。
/// 推断页奉献面板「该侧是否与奉献相关」的判据源，目标端禁止自备名单。
#[wasm_bindgen]
pub fn devotion_related_names() -> Result<JsValue, JsValue> {
    to_js(battle_core::rule_export::devotion_related_names())
}

/// 计算最终伤害（委托 damage_core::calculate_damage）。
///
/// 入参：attacker/defender = WasmPetStats，skill = WasmSkill，context = WasmBattleContext。
/// 出参：WasmDamageResult（含分步 breakdown）。
#[wasm_bindgen]
pub fn calculate_damage(
    attacker: JsValue,
    defender: JsValue,
    skill: JsValue,
    context: JsValue,
) -> Result<JsValue, JsValue> {
    let attacker: WasmPetStats = from_js(attacker)?;
    let defender: WasmPetStats = from_js(defender)?;
    let skill: WasmSkill = from_js(skill)?;
    let context: WasmBattleContext = from_js(context)?;

    let result = damage_core::calculate_damage(
        &attacker.into(),
        &defender.into(),
        &skill.into(),
        &context.into(),
    );
    to_js(WasmDamageResult::from(result))
}

/// 根据种族值、个体值、性格计算实际六项属性。
///
/// 入参：base = WasmPetBaseStats，ivs = WasmIndividualValues，
/// nature = WasmNatureModifier，rounding_mode = "normal"/"floor"/"ceil"。
/// 出参：WasmPetStats。
///
/// 培养口径 = PVP 满培养（60级/5星；ivs 语义 = 公式个体 0~60）。
#[wasm_bindgen]
pub fn calculate_pet_stats(
    base: JsValue,
    ivs: JsValue,
    nature: JsValue,
    rounding_mode: &str,
) -> Result<JsValue, JsValue> {
    let base: WasmPetBaseStats = from_js(base)?;
    let ivs: WasmIndividualValues = from_js(ivs)?;
    let nature: WasmNatureModifier = from_js(nature)?;

    let result = damage_core::calculate_pet_stats(
        &base.into(),
        &ivs.into(),
        &nature.into(),
        parse_rounding_mode(rounding_mode),
    );
    to_js(WasmPetStats::from(result))
}

/// 培养参数化属性计算（公式 v2，原始个体口径 0~10；L1-018 常量真源 damage-core）。
///
/// 入参：base = WasmPetBaseStats，raw_ivs = WasmIndividualValues（每维 0~10 游戏
/// 个体条真源域），nature = WasmNatureModifier，level = 1~60，
/// breakthrough_stage = 0~5，rounding_mode 同上。
/// 出参：WasmPetStats（专业版计算器消费）。
#[wasm_bindgen]
pub fn calculate_pet_stats_at(
    base: JsValue,
    raw_ivs: JsValue,
    nature: JsValue,
    level: i32,
    breakthrough_stage: i32,
    rounding_mode: &str,
) -> Result<JsValue, JsValue> {
    let base: WasmPetBaseStats = from_js(base)?;
    let raw_ivs: WasmIndividualValues = from_js(raw_ivs)?;
    let nature: WasmNatureModifier = from_js(nature)?;

    let result = damage_core::calculate_pet_stats_from_raw(
        &base.into(),
        &raw_ivs.into(),
        &nature.into(),
        damage_core::cultivation::Cultivation::new(level, breakthrough_stage),
        parse_rounding_mode(rounding_mode),
    );
    to_js(WasmPetStats::from(result))
}

/// 培养参数化属性计算（三自由度版：等级 + 星级 + **成长等级**）。
///
/// 成长等级（游戏内「成长等级」）：默认 = 10×星级（升星即为该值），可向上微调
/// （如 4 星 +3 → 43）；成长值 = 成长等级 × 2（HP）/ × 1（其他）。
/// 入参同 [`calculate_pet_stats_at`]，另加 `growth_level`。
#[wasm_bindgen]
pub fn calculate_pet_stats_at_growth(
    base: JsValue,
    raw_ivs: JsValue,
    nature: JsValue,
    level: i32,
    breakthrough_stage: i32,
    growth_level: i32,
    rounding_mode: &str,
) -> Result<JsValue, JsValue> {
    let base: WasmPetBaseStats = from_js(base)?;
    let raw_ivs: WasmIndividualValues = from_js(raw_ivs)?;
    let nature: WasmNatureModifier = from_js(nature)?;
    let result = damage_core::calculate_pet_stats_from_raw(
        &base.into(),
        &raw_ivs.into(),
        &nature.into(),
        damage_core::cultivation::Cultivation::with_growth_level(
            level,
            breakthrough_stage,
            growth_level,
        ),
        parse_rounding_mode(rounding_mode),
    );
    to_js(WasmPetStats::from(result))
}

/// 培养域规则常量（L1-018：目标端禁止硬编码，统一经本导出消费）。
///
/// 出参：`{pvp_level, max_breakthrough_stage, max_growth_level, growth_level_per_stage,
/// pvp_standard_stage, raw_iv_values, raw_iv_max,
/// stage_requirements: [{stage, min_grow_times}…],
/// growth_per_stage: {hp, other}, pvp_effective_iv_candidates}`。
///
/// 注：星级与等级完全解耦，`stage_requirements` **不含等级字段**（1 级也能升到最高星）。
#[wasm_bindgen]
pub fn cultivation_rules() -> Result<JsValue, JsValue> {
    use damage_core::cultivation::{
        BREAKTHROUGH_STAGE_REQUIREMENTS, GROWTH_PER_STAGE, MAX_BREAKTHROUGH_STAGE,
        MAX_GROWTH_LEVEL, PVP_EFFECTIVE_IV_CANDIDATES, PVP_LEVEL, PVP_STANDARD_STAGE, RAW_IV_MAX,
        RAW_IV_VALUES,
    };
    let stage_requirements: Vec<serde_json::Value> = BREAKTHROUGH_STAGE_REQUIREMENTS
        .iter()
        .map(|&(stage, min_grow_times)| {
            serde_json::json!({
                "stage": stage,
                "min_grow_times": min_grow_times,
            })
        })
        .collect();
    to_js_object(&serde_json::json!({
        "pvp_level": PVP_LEVEL,
        "max_breakthrough_stage": MAX_BREAKTHROUGH_STAGE,
        "max_growth_level": MAX_GROWTH_LEVEL,
        "growth_level_per_stage": GROWTH_PER_STAGE,
        "pvp_standard_stage": PVP_STANDARD_STAGE,
        "raw_iv_values": RAW_IV_VALUES,
        "raw_iv_max": RAW_IV_MAX,
        "stage_requirements": stage_requirements,
        "growth_per_stage": { "hp": 20, "other": 10 },
        "pvp_effective_iv_candidates": PVP_EFFECTIVE_IV_CANDIDATES,
    }))
}

/// PVE 野怪性格推算（公式 v2 · 专业版计算器消费；逻辑真源 damage-core）。
///
/// 入参：PveInferenceInputDto（JSON：wild_base/wild_level/wild_hp_multiplier（奇遇 1.5，缺省 1.0）/observations[]，
/// 观测 kind ∈ our_skill_damage/wild_skill_damage/speed_ordering/wild_hp_total/
/// wild_hp_percent〔整数百分比×累计伤害，2026-11-05〕）。
/// 出参：PveInferenceOutputDto（30 档性格判定 + 逐维原始个体收窄 + 矛盾自解释）。
#[wasm_bindgen]
pub fn infer_wild_nature(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: boundary_common::PveInferenceInputDto = from_js(input)?;
    let output = damage_core::pve_nature_inference::infer_wild_nature(&parsed.into());
    to_js_object(&boundary_common::PveInferenceOutputDto::from(output))
}

/// 奇遇壳子性格推算（ADR-310/311 · 专业版计算器消费；逻辑真源 damage-core）。
///
/// 与 `infer_wild_nature` 并列：壳子**没有个体/成长**、性格恒 ±10%、生命由形态决定，
/// 故不枚举个体、不吃 `wild_hp_multiplier`。
///
/// 入参：ShellInferenceInputDto（`wild_base` / `final_base`（缺省=本体）/
/// `wild_level` / `shell_kind`（常规/污染/奇异/异色/破盒）/ `observations[]`，
/// 观测形状与 `infer_wild_nature` 完全一致）。
/// 出参：ShellInferenceOutputDto（31 档性格判定 + 矛盾自解释 + 不支持项 + `input_error`）。
///
/// 🔴 **不含任何预测伤害**：前端拿不到预测值，避免用户把预测抄进「实测伤害」。
#[wasm_bindgen]
pub fn infer_shell_nature(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: boundary_common::ShellInferenceInputDto = from_js(input)?;
    let output = damage_core::shell_inference::infer_shell_nature(&parsed.into());
    to_js_object(&boundary_common::ShellInferenceOutputDto::from(output))
}

/// PVE 验证规划器（2026-10-26 用户口径：先选目标性格 + 野怪，再推荐我方验证精灵）。
///
/// 入参：NatureVerificationInputDto（wild_base / wild_level / target_nature / candidates[]；
/// 候选 = 形态种族值 + 等级/星级/成长等级 + 性格 + 原始个体 + 攻击技能）。
/// 出参：NatureVerificationOutputDto（野怪六维三方向区间 + 候选推荐排序，
/// 含速度判定窗口、伤害/生命可达值集合、无法预先规划的攻击维标记）。
#[wasm_bindgen]
pub fn plan_nature_verification(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: boundary_common::NatureVerificationInputDto = from_js(input)?;
    let output = damage_core::pve_nature_inference::plan_nature_verification(&parsed.into());
    to_js_object(&boundary_common::NatureVerificationOutputDto::from(output))
}

// ── 反推域免会话原语（ADR-097 P1，2026-10-11）────────────────────────────
//
// 全部为纯函数直通（damage_reverse / stat_reverse），不依赖 battle_session：
// 供 node 冒烟黄金向量（verify_reverse_chain.mjs）、博士线 Python 对拍、
// P2 会话信念层复用。数值语义单一真相源 = damage-core（L1-018），本层只做
// DTO 转换；诚实输出全部一致组合、不做单点猜测（L1-019），空数组/None =
// 观测矛盾，由调用方决定留痕口径（禁止兜底）。

/// KO 回合数（含聚能补偿，ADR-107）：`best_damage` 单次伤害、`defender_hp` 目标血量、
/// `energy_cost` 技能费用。返回 `null` = 无法 KO（对应 Infinity）。语义源 =
/// `damage_core::ko_turns_with_focus`（roco-sandbox MIT 移植，源注记见彼）。
#[wasm_bindgen]
pub fn ko_turns_with_focus(
    best_damage: i32,
    defender_hp: i32,
    energy_cost: i32,
) -> Option<u32> {
    damage_core::ko_turns_with_focus(best_damage, defender_hp, energy_cost)
}

/// 敌方攻击我方：观测伤害 → 敌方进攻属性 (个体值 × 性格方向) 候选。
///
/// 入参：attacker_base = 敌方攻击者种族值（图鉴已知），defender = 我方受击者
/// 实际六维（我方配置已知），skill = WasmSkill，context = WasmBattleContext，
/// observed_damage = 协议观测**整数总量**（连击技 = 单次 × 段数，段数引擎派生），
/// iv_max = 个体值枚举上限（现行口径 60）。
/// 出参：WasmStatCandidate[]（全部一致组合；空 = 观测矛盾）。
#[wasm_bindgen]
pub fn reverse_attacker_stat_from_damage(
    attacker_base: JsValue,
    defender: JsValue,
    skill: JsValue,
    context: JsValue,
    observed_damage: i32,
    iv_max: i32,
) -> Result<JsValue, JsValue> {
    let attacker_base: WasmPetBaseStats = from_js(attacker_base)?;
    let defender: WasmPetStats = from_js(defender)?;
    let skill: WasmSkill = from_js(skill)?;
    let context: WasmBattleContext = from_js(context)?;
    let cands = damage_core::damage_reverse::reverse_attacker_stat_from_damage(
        &attacker_base.into(),
        &defender.into(),
        &skill.into(),
        &context.into(),
        observed_damage,
        iv_max,
    );
    to_js(cands.into_iter().map(WasmStatCandidate::from).collect::<Vec<_>>())
}

/// 我方攻击敌方：观测伤害 → 敌方防御属性 (个体值 × 性格方向) 候选。
///
/// 入参：attacker = 我方攻击者实际六维（已知），defender_base = 敌方受击者
/// 种族值（图鉴已知）；其余同 [reverse_attacker_stat_from_damage]。
/// 敌方 HP 不进伤害公式（仅进 hp_percent），故对敌方 HP 维零约束——HP 约束
/// 来自 [reverse_pet_stats_totals] 的 total 反解通道。
#[wasm_bindgen]
pub fn reverse_defender_stat_from_damage(
    attacker: JsValue,
    defender_base: JsValue,
    skill: JsValue,
    context: JsValue,
    observed_damage: i32,
    iv_max: i32,
) -> Result<JsValue, JsValue> {
    let attacker: WasmPetStats = from_js(attacker)?;
    let defender_base: WasmPetBaseStats = from_js(defender_base)?;
    let skill: WasmSkill = from_js(skill)?;
    let context: WasmBattleContext = from_js(context)?;
    let cands = damage_core::damage_reverse::reverse_defender_stat_from_damage(
        &attacker.into(),
        &defender_base.into(),
        &skill.into(),
        &context.into(),
        observed_damage,
        iv_max,
    );
    to_js(cands.into_iter().map(WasmStatCandidate::from).collect::<Vec<_>>())
}

/// 先手关系观测 → 敌方速度维 (个体值 × 性格方向) 候选（闭区间语义）。
///
/// 入参：ordering = "enemy_first"（敌先手 ⇒ 敌速 ≥ 我速，含同速随机先手）/
/// "our_first"（我方 ⇒ 敌速 ≤ 我速），其余值**报错**（观测语义不可兜错）；
/// our_speed 须为结算时刻有效速度，先手类技能（priority）回合不得作为观测。
#[wasm_bindgen]
pub fn reverse_speed_candidates(
    enemy_speed_base: i32,
    our_speed: i32,
    ordering: &str,
    rounding_mode: &str,
    iv_max: i32,
) -> Result<JsValue, JsValue> {
    let ordering = match ordering {
        "enemy_first" => damage_core::stat_reverse::SpeedOrdering::EnemyFirst,
        "our_first" => damage_core::stat_reverse::SpeedOrdering::OurFirst,
        other => return Err(JsValue::from_str(&format!("unknown ordering: {other}"))),
    };
    let cands = damage_core::stat_reverse::reverse_speed_from_ordering(
        enemy_speed_base,
        our_speed,
        ordering,
        parse_rounding_mode(rounding_mode),
        iv_max,
    );
    to_js(cands.into_iter().map(WasmStatCandidate::from).collect::<Vec<_>>())
}

/// 六维 total 观测（0x0102 素材）→ 整只信念解集（全部一致性格 + 逐维个体值）。
///
/// 入参：base = 敌方种族值（图鉴），observed = 观测 total 六维，rounding_mode /
/// iv_max 同上。出参：WasmNatureSolution[]（空 = 观测矛盾）。
#[wasm_bindgen]
pub fn reverse_pet_stats_totals(
    base: JsValue,
    observed: JsValue,
    rounding_mode: &str,
    iv_max: i32,
) -> Result<JsValue, JsValue> {
    let base: WasmPetBaseStats = from_js(base)?;
    let observed: WasmPetStats = from_js(observed)?;
    let sols = damage_core::stat_reverse::reverse_pet_stats(
        &base.into(),
        &observed.into(),
        parse_rounding_mode(rounding_mode),
        iv_max,
    );
    to_js(sols.into_iter().map(WasmNatureSolution::from).collect::<Vec<_>>())
}

/// 单属性候选 → 整只信念解集（部分观测起步提升原语）。
///
/// 入参：stat = "hp"/"attack"/"magic_attack"/"defense"/"magic_defense"/"speed"
/// （未知值报错），candidates = [reverse_*] 出参原样回传，iv_max 同上。
/// 出参：WasmNatureSolution[]（其余属性 = 全区间未知，仅该维受约束）。
#[wasm_bindgen]
pub fn reverse_lift_solutions(
    stat: &str,
    candidates: JsValue,
    iv_max: i32,
) -> Result<JsValue, JsValue> {
    let stat = parse_stat_type(stat)
        .ok_or_else(|| JsValue::from_str(&format!("unknown stat: {stat}")))?;
    let candidates: Vec<WasmStatCandidate> = from_js(candidates)?;
    let sols = damage_core::damage_reverse::solutions_from_partial_observation(
        stat,
        &candidates.into_iter().map(Into::into).collect::<Vec<_>>(),
        iv_max,
    );
    to_js(sols.into_iter().map(WasmNatureSolution::from).collect::<Vec<_>>())
}

/// 信念硬过滤 + 维级收窄（每条新观测后的增量原语）。
///
/// 入参：solutions = 当前信念解集（本族导出出参原样回传），stat / candidates
/// = 新观测转成的目标维候选。出参：存活解（该维个体值集已收敛为交集），
/// 空数组 = 新观测与全部现存解矛盾（调用方保留旧信念并留痕，禁静默清空）。
#[wasm_bindgen]
pub fn reverse_filter_solutions(
    solutions: JsValue,
    stat: &str,
    candidates: JsValue,
) -> Result<JsValue, JsValue> {
    let stat = parse_stat_type(stat)
        .ok_or_else(|| JsValue::from_str(&format!("unknown stat: {stat}")))?;
    let solutions: Vec<WasmNatureSolution> = from_js(solutions)?;
    let candidates: Vec<WasmStatCandidate> = from_js(candidates)?;
    let filtered = damage_core::damage_reverse::filter_solutions_by_stat_candidates(
        &solutions.into_iter().map(Into::into).collect::<Vec<_>>(),
        stat,
        &candidates.into_iter().map(Into::into).collect::<Vec<_>>(),
    );
    to_js(filtered.into_iter().map(WasmNatureSolution::from).collect::<Vec<_>>())
}

/// 信念解集 → 逐属性两极总属性区间（preview / set_enemy_variants 消费格式）。
///
/// 入参：base = 敌方种族值，solutions = 信念解集，rounding_mode 同上。
/// 出参：{ min, max }（WasmPetStats 对）；**空信念 → null**（观测矛盾，
/// 调用方不得注入兜底值）。
#[wasm_bindgen]
pub fn reverse_belief_extremes(
    base: JsValue,
    solutions: JsValue,
    rounding_mode: &str,
) -> Result<JsValue, JsValue> {
    let base: WasmPetBaseStats = from_js(base)?;
    let solutions: Vec<WasmNatureSolution> = from_js(solutions)?;
    let extremes = damage_core::stat_reverse::belief_stat_extremes(
        &base.into(),
        &solutions.into_iter().map(Into::into).collect::<Vec<_>>(),
        parse_rounding_mode(rounding_mode),
    );
    to_js(extremes.map(|(min, max)| WasmBeliefExtremes {
        min: WasmPetStats::from(min),
        max: WasmPetStats::from(max),
    }))
}

/// 计算克制倍率（克制加法叠加 + 抵抗乘法叠加）。
///
/// 入参：effects = 字符串数组，元素为 "weak"/"resist"/"normal"。
/// 出参：f64 倍率。
#[wasm_bindgen]
pub fn calculate_type_modifier(effects: JsValue) -> Result<f64, JsValue> {
    let effects: Vec<String> = from_js(effects)?;
    let parsed: Vec<damage_core::TypeEffectiveness> = effects
        .iter()
        .map(|e| match e.as_str() {
            "weak" => damage_core::TypeEffectiveness::Weak,
            "resist" => damage_core::TypeEffectiveness::Resist,
            _ => damage_core::TypeEffectiveness::Normal,
        })
        .collect();
    Ok(damage_core::calculate_type_modifier(&parsed))
}

/// 计算攻防等级系数。
#[wasm_bindgen]
pub fn calculate_attack_defense_rank_modifier(
    attack_increase_rate: f64,
    defense_decrease_rate: f64,
    attack_decrease_rate: f64,
    defense_increase_rate: f64,
) -> f64 {
    damage_core::calculate_attack_defense_rank_modifier(
        attack_increase_rate,
        defense_decrease_rate,
        attack_decrease_rate,
        defense_increase_rate,
    )
}

/// 计算最终乘区（普通增伤/减伤合并为 additive_percent，独立减伤放入 multiplicative）。
#[wasm_bindgen]
pub fn calculate_final_modifier(additive_percent: f64, multiplicative: JsValue) -> Result<f64, JsValue> {
    let multiplicative: Vec<f64> = from_js(multiplicative)?;
    Ok(damage_core::calculate_final_modifier(additive_percent, &multiplicative))
}

/// 计算星陨印记威力（Power = X² + 24X - 24）。
#[wasm_bindgen]
pub fn calculate_starfall_mark_power(stacks: i32) -> i32 {
    damage_core::calculate_starfall_mark_power(stacks)
}

/// 计算星陨印记引爆伤害。
///
/// `attacker_level` = 攻击方战斗内有效等级，等级系数 (0.45L+10)/41
/// （60 级 = 37/41；2026-11-14 CORR-BATTLE-072 前写死 0.9）。
#[wasm_bindgen]
pub fn calculate_starfall_mark_explosion(
    attacker: JsValue,
    defender: JsValue,
    trigger_category: &str,
    stacks: i32,
    attacker_level: i32,
    attack_increase_rate: f64,
    defense_decrease_rate: f64,
    defense_increase_rate: f64,
    attack_decrease_rate: f64,
    type_modifier: f64,
    damage_reduce: f64,
) -> Result<JsValue, JsValue> {
    let attacker: WasmPetStats = from_js(attacker)?;
    let defender: WasmPetStats = from_js(defender)?;

    let result = damage_core::calculate_starfall_mark_explosion(
        &attacker.into(),
        &defender.into(),
        parse_skill_category(trigger_category),
        stacks,
        attacker_level,
        attack_increase_rate,
        defense_decrease_rate,
        defense_increase_rate,
        attack_decrease_rate,
        type_modifier,
        damage_reduce,
    );
    to_js(WasmStarfallMarkResult::from(result))
}

/// 计算双方互相攻击的伤害。
#[wasm_bindgen]
pub fn calculate_both_directions(
    my_pet: JsValue,
    enemy_pet: JsValue,
    my_skill: JsValue,
    enemy_skill: JsValue,
    my_attack_context: JsValue,
    enemy_attack_context: JsValue,
) -> Result<JsValue, JsValue> {
    let my_pet: WasmPetStats = from_js(my_pet)?;
    let enemy_pet: WasmPetStats = from_js(enemy_pet)?;
    let my_skill: WasmSkill = from_js(my_skill)?;
    let enemy_skill: WasmSkill = from_js(enemy_skill)?;
    let my_attack_context: WasmBattleContext = from_js(my_attack_context)?;
    let enemy_attack_context: WasmBattleContext = from_js(enemy_attack_context)?;

    let result = damage_core::calculate_both_directions(
        &my_pet.into(),
        &enemy_pet.into(),
        &my_skill.into(),
        &enemy_skill.into(),
        &my_attack_context.into(),
        &enemy_attack_context.into(),
    );
    to_js(WasmBothDirectionsDamageResult::from(result))
}

/// 根据性格名解析为 NatureModifier。
///
/// 性格名格式："中文名 属性+ 属性-"，如 "胆小 速度+ 物攻-"。
/// 解析失败 / null / "无修正" → 中性。
#[wasm_bindgen]
pub fn parse_nature_modifier(name: Option<String>) -> Result<JsValue, JsValue> {
    let result = damage_core::parse_nature_modifier(name.as_deref());
    to_js(WasmNatureModifier::from(result))
}

/// 属性英文名 → 中文带"系"后缀全称（未知返回原值兜底）。
#[wasm_bindgen]
pub fn element_type_label(name: &str) -> String {
    damage_core::ElementType::label_for_name(name)
}

/// 计算攻击属性对防守方（可能双属性）的最终克制倍率。
///
/// 入参：attack_type = 属性英文名（如 "fire"），
/// defend_types = 防守属性英文名数组（如 ["grass", "water"]）。
/// 出参：f64 倍率（2.0 克制 / 0.5 抵抗 / 1.0 普通）。
#[wasm_bindgen]
pub fn get_type_effectiveness(attack_type: &str, defend_types: JsValue) -> Result<f64, JsValue> {
    let defend_types: Vec<String> = from_js(defend_types)?;
    let attack = parse_element_type(attack_type);
    let defends: Vec<damage_core::ElementType> = defend_types
        .iter()
        .filter_map(|t| parse_element_type(t))
        .collect();

    // 攻击属性未知 → 按普通 1.0 兜底（与 FFI 层语义一致，避免 panic）。
    let Some(attack) = attack else {
        return Ok(1.0);
    };

    Ok(damage_core::type_chart::full_type_chart().multiplier_against(attack, &defends))
}

/// OCR 文本繁→简归一化（名字类精确比对兜底）。
///
/// 游戏美术字体常把简体字渲染成繁体字形，OCR 按**字形**输出繁体（真机实证：
/// 「無敵戰神DQ」），而各端持有的玩家名 / 精灵名是简体，直接用 `===` 比对会
/// 静默落 draw（游戏无平局，等价于判定失败）。调用方须**对两侧同时**归一化
/// 后再比对，且仅用于比对、不得覆盖展示原文。
///
/// 单一真相源：`battle_ai::text_normalize`（L1-018）。只做繁→简单字映射，
/// 不做空白 / 标点 / 大小写 / 编辑距离（属调用方口径）。
///
/// 入参：原始 OCR 文本；出参：逐字符繁→简后的文本（非繁字原样穿透）。
#[wasm_bindgen]
pub fn normalize_trad_to_simp(text: &str) -> String {
    battle_ai::text_normalize::normalize_trad_to_simp(text)
}

// 属性英文名 → ElementType：单点实现移至 boundary_common::parse（根部 use 导入，
// 原 wasm 本地副本与 ffi 版本已漂移——ffi 带 to_lowercase，统一取 ffi 超集语义）。

// ══════════════════════════════════════════════
//  战斗引擎 WASM 导出（battle-core + battle-ai）
// ══════════════════════════════════════════════
//
// 复用 core/ffi battle_session 的会话模式：
// - 前端提交简化战斗快照 JSON（双方精灵/技能/六维）→ Rust 组装最小 BattleState
// - Rust 持有会话（OnceLock<Mutex<Option<SessionState>>>），前端逐回合提交动作
// - 回合结算由 battle-core 引擎完成（与 Flutter/Android 同一引擎，保证一致性）
// - AI 侧动作由 battle-ai MCTS 决策（search 内部深拷贝，不改动会话状态）
//
// 前端依赖：
//   const wasm = await import('/wasm/battle-core.js');
//   await wasm.default();
//   const init = wasm.battle_start(snapJson, 'Standard');      // → 初始状态 JSON
//   const res = wasm.battle_step_both(action0Json, action1Json); // → 回合结果 JSON
//   wasm.battle_end();
//
// 与 FFI 接口契约一致：动作 JSON 为 use_skill / switch_pet / resonance_only / wait，
// 返回 JSON 为 { turn, sides, winner, log, finished }。

pub(crate) mod battle_session {
    use battle_core::models::battle_action::BattleAction;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleState, PendingSwitchRequest};
    use battle_core::engine::battle_engine::BattleEngine;
    use battle_core::engine::faint_handler::FaintHandler;
    use battle_core::abilities::{TraitAwareHooks, TraitRegistry};
    use battle_ai::enemy_model::EnemyModel;
    use battle_ai::perception::belief::ObservedVisibility;
    use std::sync::{Mutex, OnceLock};
    use base64::Engine;
    // ADR-047 O-1：快照 DTO 超集 + 组装逻辑单点实现（原本模块内 SnapXxx /
    // to_specs / build_state / grade_config / generate_fallback_action /
    // paused_awaiting_input / battle_action_to_json 删除；行为等价性见 snapshot
    // 模块注释。battle_action_to_json 第二参 = wasm 契约形态（不输出 skill_choice 键））。
    pub use boundary_common::snapshot::{
        SnapBattle, SnapPet, SnapSkill, battle_action_to_json, build_state,
        generate_fallback_action, grade_config, paused_awaiting_input, to_specs,
    };

    /// 一局对战的会话状态。
    pub struct SessionState {
        pub state: BattleState,
        pub engine: BattleEngine,
        pub ai_grade: String,
        /// 已执行「回合准备（1.5–1.9）」的 turn 号（ADR-329 1b：**会话级**，原为进程级
        /// `PREPARED_TURN` 静态——全局口径下两个会话同回合会互相吞掉「已准备」标记，
        /// 句柄并存（闸 1 回放 + 线上采集）时会静默少跑/多跑一次 pre-action）。
        pub prepared_turn: Option<i32>,
        /// ADR-135 P3：训练对手（ghost）风格采样器（`None` = 未绑定 / 未传送）。
        pub ghost_sampler: Option<battle_ai::opponent_sampler::HabitOpponentSampler>,
        /// 保真权重 λ（0 = 纯底盘；1 = 纯模仿；无 ghost 时忽略）。
        pub ghost_lambda: f64,
        /// 已积累的回合结果日志（跨回合保留，供 UI 全程展示）。
        pub battle_log: Vec<String>,
        /// 2026-10-18：开局命格快照（协议真值回正用）——影子仿真自死会扣穿命格
        /// （实机 R17 起 `winner` 被误置 ⇒ 引擎冻结、面板命 0 却仍有存活）。
        /// 注入时按「开局命格 − 协议阵亡数」回正（只抬不压，保留特性额外扣减）。
        pub initial_lives: [i32; 2],
        /// 2026-10-18 · L4b：协议注入的吸血 buff 宠物下标（`source="protocol"`）——
        /// 每次注入先清本账再按观测重建（协议权威；引擎自身仿真的吸血不在账内，不清）。
        pub protocol_vampirism: Vec<(usize, usize)>,
        /// 暂停-恢复：阵亡/脱离换人暂停时保存的原始动作（恢复时携带重新执行 execute_turn）。
        pub pending_actions: Option<(BattleAction, BattleAction)>,
        /// 本回合双方实际执行动作（side0=玩家/手动，side1=AI），finish_json 导出
        /// action0/action1 用（对齐 FFI pending_action0/1 契约；审计 P1：WASM
        /// 从不导出 ⇒ Web 无法核对本回合双方动作）。
        pub last_actions: Option<(BattleAction, BattleAction)>,
        /// 观测口径曝光账（ADR-139/179）：`[侧][宠槽][技能槽]`——本回合实际施放的
        /// 技能置位（语义同 self-play `TurnRecorder::mark_revealed`：技能一经施放即公开）。
        /// 军师 observed 网的 `set_reveal` 快照来源；新对局随会话重建归零。
        pub reveals: [[[bool; 4]; 9]; 2],
        /// ADR-487：公开施放观测账（`[侧] → 宠槽 → 技能面号位 → 观测技能名`）——
        /// 只记「携带面原槽位且非本回合变形技」的公开施放（`observed_cast_face_index`
        /// 守卫，CORR-BATTLE-093 不冻结变形技）；`mark_action_reveals` 在执行前写入。
        /// 信念快照的 `ObservedVisibility.enemy_revealed_skill_slots` 由此构建。
        /// 随会话创建而空（新局自动复位）。
        pub observed_skill_slots: [std::collections::BTreeMap<usize, std::collections::BTreeMap<usize, String>>; 2],
        /// ADR-474 D1：决策点修订号跟踪器（同纪元内观测序状态修订计数；身份层变化
        /// 归零）。会话锁已保证独占访问，`RefCell` 仅供只读入口（advice / 快照导出 /
        /// LLM 上下文）在 `&SessionState` 上观测推进；新局自动复位。
        pub decision_revision: std::cell::RefCell<battle_ai::decision_revision::DecisionRevisionTracker>,
        /// 敌方博弈模型（M4 对手建模）：记录敌方（side 1）每回合实际指令动作，
        /// 维护 5 战术风格贝叶斯后验，供军师「博弈倾向」模块查询（对齐 Flutter
        /// `battle_advisor.dart` MctsBattleAdvisor._stylePosterior）。
        pub enemy_model: EnemyModel,
        /// 玩家行为经验库（P0-6 对手建模，审计 P1 平台对齐）：逐回合记录玩家
        /// （side 0）指令动作；Standard/Elite 档的 AI 用 [battle_ai::MixedOpponentSampler]
        /// 按 model_probability（0.7/0.85）采样预测玩家行为。与 FFI 同名同义；
        /// 历史记录经 `load_experience_records` 注入、`export_experience_records` 导出。
        pub experience: battle_ai::ExperienceDB,
        /// 敌方配置信念（ADR-097 P2）：按（side, 槽位）逐精灵维护观测序贯收窄的
        /// 解集。随会话创建而空、随会话结束而弃（新对局边界自动复位，禁跨局残留）。
        pub enemy_beliefs: std::collections::HashMap<(usize, usize), EnemyBelief>,
        /// ADR-132 P0-①（2026-10-16）：协议即时改名台账——`(侧下标, 旧名) → 宠物下标`。
        /// 注入行 / 出战名按名定位失败时回落本表（O(1) 兼容层，D4=(a)）；**同实例改名 ≠
        /// 换人**——`battle_apply_protocol_truth` 只改 `spec.name` + 登本表，`current_idx`/
        /// HP/命格/状态一律不动。随会话创建而空（新对局自动复位，禁跨局残留）。
        pub protocol_name_aliases: std::collections::HashMap<(usize, String), usize>,
        /// ADR-178（2026-10-22）：协议实例锚表——`(侧下标, 宠物下标) → entity_id`
        /// （0x1316/0x131a creature `f1`，与 0x132c roster 行 `entity` 同空间，ADR-114
        /// 实测簇绑定 100%）。**身份键，非显示属性**：播种（`SnapPet.entity_id`）/
        /// 占位换真身 upsert / 真值注入行回填三处登记；快照导出统一经
        /// [`sess_state_json`] 注入 `pets[i].entityId` 供 TS 精确定位宠物——替代
        /// 名字模糊匹配（名字是显示层属性：昵称/形态名/进化旧名/同侧同名都会破坏
        /// 名字键）。占位降级 upsert 不带 entity ⇒ 摘除。随会话创建而空（新局
        /// 自动复位，禁跨局残留，L1-019）。
        pub pet_entity_ids: std::collections::HashMap<(usize, usize), u64>,
        /// ADR-459 P2-1：技能回合态（冷却/蓄力）真值覆盖表；随会话创建而空。
        pub skill_runtime_truth: battle_core::protocol_apply::RuntimeTruthTable,
        /// RM-LINEUP-007 B：当前计划步搜索偏置提示（用户队卡意图先验；只软偏置根层，
        /// 不写真值/不限制合法集）。随会话创建而空，由 `advisor_set_plan_prior` 更新。
        pub plan_prior_hint: Option<battle_ai::team_plan::PlanPriorHint>,
        /// ADR-588（军师敌方能力等级增益注入）：敌方能力等级净层数暂存账本。
        /// 协议真值注入时敌方能力等级**不写** `sess.state`（防双计红线），暂存于此；
        /// 仅军师搜索前在 state **克隆**上种子（`seed_enemy_stat_stages`）。
        /// 随会话创建而空，新局自动复位。
        pub enemy_stat_stages: battle_core::calibration::EnemyStatStageLedger,
        /// S2 首片：根层计划先验配置（权重/启用/来源标记；缺省 0.2 + 启用 + 来源 Plan，
        /// 由 `advisor_set_plan_prior_config` 更新；无配置路径行为逐值不变）。
        pub plan_prior_config: battle_ai::mcts_agent::PlanPriorConfig,
        /// ADR-584 P1 后段切片：均衡安全底展示上下文（`None` = 默认关；由
        /// `advisor_set_equity_floor` 启用/更新配置/关闭）。启用时跨回合累积敌方已观测
        /// 抽象动作类计数；作业打开时克隆采样（打开后 set 不影响在途作业）。
        pub equity_floor: Option<battle_ai::equity_floor::EquityFloorCtx>,
        /// ADR-590：对手倾向有界剥削上下文（**会话默认开** = `Some(默认配置)`，用户
        /// 2026-12-30 拍板「决策默认开」；回滚 = `advisor_set_bounded_exploit(false,…)`）。
        /// 跨回合累积敌方抽象动作类计数；作业打开时克隆采样（打开后 set 不影响在途）。
        pub bounded_exploit: Option<battle_ai::bounded_exploit::BoundedExploitCtx>,
        /// RM-AI-031：goal 词表 + 效果绑定（`advisor_load_goal_vocab` 宿主注入；种子
        /// 单源 = `assets/seed_data/gamescript_goal_vocab.json` / `gamescript_effect_bindings.json`）。
        /// 随会话建立为空。
        pub goal_vocab: Option<battle_core::gamescript::GoalVocabFile>,
        pub goal_bindings: Option<battle_core::gamescript::EffectBindings>,
        /// RM-AI-031：剧本里程碑事件折叠器（内含 `GamescriptParser` 与幂等 events 游标；
        /// `None` = 剧本未启用 / 词表未装 / 剧本解析失败——显式降级，不猜）。
        pub plan_adapter: Option<self_play::gamescript_event_adapter::EngineEventAdapter>,
    }

    /// 单精灵敌方配置信念（ADR-097 P2 · D3 序贯收窄）。
    ///
    /// - `solutions = None` ⇒ 尚无有效观测；`Some(空)` 不会出现（矛盾时保留旧解）。
    /// - 矛盾（观测与全部现存解不一致 / 观测本身无配置可复现）⇒ **保留上一非空
    ///   信念** + 计数留痕（L1-019：禁静默清空/兜底）。
    #[derive(Default)]
    pub struct EnemyBelief {
        solutions: Option<Vec<damage_core::stat_reverse::NatureSolution>>,
        applied: u32,
        contradictions: u32,
        rejected: u32,
        last_reason: String,
        /// ADR-401 批A：乘区证据账本（矛盾观测的 obs/模型 比值；**不参与属性解**，
        /// 证据与结论分离——重放/撤回信念时随 beliefs map 一起清空）。
        multiplier_evidence: damage_core::damage_reverse::MultiplierEvidence,
        /// ADR-445 D5：不可比观测按原因计数（ADR-444 D4.3 的 reason 码）。
        /// 用于实机量化「白名单是否把输入饿死」，不参与属性解。
        not_comparable_by_reason: std::collections::BTreeMap<&'static str, u32>,
        /// ADR-445 D5：影子评估——等级门放行后会 applied / contradiction 的条数。
        /// 只计数与留痕（`shadow_last_range`），**不写主解集**。
        shadow_applied: u32,
        shadow_contradictions: u32,
        shadow_last_range: Option<(i32, i32)>,
        /// ADR-514 D2：预设 seed 来源标记（None=纯观测；Some=预设注入，留痕审计）。
        seed_source: Option<String>,
        /// ADR-514 D3：seed 与观测矛盾计数（≥2 弃置；弃置后保留作终局留痕，不参与逻辑）。
        seed_contradictions: u32,
    }

    impl EnemyBelief {
        /// ADR-504：观测解集只读视图（`None` = 无有效观测）。
        pub fn solutions_ref(&self) -> Option<&[damage_core::stat_reverse::NatureSolution]> {
            self.solutions.as_deref()
        }
    }

    impl SessionState {
        /// ADR-478 I2 / ADR-504：把会话观测到的敌方配置信念解集投影为六维候选约束
        /// （按槽，仅公开观测推导；只读、不改信念状态）。供信念快照收窄面板合法区间。
        pub fn observed_stat_candidates(
            &self,
            opp_side: usize,
        ) -> Vec<battle_ai::perception::belief::ObservedSlotStatCandidates> {
            battle_ai::perception::belief::observed_stat_candidates_from_solutions(
                opp_side,
                self.enemy_beliefs
                    .iter()
                    .map(|((side, slot), belief)| (*side, *slot, belief.solutions_ref())),
            )
        }
    }

    static SESSION: OnceLock<Mutex<Option<SessionState>>> = OnceLock::new();

    /// 曝光账更新（ADR-139/179）：**execute_turn 前**调用（捕获施放时在场宠槽）。
    /// 语义同 self-play `TurnRecorder::mark_revealed`：技能一经施放即公开；
    /// 幂等（bool OR），恢复路径重复执行同一动作对不重复计。
    ///
    /// ADR-487：同时把「携带面原槽位且非变形」的公开施放写入 `observed_skill_slots`
    /// （号位保留，供信念快照 `ObservedVisibility` 构建；`observed_cast_face_index`
    /// 单点守卫拦住追加技能/本回合变形技，CORR-BATTLE-093 不冻结变形技）。
    pub(crate) fn mark_action_reveals(
        sess: &mut SessionState,
        a0: &BattleAction,
        a1: &BattleAction,
    ) {
        let slot0 = sess.state.sides[0].current_idx;
        let slot1 = sess.state.sides[1].current_idx;
        // 先只读收集观测（state 在执行前），再一次性落账（借用分离）。
        let mut observed: Vec<(usize, usize, usize, String)> = Vec::new();
        for (side, slot, action) in [(0usize, slot0, a0), (1usize, slot1, a1)] {
            if let BattleAction::UseSkill { skill_index, .. } = action {
                if let Some((face, name)) = boundary_common::advisor::observed_cast_record(
                    &sess.state,
                    side,
                    slot,
                    *skill_index,
                ) {
                    observed.push((side, slot, face, name));
                }
            }
        }
        if let BattleAction::UseSkill { skill_index, .. } = a0 {
            if slot0 < 9 && *skill_index < 4 {
                sess.reveals[0][slot0][*skill_index] = true;
            }
        }
        if let BattleAction::UseSkill { skill_index, .. } = a1 {
            if slot1 < 9 && *skill_index < 4 {
                sess.reveals[1][slot1][*skill_index] = true;
            }
        }
        for (side, slot, face, name) in observed {
            sess.observed_skill_slots[side]
                .entry(slot)
                .or_default()
                .insert(face, name);
        }
    }

    /// ADR-487：当前军师信念配置（单点实现在 `boundary_common::advisor`，wasm/FFI 共用）。
    fn advisor_belief_config() -> battle_ai::perception::belief::AdvisorBeliefHostConfig {
        boundary_common::advisor::advisor_belief_host_config()
    }

    /// ADR-474 D1：在读取边界观测会话决策修订号（同纪元状态变化 +1，身份层变化归零；
    /// 重复读取幂等）。advice / 会话快照导出 / LLM 上下文共用同一观测口径。
    pub(crate) fn observe_decision_revision(sess: &SessionState) -> u32 {
        sess.decision_revision.borrow_mut().observe(&sess.state)
    }

    /// ADR-487 审计锚：wasm 构建身份（构建期 canary 形如 `loy-<commit7>-<UTC>`；
    /// dev / 空 canary 构建回落 `dev+contract:<contract_hash>`，至少区分跨语言契约面）。
    pub(crate) fn advisor_engine_rev() -> String {
        let canary = crate::build_canary();
        if canary == "dev" || canary.trim().is_empty() {
            format!("dev+contract:{}", crate::contract_hash())
        } else {
            canary
        }
    }

    /// ADR-487：导出决策点快照时冻结的版本锚（与 `advisor_belief_setup` 同源；
    /// prior_version 仅在宿主配置启用且消费先验包时给出——不消费不给，避免锚与
    /// 实际消费口径不一致）。
    fn advisor_snapshot_anchors() -> battle_ai::perception::belief::VersionAnchors {
        let cfg = advisor_belief_config();
        let prior_version = if cfg.enabled && cfg.use_prior {
            boundary_common::advisor::advisor_prior_version()
        } else {
            None
        };
        boundary_common::advisor::advisor_version_anchors(&advisor_engine_rev(), None, prior_version)
    }

    /// ADR-487：由会话公开观测账构建决策点可见性（仅公开事实；不含隐藏真值）。
    fn belief_visibility_from_session(sess: &SessionState, side: usize) -> ObservedVisibility {
        let cfg = advisor_belief_config();
        let opp = 1usize.wrapping_sub(side);
        let empty = std::collections::BTreeMap::new();
        let slots = sess.observed_skill_slots.get(opp).unwrap_or(&empty);
        boundary_common::advisor::belief_visibility_from_observations(
            &sess.state,
            side,
            cfg.visibility_policy,
            slots,
        )
    }

    /// ADR-487：仅由公开状态构建可见性（快照缺 visibility 时的兜底：协议名单 + 在场形态；
    /// 不含施放史，显式降级由调用方/日志留痕）。
    fn belief_visibility_from_state(state: &BattleState, side: usize) -> ObservedVisibility {
        let cfg = advisor_belief_config();
        boundary_common::advisor::belief_visibility_from_state(state, side, cfg.visibility_policy)
    }

    /// ADR-487：按宿主配置构建军师作业/同步建议的信念多世界输入（单点边界层）。
    /// ADR-504：附带观测六维候选约束（来自 `enemy_beliefs` 解集，空 = 旧行为）。
    fn advisor_belief_setup(
        state: &BattleState,
        side: usize,
        enemy_model: &battle_ai::EnemyModel,
        visibility: ObservedVisibility,
        observed_stat_candidates: &[battle_ai::perception::belief::ObservedSlotStatCandidates],
        revision: u32,
    ) -> Option<battle_ai::AdvisorBeliefSetup> {
        let cfg = advisor_belief_config();
        boundary_common::advisor::advisor_belief_setup(
            state,
            side,
            enemy_model,
            visibility,
            observed_stat_candidates,
            &cfg,
            &advisor_engine_rev(),
            revision,
            None,
        )
    }

    pub(crate) fn session() -> &'static Mutex<Option<SessionState>> {
        SESSION.get_or_init(|| Mutex::new(None))
    }

    /// 会话锁获取（毒化自动恢复，语义同 ffi 侧 session_lock / db_conn 的历史教训修复）：
    /// 某次锁内 panic 毒化 Mutex 后直接取回内部值继续，单次失败不再放大为
    /// 后续所有调用的 PoisonError。
    pub(crate) fn session_lock() -> std::sync::MutexGuard<'static, Option<SessionState>> {
        session().lock().unwrap_or_else(|e| e.into_inner())
    }

    /// ADR-178：查槽位实例锚（会话表优先，本拍新增绑定兜底——同一 apply 调用内
    /// 行回填与出战位切换的一致视图）。
    pub(crate) fn entity_at(
        map: &std::collections::HashMap<(usize, usize), u64>,
        extra: &[((usize, usize), u64)],
        side: usize,
        idx: usize,
    ) -> Option<u64> {
        // ADR-329 D1：与行解析同一份实现（`battle-core::protocol_apply`）——
        // 禁在此重写「先查锚表、再查本拍待回填」的顺序。
        battle_core::protocol_apply::entity_at(map, extra, side, idx)
    }

    /// ADR-178：实例锚注入快照——`sides[i].pets[j].entityId`（无锚槽不写键，
    /// 旧客户端零感知）。幂等、只读会话表。
    fn inject_pet_entities(
        v: &mut serde_json::Value,
        map: &std::collections::HashMap<(usize, usize), u64>,
    ) {
        let Some(obj) = v.as_object_mut() else { return };
        let Some(sides) = obj.get_mut("sides").and_then(|s| s.as_array_mut()) else {
            return;
        };
        for (side_idx, side) in sides.iter_mut().enumerate() {
            let Some(pets) = side.get_mut("pets").and_then(|p| p.as_array_mut()) else {
                continue;
            };
            for (pet_idx, pet) in pets.iter_mut().enumerate() {
                if let Some(e) = map.get(&(side_idx, pet_idx)) {
                    if let Some(po) = pet.as_object_mut() {
                        po.insert("entityId".to_string(), serde_json::json!(e));
                    }
                }
            }
        }
    }

    /// ADR-178：会话态 → 快照 JSON（boundary 状态 + 实例锚注入）。会话快照出口
    /// 统一走本函数（finish_json / pending_json / upsert / replace_runtime_skill），
    /// TS 侧从引擎快照即可按实体定位宠物——不维护第二份会漂移的映射。
    pub(crate) fn sess_state_json(sess: &SessionState) -> serde_json::Value {
        let mut v = state_to_json(&sess.state);
        inject_pet_entities(&mut v, &sess.pet_entity_ids);
        v
    }

    /// 测试入口：当前会话状态 JSON（E5 first_move_rule 断言用；prod 路径走
    /// `battle_current_snapshot`）。无会话 → `null`。
    #[cfg(test)]
    pub fn sess_state_json_for_test() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session_lock();
        match guard.as_ref() {
            Some(sess) => sess_state_json_for_test_in(sess),
            None => "null".to_string(),
        }
    }

    #[cfg(test)]
    fn sess_state_json_for_test_in(sess: &SessionState) -> String {
        sess_state_json(sess).to_string()
    }

    // ── 2026-10-20（F-145）：回合准备与动作结算拆分 ─────────────────────────────
    /// 已执行「回合准备（1.5–1.9）」的 turn 号（**会话级字段** `SessionState::prepared_turn`）。
    ///
    /// 背景：引擎 1.8 技能传动属于**回合开始**阶段，但旧集成只在收束后 `step_both` 内执行
    /// ⇒ 传动结果要等该回合结束才上屏（实机「械斗传动永远慢一回合」，换入宠更晚）。
    /// 现在驱动层在回合开始调用 `prepare_turn`（执行 1.5–1.9），`step_both` 检测到本 turn
    /// 已准备就跳过 pre-action，只跑动作结算。
    ///
    /// ADR-329 1b（2026-11-11）：标记从进程级 `OnceLock<Mutex<Option<i32>>>` 搬进会话——
    /// 全局口径下「同 turn 号」的另一个会话会被误判为已准备（句柄并存时静默丢 pre-action）。
    /// 单全局路径下行为不变（每个会话只被自己消费）。

    /// 若本 turn 已准备过则消费标记并返回 true（同一 turn 只允许一次 pre-action）。
    fn take_prepared_if(sess: &mut SessionState, turn: i32) -> bool {
        if sess.prepared_turn == Some(turn) {
            sess.prepared_turn = None;
            true
        } else {
            false
        }
    }

    /// 清空准备标记（新会话/终局/暂停恢复）。
    fn clear_prepared(sess: &mut SessionState) {
        sess.prepared_turn = None;
    }

    /// 回合准备（1.5 复活 / 1.6 变形 / 1.7 传动前特性 / 1.8 技能传动 / 1.9 伤害预计算）。
    ///
    /// 幂等：同一 turn 重复调用直接返回快照（不再跑 pre-action）。暂停（阵亡待选）时清标记
    /// 并返回 pending，调用方 resolve 后重新调用本函数恢复（引擎 isPreTurnResuming 语义）。
    pub fn prepare_turn() -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        prepare_turn_in(guard.as_mut().ok_or("No battle started")?)
    }

    fn prepare_turn_in(sess: &mut SessionState) -> Result<String, String> {
        if sess.state.winner.is_some() {
            return Ok(finish_json(sess));
        }
        let turn = sess.state.turn;
        if sess.prepared_turn == Some(turn) {
            return Ok(finish_json(sess));
        }
        if sess.engine.execute_pre_action(&mut sess.state) {
            clear_prepared(sess);
            return Ok(finish_json(sess));
        }
        if BattleEngine::is_paused(&sess.state) {
            clear_prepared(sess);
            return Ok(pending_json(sess));
        }
        sess.prepared_turn = Some(turn);
        Ok(finish_json(sess))
    }

    /// 组装引擎（注入真实克制表解析器：克制 2.0 / 抵抗 0.5 / 普通 1.0）。
    ///
    /// 交互路径（step / step_both）启用**暂停-恢复协议**：
    /// 阵亡/脱离战场时引擎设置 pending_switch（choice=None）暂停，由驱动层（battle_resolve_switch）
    /// 推送换人请求供玩家选择，选好后设置 choice 再恢复执行（对齐 Dart FaintHandler.petChooser == null 语义）。
    /// MCTS 模拟（battle-ai）使用其内部自建引擎，不受 auto_switch=false 影响。
    fn build_engine() -> BattleEngine {
        let mut handler = FaintHandler::new(Box::new(TraitAwareHooks::new(
            TraitRegistry::default_registry(),
        )));
        handler.auto_switch = false;
        BattleEngine::new(None, Some(handler), crate::type_multiplier)
    }

    /// 动作 JSON → BattleAction（与 `battle_action_to_json` 双向对称）。
    pub fn action_from_json(v: &str) -> Option<BattleAction> {
        use battle_core::models::skill_choice::SkillChoice;
        let j = serde_json::from_str::<serde_json::Value>(v).ok()?;
        let action_type = j.get("type")?.as_str()?;
        match action_type {
            "use_skill" => {
                let choice = j
                    .get("skill_choice")
                    .and_then(|x| x.as_str())
                    .map(|s| SkillChoice::parse(s));
                Some(BattleAction::UseSkill {
                    skill_index: j.get("skill_index")?.as_u64()? as usize,
                    use_resonance: j.get("use_resonance").and_then(|x| x.as_bool()).unwrap_or(false),
                    skill_choice: choice,
                })
            }
            "switch_pet" => Some(BattleAction::SwitchPet {
                pet_index: j.get("pet_index")?.as_u64()? as usize,
                use_resonance: j.get("use_resonance").and_then(|x| x.as_bool()).unwrap_or(false),
            }),
            "resonance_only" => Some(BattleAction::ResonanceOnly),
            // 等待（眩晕时的空动作）：`{"type":"wait"}`，无附加字段。
            "wait" => Some(BattleAction::Wait),
            _ => None,
        }
    }

    // 技能是否为「明暗分支选择」技能：单点实现于 boundary-common（原本地副本删除，
    // 与 ffi 侧逐字一致）。
    pub use boundary_common::snapshot::is_choice_skill;

    /// 技能明/暗分支效果描述（与 is_choice_skill 同构，查全局技能效果注册表）。
    ///
    /// 供前端明/暗分支按钮的效果文本（对齐 Flutter skill_choice_sheet
    /// `effect.getChoiceDescription(choice)`，null 兜底由前端处理）。
    /// [choice]："dark" → Dark，其余（含 "light"）→ Light，与引擎 SkillChoice::parse 一致。
    pub fn get_choice_description(skill_name: &str, choice: &str) -> Option<String> {
        battle_core::abilities::SkillEffectRegistry::default_registry()
            .resolve(skill_name)
            .and_then(|e| {
                e.get_choice_description(battle_core::models::skill_choice::SkillChoice::parse(
                    choice,
                ))
            })
    }

    /// 双方状态 → 描述快照 JSON（前端渲染用）。
    ///
    /// 对齐 Flutter 观察区：除基础状态外，额外暴露天气/印记/Buff/状态效果/特性/先制等
    /// 引擎运行时细节（L1-015 轻量传参，单次只传渲染需要的字段）。
    pub fn state_to_json(state: &BattleState) -> serde_json::Value {
        // ADR-078 P0 单源化：战斗状态视图 JSON 收敛至 boundary_common::state_json
        // （超集双发，两端现行键全保留；本端新增 stat_buffs/pending_*/resonance_magic_name
        // 等超集键，TS 未消费键无影响）。本函数降级为薄壳委托，禁止再手写字段。
        boundary_common::state_json::state_to_json(state)
    }

    /// 编码当前会话战斗状态为 312 维特征（ADR-027，state_snapshot）。
    ///
    /// [side_idx]：视角方索引（0/1），该方信息编码在前 121 维（对齐 Flutter/TFLite
    /// StateEncoder 契约）。返回 `base64(f64 LE 字节序, 312×8 字节)`，与训练侧
    /// `state_snapshot` 解码格式完全一致（字节序封闭）。无活动会话或非法 side_idx
    /// → 空串（调用方应仅在对局进行中调用）。
    pub fn encode_state_features(side_idx: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let Ok(guard) = session().lock() else {
            return String::new();
        };
        let Some(s) = guard.as_ref() else {
            return String::new();
        };
        encode_state_features_in(s, side_idx)
    }

    fn encode_state_features_in(s: &SessionState, side_idx: usize) -> String {
        if side_idx > 1 {
            return String::new();
        }
        // v5 冻结口径（ADR-070 R2：悬浮助手观测契约未跨端升级前保持 312）
        let features = battle_ai::state_encoder::StateEncoder.encode_snapshot_v5(&s.state, side_idx);
        let mut bytes = Vec::with_capacity(features.len() * 8);
        for v in features {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    }

    /// 对位「截断模拟」（实战模式 top-N 关键对位精度升级）。
    ///
    /// **实际实现效果**：用快照（可只含双方各 1 只）构建 `BattleState`，交给完整引擎
    /// 真跑最多 3 回合（[`battle_core::estimator::DEFAULT_MAX_TURNS`]），返回敌方累计
    /// 损失生命与按每回合平均伤害折算的击杀回合数——不是公式估算、不做随机采样。
    ///
    /// 与 Flutter 参考端 `SimulatedEstimator.simulate` 同语义（实现见
    /// `core/battle-core/src/estimator/mod.rs`，含 3 处已登记的差异）。
    ///
    /// 返回 `{ damage, hit_count, defender_hp, ko_hits, damage_percent }`；
    /// 无法模拟（快照非法 / 缺边 / 双方无可用技能 / 暂停反复产生）→ Err，
    /// 调用方应保留静态估算结果（对齐参考端 catch → originalResult）。
    pub fn simulate_matchup(snap_json: &str) -> Result<String, String> {
        let snap = serde_json::from_str::<SnapBattle>(snap_json)
            .map_err(|e| format!("Invalid snapshot JSON: {e}"))?;
        let mut state = build_state(&snap);
        let estimator = battle_core::estimator::SimulatedEstimator::default();
        let estimate = estimator
            .simulate(&mut state, crate::type_multiplier)
            .ok_or_else(|| "模拟不可用（缺边或双方无可用技能）".to_string())?;
        Ok(serde_json::json!({
            "damage": estimate.damage,
            "hit_count": estimate.hit_count,
            "defender_hp": estimate.defender_hp,
            "ko_hits": estimate.ko_hits,
            "damage_percent": estimate.damage_percent,
        })
        .to_string())
    }

    /// 开启新对局：快照 JSON → BattleState + 真实引擎。
    pub fn start(snap_json: &str, ai_grade: &str, ghost_json: Option<&str>) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let (session, init_json) = build_session(snap_json, ai_grade, ghost_json)?;
        // 2026-10-20（F-145）：新会话的准备标记随会话构造为空（ADR-329 1b：会话级字段，
        // 原「清进程级静态」一步不再需要）。
        let mut guard = session_lock();
        *guard = Some(session);
        // ADR-460：新对局 ⇒ 上一个决策点的搜索作业作废（单槽作业表清空，释放树内存）。
        let _ = advisor_jobs_clear();
        Ok(init_json.to_string())
    }

    /// 构造一局会话（**ADR-329 1b-2**）：默认全局与 [`WasmBattleSessionHandle`] 共用同一份构造。
    ///
    /// 不写全局、无 IO——调用方决定把结果存到哪里（默认全局 / 句柄）。
    /// 抽出来的目的：句柄 API 必须复用它，否则又会出现「两份构造」。
    fn build_session(
        snap_json: &str,
        ai_grade: &str,
        ghost_json: Option<&str>,
    ) -> Result<(SessionState, serde_json::Value), String> {
        // 安装 panic hook：Rust panic 时向 JS console 输出详细堆栈（定位引擎崩溃）
        console_error_panic_hook::set_once();
        let snap = serde_json::from_str::<SnapBattle>(snap_json)
            .map_err(|e| format!("Invalid snapshot JSON: {e}"))?;
        // ADR-135 P3：ghost 画像（可选）——`{"counts":{"skill:名":N,...},"games":N,"lambda":0.4}`
        // 键空间 = `EnemyModel::action_identity`（`skill:{名}`/`switch`/`other`，由客户端映射层产出）。
        // 解析失败 ⇒ 报错（不静默降级——调用方是自家客户端，坏载荷必须显性化）。
        let (ghost_sampler, ghost_lambda) = match ghost_json.filter(|s| !s.is_empty()) {
            Some(js) => {
                let v: serde_json::Value = serde_json::from_str(js)
                    .map_err(|e| format!("ghost profile JSON 解析失败: {e}"))?;
                let counts = v
                    .get("counts")
                    .and_then(|c| c.as_object())
                    .map(|o| {
                        o.iter()
                            .filter_map(|(k, val)| {
                                val.as_u64()
                                    .map(|n| (k.clone(), n.min(u64::from(u32::MAX)) as u32))
                            })
                            .collect::<std::collections::HashMap<String, u32>>()
                    })
                    .unwrap_or_default();
                let games = v.get("games").and_then(|g| g.as_u64()).unwrap_or(0);
                let lambda = v
                    .get("lambda")
                    .and_then(|l| l.as_f64())
                    .unwrap_or(0.4)
                    .clamp(0.0, 1.0);
                (
                    Some(battle_ai::opponent_sampler::HabitOpponentSampler::from_profile(
                        counts, games,
                    )),
                    lambda,
                )
            }
            None => (None, 0.0),
        };
        let mut state = build_state(&snap);
        let engine = build_engine();
        // 开局回合前传动（2026-11-11 用户口径：第 1 回合**选技能前**就应有传动阶段）。
        // 置位 opening_transmission_applied ⇒ 首次 execute_pre_action 跳过两段传动（防双传）。
        engine.apply_opening_transmission(&mut state);
        let battle_log: Vec<String> = Vec::new();
        // 2026-10-18：`state` 随后移入会话 ⇒ 命格快照必须先取（struct literal 首字段即 move）。
        let initial_lives = [state.sides[0].lives, state.sides[1].lives];
        // ADR-178：播种即登记协议实例锚（SnapPet.entity_id；TS 播种层从 0x132c 簇→实体
        // 按槽位挂载）。缺席 = 空表（中盘启动/旧客户端），由注入行逐拍回填。
        let mut pet_entity_ids: std::collections::HashMap<(usize, usize), u64> =
            std::collections::HashMap::new();
        for (side_idx, side_snap) in [&snap.my, &snap.enemy].iter().enumerate() {
            for (pet_idx, p) in side_snap.pets.iter().enumerate() {
                if let Some(e) = p.entity_id {
                    pet_entity_ids.insert((side_idx, pet_idx), e);
                }
            }
        }
        let init_json = {
            let mut v = state_to_json(&state);
            inject_pet_entities(&mut v, &pet_entity_ids);
            let s = v.as_object_mut().expect("state object");
            s.insert("log".to_string(), serde_json::Value::Array(battle_log.clone().into_iter().map(serde_json::Value::String).collect()));
            s.insert("finished".to_string(), serde_json::Value::Bool(state.winner.is_some()));
            v
        };
        let session = SessionState {
            state,
            engine,
            ai_grade: ai_grade.to_string(),
            // ADR-329 1b：准备标记随会话创建而空（新局/新句柄都不继承上一局的标记）。
            prepared_turn: None,
            ghost_sampler,
            ghost_lambda,
            battle_log,
            // 2026-10-18：开局命格快照（协议注入回正基准；引擎规则源初始值）。
            initial_lives,
            protocol_vampirism: Vec::new(),
            pending_actions: None,
            last_actions: None,
            reveals: [[[false; 4]; 9]; 2],
            observed_skill_slots: Default::default(),
            decision_revision: std::cell::RefCell::new(
                battle_ai::decision_revision::DecisionRevisionTracker::new(),
            ),
            enemy_model: EnemyModel::new(),
            // 新对局空库（Web 侧可在对局前 load_experience_records 注入历史）
            experience: battle_ai::ExperienceDB::new(),
            // ADR-097 P2：信念随会话创建而空（新局自动复位）
            enemy_beliefs: std::collections::HashMap::new(),
            // ADR-132 P0-①：即时改名台账随会话创建而空（新局自动复位）
            protocol_name_aliases: std::collections::HashMap::new(),
            // ADR-178：实例锚表随播种登记（新局自动复位）
            pet_entity_ids,
            // ADR-459 P2-1：技能回合态覆盖表随会话创建而空
            skill_runtime_truth: Default::default(),
            // RM-LINEUP-007 B：计划步搜索偏置提示随会话创建而空
            plan_prior_hint: None,
            // ADR-588：敌方能力等级暂存账本随会话创建而空（新局自动复位）
            enemy_stat_stages: Default::default(),
            // S2 首片：根层计划先验配置缺省 = 0.2 + 启用 + 来源 Plan
            plan_prior_config: battle_ai::mcts_agent::PlanPriorConfig::default(),
            // ADR-584 P1 后段切片：均衡安全底展示默认关（新局不继承旧局累积）
            equity_floor: None,
            // ADR-590：对手倾向有界剥削**默认开**（Stage 2 冻结参数；新局不继承旧局
            // 累积；回滚 = advisor_set_bounded_exploit(false,…)——用户 2026-12-30 拍板）
            bounded_exploit: Some(battle_ai::bounded_exploit::BoundedExploitCtx::default()),
            // RM-AI-031：goal 词表/折叠器随会话建立为空（词表由宿主注入，折叠器随
            // 剧本先验启用组装；新局不继承旧局）
            goal_vocab: None,
            goal_bindings: None,
            plan_adapter: None,
        };
        Ok((session, init_json))
    }

    /// 显式会话句柄（**ADR-329 1b-2**，与 core/ffi `FfiBattleSessionHandle` 对称）：
    /// 会话状态归调用方，不再依赖进程级全局。
    ///
    /// **为什么需要**：线上采集中回放语料 ⇒ 两个会话并存；而 [`session`] 是
    /// `Mutex<Option<SessionState>>`，结构上只允许一个。句柄把所有权交回调用方
    /// （Web 侧状态容器持有它），本端老导出继续吃默认全局（1b-4 删除）。
    ///
    /// **当前边界**：Rust 侧对象 + 双句柄隔离单测；wasm-bindgen 导出与平台接入在 1b-3
    /// （故当前不加 `#[wasm_bindgen]`：native 单测可验证为首要目标）。
    /// 构造复用 [`build_session`]，与默认全局**同一份**开局逻辑（不另写）。
    // 非测试构建下句柄暂未被老导出引用（wasm 导出在 1b-3），故显式放行 dead_code。
    #[allow(dead_code)]
    pub struct WasmBattleSessionHandle {
        inner: std::sync::Mutex<SessionState>,
    }

    #[allow(dead_code)]
    impl WasmBattleSessionHandle {
        /// 以快照开局（ghost 画像不参与句柄开局：入参仅 `snap_json` + `ai_grade`）。
        pub fn create(snap_json: &str, ai_grade: &str) -> Result<Self, String> {
            let (session, _init) = build_session(snap_json, ai_grade, None)?;
            Ok(Self {
                inner: std::sync::Mutex::new(session),
            })
        }

        /// 应用一次协议真值（复用显式实现，**不碰全局**）。
        pub fn apply_protocol_truth(&self, json: &str) -> Result<String, String> {
            let v: serde_json::Value =
                serde_json::from_str(json).map_err(|e| format!("bad json: {e}"))?;
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            Ok(crate::apply_protocol_truth_in(&mut guard, &v))
        }

        /// 只读快照（与默认全局同口径：`finish_json`）。
        pub fn snapshot_json(&self) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            finish_json(&guard)
        }

        // ── ADR-329 1b-2：老导出同名方法（全部转调显式实现，不碰进程级全局）──
        // 命名 / 入参 / 返回与老导出一致；差异只有「会话从哪来」：`&self` 而非全局。
        // `end` 不提供句柄版：句柄持有会话所有权，「结束」= 释放句柄（drop）。

        /// 提交玩家动作，执行一回合（句柄版：不碰全局）。
        pub fn step(&self, action_json: &str) -> Result<String, String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            step_in(&mut guard, action_json)
        }

        /// 回合准备（1.5–1.9；句柄版：不碰全局，准备标记也归本句柄）。
        pub fn prepare_turn(&self) -> Result<String, String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            prepare_turn_in(&mut guard)
        }

        /// 测试用：读会话级准备标记（证明两个句柄不共享同一份标记）。
        #[cfg(test)]
        pub(crate) fn prepared_turn_for_test(&self) -> Option<i32> {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.prepared_turn
        }

        /// 双方手动互搏一回合（句柄版：不碰全局）。
        pub fn step_both(&self, side0_action_json: &str, side1_action_json: &str) -> Result<String, String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            step_both_in(&mut guard, side0_action_json, side1_action_json)
        }

        // ── 只读查询（军师 / 面板；全部不碰全局）──

        /// 军师五区块建议（句柄版；锁只在取快照期间持有，MCTS 不在锁内跑）。
        pub fn advice(&self) -> Option<String> {
            let (out, revision) = {
                let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                let revision = observe_decision_revision(&guard);
                (advice_snapshot_in(&guard), revision)
            };
            advice_from_snapshot(out, revision)
        }

        /// 阵亡/脱离补位候选（句柄版）。
        pub fn switch_options(&self) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            switch_options_in(&guard)
        }

        /// 速度线（句柄版）。
        pub fn speed_line(&self, side_idx: usize) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            speed_line_in(&guard, side_idx)
        }

        /// 逐技能伤害预览（句柄版）。
        pub fn preview_skill_damages(&self, side_idx: usize) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            preview_skill_damages_in(&guard, side_idx, 0, -1)
        }

        /// 愿力冲击呈现视图（句柄版：入参解析在锁外）。
        pub fn wish_strike_view(&self, side_idx: usize, confirmed: bool, inputs_json: &str) -> String {
            let Some(inputs) = wish_strike_inputs(inputs_json) else {
                return r#"{"available":false,"reason":"invalid_input"}"#.to_string();
            };
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            wish_strike_view_in(&guard, side_idx, confirmed, &inputs)
        }

        /// ADR-404 G+H：句柄版「若 X 对 Y 使用这些技能」（与全局导出同一份逻辑，不碰全局会话）。
        pub fn preview_skills_against(
            &self,
            side_idx: usize,
            attacker_pet_idx: usize,
            defender_pet_idx: usize,
            skills_json: &str,
        ) -> String {
            let Ok(skills) = serde_json::from_str::<Vec<SnapSkill>>(skills_json) else {
                return serde_json::json!({ "ok": false, "reason": "invalid skills_json" }).to_string();
            };
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            preview_skills_against_in(&guard, side_idx, attacker_pet_idx, defender_pet_idx, &skills)
        }

        /// ADR-404 G+H：句柄版敌方愿力冲击「威胁最高」。
        pub fn preview_wish_threat(
            &self,
            side_idx: usize,
            attacker_pet_idx: usize,
            defender_pet_idx: usize,
        ) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            preview_wish_threat_in(&guard, side_idx, attacker_pet_idx, defender_pet_idx)
        }
    }

    /// 提交玩家动作，执行一回合（AI 用 MCTS 决策），返回回合结果 JSON。
    pub fn step(player_action_json: &str) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        step_in(guard.as_mut().ok_or("No battle started")?, player_action_json)
    }

    fn step_in(sess: &mut SessionState, player_action_json: &str) -> Result<String, String> {
        if sess.state.winner.is_some() {
            return Ok(finish_json(sess));
        }

        // 1. 准备阶段（回合开始：特性/复活/传动/伤害预计算）
        // 2026-10-20（F-145）：已由 prepare_turn 准备过本 turn ⇒ 跳过（防二次传动）。
        let prepared_turn = sess.state.turn;
        let prepared_now = take_prepared_if(sess, prepared_turn);
        if !prepared_now && sess.engine.execute_pre_action(&mut sess.state) {
            return Ok(finish_json(sess));
        }
        // 1.x 回合开始特性致死（1.8/1.9）→ pre-turn 暂停（对齐 Flutter `_drainAiInteractions`）：
        // AI 侧自动换人（HP 最高）后重跑 execute_pre_action 恢复；玩家侧才返回 pending
        //（前端弹「选择替换精灵」→ battle_resolve_switch 完成换人 → 重新提交本回合动作）。
        let mut pre_turn_guard = 0;
        // 2026-10-20（F-145）：已准备过本 turn 时不再跑 AI 侧自动换人循环（prepare 已处理）。
        while !prepared_now && BattleEngine::is_paused(&sess.state) {
            pre_turn_guard += 1;
            if pre_turn_guard > 10 {
                break;
            }
            let req_side = sess.state.pending_switch.as_ref().unwrap().side_idx;
            // 2026-11-10（报错 61）：候选为空 = 「阵容未揭示」挂起（不是换人请求）。
            // 不得替 AI 选一个不存在的替补，也不得据此判负——直接回 pending 由驱动层
            // 留存原因，等协议揭示后引擎自己恢复。
            if sess
                .state
                .pending_switch
                .as_ref()
                .map(|r| r.alive_indices.is_empty())
                .unwrap_or(false)
            {
                return Ok(pending_json(sess));
            }
            if req_side == 1 {
                let best = {
                    let req = sess.state.pending_switch.as_ref().unwrap();
                    pick_ai_switch_target(&sess.state, req)
                };
                sess.state.pending_switch.as_mut().unwrap().choice = Some(best);
                if sess.engine.execute_pre_action(&mut sess.state) {
                    return Ok(finish_json(sess));
                }
            } else {
                return Ok(pending_json(sess));
            }
        }

        // 2. 玩家动作（side 0）
        let player_action = action_from_json(player_action_json)
            .ok_or("Invalid player action JSON, expect type=use_skill/switch_pet/resonance_only/wait")?;

        // 共鸣魔法暂停请求（对齐 FFI step 同名同义契约）：动作 JSON 顶层带
        // `"pause_after_resonance": true` 时，本回合 2.1 共鸣生效后暂停
        //（current_turn_phase=SwitchPhase、标志保留在 state JSON），供 UI 分步
        // 展示愿力强化替换/首领化效果；玩家确认后提交不带该标志的动作即恢复
        //（引擎 is_phase_resuming 清标志从 SwitchPhase 续跑，跳过已执行的 2.1）。
        if serde_json::from_str::<serde_json::Value>(player_action_json)
            .ok()
            .and_then(|v| v.get("pause_after_resonance").and_then(|x| x.as_bool()))
            .unwrap_or(false)
        {
            sess.state.pause_after_resonance = true;
        }

        // 2.x 玩家行为记录（P0-6 对手建模，审计 P1 平台对齐）：AI 决策**前**记录
        // 玩家（side 0）本回合指令动作，与 FFI step 同时机同语义
        //（恢复指令不重复记录——重选/换人恢复走 resolve_* 分支不经过此处）。
        sess.experience.record(&sess.state, 0, &player_action);

        // 3. AI 动作（side 1）：MCTS 真实推理。Standard/Elite 档用
        //    MixedOpponentSampler 按 model_probability 采样玩家历史行为
        //    （0.7/0.85，对齐 FFI step），算力档位与克制解析器仍走 boundary-common 单点。
        //    wiki 先验转正（ADR-093 五批→2026-10-14 用户拍板默认开）：
        //    rollout 对手模型的「数据不足」档由均匀随机升级为 wiki 携带率先验
        //    （Standard/Elite = 玩家历史 → wiki 兜底；Free = wiki，内嵌表缺失才退化
        //    均匀）。先验进程级缓存（OnceLock），不随回合重复解析。
        let (time_ms, max_turns) = grade_config(sess.ai_grade.as_str());
        let wiki_prior: Box<dyn battle_ai::OpponentSampler> =
            battle_ai::WikiPriorOpponentSampler::cached()
                .map(|s| Box::new(s) as Box<dyn battle_ai::OpponentSampler>)
                .unwrap_or_else(|| Box::new(battle_ai::RandomOpponentSampler));
        let sampler: Box<dyn battle_ai::OpponentSampler> = match sess.ai_grade.as_str() {
            "Standard" => Box::new(battle_ai::MixedOpponentSampler::with_fallback(
                sess.experience.clone(),
                0.7,
                wiki_prior.box_clone(),
            )),
            "Elite" => Box::new(battle_ai::MixedOpponentSampler::with_fallback(
                sess.experience.clone(),
                0.85,
                wiki_prior.box_clone(),
            )),
            _ => wiki_prior,
        };
        let mut agent = battle_ai::MctsAgent::new(
            sampler,
            None,
            time_ms,
            max_turns,
            crate::type_multiplier,
        );
        // ADR-179：AI 对手（side 1）挂价值网叶评估（对弈闸 p=0.0003）；无网 = 纯 rollout。
        if let Some(ev) = crate::clone_opponent_value_net() {
            agent = agent.with_value_evaluator(ev);
        }
        // 3. AI 动作（side 1）：MCTS 真实推理。
        //    catch_unwind 兜底：MCTS 长模拟偶发 panic（引擎深层 bug）时不崩整个对局，
        //    降级为首个攻击技能（panic hook 已打印堆栈到 console 供定位）。
        let ai_action = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            agent.search(&sess.state, 1)
        }))
        .unwrap_or(None)
        .unwrap_or_else(|| generate_fallback_action(&sess.state, 1));
        // ADR-135 P3：训练对手（ghost）风格加权——λ 概率按画像采样（保真优先），否则用底盘动作。
        let mut ai_action = battle_ai::opponent_sampler::style_mix_action(
            sess.ghost_sampler.as_ref(),
            sess.ghost_lambda,
            ai_action,
            &sess.state,
            1,
            &mut battle_ai::rng::SimpleRng::from_entropy(),
        );

        // 记录本回合双方实际动作（finish_json 导出 action0/action1，对齐 FFI 契约）
        sess.last_actions = Some((player_action.clone(), ai_action.clone()));

        // 4. 执行整回合（玩家 side 0 → action0，AI side 1 → action1）。
        //    catch_unwind 兜底：引擎结算偶发 panic 时返回错误文案，避免对局 UI 整体崩溃。
        //    clone：闭包内 move 后 action 仍用于暂停-恢复暂存（pending_actions）。
        if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            mark_action_reveals(sess, &player_action, &ai_action);
            sess.engine.execute_turn(&mut sess.state, player_action.clone(), ai_action.clone());
        })) {
            let msg = panic_message(&e);
            return Err(format!("回合结算异常（引擎崩溃）: {msg}"));
        }
        // 4.x 回合中暂停处理（对齐 Flutter `_drainAiInteractions`）：
        // AI 侧交互点自动完成（换人选 HP 最高 / 进化选方向 0 / 技能重选重新决策），
        // 玩家侧暂停才保存动作 + 返回 pending（前端弹「选择替换精灵/进化方向」后 resolve 接口恢复）。
        if let Some(pending) = drain_ai_interactions(sess, &player_action, &mut ai_action)? {
            return Ok(pending);
        }

        // 4.y 回合真正结算完成：记录敌方（AI）本回合实际指令动作（M4 敌手建模输入）。
        //     drain 内若发生技能重选（夺目授技）已更新 ai_action → 记录最终实际动作；
        //     引擎强制换人/进化自动选向不构成敌方策略观测，此处不记录。
        record_enemy_action(sess, &ai_action);

        // 5. 收集本回合日志
        let new_log = sess.state.log.clone();
        if new_log.len() > sess.battle_log.len() {
            sess.battle_log = new_log.clone();
        }

        Ok(finish_json(sess))
    }

    /// 双方手动互搏：提交双方动作并执行一回合（DebugBattle 左右互搏用）。
    pub fn step_both(side0_action_json: &str, side1_action_json: &str) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        step_both_in(
            guard.as_mut().ok_or("No battle started")?,
            side0_action_json,
            side1_action_json,
        )
    }

    fn step_both_in(
        sess: &mut SessionState,
        side0_action_json: &str,
        side1_action_json: &str,
    ) -> Result<String, String> {
        if sess.state.winner.is_some() {
            return Ok(finish_json(sess));
        }

        // 2026-10-20（F-145）：若驱动层已在**回合开始**调用 prepare_turn（传动同拍上屏），
        // 本处跳过 pre-action——否则会二次传动/二次回合开始特性。
        let prepared_turn = sess.state.turn;
        let prepared_now = take_prepared_if(sess, prepared_turn);
        if !prepared_now && sess.engine.execute_pre_action(&mut sess.state) {
            return Ok(finish_json(sess));
        }
        // 1.x 回合开始特性致死（1.8/1.9）→ 暂停等待玩家选择替换精灵（pre-turn 暂停）。
        // 恢复：battle_resolve_switch 完成换人后，前端重新提交本回合动作（step_both 恢复入口）。
        if !prepared_now && BattleEngine::is_paused(&sess.state) {
            return Ok(pending_json(sess));
        }

        let side0_action = action_from_json(side0_action_json)
            .ok_or("Invalid side0 action JSON, expect type=use_skill/switch_pet/resonance_only/wait")?;
        let side1_action = action_from_json(side1_action_json)
            .ok_or("Invalid side1 action JSON, expect type=use_skill/switch_pet/resonance_only/wait")?;

        // 记录本回合双方实际动作（finish_json 导出 action0/action1，对齐 FFI 契约）
        sess.last_actions = Some((side0_action.clone(), side1_action.clone()));

        // 共鸣魔法暂停请求（对齐 FFI step_both 同名同义：任一方动作 JSON 顶层带
        // `"pause_after_resonance": true` 即置位，语义注释见 step）。
        if [side0_action_json, side1_action_json].iter().any(|s| {
            serde_json::from_str::<serde_json::Value>(s)
                .ok()
                .and_then(|v| v.get("pause_after_resonance").and_then(|x| x.as_bool()))
                .unwrap_or(false)
        }) {
            sess.state.pause_after_resonance = true;
        }

        // 引擎结算兜底：偶发 panic 时返回错误文案，避免对局 UI 整体崩溃（panic hook 已打印堆栈）
        if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            mark_action_reveals(sess, &side0_action, &side1_action);
            sess.engine.execute_turn(&mut sess.state, side0_action.clone(), side1_action.clone());
        })) {
            let msg = panic_message(&e);
            return Err(format!("回合结算异常（引擎崩溃）: {msg}"));
        }
        // 4.x 阵亡/脱离换人暂停 → 保存动作 + 返回 pending（前端弹「选择替换精灵」后 battle_resolve_switch 恢复）
        if BattleEngine::is_paused(&sess.state) {
            sess.pending_actions = Some((side0_action, side1_action));
            return Ok(pending_json(sess));
        }
        // 4.y 首领化授予额外技能（夺目）→ 技能重选暂停（等待玩家重新选择本回合技能）
        if sess.state.needs_skill_reselection {
            sess.pending_actions = Some((side0_action, side1_action));
            return Ok(pending_json(sess));
        }
        // 4.z 分支进化方向暂停（进化之力 + 多首领形态 → 等待玩家选择进化方向）
        if sess.state.pending_evolution_direction.is_some()
            && sess.state
                .pending_evolution_direction
                .as_ref()
                .unwrap()
                .choice
                .is_none()
        {
            sess.pending_actions = Some((side0_action, side1_action));
            return Ok(pending_json(sess));
        }

        let new_log = sess.state.log.clone();
        if new_log.len() > sess.battle_log.len() {
            sess.battle_log = new_log.clone();
        }

        Ok(finish_json(sess))
    }

    /// 提取 panic payload 的字符串消息（&str / String / 兜底 unknown）。
    fn panic_message(e: &Box<dyn std::any::Any + Send>) -> String {
        if let Some(s) = e.downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = e.downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic".to_string()
        }
    }

    /// 组装回合结果 JSON（状态 + 全量日志 + 是否结束）。
    pub(crate) fn finish_json(sess: &SessionState) -> String {
        let mut state = sess_state_json(sess);
        let obj = state.as_object_mut().expect("state object");
        obj.insert(
            "log".to_string(),
            serde_json::Value::Array(
                sess.battle_log.iter().cloned().map(serde_json::Value::String).collect(),
            ),
        );
        obj.insert("finished".to_string(), serde_json::Value::Bool(sess.state.winner.is_some()));
        // ADR-444 D3.2：第二侧 delay 队列（全局单槽 pending 的过渡实现；浮窗显示「等待换人（排队）」）。
        if !sess.state.deferred_switch.is_empty() {
            let deferred: Vec<serde_json::Value> = sess
                .state
                .deferred_switch
                .iter()
                .map(|d| {
                    serde_json::json!({
                        "side": if d.side_idx == 0 { "my" } else { "enemy" },
                        "side_idx": d.side_idx,
                        "deadSlot": d.dead_slot,
                        "createdTurn": d.created_turn,
                        "candidates": d.candidates,
                        "deferred": true,
                    })
                })
                .collect();
            obj.insert("deferredSwitch".to_string(), serde_json::Value::Array(deferred));
        }
        // 结构化事件（对齐 FFI finish_json.events 契约，kind 与 battle-server wire 同源）。
        // 此前 WASM 从不导出 events ⇒ Web 端结构化战报永不达、只能靠文本日志（审计 P1）。
        obj.insert(
            "events".to_string(),
            serde_json::Value::Array(
                sess.state
                    .events
                    .iter()
                    .enumerate()
                    .map(|(idx, e)| {
                        let mut v = boundary_common::snapshot::battle_event_to_json(e);
                        if let Some(ph) = sess.state.event_phases.get(idx) {
                            v["phase"] = serde_json::Value::String(ph.clone());
                        }
                        v
                    })
                    .collect(),
            ),
        );
        // 本回合双方实际执行动作（玩家=action0，AI=action1；对齐 FFI P1-10 契约）。
        if let Some((a0, a1)) = &sess.last_actions {
            obj.insert("action0".to_string(), boundary_common::snapshot::battle_action_to_json(a0, true));
            obj.insert("action1".to_string(), boundary_common::snapshot::battle_action_to_json(a1, true));
        }
        state.to_string()
    }

    /// 敌方（本局 side 1）实际指令动作 → 人类可读名（技能名 / 「换人→精灵名」/「仅共鸣」）。
    ///
    /// 供敌手模型（M4）记录展示与倾向识别的 label；技能取当前出场精灵 runtime_skills
    /// （含首领额外技能）按索引解析，越界兜底「技能{index}」（防御动作来自旧状态）。
    /// 索引空间 = 行动技能面（含共鸣授予的愿力冲击，2026-10-31 与合法动作同源）。
    pub(crate) fn enemy_action_label(state: &BattleState, action: &BattleAction) -> String {
        match action {
            BattleAction::UseSkill { skill_index, .. } => {
                battle_core::engine::runtime_skills_for_side(state, 1)
                    .get(*skill_index)
                    .map(|s| s.name.clone())
                    .unwrap_or_else(|| format!("技能{skill_index}"))
            }
            BattleAction::SwitchPet { pet_index, .. } => {
                let name = state.sides[1]
                    .pets
                    .get(*pet_index)
                    .map(|p| p.spec.name.clone())
                    .unwrap_or_else(|| format!("精灵{pet_index}"));
                format!("换人→{name}")
            }
            BattleAction::ResonanceOnly => "仅共鸣".to_string(),
            // 等待（眩晕时的空动作）：展示名「等待」。
            BattleAction::Wait => "等待".to_string(),
        }
    }

    /// 记录敌方一次实际指令动作进敌手模型（每回合**真正结算完成**后调用一次，M4）。
    ///
    /// 语义对齐 Flutter `recordEnemyAction`：只观测敌方「指令动作」（AI 对战 = MCTS 决策的
    /// ai_action；在线对战 = 对方经服务器提交的动作），引擎强制动作（阵亡/强制换人/首领
    /// 进化自动选向）由引擎代劳、不构成敌方策略观测，不记录。
    ///
    /// 记录点：step() 的 drain_ai_interactions 返回 None（无玩家暂停、回合完成）之后，
    /// 以及 resolve_switch / resolve_skill_reselect / resolve_evolution 恢复执行完成之后——
    /// 玩家侧暂停时回合未结算，不在此记录（避免重复计数）。
    fn record_enemy_action(sess: &mut SessionState, action: &BattleAction) {
        let label = enemy_action_label(&sess.state, action);
        // ADR-122 P2：同帧喂局内习惯统计（身份计数 + 残血分桶，口径③局内动态观测）。
        sess.enemy_model
            .observe_with_habit(action.clone(), label, &sess.state, 1);
        // ADR-584 P1 后段切片：启用均衡安全底时同步累积敌方抽象动作类观测
        // （与敌手模型同一观测入口；重复事件由上下文去重幂等）。
        if let Some(ctx) = sess.equity_floor.as_mut() {
            ctx.observe(&sess.state, 1, action);
        }
        // ADR-590：有界剥削上下文同一观测入口（会话默认开；去重幂等同上）。
        if let Some(ctx) = sess.bounded_exploit.as_mut() {
            ctx.observe(&sess.state, 1, action);
        }
        // RM-AI-031：剧本里程碑折叠器同一汇合点增量喂入（幂等游标）。
        if let Some(adapter) = sess.plan_adapter.as_mut() {
            adapter.ingest(&sess.state, &sess.state.events);
        }
    }

    /// RM-AI-031：从折叠器累积 goal 转移组装里程碑证据（`condition_contradicted` =
    /// 纯阵容静态 when × eval_when False，本批接线；口径见契约 goal_layer/v1 §7）。
    pub(crate) fn plan_milestone_evidence(
        sess: &SessionState,
        raw_gamescript: &str,
        observed: &[battle_ai::team_plan::ObservedPlanAction],
    ) -> battle_ai::team_plan::ScriptConfidenceEvidence {
        let mut evidence = battle_ai::team_plan::ScriptConfidenceEvidence::default();
        if let Some(adapter) = sess.plan_adapter.as_ref() {
            for t in adapter.parser().transitions() {
                match t.kind {
                    battle_core::gamescript::TransitionKind::Completed => {
                        evidence.milestones_completed += 1;
                    }
                    battle_core::gamescript::TransitionKind::Lost => {
                        evidence.milestones_lost += 1;
                    }
                }
            }
        }
        // RM-AI-031：条件矛盾因子（保守口径：纯阵容静态 when 表达式 × eval_when=False；
        // 未揭示 Unknown / 动态表达式 一律不判——见 team_plan::script_when_contradicted）。
        let legal = battle_core::engine::legal_action_generator::LegalActionGenerator
            .generate_actions(&sess.state, 0);
        evidence.condition_contradicted = battle_ai::team_plan::script_when_contradicted(
            raw_gamescript,
            observed,
            &sess.state,
            0,
            &legal,
        );
        evidence
    }

    /// AI 无合法动作时的兜底：使用第一只精灵的第一个攻击技能（双保险兜底约定）。
    // generate_fallback_action：单点实现移至 boundary_common::snapshot（根部 use 导入）。

    /// AI 换人目标：从存活候选中选 HP 比例最高者（对齐 Flutter `_pickAiSwitchTarget` 保守策略）。
    fn pick_ai_switch_target(state: &BattleState, req: &PendingSwitchRequest) -> usize {
        let side = &state.sides[req.side_idx];
        let mut best: Option<(usize, f32)> = None;
        for &i in &req.alive_indices {
            let pet = &side.pets[i];
            let ratio = if pet.max_hp > 0 {
                pet.current_hp as f32 / pet.max_hp as f32
            } else {
                0.0
            };
            if best.map_or(true, |(_, r)| ratio > r) {
                best = Some((i, ratio));
            }
        }
        best.map(|(i, _)| i).unwrap_or(0)
    }

    /// AI 侧交互点自动处理循环（对齐 Flutter `_drainAiInteractions`）：
    ///
    /// AI 对战（step，玩家固定 side 0）回合中引擎暂停属于 **AI 侧** 时自动完成：
    /// - 换人：选 HP 比例最高者（[pick_ai_switch_target]）
    /// - 进化方向：自动选方向 0
    /// - 技能重选（夺目授技）：AI 重新决策（MCTS，基于含额外技能的新状态）
    ///
    /// 暂停属于 **玩家侧** 时保存原始动作并返回 pending_json 供前端弹窗；
    /// 无暂停返回 None（调用方继续 finish_json）。
    fn drain_ai_interactions(
        sess: &mut SessionState,
        action0: &BattleAction,
        action1: &mut BattleAction,
    ) -> Result<Option<String>, String> {
        let mut guard = 0;
        while guard < 20 {
            guard += 1;
            if BattleEngine::is_paused(&sess.state) {
                // 换人暂停
                let req_side = sess.state.pending_switch.as_ref().unwrap().side_idx;
                if req_side == 0 {
                    sess.pending_actions = Some((action0.clone(), action1.clone()));
                    return Ok(Some(pending_json(sess)));
                }
                let best = {
                    let req = sess.state.pending_switch.as_ref().unwrap();
                    pick_ai_switch_target(&sess.state, req)
                };
                sess.state.pending_switch.as_mut().unwrap().choice = Some(best);
            } else if sess
                .state
                .pending_evolution_direction
                .as_ref()
                .map_or(false, |r| r.choice.is_none())
            {
                // 进化方向暂停
                let req_side = sess.state.pending_evolution_direction.as_ref().unwrap().side_idx;
                if req_side == 0 {
                    sess.pending_actions = Some((action0.clone(), action1.clone()));
                    return Ok(Some(pending_json(sess)));
                }
                sess.state.pending_evolution_direction.as_mut().unwrap().choice = Some(0);
            } else if sess.state.needs_skill_reselection {
                // 技能重选暂停：从 extra_skills 非空的 side 推断需要重选的一方
                let side_idx = (0..2)
                    .find(|&i| sess.state.sides[i].current_pet().has_granted_extra_skills())
                    .unwrap_or(0);
                if side_idx == 0 {
                    sess.pending_actions = Some((action0.clone(), action1.clone()));
                    return Ok(Some(pending_json(sess)));
                }
                // AI 重新决策（MCTS，技能池已含额外技能；Agent 构造单点实现）
                sess.state.needs_skill_reselection = false;
                let mut agent = crate::build_mcts_agent(sess.ai_grade.as_str());
                // ADR-179：重选路径同口径挂对手价值网（side 1，与主决策点一致）。
                if let Some(ev) = crate::clone_opponent_value_net() {
                    agent = agent.with_value_evaluator(ev);
                }
                let new_ai = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    agent.search(&sess.state, 1)
                }))
                .unwrap_or(None)
                .unwrap_or_else(|| generate_fallback_action(&sess.state, 1));
                // ADR-135 P3：重选路径同口径套 ghost 风格加权（与主决策点同函数，L1-016）。
                let new_ai = battle_ai::opponent_sampler::style_mix_action(
                    sess.ghost_sampler.as_ref(),
                    sess.ghost_lambda,
                    new_ai,
                    &sess.state,
                    1,
                    &mut battle_ai::rng::SimpleRng::from_entropy(),
                );
                *action1 = new_ai;
            } else {
                // 无任何暂停 → 回合正常完成
                break;
            }
            // 恢复执行：读取 choice / 新动作后从暂停阶段继续剩余回合（可能再次暂停 → 循环）
            mark_action_reveals(sess, &action0, &action1);
            if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                sess.engine
                    .execute_turn(&mut sess.state, action0.clone(), action1.clone());
            })) {
                let msg = panic_message(&e);
                return Err(format!("回合结算异常（引擎崩溃）: {msg}"));
            }
        }
        Ok(None)
    }

    /// 组装暂停结果 JSON（状态 + 全量日志 + finished=false + pending 换人请求）。
    ///
    /// pending 契约（前端 battleCore.ts 消费）：
    /// `{ type:'switch', side_idx, is_faint, pet_name, alive: [可换候选索引] }`。
    fn pending_json(sess: &SessionState) -> String {
        let mut state = sess_state_json(sess);
        let obj = state.as_object_mut().expect("state object");
        obj.insert(
            "log".to_string(),
            serde_json::Value::Array(
                sess.battle_log.iter().cloned().map(serde_json::Value::String).collect(),
            ),
        );
        obj.insert("finished".to_string(), serde_json::Value::Bool(sess.state.winner.is_some()));
        // ADR-444 D3.2：第二侧 delay 队列（全局单槽 pending 的过渡实现；浮窗显示「等待换人（排队）」）。
        if !sess.state.deferred_switch.is_empty() {
            let deferred: Vec<serde_json::Value> = sess
                .state
                .deferred_switch
                .iter()
                .map(|d| {
                    serde_json::json!({
                        "side": if d.side_idx == 0 { "my" } else { "enemy" },
                        "side_idx": d.side_idx,
                        "deadSlot": d.dead_slot,
                        "createdTurn": d.created_turn,
                        "candidates": d.candidates,
                        "deferred": true,
                    })
                })
                .collect();
            obj.insert("deferredSwitch".to_string(), serde_json::Value::Array(deferred));
        }
        let pending = if let Some(req) = &sess.state.pending_switch {
            let side = &sess.state.sides[req.side_idx];
            let pet_name = side.current_pet().spec.name.clone();
            // 候选 = 引擎已裁决的补位候选（规则A 单一实现，2026-11-20）：
            // 优先用 pending 请求里的 alive_indices（faint_handler / 协议注入刷新已按
            // 「随机精灵阵亡⇒只留持有者、持有者阵亡⇒随机宠锁死」收窄）；旧实现按
            // is_active_combatant 重算 ⇒ 会把规则上不可换入的随机宠列给面板。
            let alive: Vec<usize> = if !req.alive_indices.is_empty() {
                req.alive_indices.clone()
            } else {
                side.faint_switch_candidates()
            };
            // 2026-11-10（报错 61）：阵容未揭示时挂起的是「等揭示」而不是换人请求——
            // 候选为空，前端不得弹替补选择；揭示后引擎在 execute_pre_action 自动续推。
            let unrevealed = req.source == boundary_common::truth_winner::LINEUP_UNREVEALED_SOURCE;
            let kind = if unrevealed { "lineup_unrevealed" } else { "switch" };
            serde_json::json!({
                "type": kind,
                "side_idx": req.side_idx,
                "is_faint": req.is_faint,
                "pet_name": pet_name,
                "alive": alive,
                // ADR-444 D3.2：pending 仲裁元数据 + 等待态标记。
                "id": req.id,
                "source": req.source,
                "createdTurn": req.created_turn,
                "waiting": req.choice.is_none(),
            })
        } else if sess.state.needs_skill_reselection {
            // 首领化授予额外技能（夺目）→ 技能重选暂停：
            // 从 extra_skills 非空的 side 推断需要重选的一方
            let side_idx = (0..2)
                .find(|&i| sess.state.sides[i].current_pet().has_granted_extra_skills())
                .unwrap_or(0);
            let pet = &sess.state.sides[side_idx].current_pet();
            let extra: Vec<String> = pet
                .granted_extra_skills()
                .iter()
                .map(|s| s.name.clone())
                .collect();
            serde_json::json!({
                "type": "skill_reselect",
                "side_idx": side_idx,
                "pet_name": pet.spec.name.clone(),
                "extra_skills": extra,
            })
        } else if let Some(req) = &sess.state.pending_evolution_direction {
            // 分支进化方向暂停（进化之力 + 多首领形态 → 等待玩家选择进化方向）
            // 方向数据：优先取 spec.leader_form_infos（形态名 + 特性 + 属性标签，对齐 Flutter
            // DevolutionStage）；退化链数据缺失时兜底 req.directions 名称列表。
            let infos = &sess.state.sides[req.side_idx].current_pet().spec.leader_form_infos;
            let directions: Vec<serde_json::Value> = if infos.is_empty() {
                req.directions
                    .iter()
                    .map(|n| {
                        serde_json::json!({ "name": n, "trait_name": null, "types": [] })
                    })
                    .collect()
            } else {
                infos
                    .iter()
                    .map(|f| {
                        serde_json::json!({
                            "name": f.name,
                            "trait_name": f.trait_name,
                            "types": f.types,
                        })
                    })
                    .collect()
            };
            serde_json::json!({
                "type": "evolution",
                "side_idx": req.side_idx,
                "pet_name": sess.state.sides[req.side_idx].current_pet().spec.name.clone(),
                "directions": directions,
            })
        } else {
            serde_json::Value::Null
        };
        obj.insert("pending".to_string(), pending);
        state.to_string()
    }

    /// 玩家选择替换精灵后恢复执行（暂停-恢复协议）。
    ///
    /// [pet_index]：玩家选择的替补精灵索引。
    /// - execute_turn 内暂停（pending_actions 有值）：完成换人并携带原始动作继续执行
    ///   剩余回合阶段（可能再次暂停 → 返回新 pending）。
    /// - pre-turn 暂停（回合开始特性致死，pending_actions 为空）：仅完成换人，
    ///   前端随后重新提交本回合动作（step / step_both 恢复入口）。
    pub fn resolve_switch(pet_index: usize) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        resolve_switch_in(guard.as_mut().ok_or("No battle started")?, pet_index)
    }

    fn resolve_switch_in(sess: &mut SessionState, pet_index: usize) -> Result<String, String> {
        let pending_actions = sess.pending_actions.take();
        {
            let req = sess
                .state
                .pending_switch
                .as_mut()
                .ok_or("No pending switch request")?;
            // 校验候选合法（规则A 单一实现，2026-11-20）：必须是引擎裁决的补位候选——
            // 排他闸门 = 存活/非占位/非当前出战 + 随机精灵交换限制（随机宠阵亡⇒只回
            // 持有者；持有者阵亡⇒随机宠锁死）。旧实现只查前三项 ⇒ 前端误传随机宠
            // 索引会被放行。
            let side = &sess.state.sides[req.side_idx];
            if pet_index >= side.pets.len()
                || !side.faint_switch_candidates().contains(&pet_index)
            {
                return Err(format!("非法换人选择：pet_index={pet_index}"));
            }
            req.choice = Some(pet_index);
        }

        match pending_actions {
            Some((a0, a1)) => {
                // execute_turn 内暂停：恢复执行（execute_turn 恢复模式完成换人后从暂停阶段继续）
                mark_action_reveals(sess, &a0, &a1);
                if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    sess.engine.execute_turn(&mut sess.state, a0.clone(), a1.clone());
                })) {
                    let msg = panic_message(&e);
                    return Err(format!("换人恢复执行异常（引擎崩溃）: {msg}"));
                }
                // 恢复后可能再次暂停（如换入的精灵同回合继续触发阵亡/脱离）
                if BattleEngine::is_paused(&sess.state) {
                    sess.pending_actions = Some((a0, a1));
                    return Ok(pending_json(sess));
                }
            }
            None => {
                // pre-turn 暂停：仅完成换人，前端随后重新提交本回合动作
                let req = sess.state.pending_switch.take().unwrap();
                let choice = req.choice.unwrap();
                if req.is_faint {
                    sess.engine
                        .faint_handler
                        .complete_faint_switch(&mut sess.state, req.side_idx, choice);
                } else {
                    sess.engine.faint_handler.complete_force_switch(
                        &mut sess.state,
                        req.side_idx,
                        choice,
                        req.trigger_full_entry,
                        req.skip_new_pet_to_end,
                        req.clears_stun_eligibility,
                    );
                }
            }
        }

        // 收集本回合日志
        let new_log = sess.state.log.clone();
        if new_log.len() > sess.battle_log.len() {
            sess.battle_log = new_log.clone();
        }
        Ok(finish_json(sess))
    }

    /// 玩家重新选择本回合技能后恢复对局（夺目额外技能重选暂停-恢复）。
    ///
    /// `side_idx` 为需要重选的一方（0/1），`skill_index` 为重新选择的技能索引
    /// （可指向额外技能 4~6）。
    ///
    /// 引擎技能重选暂停点位于技能阶段之前（execute_turn 步骤 2.2，不设置
    /// turn_resume_step），恢复时技能阶段 is_resume=false、从 actions 重新推导
    /// 技能行动——因此必须把新技能索引写回对应方的 UseSkill action，
    /// 同时快照 selected_skill_indices_this_turn（对齐 Dart selectedSkillIndicesThisTurn）。
    pub fn resolve_skill_reselect(side_idx: usize, skill_index: usize) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        resolve_skill_reselect_in(
            guard.as_mut().ok_or("No battle started")?,
            side_idx,
            skill_index,
        )
    }

    fn resolve_skill_reselect_in(
        sess: &mut SessionState,
        side_idx: usize,
        skill_index: usize,
    ) -> Result<String, String> {
        if side_idx >= 2 {
            return Err(format!("非法 side_idx={side_idx}"));
        }
        let pending_actions = sess.pending_actions.take();
        // 重选技能：把对应方 UseSkill 动作的技能索引替换为重选后的索引
        //（恢复执行从 SwitchPhase 继续，技能阶段据此重新推导技能行动）。
        let actions = match pending_actions {
            Some((mut a0, mut a1)) => {
                let target = if side_idx == 0 { &mut a0 } else { &mut a1 };
                if let BattleAction::UseSkill {
                    skill_index: idx, ..
                } = target
                {
                    *idx = skill_index;
                }
                (a0, a1)
            }
            None => {
                // 理论不可达：技能重选暂停时 step/step_both 必然已暂存双方动作。
                return Err("技能重选恢复：未找到暂存动作".to_string());
            }
        };
        // 清除重选标记 + 快照新技能索引（对齐 Dart 语义，供暂停-恢复读取）。
        sess.state.needs_skill_reselection = false;
        sess.state.phase_context.selected_skill_indices_this_turn[side_idx] = Some(skill_index);

        // 恢复执行：从 current_turn_phase（SwitchPhase）继续执行剩余回合阶段。
        if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            sess.engine.execute_turn(&mut sess.state, actions.0.clone(), actions.1.clone());
        })) {
            let msg = panic_message(&e);
            return Err(format!("技能重选恢复执行异常（引擎崩溃）: {msg}"));
        }
        // 恢复后可能再次暂停（阵亡/脱离换人 → 重新暂存动作返回新 pending；
        // 恢复后又授予额外技能 → 再次技能重选暂停）。
        if BattleEngine::is_paused(&sess.state) || sess.state.needs_skill_reselection {
            sess.pending_actions = Some(actions);
            return Ok(pending_json(sess));
        }

        // 回合真正结算完成：记录敌方（AI）本回合实际指令动作（M4）。
        // （该回合在 step 中因玩家侧技能重选挂起，AI 动作当时未记录。）
        record_enemy_action(sess, &actions.1);

        let new_log = sess.state.log.clone();
        if new_log.len() > sess.battle_log.len() {
            sess.battle_log = new_log.clone();
        }
        Ok(finish_json(sess))
    }

    /// 玩家选择进化方向后恢复执行（分支进化方向暂停-恢复）。
    ///
    /// [side_idx]：需要选择方向的一方（0/1）。[choice]：玩家选择的方向索引
    ///（指向 pending_evolution_direction.directions）。设置 choice 后重跑
    /// execute_turn（恢复模式 2 应用首领化后从 2.1 继续；可能再次暂停）。
    pub fn resolve_evolution(side_idx: usize, choice: usize) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        resolve_evolution_in(guard.as_mut().ok_or("No battle started")?, side_idx, choice)
    }

    fn resolve_evolution_in(
        sess: &mut SessionState,
        side_idx: usize,
        choice: usize,
    ) -> Result<String, String> {
        {
            let req = sess
                .state
                .pending_evolution_direction
                .as_mut()
                .ok_or("No pending evolution")?;
            // 校验选择方与暂停请求一致（防御前端误传）。
            if req.side_idx != side_idx {
                return Err(format!(
                    "进化方向请求方不一致：请求 side_idx={}，传入 side_idx={}",
                    req.side_idx, side_idx
                ));
            }
            // 方向名缺失（退化链数据缺失）时允许默认选择 0（前端兜底提示"无可用进化方向"）。
            if !req.directions.is_empty() && choice >= req.directions.len() {
                return Err(format!("非法进化方向索引：{choice}"));
            }
            req.choice = Some(choice);
        }
        let (a0, a1) = sess
            .pending_actions
            .take()
            .ok_or("No pending evolution")?;
        mark_action_reveals(sess, &a0, &a1);
        if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            sess.engine.execute_turn(&mut sess.state, a0.clone(), a1.clone());
        })) {
            let msg = panic_message(&e);
            return Err(format!("进化方向恢复执行异常（引擎崩溃）: {msg}"));
        }
        // 恢复后可能再次暂停（阵亡换人 / 夺目授技 / 再次进化）
        if BattleEngine::is_paused(&sess.state) {
            sess.pending_actions = Some((a0, a1));
            return Ok(pending_json(sess));
        }
        if sess.state.needs_skill_reselection {
            sess.pending_actions = Some((a0, a1));
            return Ok(pending_json(sess));
        }
        if sess.state.pending_evolution_direction.is_some()
            && sess.state
                .pending_evolution_direction
                .as_ref()
                .unwrap()
                .choice
                .is_none()
        {
            sess.pending_actions = Some((a0, a1));
            return Ok(pending_json(sess));
        }
        // 回合真正结算完成：记录敌方（AI）本回合实际指令动作（M4）。
        // （该回合在 step 中因玩家侧进化方向暂停挂起，AI 动作当时未记录。）
        record_enemy_action(sess, &a1);
        let new_log = sess.state.log.clone();
        if new_log.len() > sess.battle_log.len() {
            sess.battle_log = new_log.clone();
        }
        Ok(finish_json(sess))
    }

    /// 对局开始前导入历史行为记录（P0-6 对手建模 · Web 持久化；对齐 FFI
    /// `load_experience` 同名同义）。
    ///
    /// [records_json]：`[{context_key, action_key, timestamp}, ...]`；空串仅重建空库。
    /// 无活动会话 → false。
    pub fn load_experience(records_json: &str) -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return false;
        };
        load_experience_in(sess, records_json)
    }

    fn load_experience_in(sess: &mut SessionState, records_json: &str) -> bool {
        sess.experience = battle_ai::ExperienceDB::new();
        if records_json.trim().is_empty() {
            return true;
        }
        match serde_json::from_str::<Vec<battle_ai::OpponentActionRecord>>(records_json) {
            Ok(records) => {
                sess.experience.load_records(&records);
                true
            }
            Err(_) => false,
        }
    }

    /// 合并全局先验经验库（对齐 FFI `merge_experience_prior`：分组数据为主、
    /// 全局先验按 [decay_factor] 衰减并入）。
    pub fn merge_experience_prior(records_json: &str, decay_factor: f64) -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return false;
        };
        merge_experience_prior_in(sess, records_json, decay_factor)
    }

    fn merge_experience_prior_in(
        sess: &mut SessionState,
        records_json: &str,
        decay_factor: f64,
    ) -> bool {
        if records_json.trim().is_empty() {
            return true;
        }
        let Ok(records) = serde_json::from_str::<Vec<battle_ai::OpponentActionRecord>>(records_json)
        else {
            return false;
        };
        let mut prior = battle_ai::ExperienceDB::new();
        prior.load_records(&records);
        sess.experience.merge_from(&prior, decay_factor);
        true
    }

    /// 对局结束导出本局新增行为记录（对齐 FFI `export_experience`：take 语义，
    /// 消费后清空；Web 侧落 localStorage，下次对局 load 注入）。
    pub fn export_experience() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return String::new();
        };
        export_experience_in(sess)
    }

    fn export_experience_in(sess: &mut SessionState) -> String {
        let records = sess.experience.take_records();
        if records.is_empty() {
            return String::new();
        }
        serde_json::to_string(&records).unwrap_or_default()
    }

    /// 结束当前对局（清空会话；在途的军师搜索作业一并丢弃）。
    pub fn end() -> bool {
        let mut guard = session_lock();
        *guard = None;
        let _ = advisor_jobs_clear();
        true
    }

    // paused_awaiting_input：单点实现移至 boundary_common::snapshot（模块 pub use 导入，
    // 与 FFI 侧实现逐字一致）。

    /// 基于**当前会话状态**搜索最佳动作（P1-15 · 全保真入口，WASM 镜像）。
    ///
    /// 与 [crate::search_best_action]（外部快照重播种，r4 后只能按特性初始能量
    /// 规划）不同：直接在当前进行中会话的 [BattleState] 上跑 MCTS，**保留运行时
    /// 能量 / HP / 增益减益 / 状态效果全量信息**，供「对战中军师建议」等需要
    /// 当前回合实际状态的场景使用。
    ///
    /// 实现要点（L1-015）：先克隆状态再释放会话锁，避免 MCTS 长时间持锁阻塞
    /// 同会话的 battle_step / battle_step_both 调用。
    /// 无活动会话 / 已分胜负 / 引擎暂停等待玩家输入 → None。
    pub fn search_current_state(side_idx: usize, ai_grade: &str) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照（随即放锁）→ 转调显式实现」（1b-4 删除）。
        let state = {
            let guard = session().lock().ok()?;
            let sess = guard.as_ref()?;
            search_current_state_in(sess, side_idx)?
        };
        let mut agent = crate::build_mcts_agent(ai_grade);
        let action = agent.search(&state, side_idx.min(1))?;
        Some(battle_action_to_json(&action, false).to_string())
    }

    /// 会话快照（含「暂停等待输入 / ADR-263 推测面」两道闸；`None` = 本拍不出结果）。
    /// 只克隆状态，MCTS 在锁外跑（见 [search_current_state] 的锁序说明）。
    fn search_current_state_in(sess: &SessionState, side_idx: usize) -> Option<BattleState> {
        if paused_awaiting_input(&sess.state) {
            return None;
        }
        // ADR-263：推测面不得进入决策（含 Web 对战助手 / Android 单动作主卡入口）。
        if !boundary_common::advisor::side_skill_face_calibrated(&sess.state, side_idx.min(1)) {
            return None;
        }
        // ADR-588：把暂存的敌方能力等级种子进搜索克隆（会话态 sess.state 保持恒空）。
        let mut state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut state,
            &sess.enemy_stat_stages,
        );
        Some(state)
    }

    /// [search_current_state_stats] 的会话快照——闸门与 [`search_current_state_in`] 同源
    /// （ADR-263：推测面不出统计），单点复用，不复制闸门代码。
    fn search_current_state_stats_in(sess: &SessionState, side_idx: usize) -> Option<BattleState> {
        search_current_state_in(sess, side_idx)
    }

    /// 基于**当前会话状态**搜索并导出各动作统计（供军师面板显示）。
    ///
    /// 取数走 [`battle_ai::MctsAgent::search_with_stats_for_display`]，并关掉前置启发式：
    /// 单合法动作、击杀优先 / 紧急换人这些局面**照常搜索**，不再返回写死的占位值
    /// （用户 2026-12-07 裁定：这类局面要显示真实胜率）。
    ///
    /// 「这个数字能不能给用户看」的判定只在 Rust（ADR-460 D4）：
    /// - 返回 JSON 数组字符串，每行
    ///   `{ "action": {...动作JSON}, "visits": N, "win_rate": 0.xx 或 null,
    ///   "sufficiency": "insufficient | normal | high_confidence", "min_visits_for_rate": 30 }`；
    /// - `win_rate` **已按访问数闸门**：访问数 < `MIN_VISITS_FOR_RATE` 时为 `null`——
    ///   消费端显示访问次数与「样本不足」，不得自己补 0 或补百分比；
    /// - 按 visits 降序（visits 占比即 GTO 混合策略频率的近似）。
    /// - 无活动会话 / 已分胜负 / 引擎暂停等待玩家输入 → None。
    pub fn search_current_state_stats(side_idx: usize, ai_grade: &str) -> Option<String> {
        use battle_ai::advisor_presentation::{display_win_rate, rate_sufficiency, MIN_VISITS_FOR_RATE};
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照（随即放锁）→ 转调显式实现」（1b-4 删除）。
        let state = {
            let guard = session().lock().ok()?;
            let sess = guard.as_ref()?;
            search_current_state_stats_in(sess, side_idx)?
        };
        let mut agent = crate::build_mcts_agent(ai_grade).without_frontier_heuristics();
        let (stats, _baseline) = agent.search_with_stats_for_display(&state, side_idx.min(1))?;
        let mut rows: Vec<serde_json::Value> = stats
            .iter()
            .map(|(action, s)| {
                let q = if s.visits > 0 {
                    s.total_reward / f64::from(s.visits)
                } else {
                    0.0
                };
                serde_json::json!({
                    "action": battle_action_to_json(action, false),
                    "visits": s.visits,
                    "win_rate": display_win_rate(s.visits, q)
                        .map(|r| (r.clamp(0.0, 1.0) * 1000.0).round() / 1000.0),
                    "sufficiency": rate_sufficiency(s.visits).as_str(),
                    "min_visits_for_rate": MIN_VISITS_FOR_RATE,
                })
            })
            .collect();
        rows.sort_by(|a, b| {
            b["visits"]
                .as_u64()
                .unwrap_or(0)
                .cmp(&a["visits"].as_u64().unwrap_or(0))
        });
        Some(serde_json::Value::Array(rows).to_string())
    }

    /// 军师「博弈倾向」：导出本局敌手模型汇总 JSON（无副作用、无 MCTS，即时返回）。
    ///
    /// 数据来源：本局对敌方（side 1）**实际指令动作**的贝叶斯观测（M4，见 [EnemyModel]），
    /// 对齐 Flutter `MctsBattleAdvisor._analyzeTendency` 输出语义：
    /// `{ observed_turns, history: [{label, kind}], tendency: { primary_style/label,
    /// primary_probability, secondary_style/label, secondary_probability,
    /// confidence, confidence_label, suggestion } }`。
    /// 无活动会话或无敌方观测（未满一回合）→ None。
    pub fn enemy_model_summary() -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session().lock().ok()?;
        enemy_model_summary_in(guard.as_ref()?)
    }

    fn enemy_model_summary_in(sess: &SessionState) -> Option<String> {
        if sess.enemy_model.observed_turns() == 0 {
            return None;
        }
        let t = sess.enemy_model.tendency();
        let history: Vec<serde_json::Value> = sess
            .enemy_model
            .history
            .iter()
            .map(|h| {
                serde_json::json!({
                    "label": h.label,
                    "kind": h.kind.name(),
                })
            })
            .collect();
        let round3 = |x: f64| (x * 1000.0).round() / 1000.0;
        // ADR-135 P1-c：局内习惯聚合快照（"博弈习惯画像"原料；**聚合计数非逐回合轨迹**，
        // 随对局按 role id 落库——隐私面纪律见 ADR-135 §7）。Top 身份截 8 条防载荷膨胀。
        let habit = sess.enemy_model.habit_snapshot(8);
        let habit_top: Vec<serde_json::Value> = habit
            .top_identities
            .iter()
            .map(|(id, count)| serde_json::json!({ "id": id, "count": count }))
            .collect();
        let mut payload = serde_json::json!({
                "observed_turns": sess.enemy_model.observed_turns(),
                "history": history,
                "tendency": {
                    "primary_style": t.primary.name(),
                    "primary_style_label": t.primary.label(),
                    "primary_probability": round3(t.primary_probability),
                    "secondary_style": t.secondary.name(),
                    "secondary_style_label": t.secondary.label(),
                    "secondary_probability": round3(t.secondary_probability),
                    "confidence": t.confidence.name(),
                    "confidence_label": t.confidence.label(),
                    "suggestion": t.suggestion,
                },
                // ADR-135 P1-c：聚合习惯（不解释语义；档位序 = [攻击, 换人, 其他]）。
                "habit": {
                    "schema": battle_ai::enemy_model::HABIT_SNAPSHOT_SCHEMA,
                    "observedTurns": habit.observed_turns,
                    "kinds": habit.kind_counts,
                    "lowHpKinds": habit.low_hp_kind_counts,
                    "identitiesDistinct": habit.identities_distinct,
                    "topIdentities": habit_top,
                }
        });
        // ADR-590：对手倾向有界剥削读数（additive；会话默认开）。与 advice 路径同口径
        // （校准态 + 敌方能力等级种子克隆），读数 = 契约块原值；关闭/无合法动作 → 无键。
        if sess.bounded_exploit.is_some() {
            let calibrated = battle_core::calibration::build_calibrated_state(
                &sess.state,
                &sess.truth_overlay,
                battle_core::calibration::FieldSource::SeedDefault,
            );
            let mut state = calibrated.state;
            battle_core::protocol_effects::seed_enemy_stat_stages(
                &mut state,
                &sess.enemy_stat_stages,
            );
            if let Some(ctx) = sess.bounded_exploit.as_ref() {
                if let Some(out) = ctx.evaluate(&state, 0, 1, &sess.enemy_model) {
                    if let Ok(v) = serde_json::to_value(&out) {
                        payload["bounded_exploit"] = v;
                    }
                }
            }
        }
        Some(payload.to_string())
    }

    /// 敌侧动作对**我方**的威胁等级（对齐 Flutter `_assessThreat`）：
    /// - 攻击技能按属性克制倍率：>=2.0 high / >1.0 medium / 其他 low；
    /// - 换人 medium；仅共鸣 low。
    pub(crate) fn enemy_threat_level(state: &BattleState, action: &BattleAction) -> &'static str {
        match action {
            BattleAction::UseSkill { skill_index, .. } => {
                let my_pet = &state.sides[0].current_pet();
                // 索引空间 = 行动技能面（含共鸣授予的愿力冲击，与合法动作同源）。
                let enemy_skills = battle_core::engine::runtime_skills_for_side(state, 1);
                if let Some(skill) = enemy_skills.get(*skill_index) {
                    if skill.power > 0 {
                        let mult = crate::type_multiplier(&skill.r#type, &my_pet.spec.types);
                        if mult >= 2.0 {
                            return "high";
                        }
                        if mult > 1.0 {
                            return "medium";
                        }
                    }
                }
                "low"
            }
            BattleAction::SwitchPet { .. } => "medium",
            BattleAction::ResonanceOnly => "low",
            // 等待（眩晕时的空动作）：无威胁 → low（与仅共鸣同档）。
            BattleAction::Wait => "low",
        }
    }

    /// 军师「敌方预测」：基于**当前会话状态**对敌侧（side 1）跑 MCTS 搜索，
    /// 导出 Top-3 最可能动作 + 概率 + 威胁等级 + 置信度（对齐 Flutter
    /// `_predictEnemyActions`：概率 = visits 占比，置信 = topProb×0.7 +
    /// min(totalVisits/800,1)×0.3）。
    ///
    /// `{ predictions: [{name, probability, threat_level}], confidence }`；
    /// [ai_grade] 空串时用会话 AI 等级（预测对象即该等级 AI，语义一致）；
    /// 无活动会话 / 已分胜负 / 引擎暂停等待玩家输入 → None。
    pub fn enemy_prediction_summary(ai_grade: &str) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照（随即放锁）→ 转调显式实现」（1b-4 删除）。
        let (state, grade) = {
            let guard = session().lock().ok()?;
            let sess = guard.as_ref()?;
            enemy_prediction_summary_in(sess, ai_grade)?
        };
        let mut agent = crate::build_mcts_agent(&grade);
        let stats = agent.search_with_stats(&state, 1)?;
        let total_visits: u64 = stats.values().map(|s| s.visits as u64).sum();
        // (visits, name, threat_level, probability)
        let mut entries: Vec<(u64, String, &'static str, f64)> = stats
            .iter()
            .map(|(action, s)| {
                let prob = if total_visits > 0 {
                    s.visits as f64 / total_visits as f64
                } else {
                    0.0
                };
                (
                    s.visits as u64,
                    enemy_action_label(&state, action),
                    enemy_threat_level(&state, action),
                    prob,
                )
            })
            .collect();
        entries.sort_by(|a, b| b.0.cmp(&a.0));
        let predictions: Vec<serde_json::Value> = entries
            .iter()
            .take(3)
            .map(|(_, name, threat, prob)| {
                serde_json::json!({
                    "name": name,
                    "probability": (prob * 1000.0).round() / 1000.0,
                    "threat_level": threat,
                })
            })
            .collect();
        let top_prob = entries.first().map(|e| e.3).unwrap_or(0.0);
        let confidence = top_prob * 0.7 + (total_visits as f64 / 800.0).clamp(0.0, 1.0) * 0.3;
        Some(
            serde_json::json!({
                "predictions": predictions,
                "confidence": (confidence * 1000.0).round() / 1000.0,
            })
            .to_string(),
        )
    }

    /// 会话快照（含暂停闸 + AI 等级口径解析；`None` = 本拍不出预测）。
    /// 只克隆状态，MCTS 在锁外跑（见 [enemy_prediction_summary]）。
    pub(crate) fn enemy_prediction_summary_in(
        sess: &SessionState,
        ai_grade: &str,
    ) -> Option<(BattleState, String)> {
        if paused_awaiting_input(&sess.state) {
            return None;
        }
        let grade = if ai_grade.is_empty() {
            sess.ai_grade.clone()
        } else {
            ai_grade.to_string()
        };
        // ADR-588：搜索用克隆种子敌方能力等级（会话态 sess.state 保持恒空，防双计）。
        let mut state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut state,
            &sess.enemy_stat_stages,
        );
        Some((state, grade))
    }

    /// 生成当前会话的 AI 军师建议 JSON（五区块；与 core/ffi `session_advice` 同构）。
    ///
    /// **ADR-460 D3.3（P2-2a）：读操作**——不搜索、不阻塞。搜索由宿主经
    /// [`advisor_job_start`] / [`advisor_job_step`] 切片驱动（inline 宿主主线程定时泵；
    /// P2-2b 起 Worker 宿主经快照通道），本函数只读当前作业的进度装配结果。
    /// - 当前决策点有在途作业 ⇒ 按里程碑缓存的装配结果（装配含支付矩阵 rollout，
    ///   opening ≈254ms（P2-0 实测），**不得逐拍重算**——样本数翻倍（首个里程碑 64）
    ///   才重新装配，同决策点对数条装配）；
    /// - 有会话但尚无作业 ⇒ 「推演中」载荷（`search_status=running`、样本 0；与装配
    ///   输出同构，呈现规则单源 D4）；
    /// - 无活动会话 / 已分胜负 → None；硬闸停发载荷口径不变（ADR-263）。
    /// 同步阻塞计算（`analyze` 路径）只保留给测试与回放工具；FFI（Android）在 P4
    /// 换作业宿主前仍走同步路径，不受本函数影响。
    pub fn advice() -> Option<String> {
        // 0) 停发判据先行（复核 #82 [high]，2026-12-09）：终局 ⇒ None、技能面硬闸 ⇒
        //    停发载荷——**即使有在途作业也必须拦**（作业快照是开作业时刻的旧状态，
        //    winner / 技能面翻转不进作业；不先拦就会把作废建议当 'ok' 供给）。轻量检查
        //    （引用判据，不克隆状态）。
        if let Some(done) = advice_done_check() {
            return done;
        }
        // 1) 当前会话有在途作业 ⇒ 读作业（第 0 步已取锁判停发；此处不再克隆状态，
        //    作业侧持有自己的状态副本）。
        if let Some(json) = advice_from_job_cache() {
            return Some(json);
        }
        // 2) 无作业：会话侧出载荷（终局 None / 硬闸停发 / 推演中）。锁只在克隆期间
        //    持有（ADR-329 1b 口径延续；本路径已无搜索，克隆只为推演中载荷取一次状态）。
        let out = {
            let guard = session().lock().ok()?;
            advice_snapshot_in(guard.as_ref()?)
        };
        match out {
            AdviceSnapshot::Done(payload) => payload,
            AdviceSnapshot::Ready(
                state,
                enemy_model,
                ai_grade,
                reveals,
                _visibility,
                _observed_stat_candidates,
                equity_floor,
                bounded_exploit,
            ) => Some(search_pending_payload(
                &state,
                &enemy_model,
                &ai_grade,
                reveals,
                equity_floor,
                bounded_exploit,
            )),
        }
    }

    /// 停发判据的轻量检查（不克隆状态）：终局 ⇒ `Some(None)`；技能面硬闸 ⇒
    /// `Some(停发载荷)`；未触发 ⇒ `None`。与 [`advice_snapshot_in`] 的 Done 分支同一
    /// 判据，但只借用引用——供 [`advice`] 在读作业缓存**之前**先拦（复核 #82 [high]：
    /// 作业快照是开作业时刻的旧状态，终局 / 技能面翻转不进作业，不先拦会把作废建议
    /// 当 'ok' 供给）。
    fn advice_done_check() -> Option<Option<String>> {
        let guard = session().lock().ok()?;
        let sess = guard.as_ref()?;
        if sess.state.winner.is_some() {
            return Some(None);
        }
        if let Some(payload) =
            boundary_common::advisor::skill_face_uncalibrated_payload(&sess.state)
        {
            return Some(Some(payload));
        }
        // ADR-459 P2-1：技能回合态真值缺口逐决策点降级（不随回合号追平清除）。
        boundary_common::advisor::state_incomplete_payload(
            &sess.state,
            &sess.skill_runtime_truth,
        )
        .map(Some)
    }

    /// 「推演中」载荷：对空进度走与有作业时**同一条装配路径**（[`assemble`] 对 0 样本
    /// 产出 `running` + `insufficient`，D4 呈现规则单源）——不手拼第二份 JSON 形状。
    /// 空进度无动作行 ⇒ 不触发支付矩阵 rollout，装配为廉价纯读。
    fn search_pending_payload(
        state: &BattleState,
        enemy_model: &battle_ai::EnemyModel,
        ai_grade: &str,
        reveals: [[[bool; 4]; 9]; 2],
        equity_floor: Option<battle_ai::equity_floor::EquityFloorCtx>,
        bounded_exploit: Option<battle_ai::bounded_exploit::BoundedExploitCtx>,
    ) -> String {
        let empty = battle_ai::AdvisorProgress {
            my_stats: Vec::new(),
            my_baseline: None,
            my_simulations: 0,
            my_root_visits: 0,
            enemy_stats: Vec::new(),
            enemy_simulations: 0,
            stopped: false,
            rebuilds: 0,
            belief: None,
        };
        let out = advisor_for(enemy_model, ai_grade, reveals, equity_floor, bounded_exploit)
            .assemble(state, &empty);
        serde_json::to_string(&out).unwrap_or_default()
    }

    /// 装配缓存：`(job_id, 装配时的我方样本数, 停止位, JSON)`。见 [`advice`] 的里程碑口径。
    thread_local! {
        static ADVICE_ASSEMBLE_CACHE: std::cell::RefCell<Option<(u32, u32, bool, String)>> =
            const { std::cell::RefCell::new(None) };
    }

    /// 下一个重装配里程碑：样本数相对上次装配翻倍（首个里程碑 64）——
    /// 对数条装配/决策点，兼顾「数字持续变新」与「不逐拍重算」。
    fn advice_next_milestone(assembled_at: u32) -> u32 {
        assembled_at + assembled_at.max(64)
    }

    /// 读作业进度装配（带里程碑缓存）。无在途作业 / 装配失败 ⇒ None（调用方回落
    /// 会话侧载荷）。作业 id 单调递增（单槽覆盖时 +1），旧 id 的缓存永不误命中；
    /// 停止位翻转（宿主停泵 / 决策点关闭）强制重装配一次，让 `finished` 状态可见。
    fn advice_from_job_cache() -> Option<String> {
        let (id, sims, stopped) = with_advisor_jobs(|table| {
            let (id, entry) = table.job.as_ref()?;
            let p = entry.job.progress();
            Some((*id, p.my_simulations, p.stopped))
        })??;
        // 命中：同作业、样本数未过里程碑、停止位未翻转 ⇒ 直接返回缓存（零装配）。
        let hit = ADVICE_ASSEMBLE_CACHE.with(|cell| {
            cell.borrow().as_ref().and_then(|(cid, csims, cstop, json)| {
                (*cid == id && *cstop == stopped && sims < advice_next_milestone(*csims))
                    .then(|| json.clone())
            })
        });
        if let Some(json) = hit {
            return Some(json);
        }
        let json = advisor_job_assemble(id)?;
        ADVICE_ASSEMBLE_CACHE.with(|cell| {
            *cell.borrow_mut() = Some((id, sims, stopped, json.clone()));
        });
        Some(json)
    }

    /// 军师快照结果：`Done` = 已有结论（终局 `None` / ADR-263 硬闸停发载荷），无需再计算。
    /// 与 core/ffi `SnapshotOutcome` 同型（ADR-329 1b 双端对称）。
    enum AdviceSnapshot {
        Ready(
            BattleState,
            battle_ai::EnemyModel,
            String,
            [[[bool; 4]; 9]; 2],
            Option<ObservedVisibility>,
            /// ADR-504：会话观测到的敌方六维候选约束（仅信念模式启用时非空）。
            Vec<battle_ai::perception::belief::ObservedSlotStatCandidates>,
            /// ADR-584 P1 后段切片：均衡安全底展示上下文（决策点快照期克隆）。
            Option<battle_ai::equity_floor::EquityFloorCtx>,
            /// ADR-590：对手倾向有界剥削上下文（决策点快照期克隆；会话默认开）。
            Option<battle_ai::bounded_exploit::BoundedExploitCtx>,
        ),
        Done(Option<String>),
    }

    /// 取军师快照（克隆完即可放锁；MCTS / rollout 一律不在锁内跑）。
    fn advice_snapshot_in(sess: &SessionState) -> AdviceSnapshot {
        if sess.state.winner.is_some() {
            return AdviceSnapshot::Done(None);
        }
        // ADR-263：技能面可信度硬闸——推测面（图鉴/使用率）不得进入决策。
        // 返回机读停发载荷而非 None：None 会被前端「本地兜底建议」接住，而那条
        // 兜底同样按 currentPet.skills 挑最高威力技（同一假面）⇒ 必须显式停发。
        if let Some(payload) =
            boundary_common::advisor::skill_face_uncalibrated_payload(&sess.state)
        {
            return AdviceSnapshot::Done(Some(payload));
        }
        // ADR-459 P2-1：技能回合态真值缺口逐决策点降级（不随回合号追平清除）。
        if let Some(payload) = boundary_common::advisor::state_incomplete_payload(
            &sess.state,
            &sess.skill_runtime_truth,
        ) {
            return AdviceSnapshot::Done(Some(payload));
        }
        // ADR-487：信念多世界启用时随快照携带公开观测可见性（Worker 快照通道复用）。
        // ADR-504：同拍捕获观测六维候选约束（`enemy_beliefs` 解集投影；仅信念模式）。
        let belief_enabled = advisor_belief_config().enabled;
        let visibility = if belief_enabled {
            Some(belief_visibility_from_session(sess, 0))
        } else {
            None
        };
        let observed_stat_candidates = if belief_enabled {
            sess.observed_stat_candidates(1)
        } else {
            Vec::new()
        };
        // ADR-588：交给军师/搜索作业/Worker 快照的是**克隆**——先种子敌方能力等级；
        // 会话态 sess.state 敌方 buffs 保持恒空（防双计红线：belief 反解再乘）。
        let mut state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut state,
            &sess.enemy_stat_stages,
        );
        AdviceSnapshot::Ready(
            state,
            sess.enemy_model.clone(),
            sess.ai_grade.clone(),
            sess.reveals,
            visibility,
            observed_stat_candidates,
            sess.equity_floor.clone(),
            sess.bounded_exploit.clone(),
        )
    }

    /// 由快照计算军师建议（不碰会话、不持锁）。`revision` = 读取边界观测的 ADR-474 D1
    /// 修订号（随读取路径一起捕获，避免锁外重算历史）。
    fn advice_from_snapshot(out: AdviceSnapshot, revision: u32) -> Option<String> {
        let (
            state,
            enemy_model,
            ai_grade,
            reveals,
            visibility,
            observed_stat_candidates,
            equity_floor,
            bounded_exploit,
        ) = match out {
            AdviceSnapshot::Done(v) => return v,
            AdviceSnapshot::Ready(
                state,
                enemy_model,
                ai_grade,
                reveals,
                visibility,
                observed_stat_candidates,
                equity_floor,
                bounded_exploit,
            ) => (
                state,
                enemy_model,
                ai_grade,
                reveals,
                visibility,
                observed_stat_candidates,
                equity_floor,
                bounded_exploit,
            ),
        };
        let visibility = visibility.unwrap_or_else(|| belief_visibility_from_state(&state, 0));
        let belief = advisor_belief_setup(
            &state,
            0,
            &enemy_model,
            visibility,
            &observed_stat_candidates,
            revision,
        );
        let out = advisor_for(&enemy_model, &ai_grade, reveals, equity_floor, bounded_exploit)
            .analyze_with_belief(&state, belief.as_ref());
        serde_json::to_string(&out).ok()
    }

    /// 军师构造单点（ADR-460 D3：装配与搜索作业共用，机体配置不得两处分叉）：
    /// 档位 → 机体配置（rollout 策略 / 回合上限）；价值网两岗各 set 同一曝光快照。
    ///
    /// **P2-2a 起时间项恒 0**：wasm 军师路径已零预算化（作业无时间预算，推进多少由
    /// 宿主 [`advisor_job_step`] 决定；[`advice`] 是读操作）——档位只决定机体，不再
    /// 决定算力。`AdvisorTimeConfig` 的真实时间预算仅 FFI（Android 同步路径）在用，
    /// P4 换作业宿主后随档位字面量一并退役。
    fn advisor_for<'a>(
        enemy_model: &'a battle_ai::EnemyModel,
        ai_grade: &str,
        reveals: [[[bool; 4]; 9]; 2],
        equity_floor: Option<battle_ai::equity_floor::EquityFloorCtx>,
        bounded_exploit: Option<battle_ai::bounded_exploit::BoundedExploitCtx>,
    ) -> battle_ai::BattleAdvisor<'a> {
        let (_my_ms, max_turns) = grade_config(ai_grade);
        let cfg = battle_ai::AdvisorTimeConfig {
            my_time_ms: 0,
            enemy_time_ms: 0,
            max_turns,
            // ADR-298 D5：Standard/Elite 挂启发式 rollout（Free 保持随机）。
            use_heuristic_rollout: boundary_common::snapshot::grade_uses_heuristic_rollout(ai_grade),
        };
        let mut advisor =
            battle_ai::BattleAdvisor::new(cfg, crate::type_multiplier, enemy_model, 0, 1);
        // ADR-179 A+B：格子岗（cell-net，治换人虚高）+ 叶岗（student，治随机 rollout
        // artifact）双挂，各 set_reveal 同一曝光快照（红线：两网均 observed 口径）；
        // 任一缺网 = 该岗回退旧行为。
        if let Some(ve) = crate::clone_advisor_cell_net() {
            ve.set_reveal(reveals);
            advisor = advisor
                .with_mixing(battle_ai::AdvisorMixingMode::NashValueNet)
                .with_value_evaluator(ve);
        }
        if let Some(ve) = crate::clone_advisor_leaf_net() {
            ve.set_reveal(reveals);
            advisor = advisor.with_leaf_evaluator(ve);
        }
        // ADR-584 P1 后段切片：均衡安全底展示上下文（`None` = 关闭，缺省）。
        advisor = advisor.with_equity_floor(equity_floor);
        // ADR-590：对手倾向有界剥削上下文（会话默认开 = Some；None = 回滚关闭）。
        advisor = advisor.with_bounded_exploit(bounded_exploit);
        advisor
    }

    // ── ADR-460 D3：军师搜索作业（绑定打开时的决策点快照；只读，永不回写会话）──

    /// 一个在途作业：不可变搜索快照 + 搜索本体。装配时由快照重建军师。
    struct AdvisorJob {
        state: BattleState,
        enemy_model: battle_ai::EnemyModel,
        ai_grade: String,
        reveals: [[[bool; 4]; 9]; 2],
        /// ADR-584 P1 后段切片：开作业时采样的均衡安全底上下文（打开后 set 不影响在途）。
        equity_floor: Option<battle_ai::equity_floor::EquityFloorCtx>,
        /// ADR-590：开作业时采样的有界剥削上下文（打开后 set 不影响在途）。
        bounded_exploit: Option<battle_ai::bounded_exploit::BoundedExploitCtx>,
        job: battle_ai::AdvisorSearchJob,
    }

    /// 在途作业表——**单槽**：同一时刻只保留「当前决策点」的一个作业。
    ///
    /// 每个作业持有两棵可长到 [`battle_ai::TREE_NODE_CAP_DEFAULT`] 节点的树（节点含状态深拷贝），
    /// 只增不减会在 wasm32 的线性内存里累积到 OOM。所以新决策点 `start` 直接覆盖旧作业、
    /// 会话 [`start`] / [`end`] 清空——宿主漏调 [`advisor_job_drop`] 也不会泄漏。
    struct AdvisorJobTable {
        next_id: u32,
        job: Option<(u32, AdvisorJob)>,
    }

    thread_local! {
        /// 在途军师搜索作业（单槽，见 [`AdvisorJobTable`]）。作业经搜索机体持有
        /// `Box<dyn OpponentSampler>`（非 `Send`），放不进全局互斥量；wasm 宿主单线程，
        /// 线程局部存储即全局表。宿主若要跨线程搜索（如 Android 原生线程），须把**快照**
        /// 送到目标线程后再在那里打开作业。
        static ADVISOR_JOBS: std::cell::RefCell<AdvisorJobTable> =
            std::cell::RefCell::new(AdvisorJobTable {
                next_id: 1,
                job: None,
            });
    }

    /// 访问作业表（重入借用 ⇒ None，不 panic）。
    fn with_advisor_jobs<T>(f: impl FnOnce(&mut AdvisorJobTable) -> T) -> Option<T> {
        ADVISOR_JOBS.with(|cell| cell.try_borrow_mut().ok().map(|mut table| f(&mut table)))
    }

    /// 当前作业且 `job_id` 匹配（旧决策点的迟到调用一律视为「作业不存在」）。
    fn current_job<'a>(table: &'a mut AdvisorJobTable, job_id: u32) -> Option<&'a mut AdvisorJob> {
        match table.job.as_mut() {
            Some((id, job)) if *id == job_id => Some(job),
            _ => None,
        }
    }

    /// 清空作业表（会话开始 / 结束时调用；上一个决策点的作业不再有意义）。
    pub fn advisor_jobs_clear() -> bool {
        with_advisor_jobs(|table| table.job.take().is_some()).unwrap_or(false)
    }

    /// 打开当前会话决策点的搜索作业（会话锁只在克隆快照期间持有）。
    ///
    /// 返回 `(job_id, 停发载荷)`：`job_id > 0` = 成功；`job_id = 0` 时第二项为硬闸停发
    /// 载荷（技能面未校准）或 None（无活动会话 / 已终局）。种子由 Rust 从决策点指纹派生
    /// （[`battle_ai::decision_seed`]），宿主不传；信念模式开启时采样种子另混入公开观测
    /// 与 ADR-474 D1 观测序修订号（`public_job_decision_seed`）：协议真值注入点在执行处
    /// 主动观测（同注入序列各宿主可复现）；若宿主合并注入粒度不同或走引擎 step 类改写，
    /// 修订号按读取边界合并观测，可能不同（详见 `decision_revision` 模块注释）。
    pub fn advisor_job_start() -> (u32, Option<String>) {
        let (out, revision, plan_prior, plan_prior_config) = {
            let Ok(guard) = session().lock() else {
                return (0, None);
            };
            let Some(sess) = guard.as_ref() else {
                return (0, None);
            };
            let revision = observe_decision_revision(sess);
            (
                advice_snapshot_in(sess),
                revision,
                sess.plan_prior_hint.clone(),
                sess.plan_prior_config,
            )
        };
        match out {
            AdviceSnapshot::Done(payload) => {
                // 复核 #82 [high]：终局 / 硬闸时旧作业不再有意义——清槽，防止读路径
                // 继续供给旧装配（不清槽时旧作业会一直喂 `advice()` 直到 start/end 清表）。
                let _ = advisor_jobs_clear();
                (0, payload)
            }
            AdviceSnapshot::Ready(
                state,
                enemy_model,
                ai_grade,
                reveals,
                visibility,
                observed_stat_candidates,
                equity_floor,
                bounded_exploit,
            ) => {
                let seed = battle_ai::decision_seed(&state);
                let visibility =
                    visibility.unwrap_or_else(|| belief_visibility_from_state(&state, 0));
                let belief = advisor_belief_setup(
                    &state,
                    0,
                    &enemy_model,
                    visibility,
                    &observed_stat_candidates,
                    revision,
                );
                let job = advisor_for(
                    &enemy_model,
                    &ai_grade,
                    reveals,
                    equity_floor.clone(),
                    bounded_exploit.clone(),
                )
                .with_plan_prior_config(plan_prior_config)
                .open_search_job_with_belief_and_plan(
                    &state,
                    seed,
                    belief.as_ref(),
                    plan_prior.as_ref(),
                );
                store_job(
                    state,
                    enemy_model,
                    ai_grade,
                    reveals,
                    equity_floor,
                    bounded_exploit,
                    job,
                )
            }
        }
    }

    /// 主窗导出当前决策点的无损快照（ADR-460 P2：postcard 二进制，发给搜索 Worker）。
    /// `None` = 无会话 / 当前不可搜索（停发载荷由 [`advisor_job_start`] 同口径产生）。
    pub fn advisor_session_snapshot_export() -> Option<Vec<u8>> {
        let Ok(guard) = session().lock() else {
            return None;
        };
        let Some(sess) = guard.as_ref() else {
            return None;
        };
        let revision = observe_decision_revision(sess);
        let anchors = advisor_snapshot_anchors();
        match advice_snapshot_in(sess) {
            AdviceSnapshot::Ready(
                state,
                enemy_model,
                ai_grade,
                reveals,
                belief_visibility,
                observed_stat_candidates,
                equity_floor,
                bounded_exploit,
            ) => {
                battle_ai::encode_snapshot(&battle_ai::AdvisorSessionSnapshot {
                    state,
                    decision_revision: revision,
                    anchors,
                    enemy_model,
                    ai_grade,
                    reveals,
                    belief_visibility,
                    observed_stat_candidates,
                    plan_prior: sess.plan_prior_hint.clone(),
                    plan_prior_config: Some(sess.plan_prior_config),
                    equity_floor,
                    bounded_exploit,
                })
                .ok()
            }
            AdviceSnapshot::Done(_) => None,
        }
    }

    /// Worker 侧：从无损快照打开军师作业（不经会话；种子从状态确定性派生，与主窗一致）。
    /// `None` = 快照不可解码（版本错位兜底；握手不一致时宿主根本不会发）。
    pub fn advisor_job_start_from_snapshot(bytes: &[u8]) -> Option<(u32, Option<String>)> {
        let snap = battle_ai::decode_snapshot(bytes).ok()?;
        let seed = battle_ai::decision_seed(&snap.state);
        let visibility = snap
            .belief_visibility
            .unwrap_or_else(|| belief_visibility_from_state(&snap.state, 0));
        let cfg = advisor_belief_config();
        let belief = boundary_common::advisor::advisor_belief_setup_with_anchors(
            &snap.state,
            0,
            &snap.enemy_model,
            visibility,
            &snap.observed_stat_candidates,
            &cfg,
            snap.decision_revision,
            snap.anchors.clone(),
        );
        let job = advisor_for(
            &snap.enemy_model,
            &snap.ai_grade,
            snap.reveals,
            snap.equity_floor.clone(),
            snap.bounded_exploit.clone(),
        )
        .with_plan_prior_config(snap.plan_prior_config.unwrap_or_default())
        .open_search_job_with_belief_and_plan(
            &snap.state,
            seed,
            belief.as_ref(),
            snap.plan_prior.as_ref(),
        );
        Some(store_job(
            snap.state,
            snap.enemy_model,
            snap.ai_grade,
            snap.reveals,
            snap.equity_floor,
            snap.bounded_exploit,
            job,
        ))
    }

    /// 作业表插入（单槽覆盖；id 不与在途作业重复）。`advisor_job_start` 与快照入口共用。
    fn store_job(
        state: BattleState,
        enemy_model: battle_ai::EnemyModel,
        ai_grade: String,
        reveals: [[[bool; 4]; 9]; 2],
        equity_floor: Option<battle_ai::equity_floor::EquityFloorCtx>,
        bounded_exploit: Option<battle_ai::bounded_exploit::BoundedExploitCtx>,
        job: battle_ai::AdvisorSearchJob,
    ) -> (u32, Option<String>) {
        with_advisor_jobs(|table| {
            // 0 保留给「未打开」；u32 回绕时跳过，且不得与在途作业的 id 相同
            // （否则旧决策点的迟到调用会命中新作业）。
            let mut id = table.next_id.max(1);
            if matches!(table.job, Some((cur, _)) if cur == id) {
                id = id.wrapping_add(1).max(1);
            }
            table.next_id = id.wrapping_add(1);
            // 覆盖 = 丢弃上一个决策点的作业（它的搜索已无意义）。
            table.job = Some((
                id,
                AdvisorJob {
                    state,
                    enemy_model,
                    ai_grade,
                    reveals,
                    equity_floor,
                    bounded_exploit,
                    job,
                },
            ));
            (id, None)
        })
        .unwrap_or((0, None))
    }

    /// 推进作业至多 `max_iters` 次迭代并返回进度 JSON（`None` = 作业不存在）。
    pub fn advisor_job_step(job_id: u32, max_iters: u32) -> Option<String> {
        with_advisor_jobs(|table| {
            let entry = current_job(table, job_id)?;
            entry.job.step(max_iters);
            serde_json::to_string(&entry.job.progress_out()).ok()
        })
        .flatten()
    }

    /// 作业进度 JSON（不推进；`None` = 作业不存在）。
    pub fn advisor_job_progress(job_id: u32) -> Option<String> {
        with_advisor_jobs(|table| {
            let entry = current_job(table, job_id)?;
            serde_json::to_string(&entry.job.progress_out()).ok()
        })
        .flatten()
    }

    /// 由作业当前进度装配五区块建议 JSON（与 [`advice`] 同构，另带 ADR-460 新增字段；
    /// 不碰会话）。`None` = 作业不存在。
    pub fn advisor_job_assemble(job_id: u32) -> Option<String> {
        with_advisor_jobs(|table| {
            let entry = current_job(table, job_id)?;
            let advisor = advisor_for(
                &entry.enemy_model,
                &entry.ai_grade,
                entry.reveals,
                entry.equity_floor.clone(),
                entry.bounded_exploit.clone(),
            );
            serde_json::to_string(&advisor.assemble(&entry.state, &entry.job.progress())).ok()
        })
        .flatten()
    }

    /// 置位停止令牌（幂等）。返回作业是否存在。
    pub fn advisor_job_stop(job_id: u32) -> bool {
        with_advisor_jobs(|table| match current_job(table, job_id) {
            Some(entry) => {
                entry.job.stop();
                true
            }
            None => false,
        })
        .unwrap_or(false)
    }

    /// 丢弃作业、释放树内存。返回作业是否存在（已丢弃再调返回 false）。
    pub fn advisor_job_drop(job_id: u32) -> bool {
        with_advisor_jobs(|table| {
            if matches!(table.job, Some((id, _)) if id == job_id) {
                table.job = None;
                true
            } else {
                false
            }
        })
        .unwrap_or(false)
    }


    /// ADR-244 D4②：**牺牲计划**枚举（换 A 送掉 → 强制阵亡接 B）。
    ///
    /// 返回 `null` = 不适用/无网：已分胜负、正处于补位窗口（优先展示补位候选）、
    /// 无价值网。否则 `{"plans":[{"sacrifice","successor","winRate"}]}`，
    /// 只含「A 确实阵亡且接位成功」的计划，按胜率降序（上限 3）。
    /// 口径：对手动作 = 最高威力技能（1 层对抗近似），估值 = 价值网单点前向。
    pub fn sacrifice_plans() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return "null".to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return "null".to_string();
        };
        sacrifice_plans_in(sess)
    }

    fn sacrifice_plans_in(sess: &SessionState) -> String {
        if sess.state.winner.is_some() {
            return "null".to_string();
        }
        if sess
            .state
            .pending_switch
            .as_ref()
            .is_some_and(|r| r.choice.is_none())
        {
            return "null".to_string();
        }
        let evaluator = crate::clone_advisor_leaf_net().or_else(crate::clone_advisor_cell_net);
        let Some(ev) = evaluator else {
            return "null".to_string();
        };
        ev.set_reveal(sess.reveals);
        let plans =
            battle_ai::sacrifice_plan::enumerate_sacrifice_plans(&sess.state, 0, Some(&ev), 3);
        let side = &sess.state.sides[0];
        let rows: Vec<serde_json::Value> = plans
            .into_iter()
            .filter_map(|p| {
                let sac = side.pets.get(p.sacrifice_index)?.spec.name.clone();
                let suc = side.pets.get(p.successor_index)?.spec.name.clone();
                Some(serde_json::json!({
                    "sacrifice": sac,
                    "successor": suc,
                    "winRate": (p.win_rate * 1000.0).round() / 1000.0,
                }))
            })
            .collect();
        serde_json::json!({ "plans": rows }).to_string()
    }

    /// ADR-244 D2（2026-10-31）：**阵亡/脱离补位候选**——「换谁上」的建议数据源。
    ///
    /// 与 [`Self::advice`] 的分工：`advice` 回答「本回合做什么」，本函数回答
    /// 「阵亡之后上谁」。二者共用引擎真值：候选 = 引擎 `pending_switch.alive_indices`
    /// （已排除阵亡/占位/当前出战，含随机精灵持有者过滤），估值 = 会话内已装载的
    /// 价值网（cell/leaf 岗）对**补位后局面**的 `evaluate_state`——不跑 MCTS（P1 才做），
    /// 因此 `note` 明示「补位后估值」，禁止冒充全局胜率（L1-019）。
    ///
    /// 返回 JSON；`available=false` = 当前不需要补位（无会话 / 已分胜负 /
    /// 无待决策 / 非我方侧）。无价值网时 `winRate` 为 `null` 且 `source="unranked"`
    /// （只给 HP/速度等客观事实，不编造胜率）。
    pub fn switch_options() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return r#"{"available":false,"reason":"lock"}"#.to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return r#"{"available":false,"reason":"no-session"}"#.to_string();
        };
        switch_options_in(sess)
    }

    fn switch_options_in(sess: &SessionState) -> String {
        if sess.state.winner.is_some() {
            return r#"{"available":false,"reason":"finished"}"#.to_string();
        }
        // 我方补位窗口：`pending_switch` 已设且未选择。
        let Some(req) = sess
            .state
            .pending_switch
            .as_ref()
            .filter(|r| r.choice.is_none() && r.side_idx == 0)
        else {
            return r#"{"available":false,"reason":"no-pending-switch"}"#.to_string();
        };
        let alive = req.alive_indices.clone();
        let dead_pet = sess
            .state
            .sides
            .get(0)
            .map(|s| s.current_pet().spec.name.clone())
            .unwrap_or_default();
        let reveals = sess.reveals;
        // 估值器：叶岗（student）优先，其次格子岗（cell-net）；都没有 ⇒ 不排名。
        let evaluator = crate::clone_advisor_leaf_net().or_else(crate::clone_advisor_cell_net);
        if let Some(ev) = evaluator.as_ref() {
            ev.set_reveal(reveals);
        }
        let mut rows: Vec<serde_json::Value> = Vec::new();
        for idx in alive {
            let pet = match sess.state.sides.get(0).and_then(|s| s.pets.get(idx)) {
                Some(p) => p,
                None => continue,
            };
            let name = pet.spec.name.clone();
            let hp_pct = if pet.max_hp > 0 {
                (pet.current_hp as f64 / pet.max_hp as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let speed = pet.spec.stats.speed;
            let faint = pet.fainted;
            let placeholder = pet.is_placeholder;
            // 逐候选：克隆状态 → 完成补位 → 估值（引擎真值，禁止前端复写规则）。
            let win_rate = evaluator.as_ref().map(|ev| {
                let mut st = sess.state.clone();
                sess.engine
                    .faint_handler
                    .complete_faint_switch(&mut st, 0, idx);
                ev.evaluate_state(&st, 0)
            });
            rows.push(serde_json::json!({
                "pet": name,
                "petIndex": idx,
                "hpPct": (hp_pct * 1000.0).round() / 1000.0,
                "speed": speed,
                "fainted": faint,
                "placeholder": placeholder,
                "winRate": win_rate.map(|v| (v * 1000.0).round() / 1000.0),
            }));
        }
        // 排序：有估值按胜率降序；无估值按 HP% 降序（客观事实，不叫胜率）。
        if evaluator.is_some() {
            rows.sort_by(|a, b| {
                let av = a["winRate"].as_f64().unwrap_or(-1.0);
                let bv = b["winRate"].as_f64().unwrap_or(-1.0);
                bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
            });
        } else {
            rows.sort_by(|a, b| {
                let av = a["hpPct"].as_f64().unwrap_or(-1.0);
                let bv = b["hpPct"].as_f64().unwrap_or(-1.0);
                bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
            });
        }
        serde_json::json!({
            "available": true,
            "side": "my",
            "deadPet": dead_pet,
            "source": if evaluator.is_some() { "value_net" } else { "unranked" },
            "note": "补位后估值（不含补位后的回合演化）",
            "candidates": rows,
        })
        .to_string()
    }

    /// E4（ADR-206 D4 · B5 前置）：敌方动作价值表（与 FFI `enemy_action_values`
    /// 同源：`BattleAdvisor::analyze_enemy_actions` → boundary-common JSON 口径）。
    /// 返回 `null` = 无会话 / 已分胜负 / 矩阵不可构建（调用方标「暂无价值估算」）。
    pub fn enemy_action_values() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照 → 放锁计算」（1b-4 删除）。
        // 锁只在克隆期间持有：建矩阵会跑 rollout，不可持锁（与 [advice] 同序）。
        let (state, enemy_model, ai_grade, reveals) = match session().lock() {
            Ok(guard) => match guard.as_ref() {
                Some(sess) => match enemy_action_values_in(sess) {
                    Some(snap) => snap,
                    None => return "null".to_string(),
                },
                None => return "null".to_string(),
            },
            Err(_) => return "null".to_string(),
        };
        // 机体与同步建议 / 搜索作业同一构造单点（ADR-460 D3）；E4 价值表纯读展示，
        // 剥削上下文不参与（None）。
        let advisor = advisor_for(&enemy_model, &ai_grade, reveals, None, None);
        boundary_common::advisor::enemy_action_values_json(&advisor, &state)
            .unwrap_or_else(|| "null".to_string())
    }

    /// 会话快照（`None` = 已分胜负，调用方回 `null`）。克隆完即可放锁，矩阵在锁外建。
    fn enemy_action_values_in(
        sess: &SessionState,
    ) -> Option<(BattleState, battle_ai::EnemyModel, String, [[[bool; 4]; 9]; 2])> {
        if sess.state.winner.is_some() {
            return None;
        }
        // ADR-588：敌方动作价值矩阵也按种子后的搜索克隆构建（会话态保持恒空）。
        let mut state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut state,
            &sess.enemy_stat_stages,
        );
        Some((
            state,
            sess.enemy_model.clone(),
            sess.ai_grade.clone(),
            sess.reveals,
        ))
    }

    /// 对局中「原位补槽」：把某侧某槽的精灵整体替换为识别 / 修正出的确定精灵
    /// （与 core/ffi `upsert_side_pet` 同名同义，L1-012；台账 E-8 补齐 WASM 侧 G4 注入闭环）。
    ///
    /// 实际实现效果（对齐 FFI，2026-09-10 悬浮助手对局补槽语义）：
    /// - `pet_idx` 必须是该侧**已存在的槽位下标**（占位保位：不追加、不改数组长度），
    ///   并沿用原槽 `instance_id`；越界 / 无活动会话 / JSON 解析失败 → None；
    /// - 用快照 `SnapPet` 契约重建该槽 `BattlePetSpec` + `PetBattleState`：满血、
    ///   初始能量 / 能量上限 / 生命百分比由 `TraitRegistry::default_registry()` 派生
    ///   （L1-018；与开局 `build_state` 同一注册表——`default_registry` 为确定性纯函数，
    ///   值同源。upsert 为低频操作（一局至多数次），单次重建可接受，L1-015 例外在此声明）；
    ///   `is_placeholder` 按入参置位，false 后该槽恢复正常参战；
    /// - 该槽原有运行时状态（增益 / 能量 / 冷却）随重建清空（语义 = 以修正真值为准）；
    /// - 同步刷新 `state.skill_pools`（键 = spec.id，旧键移除）与 `state.global_skill_pool`，
    ///   并对 `team_spec.pets`（静态规格）与 `pets`（运行时态）双写，保证展示与演算一致；
    /// - 成功返回替换后的完整状态 JSON（`state_to_json`），失败返回 None。
    pub fn upsert_side_pet(side_idx: usize, pet_idx: usize, pet_json: &str) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析留在取会话之前（解析失败 / 无会话的先后与旧实现一致）。
        let p: SnapPet = serde_json::from_str(pet_json).ok()?;
        let mut guard = session().lock().ok()?;
        upsert_side_pet_in(guard.as_mut()?, side_idx, pet_idx, &p)
    }

    fn upsert_side_pet_in(
        sess: &mut SessionState,
        side_idx: usize,
        pet_idx: usize,
        p: &SnapPet,
    ) -> Option<String> {
        // 占位保位：仅替换已存在的槽位（不追加、不改数组长度），并沿用原 instance_id。
        let (instance_id, old_spec_id) = {
            let pet = sess.state.sides.get(side_idx)?.pets.get(pet_idx)?;
            (pet.instance_id, pet.spec.id.clone())
        };
        // 单只重建 = to_specs 的单元素切片；spec.id 改写为 `{name}_{pet_idx}`（与 FFI build_pet 同构，
        // 含真实槽位下标，保证与开局其他槽的 id 风格一致）。
        let registry = battle_core::abilities::TraitRegistry::default_registry();
        let (mut specs, mut states) = to_specs(std::slice::from_ref(&p), &registry);
        let mut spec = specs.pop()?;
        let mut state = states.pop()?;
        let new_id = format!("{}_{}", p.name, pet_idx);
        spec.id = new_id.clone();
        state.spec.id = new_id;
        state.is_placeholder = p.is_placeholder;
        state.instance_id = instance_id;
        // 技能池同步：skill_pools 以 spec.id 为键，名称变化 → 旧键移除、新键写入。
        sess.state.skill_pools.remove(&old_spec_id);
        sess.state
            .skill_pools
            .insert(spec.id.clone(), spec.skills.clone());
        for s in &spec.skills {
            sess.state.global_skill_pool.insert(s.name.clone(), s.clone());
        }
        let side = sess.state.sides.get_mut(side_idx)?;
        // team_spec.pets（静态规格）与 pets（运行时态）双写，避免两处规格不一致。
        if let Some(slot) = side.team_spec.pets.get_mut(pet_idx) {
            *slot = spec;
        }
        side.pets[pet_idx] = state;
        // ADR-178：实例锚随真身落槽——入参带 entity ⇒ 登记/更新（揭示换真身、修正
        // 回注）；**占位降级**（is_placeholder=true，如幻影驱逐）⇒ 摘除锚（防残留旧
        // 实体键）；无实体信息的非占位 upsert（改名/形态修正/揭示，调用方未带锚）
        // ⇒ **保留原锚**（同实例语义，锚不随显示名变化）。
        match p.entity_id {
            Some(e) => {
                sess.pet_entity_ids.insert((side_idx, pet_idx), e);
            }
            None if p.is_placeholder => {
                sess.pet_entity_ids.remove(&(side_idx, pet_idx));
            }
            None => {}
        }
        Some(sess_state_json(sess).to_string())
    }

    /// 回写技能槽：把横幅 / 技能面板确认的**真实技能**替换进引擎某侧某精灵的技能槽
    /// （与 core/ffi `replace_runtime_skill` 同名同义，L1-012；台账 E-8）。
    ///
    /// 实际实现效果（对齐 FFI 连锁修复「引擎永不推进」根因之一的语义）：
    /// - `slot_idx < 当前技能数` → 原位替换；`slot_idx == 当前技能数` 且 < 7 → 追加；
    ///   其余（越界 / 空档 / 无活动会话 / JSON 解析失败）→ None；
    /// - 同时写 `spec.skills`（`state_to_json` 导出源）与 `carried_skills_override`
    ///   （`runtime_skills` 演算源），保证展示与战斗演算同步看到真实技能；
    /// - 能量消耗沿引擎既有规则（威力 > 0 时至少 1）；
    /// - 成功返回替换后的完整状态 JSON，失败返回 None。
    pub fn replace_runtime_skill(
        side_idx: usize,
        pet_idx: usize,
        slot_idx: usize,
        skill_json: &str,
    ) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析 + 技能规格装配留在取会话之前（与旧实现同序）。
        let s: SnapSkill = serde_json::from_str(skill_json).ok()?;
        let spec = BattleSkillSpec {
            id: s.name.clone(),
            name: s.name.clone(),
            power: s.power,
            r#type: s.type_.clone(),
            category: s.category.clone(),
            priority: s.priority,
            energy_cost: if s.power > 0 { s.energy_cost.max(1) } else { s.energy_cost },
            // 2026-10-19（实机：滚雪球应对不翻倍 / 械斗传动失效）：旧实现只映射 7 个基础
            // 字段，`counter_type/transmission/max_hits/is_*` 全部落到 Default —— 客户端
            // 上报的判定字段被静默丢弃。与 `SnapSkill`/在线 `SkillSpec` 逐字段对齐；
            // 滚雪球 counter_type、械斗 transmission 等由此保留（L1-018 / L1-019）。
            max_hits: s.max_hits,
            has_additional_effects: s.has_additional_effects,
            transmission: s.transmission,
            has_burst: s.has_burst,
            counter_type: s.counter_type,
            is_combo: s.is_combo,
            is_interrupt: s.is_interrupt,
            is_charge_skill: s.is_charge_skill,
            is_swift: s.is_swift,
            is_common: s.is_common,
            qiao_bian_scope: s.qiao_bian_scope,
            // 技能自带冷却（2026-09-25）：替换入场的技能同样携带自带冷却。
            self_cooldown: s.self_cooldown,
            // PR #492 新增的数据管线标志（传说专属排除 / 相邻槽加成）；SnapSkill 契约未携带，缺省 false。
            dynamic_neighbors: false,
            legendary_exclusive: false,
        };
        let mut guard = session().lock().ok()?;
        replace_runtime_skill_in(guard.as_mut()?, side_idx, pet_idx, slot_idx, spec)
    }

    fn replace_runtime_skill_in(
        sess: &mut SessionState,
        side_idx: usize,
        pet_idx: usize,
        slot_idx: usize,
        spec: BattleSkillSpec,
    ) -> Option<String> {
        let side = sess.state.sides.get_mut(side_idx)?;
        let pet = side.pets.get_mut(pet_idx)?;
        // 回写目标 = **携带技能**（不含通用的聚能与授予技能）：槽位索引空间与调用方
        // 一致（0..n，追加最多到 7 槽），且不会把聚能写进 spec.skills（那会污染传动槽位）。
        let mut skills = pet.carried_skills();
        if slot_idx < skills.len() {
            skills[slot_idx] = spec;
        } else if slot_idx == skills.len() && skills.len() < 7 {
            skills.push(spec);
        } else {
            return None; // 越界（追加超 7 槽 / 空档）：拒绝，交由调用方日志
        }
        pet.spec.skills = skills.clone();
        pet.carried_skills_override = Some(skills);
        // 追加技能时同步号位顺序；否则 board/preview 的 skill_slot_order 长度落后于
        // 技能数，传动越界。原位替换不改顺序（传动由引擎每回合自行重排）。
        if pet.skill_slot_order.len() < pet.spec.skills.len() {
            for idx in pet.skill_slot_order.len()..pet.spec.skills.len() {
                pet.skill_slot_order.push(idx as i32);
            }
        }
        Some(sess_state_json(sess).to_string())
    }

    /// **整面写入**某侧某宠的携带技能面（槽 0..n 全量覆盖，多余槽丢弃）。
    ///
    /// 与 `replace_runtime_skill` 的差异 = **面级语义**：后者逐槽替换/追加，引擎原有
    /// 更长的技能面（图鉴学习面 / 进化追加）会留下尾巴；本函数按入参长度重建整面
    /// （长度 = 数组长度，≤7），**不残留旧槽**。
    ///
    /// 实际实现效果（2026-11-01 实机「场上精灵没变但技能变成图鉴兜底」根因收口）：
    /// - `skills_json` = `SnapSkill` 数组（1..=7 条）；空数组 / 超 7 条 / 解析失败 /
    ///   无活动会话 / 下标越界 → None（**不写半面**，调用方保持旧面不变）；
    /// - `spec.skills`（`state_to_json` 导出源）与 `carried_skills_override`
    ///   （`runtime_skills` 演算源）写同一份，展示与演算不分叉；
    /// - `skill_slot_order` 同步到新长度（**截断时一并收缩**，防传动越界）；
    /// - 能量消耗沿引擎既有规则（威力 > 0 时至少 1）。
    ///
    /// 契约与 FFI `set_carried_skills` 同名同义（L1-012 / L1-018）。
    pub fn set_carried_skills(
        side_idx: usize,
        pet_idx: usize,
        skills_json: &str,
    ) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析 + 技能规格装配留在取会话之前（与旧实现同序）。
        let arr: Vec<SnapSkill> = serde_json::from_str(skills_json).ok()?;
        if arr.is_empty() || arr.len() > 7 {
            return None;
        }
        let specs: Vec<BattleSkillSpec> = arr
            .iter()
            .map(|s| {
                let mut spec = boundary_common::snapshot::to_skill_spec(s);
                if spec.power > 0 {
                    spec.energy_cost = spec.energy_cost.max(1);
                }
                spec
            })
            .collect();
        let mut guard = session().lock().ok()?;
        set_carried_skills_in(guard.as_mut()?, side_idx, pet_idx, specs)
    }

    fn set_carried_skills_in(
        sess: &mut SessionState,
        side_idx: usize,
        pet_idx: usize,
        specs: Vec<BattleSkillSpec>,
    ) -> Option<String> {
        let side = sess.state.sides.get_mut(side_idx)?;
        let pet = side.pets.get_mut(pet_idx)?;
        // ★ 2026-11-13 局7 P1-3：**技能集合变化 ⇒ 号位序必须重建**。
        //
        // 旧实现只 `retain` 越界下标再补齐（纯长度对齐）——集合换了但长度不变时，
        // 旧排列被原样继承 ⇒ 用户看到「明明没有任何传动，技能位置却变了」。
        // 号位序是**相对集合内部下标**的置换，集合一变，任何旧排列都不再有意义。
        // 规则：集合签名（名字序列）变化即复位自然序；仅内容完全一致才保留传动结果。
        let before: Vec<String> = pet.spec.skills.iter().map(|s| s.name.clone()).collect();
        let after: Vec<String> = specs.iter().map(|s| s.name.clone()).collect();
        let face_changed = before != after;
        pet.spec.skills = specs.clone();
        pet.carried_skills_override = Some(specs.clone());
        // ADR-263：**整面真值写入**才升级可信度——逐槽 `replace_runtime_skill` 不升级
        // （单槽写入不能证明整面为真）。军师硬闸据此放行。
        pet.skill_face_source = battle_core::models::SkillFaceSource::Carried;
        // 单点实现（纯函数）：集合变化 ⇒ 复位自然序；完全一致才保留旧置换。
        pet.skill_slot_order = battle_core::models::pet_battle_state::PetBattleState::rebuilt_slot_order(
            &pet.skill_slot_order,
            &before,
            specs.len(),
            &after,
        );
        Some(sess_state_json(sess).to_string())
    }

    /// 预计伤害预览（双侧视角 + 配置不确定性范围；与 FFI `preview_skill_damages_v2`
    /// 同名同义，L1-012 · 批1 2026-09-22 呈现层闭环）。
    ///
    /// 实际实现效果（对齐 FFI，仅会话容器不同）：
    /// - 视角方由入参指定：`side_idx=0` 该侧当前出战技能打对侧当前出战，
    ///   `side_idx=1` 反向（威胁预览）；
    /// - 复用真实引擎公式 `calculate_skill_damage`（effective_stats + damage-core
    ///   全量公式 + 注入克制表），预览与实际结算同源；
    /// - 范围输出：`attacker_side == 0`（受击方真实 IV×性格未知）时 Rust 内部
    ///   **全枚举**（生命/物防/魔防 IV `{0,42,48,54,60}` × 30 档性格 = 3750 组合/技能，
    ///   `enumerate_defender_stat_variants`），逐变体替换受击方三项属性与 `max_hp`
    ///   聚合 `hp_percent_min` / `hp_percent_max`；`attacker_side == 1`（受击方配置
    ///   确定）不枚举，min = max = most；
    /// - 降级：全枚举不可用（快照未注入种族值 base_stats 全 0）→ min = max = most。
    ///   FFI 的旧「两极变体」注入通道（`set_enemy_variants`）wasm 容器不存在，
    ///   故无该回退分支（差异声明，非语义分叉）。
    ///
    /// 返回项：`{ index, name, power, type, category, damage, hp_percent,
    /// hp_percent_min, hp_percent_max, is_choice_skill }`；状态/防御类技能
    /// damage=0 时 min=max=0。无活动会话 / 越界 → `[]`。
    /// 1v1 逐技能伤害预览闭包工厂（会话预览与免会话原语共用；引擎全通道：
    /// 特性威力 hooks / 能量差 flat / 技能乘区 / 条件属性加成 / 真实克制表）。
    ///
    /// 2026-10-20（ADR-170 / ADR-171）：**威力构成收敛到辅助函数** `preview_power_modifiers`，
    /// 与实时结算 `SkillPhaseResolver` 查询同一组引擎口（特性百分比/固定、能力等级威力、
    /// 天气、印记、下次攻击加成、位置条件）。旧实现只查 `get_power_modifier` + 两处
    /// power_delta，漏掉 `get_power_percent_delta` / 天气 / 印记 / 能力等级威力 ⇒ 预览
    /// 伤害系统性偏低，信念观测被误判矛盾。
    /// E7（ADR-206 D6）：实现本体下沉 `boundary_common::preview::power_modifiers` 单点。
    pub(crate) fn preview_compute_fn<'a>(
        state: &'a BattleState,
        engine: &'a BattleEngine,
        attacker_side: usize,
    ) -> impl Fn(
        &battle_core::models::pet_battle_state::PetBattleState,
        &battle_core::models::pet_battle_state::PetBattleState,
    ) -> Vec<(String, i32, String, String, i32, f64, bool, i32, i32, f64, bool, i32, i32)> + 'a {
        let defender_side = state.opponent_index(attacker_side);
        move |attacker, defender| {
            let cond = |sidx: usize, stat: &str| -> f64 {
                engine
                    .ability_hooks
                    .get_conditional_stat_bonus(state, sidx, stat)
            };
            // 技能面 = 行动技能面（含共鸣「愿力强化」授予的愿力冲击；与 FFI
            // `preview_skill_damages_v2` / 合法动作枚举同索引空间，2026-10-31）。
            battle_core::engine::runtime_skills_for_side(state, attacker_side)
                .iter()
                .map(|skill| {
                    // 2026-10-20（ADR-170 P1,F-186）：预览与实战/反解同源——防御方最终
                    // 减伤乘区（特性/印记/防御技能）必须进伤害，否则面板预估偏高，
                    // 信念观测也会与模型区间错位。
                    let incoming_modifier = {
                        // 第三参 = 技能系别（不是分类）：绝对秩序/偏振按系别判定。
                        let base = engine.ability_hooks.get_incoming_damage_modifier(
                            state,
                            defender_side,
                            &skill.r#type,
                            battle_core::abilities::ability_hooks::DamageSource::MainSkill,
                            skill.energy_cost.max(0),
                        );
                        base * defender
                            .incoming_damage_multiplier_this_turn
                            .unwrap_or(1.0)
                    };
                    let (power_percent, trait_power, fixed_power, power_mult, effective_power) =
                        boundary_common::preview::power_modifiers(
                            state, engine, attacker_side, attacker, skill,
                        );
                    let single = engine.calculate_skill_damage(
                        attacker,
                        defender,
                        skill,
                        attacker_side,
                        defender_side,
                        &cond,
                        power_percent,
                        trait_power,
                        None,
                        incoming_modifier,
                        fixed_power,
                        power_mult,
                        // ADR-334：战斗内预览不采集推演（dbts 见 ADR-334 §5：
                        // wasm 内联 preview_compute_fn 与 one_skill 收敛待后续批）。
                        None,
                    );
                    // 连击段数 × 单次伤害 = 总伤害（与实时结算同源，L1-018：段数
                    // 派生只在 Rust）。撕咬（自身 HP<50% +2 段）等条件段数随当前
                    // 状态实时生效；状态/防御技能 single=0 → 乘后仍 0。
                    let hit_count = battle_core::SkillPhaseResolver::derive_hit_count(
                        state, engine, attacker_side, skill,
                    )
                    .max(1);
                    let damage = single.saturating_mul(hit_count);
                    let hp_percent = if defender.max_hp > 0 {
                        damage as f64 / defender.max_hp as f64 * 100.0
                    } else {
                        0.0
                    };
                    // 2026-10-19（用户口径）：应对成功 = **可能性**，不是等对手真用了才显示。
                    // 引擎应对威力倍率通道 `get_counter_success_power_percent_delta`（滚雪球
                    // 应对状态 +100% 等）直接进 `power_percent_delta` 演算第二条伤害曲线；
                    // `counter_capable` = 该技有应对类型/倍率（UI 决定是否呈现该场景）。
                    let counter_delta = engine
                        .skill_effect_registry
                        .resolve(&skill.name)
                        .map(|e| e.get_counter_success_power_percent_delta(state, attacker_side, skill))
                        .unwrap_or(0.0);
                    let counter_single = if counter_delta != 0.0 {
                        engine.calculate_skill_damage(
                            attacker,
                            defender,
                            skill,
                            attacker_side,
                            defender_side,
                            &cond,
                            power_percent + counter_delta,
                            trait_power,
                            None,
                            incoming_modifier,
                            fixed_power,
                            power_mult,
                            // 应对场景不采集推演。
                            None,
                        )
                    } else {
                        single
                    };
                    let counter_damage = counter_single.saturating_mul(hit_count);
                    let counter_hp_percent = if defender.max_hp > 0 {
                        counter_damage as f64 / defender.max_hp as f64 * 100.0
                    } else {
                        0.0
                    };
                    let counter_capable = (!skill.counter_type.is_empty()
                        && skill.counter_type != "none")
                        || counter_delta != 0.0;
                    // 2026-10-20（ADR-170/落雷显示）：面板需要看到**有效威力/永久增量**
                    // （落雷 35→75→115），而不是永远显示图鉴基础 35。
                    let power_delta = attacker.skill_power_delta(skill);
                    (
                        skill.name.clone(),
                        skill.power,
                        skill.r#type.clone(),
                        skill.category.clone(),
                        damage,
                        (hp_percent * 10.0).round() / 10.0,
                        is_choice_skill(&skill.name),
                        hit_count,
                        counter_damage,
                        (counter_hp_percent * 10.0).round() / 10.0,
                        counter_capable,
                        effective_power,
                        power_delta,
                    )
                })
                .collect()
        }
    }

    /// ADR-470 批2：逐技能「变体无关量」准备通道。
    ///
    /// 逐字段复刻 [`preview_compute_fn`] 循环体中**不随变体变化**的部分：
    /// incoming_modifier（读 state + 受击方 incoming_damage_multiplier_this_turn，
    /// 变体只改 spec.stats/max_hp 不触此字段）/ power_modifiers（全部读取为
    /// buff·覆写·state 通道，不碰 spec.stats）/ derive_hit_count（只读 state）/
    /// counter_delta（registry+state）/ effective_power / power_delta / is_choice
    /// （按技能名）。守方枚举（attacker 恒定）与攻方枚举（defender 恒定，且
    /// power_modifiers 不读 spec.stats）均可用——**以基准宠物准备一次，全变体复用**。
    ///
    /// 配对消费方 = [`preview_rows_with_prepared`]（只跑 calculate_skill_damage）；
    /// 等价性由单测 `preview_prepared_rows_equal_full_compute` 逐位锁定。
    pub(crate) struct PreviewPreparedSkillRow {
        skill: BattleSkillSpec,
        incoming_modifier: f64,
        power_percent: f64,
        trait_power: f64,
        fixed_power: i32,
        power_mult: f64,
        hit_count: i32,
        counter_delta: f64,
        effective_power: i32,
        power_delta: i32,
        is_choice: bool,
    }

    pub(crate) fn preview_skill_prepared_rows(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_side: usize,
        defender_side: usize,
        attacker: &battle_core::models::pet_battle_state::PetBattleState,
        defender: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> Vec<PreviewPreparedSkillRow> {
        battle_core::engine::runtime_skills_for_side(state, attacker_side)
            .iter()
            .map(|skill| {
                let incoming_modifier = {
                    let base = engine.ability_hooks.get_incoming_damage_modifier(
                        state,
                        defender_side,
                        &skill.r#type,
                        battle_core::abilities::ability_hooks::DamageSource::MainSkill,
                        skill.energy_cost.max(0),
                    );
                    base * defender
                        .incoming_damage_multiplier_this_turn
                        .unwrap_or(1.0)
                };
                let (power_percent, trait_power, fixed_power, power_mult, effective_power) =
                    boundary_common::preview::power_modifiers(
                        state, engine, attacker_side, attacker, skill,
                    );
                let hit_count = battle_core::SkillPhaseResolver::derive_hit_count(
                    state, engine, attacker_side, skill,
                )
                .max(1);
                let counter_delta = engine
                    .skill_effect_registry
                    .resolve(&skill.name)
                    .map(|e| e.get_counter_success_power_percent_delta(state, attacker_side, skill))
                    .unwrap_or(0.0);
                PreviewPreparedSkillRow {
                    skill: skill.clone(),
                    incoming_modifier,
                    power_percent,
                    trait_power,
                    fixed_power,
                    power_mult,
                    hit_count,
                    counter_delta,
                    effective_power,
                    power_delta: attacker.skill_power_delta(skill),
                    is_choice: is_choice_skill(&skill.name),
                }
            })
            .collect()
    }

    /// ADR-470 批2：变体通道——只跑 `calculate_skill_damage`（×1，应对场景 ×2），
    /// 其余全取 prepared。逐字段复刻 [`preview_compute_fn`] 的伤害/连击/百分比/
    /// 舍入/元组顺序，等价性由单测逐位锁定。
    #[allow(clippy::type_complexity)]
    pub(crate) fn preview_rows_with_prepared(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_side: usize,
        defender_side: usize,
        attacker: &battle_core::models::pet_battle_state::PetBattleState,
        defender: &battle_core::models::pet_battle_state::PetBattleState,
        prepared: &[PreviewPreparedSkillRow],
    ) -> Vec<(String, i32, String, String, i32, f64, bool, i32, i32, f64, bool, i32, i32)> {
        let cond = |sidx: usize, stat: &str| -> f64 {
            engine
                .ability_hooks
                .get_conditional_stat_bonus(state, sidx, stat)
        };
        prepared
            .iter()
            .map(|row| {
                let skill = &row.skill;
                let single = engine.calculate_skill_damage(
                    attacker,
                    defender,
                    skill,
                    attacker_side,
                    defender_side,
                    &cond,
                    row.power_percent,
                    row.trait_power,
                    None,
                    row.incoming_modifier,
                    row.fixed_power,
                    row.power_mult,
                    // ADR-334：热路径不采集推演。
                    None,
                );
                let damage = single.saturating_mul(row.hit_count);
                let hp_percent = if defender.max_hp > 0 {
                    damage as f64 / defender.max_hp as f64 * 100.0
                } else {
                    0.0
                };
                let counter_single = if row.counter_delta != 0.0 {
                    engine.calculate_skill_damage(
                        attacker,
                        defender,
                        skill,
                        attacker_side,
                        defender_side,
                        &cond,
                        row.power_percent + row.counter_delta,
                        row.trait_power,
                        None,
                        row.incoming_modifier,
                        row.fixed_power,
                        row.power_mult,
                        None,
                    )
                } else {
                    single
                };
                let counter_damage = counter_single.saturating_mul(row.hit_count);
                let counter_hp_percent = if defender.max_hp > 0 {
                    counter_damage as f64 / defender.max_hp as f64 * 100.0
                } else {
                    0.0
                };
                let counter_capable = (!skill.counter_type.is_empty()
                    && skill.counter_type != "none")
                    || row.counter_delta != 0.0;
                (
                    skill.name.clone(),
                    skill.power,
                    skill.r#type.clone(),
                    skill.category.clone(),
                    damage,
                    (hp_percent * 10.0).round() / 10.0,
                    row.is_choice,
                    row.hit_count,
                    counter_damage,
                    (counter_hp_percent * 10.0).round() / 10.0,
                    counter_capable,
                    row.effective_power,
                    row.power_delta,
                )
            })
            .collect()
    }

    /// 免会话原语：1v1 快照 → 当前出战精灵逐技能伤害（特性全通道生效）。
    pub fn preview_damage_between(snap_json: &str) -> Result<String, String> {
        let snap = serde_json::from_str::<SnapBattle>(snap_json)
            .map_err(|e| format!("Invalid snapshot JSON: {e}"))?;
        let mut state = build_state(&snap);
        let engine = BattleEngine::new(None, None, crate::type_multiplier);
        let compute = preview_compute_fn(&state, &engine, 0);
        let attacker = state.sides[0].pets.get(state.sides[0].current_idx);
        let defender = state.sides[1].pets.get(state.sides[1].current_idx);
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return Ok("[]".to_string());
        };
        // ★ 2026-11-20（局26 实机实证：方舟死后引擎 current 仍指亡宠，伤害预估/换人行派生
        // 全用死宠算）：任一侧 current 不可战（阵亡/占位）⇒ 预览为空——「待换人窗口」没有
        // 有意义的预估（L1-019：不知道攻击者是谁就说不知道）。
        if !attacker.is_active_combatant() || !defender.is_active_combatant() {
            return Ok("[]".to_string());
        }
        let rows = compute(attacker, defender);
        let result: Vec<serde_json::Value> = rows
            .into_iter()
            .map(|(name, power, ty, category, damage, hp_percent, choice, hit_count, counter_damage, counter_hp_percent, counter_capable, effective_power, power_delta)| {
                serde_json::json!({
                    "name": name, "power": power, "type": ty, "category": category,
                    "damage": damage, "hp_percent": hp_percent, "is_choice_skill": choice,
                    "hit_count": hit_count,
                    "counter_damage": counter_damage,
                    "counter_hp_percent": counter_hp_percent,
                    "counter_hp_percent_min": counter_hp_percent,
                    "counter_hp_percent_max": counter_hp_percent,
                    "counter_capable": counter_capable,
                    "effective_power": effective_power,
                    "power_delta": power_delta,
                })
            })
            .collect();
        Ok(serde_json::Value::Array(result).to_string())
    }

    /// 替补入场预估（ADR-383）：克隆状态 → 触发入场特性 → 必要时假设进化之力 →
    /// 引擎真实公式逐技能预估。只读，不改真实对局。
    pub fn bench_entry_preview(side: &str, pet_idx: usize, assume_evolution: bool) -> String {
        let Ok(guard) = session().lock() else {
            return bench_preview_unsupported("session lock");
        };
        let Some(sess) = guard.as_ref() else {
            return bench_preview_unsupported("no session");
        };
        // 与 `battle_skill_board` 同口径：'my' = home 方，'enemy' = 对立侧。
        let home = sess.state.home_side_idx.unwrap_or(0).min(1);
        let side_idx = if side == "enemy" { 1 - home } else { home };
        let preview = boundary_common::preview::bench_entry_preview(
            &sess.state,
            &sess.engine,
            side_idx,
            pet_idx,
            assume_evolution,
        );
        serde_json::to_string(&preview).unwrap_or_else(|_| bench_preview_unsupported("serialize"))
    }

    fn bench_preview_unsupported(reason: &str) -> String {
        serde_json::json!({
            "supported": false,
            "reason": reason,
            "projected_level": 0,
            "base_level": 0,
            "trait_name": null,
            "original_trait_name": null,
            "changed": false,
            "assumed_evolution": false,
            "branch_pending": false,
            "incoming_multiplier": 1.0,
            "rows": []
        })
        .to_string()
    }

    /// ADR-404 G+H：「该侧第 `attacker_pet_idx` 只精灵对对方第 `defender_pet_idx` 只精灵使用
    /// `skills_json`（`[SnapSkill 形状]`）」的预估——候选技能**不在携带面**、受击方**在场下**
    /// 都能算（随机技候选按对所选精灵的预估排序用）。只读，不改真实对局。
    ///
    /// 返回 `{"ok":true,"rows":[{name,power,type,category,damage,hp_percent,counter_damage,
    /// counter_hp_percent,hit_count,counter_capable}]}`（与入参同序同长）；
    /// 无会话 / 任一只不可战 / 入参非法 ⇒ `{"ok":false,"reason":…}`（调用方如实显示不可算）。
    pub fn preview_skills_against(
        side: &str,
        attacker_pet_idx: usize,
        defender_pet_idx: usize,
        skills_json: &str,
    ) -> String {
        let Ok(skills) = serde_json::from_str::<Vec<SnapSkill>>(skills_json) else {
            return serde_json::json!({ "ok": false, "reason": "invalid skills_json" }).to_string();
        };
        let Ok(guard) = session().lock() else {
            return serde_json::json!({ "ok": false, "reason": "no session lock" }).to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return serde_json::json!({ "ok": false, "reason": "no session" }).to_string();
        };
        let home = sess.state.home_side_idx.unwrap_or(0).min(1);
        let side_idx = if side == "enemy" { 1 - home } else { home };
        preview_skills_against_in(sess, side_idx, attacker_pet_idx, defender_pet_idx, &skills)
    }

    fn preview_skills_against_in(
        sess: &SessionState,
        side_idx: usize,
        attacker_pet_idx: usize,
        defender_pet_idx: usize,
        skills: &[SnapSkill],
    ) -> String {
        let specs: Vec<battle_core::BattleSkillSpec> =
            skills.iter().map(boundary_common::snapshot::to_skill_spec).collect();
        let Some(outcomes) = boundary_common::preview::skills_against(
            &sess.state,
            &sess.engine,
            side_idx,
            attacker_pet_idx,
            defender_pet_idx,
            &specs,
        ) else {
            return serde_json::json!({ "ok": false, "reason": "pet not combatant" }).to_string();
        };
        let rows: Vec<serde_json::Value> = specs
            .iter()
            .zip(outcomes)
            .map(|(skill, outcome)| {
                serde_json::json!({
                    "name": skill.name,
                    "power": skill.power,
                    "type": skill.r#type,
                    "category": skill.category,
                    "damage": outcome.damage,
                    "hp_percent": outcome.hp_percent,
                    "counter_damage": outcome.counter_damage,
                    "counter_hp_percent": outcome.counter_hp_percent,
                    "hit_count": outcome.hit_count,
                    "counter_capable": outcome.counter_capable,
                })
            })
            .collect();
        serde_json::json!({ "ok": true, "rows": rows }).to_string()
    }

    /// ADR-404 G+H：敌方愿力冲击「威胁最高」（用户 2026-11-25 口径：游戏内不可见敌方血脉 ⇒
    /// 不读取，对全部属性各算一遍取应对成功伤害最大者，随结果带回属性供界面标注）。
    /// 返回 `{"ok":true,"element","damage","hp_percent","counter_damage","counter_hp_percent"}`；
    /// 首领血脉 / 无系别血脉资格 / 不可战 / 无会话 ⇒ `{"ok":false,"reason":…}`。
    pub fn preview_wish_threat(side: &str, attacker_pet_idx: usize, defender_pet_idx: usize) -> String {
        let Ok(guard) = session().lock() else {
            return serde_json::json!({ "ok": false, "reason": "no session lock" }).to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return serde_json::json!({ "ok": false, "reason": "no session" }).to_string();
        };
        let home = sess.state.home_side_idx.unwrap_or(0).min(1);
        let side_idx = if side == "enemy" { 1 - home } else { home };
        preview_wish_threat_in(sess, side_idx, attacker_pet_idx, defender_pet_idx)
    }

    fn preview_wish_threat_in(
        sess: &SessionState,
        side_idx: usize,
        attacker_pet_idx: usize,
        defender_pet_idx: usize,
    ) -> String {
        match boundary_common::preview::wish_strike_threat(
            &sess.state,
            &sess.engine,
            side_idx,
            attacker_pet_idx,
            defender_pet_idx,
        ) {
            Some(threat) => serde_json::json!({
                "ok": true,
                "element": threat.element,
                "damage": threat.outcome.damage,
                "hp_percent": threat.outcome.hp_percent,
                "counter_damage": threat.outcome.counter_damage,
                "counter_hp_percent": threat.outcome.counter_hp_percent,
            })
            .to_string(),
            None => serde_json::json!({
                "ok": false,
                "reason": "wish strike not granted or pet not combatant",
            })
            .to_string(),
        }
    }

    pub fn preview_skill_damages(side_idx: usize) -> String {
        // ADR-457：旧导出保留（无结算入参），转调 v2。
        preview_skill_damages_v2(side_idx, 0, -1)
    }

    /// ADR-457：带回合末结算入参的逐技预览。
    ///
    /// `settlement_damage` = 协议状态板真值覆盖后的 DoT 合计（0 = 不计）。
    /// 星陨构成/所需层数随行返回；公式全部在 battle-core `starfall_preview` 单点。
    pub fn preview_skill_damages_v2(
        side_idx: usize,
        settlement_damage: i32,
        starfall_layers: i32,
    ) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let Ok(guard) = session().lock() else {
            return "[]".to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        preview_skill_damages_in(sess, side_idx, settlement_damage.max(0), starfall_layers)
    }

    fn preview_skill_damages_in(
        sess: &SessionState,
        side_idx: usize,
        settlement_damage: i32,
        starfall_layers: i32,
    ) -> String {
        // ADR-588 §4（显式口径，非遗漏）：正向预览族（含 LLM K 段敌方预览）**不种子**
        // 敌方能力等级——与 belief 反解共用正向同源公式，等级由显式 `enemy_stages`
        // 入参 / TS 等级账承担；种子只覆盖搜索/矩阵族（E1/E2/E4/预测/胜率）。
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = side_idx.min(1);
        let defender_side = state.opponent_index(attacker_side);
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let defender = state
            .sides
            .get(defender_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return "[]".to_string();
        };
        // ★ 2026-11-20：任一侧 current 不可战（阵亡/占位）⇒ 空预览（死宠不算伤害）。
        if !attacker.is_active_combatant() || !defender.is_active_combatant() {
            return "[]".to_string();
        }
        let compute = preview_compute_fn(state, engine, attacker_side);

        // 最可能：当前会话状态（开局注入的最佳匹配配置）
        let most = compute(attacker, defender);
        if most.is_empty() {
            return "[]".to_string();
        }

        // 范围来源（对齐 FFI D7/D10/D12）：受击方 = 对立侧（真实配置未知）→ 全枚举。
        let mut samples: Vec<Vec<f64>> = Vec::new(); // 每变体一行 hp_percent 序列
        let mut counter_samples: Vec<Vec<f64>> = Vec::new(); // 应对成功 hp_percent 序列
        if attacker_side == 0 {
            // 信念收窄（ADR-097 P3 · D4）：受击方（敌方）存在信念解集 ⇒ 用信念两极
            // 替代 IV×性格全枚举（3750 组合 → 2 次演算，区间随观测单调收窄；
            // most 维持现状口径）。无信念 ⇒ 全枚举不变（向后兼容）。
            let defender_slot = sess.state.sides[defender_side].current_idx;
            let belief_extremes = sess
                .enemy_beliefs
                .get(&(defender_side, defender_slot))
                .and_then(|b| b.solutions.as_ref())
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &damage_core::PetBaseStats::new(
                            defender.spec.base_stats.hp,
                            defender.spec.base_stats.attack,
                            defender.spec.base_stats.magic_attack,
                            defender.spec.base_stats.defense,
                            defender.spec.base_stats.magic_defense,
                            defender.spec.base_stats.speed,
                        ),
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                });
            match belief_extremes {
                Some((min, max)) => {
                    for stats in [min, max] {
                        let (a, mut d) = (attacker.clone(), defender.clone());
                        d.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                            hp: stats.hp,
                            attack: stats.attack,
                            magic_attack: stats.magic_attack,
                            defense: stats.defense,
                            magic_defense: stats.magic_defense,
                            speed: stats.speed,
                        };
                        d.max_hp = stats.hp.max(1);
                        let rows = compute(&a, &d);
                        samples.push(rows.iter().map(|e| e.5).collect());
                        counter_samples.push(rows.iter().map(|e| e.9).collect());
                    }
                }
                None => {
                    let enumerated = battle_core::engine::battle_engine::dedupe_stat_variants(
                        battle_core::engine::battle_engine::enumerate_defender_stat_variants(
                            &damage_core::PetBaseStats::new(
                                defender.spec.base_stats.hp,
                                defender.spec.base_stats.attack,
                                defender.spec.base_stats.magic_attack,
                                defender.spec.base_stats.defense,
                                defender.spec.base_stats.magic_defense,
                                defender.spec.base_stats.speed,
                            ),
                            &defender.spec.stats,
                            std::slice::from_ref(&defender.spec.trait_name),
                            // ADR-341：候选面板按**实战等级**（协议 f91 / 引擎三通道），此前恒 60 级。
                            defender.battle_level(),
                        ),
                    );
                    // ADR-470 批1：attacker 恒定 ⇒ 克隆提到循环外（守方枚举只改 d）。
                    // ADR-470 批2：变体无关量以基准宠物准备一次，全变体复用（等价性
                    // 由 preview_prepared_rows_equal_full_compute 逐位锁定）。
                    let a = attacker.clone();
                    let mut d = defender.clone();
                    let prepared =
                        preview_skill_prepared_rows(state, engine, attacker_side, defender_side, &a, &d);
                    for v in enumerated {
                        d.spec.stats = v.stats;
                        d.max_hp = v.stats.hp.max(1);
                        let rows = preview_rows_with_prepared(
                            state,
                            engine,
                            attacker_side,
                            defender_side,
                            &a,
                            &d,
                            &prepared,
                        );
                        samples.push(rows.iter().map(|e| e.5).collect());
                        counter_samples.push(rows.iter().map(|e| e.9).collect());
                    }
                }
            }
        } else {
            // 2026-10-13 用户口径：**敌方技能伤害预估也必须有范围**——攻击方（敌方）
            // 真实配置未知（物攻/魔攻 IV×性格）是伤害的不确定性来源，旧「受击方配置
            // 确定不枚举 ⇒ min=max=most」恒点不符合实际。信念两极优先（更窄），无信念
            // 走攻击方全枚举；我方受击配置已知固定不参与枚举。
            let attacker_slot = sess.state.sides[attacker_side].current_idx;
            let belief_extremes = sess
                .enemy_beliefs
                .get(&(attacker_side, attacker_slot))
                .and_then(|b| b.solutions.as_ref())
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &damage_core::PetBaseStats::new(
                            attacker.spec.base_stats.hp,
                            attacker.spec.base_stats.attack,
                            attacker.spec.base_stats.magic_attack,
                            attacker.spec.base_stats.defense,
                            attacker.spec.base_stats.magic_defense,
                            attacker.spec.base_stats.speed,
                        ),
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                });
            match belief_extremes {
                Some((min, max)) => {
                    for stats in [min, max] {
                        let (mut a, d) = (attacker.clone(), defender.clone());
                        a.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                            hp: stats.hp,
                            attack: stats.attack,
                            magic_attack: stats.magic_attack,
                            defense: stats.defense,
                            magic_defense: stats.magic_defense,
                            speed: stats.speed,
                        };
                        let rows = compute(&a, &d);
                        samples.push(rows.iter().map(|e| e.5).collect());
                        counter_samples.push(rows.iter().map(|e| e.9).collect());
                    }
                }
                None => {
                    let enumerated =
                        battle_core::engine::battle_engine::dedupe_stat_variants(
                            battle_core::engine::battle_engine::enumerate_attacker_stat_variants(
                                &damage_core::PetBaseStats::new(
                                    attacker.spec.base_stats.hp,
                                    attacker.spec.base_stats.attack,
                                    attacker.spec.base_stats.magic_attack,
                                    attacker.spec.base_stats.defense,
                                    attacker.spec.base_stats.magic_defense,
                                    attacker.spec.base_stats.speed,
                                ),
                                &attacker.spec.stats,
                                std::slice::from_ref(&attacker.spec.trait_name),
                                // ADR-341：候选面板按**实战等级**（协议 f91 / 引擎三通道），此前恒 60 级。
                                attacker.battle_level(),
                            ),
                        );
                    // ADR-470 批1：defender 恒定 ⇒ 克隆提到循环外（攻方枚举只改 a）。
                    // ADR-470 批2：power_modifiers 全部读取为 buff·覆写·state 通道、不碰
                    // spec.stats ⇒ 以基准 attacker 准备一次，全变体复用。
                    let mut a = attacker.clone();
                    let d = defender.clone();
                    let prepared =
                        preview_skill_prepared_rows(state, engine, attacker_side, defender_side, &a, &d);
                    for v in enumerated {
                        a.spec.stats = v.stats;
                        let rows = preview_rows_with_prepared(
                            state,
                            engine,
                            attacker_side,
                            defender_side,
                            &a,
                            &d,
                            &prepared,
                        );
                        samples.push(rows.iter().map(|e| e.5).collect());
                        counter_samples.push(rows.iter().map(|e| e.9).collect());
                    }
                }
            }
        }

        // ADR-457：星陨构成/所需层数随逐技预览返回；特性额外层由 hooks 单点给出。
        let extra_starfall_stacks =
            engine
                .ability_hooks
                .get_extra_starfall_stacks(state, attacker_side, defender_side);

        let result: Vec<serde_json::Value> = most
            .into_iter()
            .enumerate()
            .map(|(idx, (name, power, ty, category, damage, hp_percent, choice, hit_count, counter_damage, counter_hp_percent, counter_capable, effective_power, power_delta))| {
                let mut mn = hp_percent;
                let mut mx = hp_percent;
                if hp_percent > 0.0 {
                    for s in &samples {
                        let v = s.get(idx).copied().unwrap_or(hp_percent);
                        mn = mn.min(v);
                        mx = mx.max(v);
                    }
                }
                let mut cmn = counter_hp_percent;
                let mut cmx = counter_hp_percent;
                if counter_hp_percent > 0.0 {
                    for s in &counter_samples {
                        let v = s.get(idx).copied().unwrap_or(counter_hp_percent);
                        cmn = cmn.min(v);
                        cmx = cmx.max(v);
                    }
                }
                // ADR-457：攻击技 + 非幻系才有引爆；无星陨层 ⇒ None（UI 不出层数块）。
                let starfall_applicable = ty != "phantom"
                    && (category == "physical" || category == "magical");
                let starfall_override = if starfall_layers >= 0 {
                    Some(starfall_layers)
                } else {
                    None
                };
                let starfall = if starfall_applicable {
                    battle_core::engine::starfall_preview::starfall_kill_preview(
                        state,
                        engine,
                        attacker_side,
                        defender_side,
                        &category,
                        damage,
                        settlement_damage,
                        extra_starfall_stacks,
                        // ADR-457：<0 = 用引擎账；>=0 = 协议状态板真值覆盖。
                        starfall_override,
                    )
                } else {
                    None
                };
                // ADR-457：应对成功视图同样给星陨构成（不拿未应对数冒充应对数）。
                let counter_starfall = if starfall_applicable
                    && counter_damage > 0
                    && counter_damage != damage
                {
                    battle_core::engine::starfall_preview::starfall_kill_preview(
                        state,
                        engine,
                        attacker_side,
                        defender_side,
                        &category,
                        counter_damage,
                        settlement_damage,
                        extra_starfall_stacks,
                        starfall_override,
                    )
                } else {
                    None
                };
                serde_json::json!({
                    "index": idx,
                    "name": name,
                    "power": power,
                    "type": ty,
                    "category": category,
                    "damage": damage,
                    "hp_percent": hp_percent,
                    "hp_percent_min": mn,
                    "hp_percent_max": mx,
                    "counter_damage": counter_damage,
                    "counter_hp_percent": counter_hp_percent,
                    "counter_hp_percent_min": cmn,
                    "counter_hp_percent_max": cmx,
                    "counter_capable": counter_capable,
                    "is_choice_skill": choice,
                    "hit_count": hit_count,
                    "effective_power": effective_power,
                    "power_delta": power_delta,
                    "starfall_damage": starfall.as_ref().map(|s| s.starfall_damage),
                    "starfall_base_stacks": starfall.as_ref().map(|s| s.starfall_base_stacks),
                    "starfall_extra_stacks": starfall.as_ref().map(|s| s.starfall_extra_stacks),
                    "starfall_stacks": starfall.as_ref().map(|s| s.starfall_stacks),
                    "starfall_applied": starfall.as_ref().map(|s| s.starfall_applied),
                    "combined_damage": starfall.as_ref().map(|s| s.combined_damage),
                    "combined_hp_percent": starfall
                        .as_ref()
                        .map(|s| (s.combined_hp_percent * 10.0).round() / 10.0),
                    "required_starfall_layers": starfall
                        .as_ref()
                        .and_then(|s| s.required_starfall_layers),
                    "lethal": starfall.as_ref().map(|s| s.lethal),
                    "counter_starfall_damage": counter_starfall.as_ref().map(|s| s.starfall_damage),
                    "counter_starfall_stacks": counter_starfall.as_ref().map(|s| s.starfall_stacks),
                    "counter_starfall_applied": counter_starfall.as_ref().map(|s| s.starfall_applied),
                    "counter_combined_damage": counter_starfall.as_ref().map(|s| s.combined_damage),
                    "counter_combined_hp_percent": counter_starfall
                        .as_ref()
                        .map(|s| (s.combined_hp_percent * 10.0).round() / 10.0),
                    "counter_required_starfall_layers": counter_starfall
                        .as_ref()
                        .and_then(|s| s.required_starfall_layers),
                    "counter_lethal": counter_starfall.as_ref().map(|s| s.lethal),
                })
            })
            .collect();
        serde_json::Value::Array(result).to_string()
    }

    /// E1：假设技能三场景预览（ADR-206 D6 · P0）。
    ///
    /// 一次调用返回：normal（直接命中 most/min/max）+ after_defense（按候选
    /// 防御技逐条：引擎减伤通道演算，非前端乘算）+ counter（本技能应对成功
    /// 场景）。技能不在 runtime_skills 也可预览（敌方候选 / 随机假设）。
    ///
    /// 入参：
    /// - `attacker_side`：0/1 视角方；
    /// - `skill_json`：SnapSkill 形状（name/power/type/category/energy_cost/…）；
    /// - `defense_candidates_json`：`[{"name":"硬化","reduction":0.35}]`。
    ///
    /// 返回 `{ok, range_source, normal{...}, counter{...}|null,
    /// after_defense:[{name, reduction, damage, hp_percent, hp_percent_min,
    /// hp_percent_max}]}`；无会话/解析失败 → `{"ok":false,"reason":...}`。
    pub fn preview_skill_variants(
        attacker_side: usize,
        skill_json: &str,
        defense_candidates_json: &str,
    ) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析留在取会话之前（解析失败文案与「无会话」不同，顺序不可换）。
        #[derive(serde::Deserialize)]
        struct DefenseCandidate {
            name: String,
            reduction: f64,
        }
        let Ok(skill_snap) = serde_json::from_str::<SnapSkill>(skill_json) else {
            return serde_json::json!({"ok": false, "reason": "invalid skill_json"}).to_string();
        };
        let defense: Vec<DefenseCandidate> =
            serde_json::from_str(defense_candidates_json).unwrap_or_default();
        let defense_rows: Vec<(String, f64)> =
            defense.into_iter().map(|d| (d.name, d.reduction)).collect();
        let Ok(guard) = session().lock() else {
            return serde_json::json!({"ok": false, "reason": "no session lock"}).to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return serde_json::json!({"ok": false, "reason": "no session"}).to_string();
        };
        preview_skill_variants_in(sess, attacker_side, &skill_snap, defense_rows)
    }

    fn preview_skill_variants_in(
        sess: &SessionState,
        attacker_side: usize,
        skill_snap: &SnapSkill,
        defense_rows: Vec<(String, f64)>,
    ) -> String {
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = attacker_side.min(1);
        let defender_side = state.opponent_index(attacker_side);
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let defender = state
            .sides
            .get(defender_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return serde_json::json!({"ok": false, "reason": "no active pet"}).to_string();
        };
        // ★ 2026-11-20：任一侧 current 不可战 ⇒ 无变体预览（死宠不入演算）。
        if !attacker.is_active_combatant() || !defender.is_active_combatant() {
            return serde_json::json!({"ok": false, "reason": "active pet not combatant"}).to_string();
        }
        let skill = boundary_common::snapshot::to_skill_spec(skill_snap);

        // E1 单点（boundary-common::preview）：变体来源、三场景演算与 JSON 形状
        // 全部共享，wasm/ffi 只做「取会话 + 解析入参」薄壳（L1-016）。
        // 配置未知侧 = home 的对立侧（客户端视角恒为 side 1；home 侧配置已知）。
        let unknown_side = state.opponent_index(state.home_side_idx.unwrap_or(0));
        let slot = state.sides.get(unknown_side).map(|s| s.current_idx).unwrap_or(0);
        let solutions = sess
            .enemy_beliefs
            .get(&(unknown_side, slot))
            .and_then(|b| b.solutions.as_ref())
            .map(|v| v.as_slice());
        let variants = boundary_common::preview::unknown_stat_variants(
            state,
            unknown_side,
            solutions,
            &[],
        );
        // 受击方若是我方（attacker_side==1）⇒ 变体作用在攻击方，仍由 side 判定。
        let out = boundary_common::preview::skill_variants(
            state,
            engine,
            attacker_side,
            attacker,
            defender,
            &skill,
            &defense_rows,
            &variants,
        );
        out.to_json().to_string()
    }

    /// 愿力冲击呈现视图（ADR-313 D1~D4；FFI `wish_strike_view_json` 同名同义）。
    ///
    /// `confirmed=true` = 我方确证通道；`false` = 敌方威胁投影（**不读敌方血脉**，D5）。
    /// `inputs_json` 同 FFI：`{"bloodElement","resonance","evolutionObserved",
    /// "healObserved","observedElement","tieSeed"}`，缺键按缺省（不猜）。
    pub fn wish_strike_view(side_idx: usize, confirmed: bool, inputs_json: &str) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析留在取会话之前（解析失败文案与「无会话」不同，顺序不可换）。
        let Some(inputs) = wish_strike_inputs(inputs_json) else {
            return r#"{"available":false,"reason":"invalid_input"}"#.to_string();
        };
        let Ok(guard) = session().lock() else {
            return r#"{"available":false,"reason":"locked"}"#.to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return r#"{"available":false,"reason":"no_session"}"#.to_string();
        };
        wish_strike_view_in(sess, side_idx, confirmed, &inputs)
    }

    /// 解析 [`wish_strike_view`] 入参（缺键按缺省，不猜；`None` = 非法 JSON）。
    fn wish_strike_inputs(
        inputs_json: &str,
    ) -> Option<boundary_common::wish_strike::WishStrikeInputs> {
        let parsed: serde_json::Value = serde_json::from_str(inputs_json).ok()?;
        let text = |key: &str| -> Option<String> {
            parsed
                .get(key)
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty())
        };
        let flag = |key: &str| -> bool {
            parsed.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
        };
        Some(boundary_common::wish_strike::WishStrikeInputs {
            blood_element: text("bloodElement"),
            resonance: text("resonance"),
            evolution_observed: flag("evolutionObserved"),
            heal_observed: flag("healObserved"),
            observed_element: text("observedElement"),
            tie_seed: parsed.get("tieSeed").and_then(|v| v.as_u64()).unwrap_or(0),
        })
    }

    fn wish_strike_view_in(
        sess: &SessionState,
        side_idx: usize,
        confirmed: bool,
        inputs: &boundary_common::wish_strike::WishStrikeInputs,
    ) -> String {
        serde_json::to_string(&boundary_common::wish_strike::view(
            &sess.state,
            &sess.engine,
            side_idx,
            confirmed,
            inputs,
        ))
        .unwrap_or_else(|_| r#"{"available":false,"reason":"serialize_failed"}"#.to_string())
    }

    /// 反击伤害预览（听桥 / 硬门：防御技能应对成功后对攻击方的独立伤害）。
    ///
    /// 与实时结算 `SkillPhaseResolver::resolve_counter_damage` **同公式同参数**：
    /// 武系物理、威力 = 被应对技能威力（听桥）/ 90（硬门），不吃特性条件加成、
    /// 不吃防御减伤乘区。攻击方 = [side_idx] 当前出战（携带防御技能的一方）。
    ///
    /// 返回 `{damage, damage_min, damage_max, hp_percent, hp_percent_min,
    /// hp_percent_max}`；无会话/威力≤0/无出战 → `"null"`。
    /// 范围口径与 `preview_skill_damages` 一致：攻击方为敌方（未知配置）→ 攻击方
    /// IV×性格枚举；受击方为敌方 → 受击方 IV×性格枚举。
    pub fn preview_counter_damage(side_idx: usize, power: i32) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        if power <= 0 {
            return "null".to_string();
        }
        let Ok(guard) = session().lock() else {
            return "null".to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return "null".to_string();
        };
        preview_counter_damage_in(sess, side_idx, power)
    }

    fn preview_counter_damage_in(sess: &SessionState, side_idx: usize, power: i32) -> String {
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = side_idx.min(1);
        let defender_side = state.opponent_index(attacker_side);
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let defender = state
            .sides
            .get(defender_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return "null".to_string();
        };
        // ★ 2026-11-20：任一侧 current 不可战 ⇒ 无反伤预览。
        if !attacker.is_active_combatant() || !defender.is_active_combatant() {
            return "null".to_string();
        }
        let spec = BattleSkillSpec {
            id: "counter_preview".to_string(),
            name: "反击".to_string(),
            power,
            r#type: "fighting".to_string(),
            category: "physical".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        let compute = |a: &battle_core::models::pet_battle_state::PetBattleState,
                       d: &battle_core::models::pet_battle_state::PetBattleState|
         -> (i32, f64) {
            let damage = engine
                .calculate_skill_damage(
                    a,
                    d,
                    &spec,
                    attacker_side,
                    defender_side,
                    &|_, _| 0.0,
                    0.0,
                    0.0,
                    None,
                    1.0,
                    0,
                    1.0,
                    // ADR-334：热路径不采集推演。
                    None,
                )
                .max(0);
            let hp_percent = if d.max_hp > 0 {
                damage as f64 / d.max_hp as f64 * 100.0
            } else {
                0.0
            };
            (damage, (hp_percent * 10.0).round() / 10.0)
        };
        let (damage, hp_percent) = compute(attacker, defender);
        // 范围：与 preview_skill_damages 同口径（未知侧 IV×性格全枚举 / 信念两极）。
        let mut samples: Vec<(i32, f64)> = Vec::new();
        if attacker_side == 0 {
            let defender_slot = state.sides[defender_side].current_idx;
            let belief_extremes = sess
                .enemy_beliefs
                .get(&(defender_side, defender_slot))
                .and_then(|b| b.solutions.as_ref())
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &damage_core::PetBaseStats::new(
                            defender.spec.base_stats.hp,
                            defender.spec.base_stats.attack,
                            defender.spec.base_stats.magic_attack,
                            defender.spec.base_stats.defense,
                            defender.spec.base_stats.magic_defense,
                            defender.spec.base_stats.speed,
                        ),
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                });
            match belief_extremes {
                Some((min, max)) => {
                    for stats in [min, max] {
                        let mut d = defender.clone();
                        d.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                            hp: stats.hp,
                            attack: stats.attack,
                            magic_attack: stats.magic_attack,
                            defense: stats.defense,
                            magic_defense: stats.magic_defense,
                            speed: stats.speed,
                        };
                        d.max_hp = stats.hp.max(1);
                        samples.push(compute(attacker, &d));
                    }
                }
                None => {
                    let enumerated = battle_core::engine::battle_engine::dedupe_stat_variants(
                        battle_core::engine::battle_engine::enumerate_defender_stat_variants(
                            &damage_core::PetBaseStats::new(
                                defender.spec.base_stats.hp,
                                defender.spec.base_stats.attack,
                                defender.spec.base_stats.magic_attack,
                                defender.spec.base_stats.defense,
                                defender.spec.base_stats.magic_defense,
                                defender.spec.base_stats.speed,
                            ),
                            &defender.spec.stats,
                            std::slice::from_ref(&defender.spec.trait_name),
                            // ADR-341：候选面板按**实战等级**（协议 f91 / 引擎三通道），此前恒 60 级。
                            defender.battle_level(),
                        ),
                    );
                    // ADR-470 批1：克隆提到循环外（守方枚举只改 d）。
                    let mut d = defender.clone();
                    for v in enumerated {
                        d.spec.stats = v.stats;
                        d.max_hp = v.stats.hp.max(1);
                        samples.push(compute(attacker, &d));
                    }
                }
            }
        } else {
            let attacker_slot = state.sides[attacker_side].current_idx;
            let belief_extremes = sess
                .enemy_beliefs
                .get(&(attacker_side, attacker_slot))
                .and_then(|b| b.solutions.as_ref())
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &damage_core::PetBaseStats::new(
                            attacker.spec.base_stats.hp,
                            attacker.spec.base_stats.attack,
                            attacker.spec.base_stats.magic_attack,
                            attacker.spec.base_stats.defense,
                            attacker.spec.base_stats.magic_defense,
                            attacker.spec.base_stats.speed,
                        ),
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                });
            match belief_extremes {
                Some((min, max)) => {
                    for stats in [min, max] {
                        let mut a = attacker.clone();
                        a.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                            hp: stats.hp,
                            attack: stats.attack,
                            magic_attack: stats.magic_attack,
                            defense: stats.defense,
                            magic_defense: stats.magic_defense,
                            speed: stats.speed,
                        };
                        samples.push(compute(&a, defender));
                    }
                }
                None => {
                    let enumerated = battle_core::engine::battle_engine::dedupe_stat_variants(
                        battle_core::engine::battle_engine::enumerate_attacker_stat_variants(
                            &damage_core::PetBaseStats::new(
                                attacker.spec.base_stats.hp,
                                attacker.spec.base_stats.attack,
                                attacker.spec.base_stats.magic_attack,
                                attacker.spec.base_stats.defense,
                                attacker.spec.base_stats.magic_defense,
                                attacker.spec.base_stats.speed,
                            ),
                            &attacker.spec.stats,
                            std::slice::from_ref(&attacker.spec.trait_name),
                            // ADR-341：候选面板按**实战等级**（协议 f91 / 引擎三通道），此前恒 60 级。
                            attacker.battle_level(),
                        ),
                    );
                    // ADR-470 批1：克隆提到循环外（攻方枚举只改 a）。
                    let mut a = attacker.clone();
                    for v in enumerated {
                        a.spec.stats = v.stats;
                        samples.push(compute(&a, defender));
                    }
                }
            }
        }
        let mut damage_min = damage;
        let mut damage_max = damage;
        let mut hp_percent_min = hp_percent;
        let mut hp_percent_max = hp_percent;
        if damage > 0 {
            for (dmg, pct) in &samples {
                damage_min = damage_min.min(*dmg);
                damage_max = damage_max.max(*dmg);
                hp_percent_min = hp_percent_min.min(*pct);
                hp_percent_max = hp_percent_max.max(*pct);
            }
        }
        serde_json::json!({
            "damage": damage,
            "damage_min": damage_min,
            "damage_max": damage_max,
            "hp_percent": hp_percent,
            "hp_percent_min": hp_percent_min,
            "hp_percent_max": hp_percent_max,
        })
        .to_string()
    }

    // ── ADR-097 P2 · 敌方配置信念观测链（2026-10-11）─────────────────────
    //
    // 三通道观测事件（D2）→ damage-core 反推原语 → 序贯收窄（D3）。
    // context 装配与 [preview_skill_damages] 完全同源（等级/本系/克制/特性威力/
    // 条件属性/技能乘区全通道）——保证「预览总量」与「观测总量」在同一正向模型
    // 下可比（P0 连击总量口径的延续）。隐变量（增益减益瞬时态/道具/天气）按
    // 当前会话已知单口径近似（D5 第一步，L1-019 已登记，P4 边缘化）。

    /// 观测事件结果 JSON（含观测后信念快照，feed/浮窗对账直接消费）。
    fn observe_result_json(status: &str, reason: &str, belief: Option<(&EnemyBelief, Option<serde_json::Value>)>) -> String {
        let belief_json = match belief {
            Some((b, extremes)) => serde_json::json!({
                "solution_count": b.solutions.as_ref().map_or(0, |s| s.len()),
                "applied": b.applied,
                "contradictions": b.contradictions,
                "rejected": b.rejected,
                "last_reason": b.last_reason,
                "extremes": extremes,
                // ADR-401 批A：乘区证据样本数（0 = 无；比值明细走 enemy_belief_summary）。
                "multiplier_samples": b.multiplier_evidence.len(),
            }),
            None => serde_json::Value::Null,
        };
        serde_json::json!({ "status": status, "reason": reason, "belief": belief_json }).to_string()
    }

    /// 信念两极区间 JSON（敌精灵 base_stats 缺失 → null，禁兜底值）。
    fn belief_extremes_json(
        base: &battle_core::models::battle_pet_spec::PetStatsSpec,
        sols: &[damage_core::stat_reverse::NatureSolution],
    ) -> Option<serde_json::Value> {
        let core_base = damage_core::PetBaseStats::new(
            base.hp, base.attack, base.magic_attack, base.defense, base.magic_defense, base.speed,
        );
        damage_core::stat_reverse::belief_stat_extremes(&core_base, sols, damage_core::RoundingMode::Normal)
            .map(|(min, max)| serde_json::json!({ "min": crate::WasmPetStats::from(min), "max": crate::WasmPetStats::from(max) }))
    }

    /// 加点配置摘要（ADR-112 批 · 用户口径「呈现实际加点配置（性格/个体）而非只六维区间」）：
    /// 从信念解集提取**性格候选列表** + **逐维个体值区间**（STAT_ORDER 同序六键，命名与
    /// PetStatsDto 对齐）。解集空 → null。natures 去重（同方向性格只出一条）；iv_ranges
    /// = 全解逐维可行个体值的 [min,max] 包络。
    fn belief_configs_json(
        sols: &[damage_core::stat_reverse::NatureSolution],
    ) -> Option<serde_json::Value> {
        if sols.is_empty() {
            return None;
        }
        const KEYS: [&str; 6] = ["hp", "attack", "magic_attack", "defense", "magic_defense", "speed"];
        let stat_key = |s: damage_core::StatType| -> &str {
            match s {
                damage_core::StatType::Hp => "hp",
                damage_core::StatType::Attack => "attack",
                damage_core::StatType::MagicAttack => "magic_attack",
                damage_core::StatType::Defense => "defense",
                damage_core::StatType::MagicDefense => "magic_defense",
                damage_core::StatType::Speed => "speed",
            }
        };
        // 性格候选（按 increased/decreased 去重；中性 = 双 null）。
        let mut natures: Vec<serde_json::Value> = Vec::new();
        for sol in sols {
            let inc = sol.nature.increased_stat.map(stat_key);
            let dec = sol.nature.decreased_stat.map(stat_key);
            let dup = natures.iter().any(|n| {
                n.get("increased").and_then(|x| x.as_str()) == inc
                    && n.get("decreased").and_then(|x| x.as_str()) == dec
            });
            if !dup {
                natures.push(serde_json::json!({ "increased": inc, "decreased": dec }));
            }
        }
        // 逐维个体值区间（全数据提取络；空可行集按跳过）。
        let mut iv_ranges = serde_json::Map::new();
        for (i, key) in KEYS.iter().enumerate() {
            let lo = sols.iter().filter_map(|s| s.per_stat_ivs[i].iter().min().copied()).min();
            let hi = sols.iter().filter_map(|s| s.per_stat_ivs[i].iter().max().copied()).max();
            if let (Some(lo), Some(hi)) = (lo, hi) {
                iv_ranges.insert((*key).to_string(), serde_json::json!([lo, hi]));
            }
        }
        Some(serde_json::json!({ "natures": natures, "iv_ranges": iv_ranges }))
    }

    // ADR-429 批3：协议能力等级 id 映射已下沉 battle-core 单点
    //（`protocol_effects::protocol_stat_stage_buff`）；本侧私有副本删除（L1-016）。

    /// 伤害观测通道：敌攻我（attacker）/ 我攻敌（defender）→ 敌方对应维候选。
    ///
    /// **单点实现已下沉** `battle_core::belief_observation`（ADR-404，与 ffi 共用一份——
    /// 两端各放一份时 ffi 那份已漂移成旧模型）；这里只做会话字段拆包，不含任何公式。
    /// 只读会话（借用 &SessionState），信念变更由调用方统一落账。
    fn observe_damage_candidates(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<
        (
            damage_core::StatType,
            Vec<damage_core::stat_reverse::StatCandidate>,
            String,
            damage_core::damage_reverse::DamageObservation,
            Option<&'static str>,
        ),
        String,
    > {
        battle_core::belief_observation::observe_damage_candidates(
            &sess.state,
            &sess.engine,
            side,
            pet_slot,
            v,
            iv_max,
        )
        .map(|r| (r.stat, r.candidates, r.diag, r.observation, r.not_comparable))
    }

    /// ADR-445 D5：影子评估用——只放宽等级门（volatile/防御/连击等仍拒）。
    fn observe_damage_candidates_shadow(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<
        (
            damage_core::StatType,
            Vec<damage_core::stat_reverse::StatCandidate>,
            String,
            damage_core::damage_reverse::DamageObservation,
            Option<&'static str>,
        ),
        String,
    > {
        battle_core::belief_observation::observe_damage_candidates_ignoring_level_gate(
            &sess.state,
            &sess.engine,
            side,
            pet_slot,
            v,
            iv_max,
        )
        .map(|r| (r.stat, r.candidates, r.diag, r.observation, r.not_comparable))
    }

    /// 六维 total 观测通道（0x0102 素材）→ 逐维候选序列。
    /// 单点实现在 `battle_core::belief_observation`（ADR-404，wasm / ffi 共用）；这里只做会话字段拆包。
    fn observe_totals_candidates(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<Vec<(damage_core::StatType, Vec<damage_core::stat_reverse::StatCandidate>)>, String> {
        battle_core::belief_observation::observe_totals_candidates(&sess.state, side, pet_slot, v, iv_max)
    }

    /// 先手观测通道（闭区间语义）→ 敌方速度维候选。
    ///
    /// 单点实现在 `battle_core::belief_observation`（ADR-404，wasm / ffi 共用）；这里只做
    /// 会话字段拆包。`our_speed` 可省略时由共享实现按会话推导（L1-018：有效速度口径归引擎）。
    fn observe_speed_candidates(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<(damage_core::StatType, Vec<damage_core::stat_reverse::StatCandidate>), String> {
        battle_core::belief_observation::observe_speed_candidates(
            &sess.state,
            &sess.engine,
            side,
            pet_slot,
            v,
            iv_max,
        )
    }

    /// E2（ADR-206 D6）：敌方候选技能威胁排序（引擎侧单点 boundary::preview::rank_threat）。
    ///
    /// `candidates_json` = `[SnapSkill 形状]`（候选池由数据层传入：7 技闭集 − 已观测
    /// ＋ 常见/威胁/随机分组；引擎不联网）。返回行按 threat 降序：
    /// `[{index,name,category,power,energy_cost,damage,hp_percent,counter_capable,
    ///   threat_score,threat_reasons[]}]`；无会话/无出战 → `[]`。
    pub fn rank_enemy_skill_candidates(side_idx: usize, candidates_json: &str) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析留在取会话之前（与旧实现同序）。
        let Ok(cands) = serde_json::from_str::<Vec<SnapSkill>>(candidates_json) else {
            return "[]".to_string();
        };
        let Ok(guard) = session().lock() else {
            return "[]".to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        rank_enemy_skill_candidates_in(sess, side_idx, &cands)
    }

    fn rank_enemy_skill_candidates_in(
        sess: &SessionState,
        side_idx: usize,
        cands: &[SnapSkill],
    ) -> String {
        // ADR-588 §4：E2 候选威胁排序与 E1/E4/预测同属搜索/矩阵族——克隆后种子敌方
        // 能力等级（会话态 sess.state 保持恒空，防双计）。
        let mut seeded_state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut seeded_state,
            &sess.enemy_stat_stages,
        );
        let state = &seeded_state;
        let engine = &sess.engine;
        let specs: Vec<battle_core::models::battle_skill_spec::BattleSkillSpec> =
            cands.iter().map(boundary_common::snapshot::to_skill_spec).collect();
        let rows = boundary_common::preview::rank_threat(state, engine, side_idx, &specs);
        let out: Vec<serde_json::Value> = rows
            .into_iter()
            .map(|r| {
                serde_json::json!({
                    "index": r.index,
                    "name": r.name,
                    "category": r.category,
                    "power": r.power,
                    "energy_cost": r.energy_cost,
                    "damage": r.damage,
                    "hp_percent": r.hp_percent,
                    "counter_capable": r.counter_capable,
                    "threat_score": r.threat_score,
                    "threat_reasons": r.threat_reasons,
                })
            })
            .collect();
        serde_json::Value::Array(out).to_string()
    }

    /// 观测事件入口（D2 三通道合一）。返回事件结果 JSON（含观测后信念快照）。
    pub fn observe_enemy_event(event_json: &str) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析留在取会话之前（解析失败文案与「无会话」不同，顺序不可换）。
        let Ok(v) = serde_json::from_str::<serde_json::Value>(event_json) else {
            return observe_result_json("rejected", "bad json", None);
        };
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return observe_result_json("rejected", "no session", None);
        };
        observe_enemy_event_in(sess, &v)
    }

    fn observe_enemy_event_in(sess: &mut SessionState, v: &serde_json::Value) -> String {
        let event_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        let side = (v.get("side").and_then(|x| x.as_u64()).unwrap_or(1) as usize).min(1);
        let requested_slot = v.get("pet_slot").and_then(|x| x.as_u64()).unwrap_or(u64::MAX) as usize;
        // 2026-10-18（配置推算恒无观测根因）：协议侧 `pet_slot` 是**名单槽位**，而会话
        // `pets[]` 按先验首发旋转过（slotMap 例 `敌[5,0,1,2,4,3]`）——直接按槽位取宠
        // 会拿到另一只（技能不在其携带表 ⇒ `rejected skill not carried by attacker`）。
        // 观测随带 `pet_name`（协议槽位对应名）⇒ **先按名定位**，名字失配才回落槽位。
        let pet_slot = v
            .get("pet_name")
            .and_then(|x| x.as_str())
            .filter(|n| !n.is_empty())
            .and_then(|n| {
                let side_pets = sess.state.sides.get(side)?;
                side_pets
                    .pets
                    .iter()
                    .position(|p| p.spec.name == n)
                    .or_else(|| {
                        let mut found: Option<usize> = None;
                        for (i, p) in side_pets.pets.iter().enumerate() {
                            let pn = p.spec.name.as_str();
                            if !pn.is_empty() && !n.is_empty() && (pn.contains(n) || n.contains(pn)) {
                                if found.is_some() {
                                    return None;
                                }
                                found = Some(i);
                            }
                        }
                        found
                    })
            })
            .unwrap_or(requested_slot);
        let iv_max = v.get("iv_max").and_then(|x| x.as_i64()).unwrap_or(60).max(0) as i32;

        // 精灵存在性 + base_stats 可用性（反解前提）
        let Some(pet) = sess.state.sides.get(side).and_then(|s| s.pets.get(pet_slot)) else {
            return observe_result_json("rejected", &format!("pet not found: side {side} slot {pet_slot}"), None);
        };
        let base = pet.spec.base_stats;
        if base.hp <= 0 && base.attack <= 0 && base.speed <= 0 {
            return observe_result_json("rejected", "enemy pet has no base_stats（快照未注入种族值）", None);
        }

        // 候选计算（不可变借用）→ 落账（可变借用），避免同持
        // 2026-10-20（F-138④）：伤害通道的矛盾原因带「模型可达区间」自解释。
        let mut damage_diag = String::new();
        // ADR-444 D4.3：不可比原因（非矛盾；只入展示账本，不冻结属性解）。
        let mut damage_not_comparable: Option<&'static str> = None;
        // ADR-401 批A：正向模型无候选时携模型区间（乘区证据载体，仅矛盾落账用）。
        let mut damage_observation: Option<damage_core::damage_reverse::DamageObservation> = None;
        let candidates_result: Result<Vec<(damage_core::StatType, Vec<_>)>, String> =
            match event_type {
                "damage" => observe_damage_candidates(sess, side, pet_slot, &v, iv_max)
                    .map(|(stat, cands, diag, obs, nc)| {
                        damage_diag = diag;
                        damage_not_comparable = nc;
                        if cands.is_empty() {
                            damage_observation = Some(obs);
                        }
                        vec![(stat, cands)]
                    }),
                "totals" => observe_totals_candidates(sess, side, pet_slot, &v, iv_max),
                "speed" => observe_speed_candidates(sess, side, pet_slot, &v, iv_max)
                    .map(|(stat, cands)| vec![(stat, cands)]),
                other => Err(format!("unknown type: {other}")),
            };

        // ADR-445 D5：等级门被拒时先算影子候选（借用 sess 不可变；落账另起可变借用）。
        let shadow_cands: Option<(
            damage_core::StatType,
            Vec<damage_core::stat_reverse::StatCandidate>,
            damage_core::damage_reverse::DamageObservation,
        )> = if damage_not_comparable == Some("level_stale") {
            observe_damage_candidates_shadow(sess, side, pet_slot, &v, iv_max)
                .ok()
                .map(|(stat, cands, _diag, obs, _nc)| (stat, cands, obs))
        } else {
            None
        };
        let belief = sess.enemy_beliefs.entry((side, pet_slot)).or_default();
        let extremes_now = |b: &EnemyBelief| b.solutions.as_ref().and_then(|s| belief_extremes_json(&base, s));
        match candidates_result {
            Ok(mut dims) => {
                // ADR-444 D4.3：不可比观测 —— 不判矛盾、不冻结属性解，只回原因码。
                if let Some(reason) = damage_not_comparable {
                    *belief.not_comparable_by_reason.entry(reason).or_insert(0) += 1;
                    // ADR-445 D5 影子：只回答「若等级门放行会怎样」，不写主解集。
                    if let Some((stat, cands, obs)) = shadow_cands {
                        if cands.is_empty() {
                            belief.shadow_contradictions += 1;
                            if let Some(range) = obs.model_range {
                                belief.shadow_last_range = Some(range);
                            }
                        } else {
                            let staged = match &belief.solutions {
                                None => Some(
                                    damage_core::damage_reverse::solutions_from_partial_observation(
                                        stat, &cands, iv_max,
                                    ),
                                ),
                                Some(sols) => Some(
                                    damage_core::damage_reverse::filter_solutions_by_stat_candidates(
                                        sols, stat, &cands,
                                    ),
                                ),
                            };
                            match staged {
                                Some(s) if !s.is_empty() => belief.shadow_applied += 1,
                                _ => belief.shadow_contradictions += 1,
                            }
                        }
                    }
                    belief.last_reason = format!("not_comparable({reason})");
                    return observe_result_json(
                        "not_comparable",
                        reason,
                        Some((belief, extremes_now(belief))),
                    );
                }
                // 原子落账：任一维矛盾则整事件计矛盾（保留旧信念），不留半套
                let mut staged = belief.solutions.clone();
                let mut all_applied = true;
                // 2026-10-18：矛盾具体维度/候选数留痕——面板空态与日志直接显示「哪一维卡住」，
                // 便于区分「公式/伤害值口径脏」与「观测本身合理但先验过窄」。
                let mut fail_detail = String::new();
                for (stat, cands) in dims.drain(..) {
                    if cands.is_empty() {
                        all_applied = false;
                        fail_detail = if damage_diag.is_empty() {
                            format!("{stat:?} 正向模型无候选（技能/攻防输入不可复现该伤害）")
                        } else {
                            damage_diag.clone()
                        };
                        break;
                    }
                    let next = match &staged {
                        None => Some(damage_core::damage_reverse::solutions_from_partial_observation(
                            stat, &cands, iv_max,
                        )),
                        Some(sols) => Some(damage_core::damage_reverse::filter_solutions_by_stat_candidates(
                            sols, stat, &cands,
                        )),
                    };
                    match next {
                        Some(filtered) if !filtered.is_empty() => staged = Some(filtered),
                        _ => {
                            all_applied = false;
                            fail_detail = format!(
                                "{stat:?} 与现存解集无交集（候选 {} 个，现存解 {}）",
                                cands.len(),
                                staged.as_ref().map_or(0, |s| s.len())
                            );
                            break;
                        }
                    }
                }
                if all_applied {
                    belief.solutions = staged;
                    belief.applied += 1;
                    belief.last_reason.clear();
                    observe_result_json("applied", "", Some((belief, extremes_now(belief))))
                } else {
                    belief.contradictions += 1;
                    // ADR-401 批A（乘区证据）：观测超出模型可达区间 ⇒ 记一条 obs/模型 比值
                    // 证据。属性信念仍保留旧解（证据与结论分离，L1-019）；比值只用于推断页
                    // 展示与机制缺口量化归因，**不折算成属性区间/候选**。
                    if let Some(obs) = damage_observation {
                        if let Some(range) = obs.model_range {
                            let skill_name =
                                v.get("skill_name").and_then(|x| x.as_str()).unwrap_or("");
                            belief.multiplier_evidence.record(skill_name, obs.observed, range);
                        }
                    }
                    belief.last_reason = format!("contradiction（{fail_detail}；保留旧信念）");
                    // ADR-514 D3：预设与观测矛盾计数；连续 ≥2 次弃 seed——清解集与标记，
                    // 下条观测从 None 路径重新生成（对应同行「对不上自动修正」；阈值 2 防单条
                    // 脏观测误杀，伤害观测=硬约束见 CORR-BATTLE-089）。status 不新增枚举（防
                    // TS 消费面破坏），reason 文案区分（信封不新增字段，防 TS 消费面破坏）。
                    if belief.seed_source.is_some() {
                        belief.seed_contradictions += 1;
                        if belief.seed_contradictions >= 2 {
                            let evicted_source = belief.seed_source.take().unwrap_or_default();
                            belief.solutions = None;
                            belief.last_reason = format!(
                                "belief seed evicted（source={evicted_source}，矛盾 {} 次；弃置预设，待观测重建）",
                                belief.seed_contradictions
                            );
                            let reason = belief.last_reason.clone();
                            return observe_result_json(
                                "contradiction",
                                &reason,
                                Some((belief, extremes_now(belief))),
                            );
                        }
                    }
                    let reason = belief.last_reason.clone();
                    observe_result_json("contradiction", &reason, Some((belief, extremes_now(belief))))
                }
            }
            Err(reason) => {
                belief.rejected += 1;
                belief.last_reason = reason.clone();
                observe_result_json("rejected", &reason, Some((belief, extremes_now(belief))))
            }
        }
    }

    /// 信念读取（D6）：解集计数 + 逐维两极 + 对账计数。无会话/无精灵 → `{}`。
    pub fn enemy_belief_summary(side_idx: usize, pet_slot: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session_lock();
        let Some(sess) = guard.as_ref() else {
            return "{}".to_string();
        };
        enemy_belief_summary_in(sess, side_idx, pet_slot)
    }

    fn enemy_belief_summary_in(sess: &SessionState, side_idx: usize, pet_slot: usize) -> String {
        let side = side_idx.min(1);
        let Some(pet) = sess.state.sides.get(side).and_then(|s| s.pets.get(pet_slot)) else {
            return "{}".to_string();
        };
        let belief = sess.enemy_beliefs.get(&(side, pet_slot));
        let (
            solutions,
            applied,
            contradictions,
            rejected,
            last_reason,
            evidence,
            nc_counts,
            shadow,
            seed_source,
            seed_contradictions,
        ) = match belief {
            Some(b) => (
                b.solutions.as_ref(),
                b.applied,
                b.contradictions,
                b.rejected,
                b.last_reason.clone(),
                Some(&b.multiplier_evidence),
                Some(&b.not_comparable_by_reason),
                Some((b.shadow_applied, b.shadow_contradictions, b.shadow_last_range)),
                b.seed_source.clone(),
                b.seed_contradictions,
            ),
            None => (None, 0, 0, 0, String::new(), None, None, None, None, 0),
        };
        let extremes = solutions.and_then(|s| belief_extremes_json(&pet.spec.base_stats, s));
        // ADR-112 批：加点配置摘要（性格候选 + 逐维个体区间）随 summary 透出。
        // （闭包经手 &Vec → &[NatureSolution] 解协变——直接传函数名会因签名不匹配 E0631）
        let configs = solutions.and_then(|s| belief_configs_json(s));
        let mut out = serde_json::json!({
            "side": side,
            "pet_slot": pet_slot,
            "pet_name": pet.spec.name,
            "has_belief": solutions.is_some(),
            "solution_count": solutions.map_or(0, |s| s.len()),
            "applied": applied,
            "contradictions": contradictions,
            "rejected": rejected,
            "last_reason": last_reason,
            "extremes": extremes,
            "configs": configs,
            // ADR-514 D2/D3：预设 seed 来源留痕 + 与观测矛盾计数（加法字段）。
            "seed_source": seed_source,
            "seed_contradictions": seed_contradictions,
            // ADR-445 D5：不可比分原因计数（空的旧会话 ⇒ 空对象，消费端按无降级）。
            "not_comparable": nc_counts.cloned().unwrap_or_default(),
            // ADR-445 D5：影子评估（等级门放行后的假想 applied/contradiction）。
            "shadow": shadow
                .map(|(a, c, r)| serde_json::json!({
                    "would_apply": a,
                    "would_contradict": c,
                    "last_range": r,
                }))
                .unwrap_or_else(|| serde_json::json!({})),
        });
        // ADR-401 批A：乘区证据（矛盾观测的 obs/模型 比值 + 分侧中位）。空 ⇒ 不补键
        // （旧 wasm 产物同形，消费端按「无乘区证据」降级）。**只读证据，不改信念解**。
        if let Some(ev) = evidence.filter(|e| !e.is_empty()) {
            out.as_object_mut().expect("json object").insert(
                "multiplier_evidence".into(),
                serde_json::json!({
                    "samples": ev.len(),
                    "over": ev.over_count(),
                    "under": ev.under_count(),
                    "over_median_ratio": ev.over_median_ratio(),
                    "under_median_ratio": ev.under_median_ratio(),
                    "items": ev
                        .samples()
                        .iter()
                        .map(|s| serde_json::json!({
                            "skill": s.skill,
                            "observed": s.observed,
                            "model_min": s.model_min,
                            "model_max": s.model_max,
                            "over": s.over,
                            "ratio": s.ratio(),
                        }))
                        .collect::<Vec<_>>(),
                }),
            );
        }
        out.to_string()
    }

    /// E8（ADR-206 D3/D8）：速度线数据（某侧 6 槽）。
    ///
    /// 已知侧（home）出精确 `speed`；未知侧出 `theory_min/max`（引擎公式枚举
    /// IV 0..=60 × 速度+/-/中性）与 `belief_min/max`（观测收窄，无信念为 null）。
    /// 客户端禁自算（L1-018）。返回 `[]` = 无会话。
    pub fn speed_line(side_idx: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session_lock();
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        speed_line_in(sess, side_idx)
    }

    fn speed_line_in(sess: &SessionState, side_idx: usize) -> String {
        let side = side_idx.min(1);
        let solutions_for = |slot: usize| -> Option<&[damage_core::stat_reverse::NatureSolution]> {
            sess.enemy_beliefs
                .get(&(side, slot))
                .and_then(|b| b.solutions.as_ref())
                .map(|v| v.as_slice())
        };
        let points = boundary_common::speed::speed_points(&sess.state, side, &solutions_for);
        boundary_common::speed::speed_points_json(&points)
    }

    /// 敌方配置信念整体撤回（ADR-112 防线4 · 观测台账重放前置）：清空全部
    /// `enemy_beliefs`（解集 + 对账计数一并归零），**会话其余状态不动**。撤回语义 =
    /// 删台账条目 → 本函数 → 存活观测按序重放（applied/contradictions 随重放重算，
    /// 台账是事实源、计数是派生态）。无会话 → false。
    pub fn reset_enemy_beliefs() -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return false;
        };
        reset_enemy_beliefs_in(sess)
    }

    fn reset_enemy_beliefs_in(sess: &mut SessionState) -> bool {
        sess.enemy_beliefs.clear();
        true
    }

    /// ADR-514 D2：注入敌方培养预设（单解 seed）。性格/个体来自阵容先验预设
    /// （广场/本地/反推聚合，引擎不感知来源结构，source 仅留痕）。
    /// 注入后观测仍走既有 filter 收窄（只收窄不覆盖）；矛盾 ≥2 次自动弃置（D3）。
    /// 同槽重复注入 = 更新预设（覆盖解集并清零 seed_contradictions，供挂载层升档）。
    /// 越界即拒：`side ∈ 0..=1`（0=我方 1=敌方）、`pet_slot` 须在该侧队伍内
    /// （判据与 `enemy_belief_summary_in` 的 `sides[side].pets.get(slot)` 同界）。
    pub fn battle_seed_enemy_belief(
        side: usize,
        pet_slot: usize,
        nature: String,
        iv_hp: i32,
        iv_attack: i32,
        iv_magic_attack: i32,
        iv_defense: i32,
        iv_magic_defense: i32,
        iv_speed: i32,
        source: String,
    ) -> Result<String, String> {
        let parsed_nature = damage_core::try_parse_nature_modifier_strict(&nature)
            .ok_or_else(|| format!("nature 无法解析: {nature}"))?;
        for (field, value) in [
            ("iv_hp", iv_hp),
            ("iv_attack", iv_attack),
            ("iv_magic_attack", iv_magic_attack),
            ("iv_defense", iv_defense),
            ("iv_magic_defense", iv_magic_defense),
            ("iv_speed", iv_speed),
        ] {
            if !(0..=60).contains(&value) {
                return Err(format!("{field} 越界: {value}（合法范围 0..=60）"));
            }
        }
        if source.trim().is_empty() {
            return Err("source 不能为空".to_string());
        }
        // 越界校验①：side 仅 0=我方 / 1=敌方。写入路径不静默钳制（区别于
        // enemy_belief_summary_in 的 `side.min(1)` 读取口径），越界直接拒绝。
        if side > 1 {
            return Err(format!("side 越界: {side}（合法 0..=1）"));
        }
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return Err("no session".to_string());
        };
        // 越界校验②：pet_slot 判据与 `enemy_belief_summary_in` 同界——该侧队伍
        // `pets` 内须存在（summary 对越界槽返回 `{}`，seed 写入路径改为显式拒绝，
        // 不给不存在的槽建信念）。
        let pet_count = sess.state.sides.get(side).map(|s| s.pets.len()).unwrap_or(0);
        if pet_slot >= pet_count {
            return Err(if pet_count == 0 {
                format!("pet_slot 越界: {pet_slot}（该侧无精灵，无合法槽位）")
            } else {
                format!(
                    "pet_slot 越界: {pet_slot}（该侧队伍 {pet_count} 只，合法 0..={max}）",
                    max = pet_count - 1
                )
            });
        }
        let response_source = source.clone();
        let belief = sess.enemy_beliefs.entry((side, pet_slot)).or_default();
        belief.solutions = Some(vec![damage_core::stat_reverse::NatureSolution {
            nature: parsed_nature,
            per_stat_ivs: [
                vec![iv_hp],
                vec![iv_attack],
                vec![iv_magic_attack],
                vec![iv_defense],
                vec![iv_magic_defense],
                vec![iv_speed],
            ],
        }]);
        belief.seed_source = Some(source);
        belief.seed_contradictions = 0;
        Ok(serde_json::json!({
            "status": "seeded",
            "seed_source": response_source,
            "solutions": 1,
        })
        .to_string())
    }

    /// 测试专用：设置某侧精灵某技能的永久威力增量（ADR-170/落雷预览回归用）。
    #[cfg(test)]
    pub(crate) fn set_test_skill_power_delta(
        side: usize,
        slot: usize,
        skill_name: &str,
        delta: i32,
    ) -> bool {
        // ADR-329 1b：老入口退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return false;
        };
        set_test_skill_power_delta_in(sess, side, slot, skill_name, delta)
    }

    #[cfg(test)]
    fn set_test_skill_power_delta_in(
        sess: &mut SessionState,
        side: usize,
        slot: usize,
        skill_name: &str,
        delta: i32,
    ) -> bool {
        let Some(pet) = sess
            .state
            .sides
            .get_mut(side)
            .and_then(|s| s.pets.get_mut(slot))
        else {
            return false;
        };
        pet.skill_overrides
            .entry(skill_name.to_string())
            .or_default()
            .power_delta = delta;
        true
    }

    /// 测试专用：设置某侧精灵的「本回合防御技能减伤倍率」（ADR-170 P1 回归用）。
    #[cfg(test)]
    pub(crate) fn set_test_incoming_modifier(side: usize, slot: usize, mult: f64) -> bool {
        // ADR-329 1b：老入口退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return false;
        };
        set_test_incoming_modifier_in(sess, side, slot, mult)
    }

    #[cfg(test)]
    fn set_test_incoming_modifier_in(
        sess: &mut SessionState,
        side: usize,
        slot: usize,
        mult: f64,
    ) -> bool {
        let Some(pet) = sess
            .state
            .sides
            .get_mut(side)
            .and_then(|s| s.pets.get_mut(slot))
        else {
            return false;
        };
        pet.incoming_damage_multiplier_this_turn = Some(mult);
        true
    }

    /// 失同步对账用的引擎回合号（ADR-329 1b：取会话逻辑显式化；只读）。
    pub(crate) fn desync_engine_turn_in(sess: &SessionState) -> i64 {
        sess.state.turn as i64
    }
}

/// **协议真值注入**（V42h · 悬浮助手，2026-09-23）。
///
/// 为什么存在：引擎会话是**影子推演**（推进靠占位动作），其精灵血量/阵亡/名字均与现实脱节 ⇒
/// 伤害预估、军师命数（「4 vs 4 保持压制」）、胜率长期不可信。本接口把协议侧**已确认**的
/// 名单/形态名/血量/阵亡写入会话状态，让引擎基于真值计算。
///
/// 载荷（前端 feed 产出；缺项一律不覆盖）：
/// `{"myIndex":0,"sides":{"my":[{"name":"冰钻布鲁斯","hp":231,"hpMax":261,"fainted":false}],
///                         "enemy":[...]}}`
///
/// **ADR-132 P0-① 扩展（2026-10-16，向后兼容）**：
/// - `sides.<侧>[i].index`（可选）：行锚宠物下标（前端播种槽位映射）——名字键在
///   「昵称改名 / 占位补槽」场景必失配，旧实现整行静默丢弃；名字先定、失配才回落本锚；
/// - `renames: {"my":[{"old":"青霜","new":"翠顶夫人"}], ...}`（可选）：显式改名对
///   （首发确认/改名/形态修正金标准回注）——**精确定位**（含改名台账回落），只改名字 +
///   登记台账，**同实例改名 ≠ 换人**（槽位/HP/命格/状态不动），台账供后续名字查询 O(1) 回落。
/// - 行级 `entityId`（可选，ADR-178）：协议实例锚（0x1316/0x131a creature `f1` /
///   0x132c roster `entity`）。行定位序 = **实体精确命中 → 名字链 → 行下标**；目标槽
///   无锚时回填会话表；名字链落点已绑别的实体（同侧同名）且行下标槽无锚 ⇒ 改道行下标。
/// - `activeEntities: {"my":id,"enemy":id}`（可选，ADR-178）：出战实例锚——精确命中
///   即切 `current_idx`（实体权威 > 名字 > 槽位）。回执透出 `entityRowHits` /
///   `entityRowBackfills` / `entityActiveHits` / `entityConflicts` 计数。
/// - `devotions: {"my":{"power":1,"combo":2,...},"enemy":{...}}`（可选，ADR-390）：
///   协议 `0x1324 buff_change` 的**本局累计层数**（游戏内 ×N 口径）。每侧整份覆盖
///   `BattleSide.devotions`（累计单调）；只在前端 roster 完整、侧别可证时携带。
///
/// **语义边界（L1-019）**：只改「展示与判负口径的真值」——名字 / 当前 HP / 最大 HP / 阵亡标记；
/// 技能、属性、特性、个体等**引擎计算依赖项不在本接口范围**（另批，避免以近似污染推演）。
/// 名字匹配「精确优先、包含唯一才认」（引擎侧可能是家族名、协议侧可能是形态名；
/// 互含歧义不猜——L1-019）。
#[wasm_bindgen]
pub fn battle_apply_protocol_truth(json: &str) -> Result<String, JsValue> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    // 入参解析留在取会话之前（bad json / 无会话的文案与先后均保持）。
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("bad json: {e}")))?;
    let mut guard = battle_session::session_lock();
    let sess = guard
        .as_mut()
        .ok_or_else(|| JsValue::from_str("No battle started"))?;
    Ok(apply_protocol_truth_in(sess, &v))
}

/// 协议真值注入的显式会话实现（ADR-329 1b）：不碰全局，句柄与老导出共用。
fn apply_protocol_truth_in(sess: &mut battle_session::SessionState, v: &serde_json::Value) -> String {
    let my_idx = v.get("myIndex").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
    let my_idx = my_idx.min(1);
    let mut applied = 0usize;
    // issue #187 后续（`death_round` 感知恢复，2026-12-14 用户拍板 C 批）：
    // - `structural=true` = 收束驱动 step 后的让路回灌：**不写 hp / hpMax / energy**
    //   （保引擎刚结算的值，避免被滞后一拍的协议真值覆写 ⇒ 指纹 A→B→A）；
    //   结构层字段（fainted / 等级 / 名称 / 出战位 / effects…）照常应用。
    // - 例外（F-136 假杀保护）：若行说活着（fainted=false）而引擎记着死（fainted=true），
    //   仅当 `death_round <= 载荷 turn`（死亡落在真值覆盖窗口内 ⇒ 引擎假杀；含同拍死亡
    //   `death_round == 载荷 turn`——F-136 假杀恢复必需等值拍放行）时用该行 hp/hpMax
    //   恢复并解除阵亡；死亡回合晚于窗口（`death_round > 载荷 turn` = 引擎超推/载荷滞后）
    //   保持死亡。
    let structural = v.get("structural").and_then(|x| x.as_bool()).unwrap_or(false);
    let payload_turn = v
        .get("turn")
        .and_then(|x| x.as_i64())
        .filter(|&t| t > 0)
        .map(|t| t as i32);
    // ADR-429 批3：**回合合成键**——`turn`（引擎语义 =「正在决策的回合」= 已收束 + 1；
    // 与 ffi 载荷同契约，只进不退）。TS 侧回合机（roundNo 收束计数）喂入后，
    // wasm 会话 turn 与协议收束点对齐（对齐 Android 真值合成基座）。
    if let Some(t) = v.get("turn").and_then(|x| x.as_i64()).filter(|&t| t > 0) {
        let t = t as i32;
        if t > sess.state.turn {
            sess.state.turn = t;
        }
    }
    // 协议真值判死时的 death_round：优先载荷回合号（真值覆盖窗口口径）；载荷未带回合
    // 键时退回会话当前回合号（旧载荷兼容）。
    let death_round_on_faint = payload_turn.unwrap_or(sess.state.turn);
    // ADR-429 批3：**天气合成键**——`weather: {key, expireRound}`（账本 weather 块原样；
    // 未建模键单点拒写，不猜）。此前 wasm 天气只有人工校准通道（battle_override_state）。
    if let Some(w) = v.get("weather").and_then(|x| x.as_object()) {
        if let Some(key) = w.get("key").and_then(|x| x.as_str()) {
            let expire = w.get("expireRound").and_then(|x| x.as_i64());
            battle_core::protocol_effects::apply_weather_truth(&mut sess.state, key, expire);
        }
    }
    // ADR-132 P2 · L4b：协议效果应用计数（回执透出，L4c 未映射留痕面）。
    let mut effects_applied = 0usize;
    let mut effects_unmapped = 0usize;
    // 2026-10-20（ADR-171 机制覆盖审计）：未映射效果 id 逐条留痕（不再只给一个计数）——
    // 面板/日志按 id 聚合，用户点「报错」即可把「哪些机制引擎没实现」自动带回，
    // 而不必逐条文字描述。`{id, stacks, name, side}` 每帧去重汇总。
    let mut effects_unmapped_ids: Vec<serde_json::Value> = Vec::new();
    let mut renamed = 0usize;
    let mut rename_misses = 0usize;
    // 名 → 宠物槽位定位（ADR-132 P0-① 兼容层，查询序）：①会话改名台账（O(1)）②精确
    // ③包含匹配**唯一才认**（歧义不猜，L1-019——镜像局同名/互含曾错配并覆写 spec.name）。
    let find_by_name = |pets: &[battle_core::models::PetBattleState],
                        aliases: &std::collections::HashMap<(usize, String), usize>,
                        side: usize,
                        n: &str|
     -> Option<usize> {
        // ADR-329 D1：名字链（台账 → 精确 → 互含唯一）单点 = `battle-core::protocol_apply`
        // （击杀方特性、出战名与行解析必须同一套规则，否则同一条规则会有两处实现）。
        battle_core::protocol_apply::find_pet_by_name(pets, aliases, side, n)
    };
    // 本调用内产生的新别名（own/opp 可变借用结束后统一写入会话表——字段借用分离）。
    let mut new_aliases: Vec<((usize, String), usize)> = Vec::new();
    // 台账快照（查询期只读；写入期在借用结束后）。容量小儿（≤12/局），克隆开销可忽略。
    let aliases_snapshot = sess.protocol_name_aliases.clone();
    // ADR-178：实例锚快照 + 本拍新增绑定（行回填在借用结束后统一写入会话表；
    // entity_at 让同拍内「先回填后切出战位」看到一致视图）。计数全量透出回执
    //（L1-019：降级/冲突禁静默——实机排查据计数定位是哪一环没吃到实体）。
    let entity_snapshot = sess.pet_entity_ids.clone();
    let mut entity_new_binds: Vec<((usize, usize), u64)> = Vec::new();
    let mut entity_row_hits = 0usize;
    let mut entity_row_backfills = 0usize;
    let mut entity_active_hits = 0usize;
    let mut entity_conflicts = 0usize;

    // ① 显式改名对（`renames: {"my":[{"old","new"}], "enemy":[...]}`）——金标准修正回注
    //    （首发确认/改名/形态；ADR-132 P0-①）。**精确定位**（含台账回落；不做包含匹配，
    //    防误改同名近邻）；只改 `spec.name` + 登台账 ⇒ 同实例改名 ≠ 换人（槽位/进度不动）。
    if let Some(map) = v.get("renames").and_then(|x| x.as_object()) {
        for (key, side_idx) in [("my", my_idx), ("enemy", 1 - my_idx)] {
            let Some(list) = map.get(key).and_then(|x| x.as_array()) else {
                continue;
            };
            if sess.state.sides.len() < 2 {
                break;
            }
            let (own, _opp) = {
                let (l, r) = sess.state.sides.split_at_mut(1);
                if side_idx == 0 {
                    (&mut l[0], &r[0])
                } else {
                    (&mut r[0], &l[0])
                }
            };
            for pair in list {
                let old = pair.get("old").and_then(|x| x.as_str()).unwrap_or("");
                let new = pair.get("new").and_then(|x| x.as_str()).unwrap_or("");
                if old.is_empty() || new.is_empty() || old == new {
                    continue;
                }
                let hit = aliases_snapshot
                    .get(&(side_idx, old.to_string()))
                    .copied()
                    .filter(|&i| i < own.pets.len())
                    .or_else(|| own.pets.iter().position(|p| p.spec.name == old));
                match hit {
                    Some(i) => {
                        let pet = &mut own.pets[i];
                        if pet.spec.name != new {
                            if !pet.spec.name.is_empty() {
                                new_aliases.push(((side_idx, pet.spec.name.clone()), i));
                            }
                            pet.spec.name = new.to_string();
                            renamed += 1;
                        }
                    }
                    None => rename_misses += 1,
                }
            }
        }
    }
    // 2026-10-18：协议注入回正计数（真值权威下的影子仿真纠正，回执透出便于实机核对）。
    let mut lives_corrected = 0usize;
    let mut marks_applied = 0usize;
    let mut vampirism_applied = 0usize;
    let mut slot_name_mismatch = 0usize;
    // ★ ADR-442：亡宠恢复计数（回执不变；详情走引擎 state.log，见侧循环内注释）。
    let mut active_recovered = 0usize;
    let mut active_recovery_logs: Vec<String> = Vec::new();
    // 本拍各侧是否已有「待选补位」（pending 且未选）——有则说明引擎正等换人，不能抢答。
    let pending_sides: [bool; 2] = [0, 1].map(|i| {
        sess.state
            .pending_switch
            .as_ref()
            .is_some_and(|r| r.side_idx == i && r.choice.is_none())
            || sess.state.deferred_switch.iter().any(|d| d.side_idx == i)
    });
    // ADR-444 D3：本拍各侧是否有阵亡转换（逐侧；决定 pending 创建与恢复跳过）。
    let mut just_fainted_sides = [false; 2];
    // ADR-444 D3.1：协议换入观测（old 亡 → new 活）延后到侧循环外，走显式 faint 换人单点。
    let mut protocol_switch_apply: Vec<(usize, usize, usize)> = Vec::new();
    // ADR-338：协议等级真值写入计数（state.f91 → level_truth）。
    let mut level_truth_set = 0usize;
    let initial_lives = sess.initial_lives;
    let mut new_protocol_vampirism: Vec<(usize, usize)> = Vec::new();
    let mut skill_runtime_updates: Vec<(usize, usize, battle_core::protocol_apply::SkillRuntimeTruth)> =
        Vec::new();
    // ADR-588：敌方能力等级净层数暂存更新（行循环内只收集不写——借用分离；循环后统一落账）。
    let mut enemy_stage_updates: Vec<(usize, usize, battle_core::calibration::StatStageStash)> =
        Vec::new();
    let mut winner_cleared = 0usize;
    for (key, side_idx) in [("my", my_idx), ("enemy", 1 - my_idx)] {
        let Some(rows) = v
            .get("sides")
            .and_then(|s| s.get(key))
            .and_then(|x| x.as_array())
        else {
            continue;
        };
        if sess.state.sides.len() < 2 {
            continue;
        }
        // 2026-10-18 · L4b：先清本侧**协议注入**的吸血 buff（`source="protocol"`；
        // 引擎自身仿真的吸血不动），再按本次观测重建——协议权威、幂等。
        let mut kept_vamp: Vec<(usize, usize)> = Vec::with_capacity(sess.protocol_vampirism.len());
        for &(s, pi) in &sess.protocol_vampirism {
            if s == side_idx {
                if let Some(p) = sess.state.sides.get_mut(s).and_then(|sd| sd.pets.get_mut(pi)) {
                    p.buffs.retain(|k, _| {
                        !matches!(
                            k,
                            battle_core::models::buff::BuffKey::Typed {
                                buff_type: battle_core::models::buff::BuffType::Vampirism,
                                source: Some(src),
                                ..
                            } if src == "protocol"
                        )
                    });
                }
            } else {
                kept_vamp.push((s, pi));
            }
        }
        sess.protocol_vampirism = kept_vamp;
        // 借用拆分：own=本侧（写）/ opp=对侧（读）——击杀方语义上住在死者对侧
        // （2026-10-15 修：旧实现误在死者同侧查找 killerName，镜像局同名命中死者侧
        // 同名宠 ⇒ killer trait 错、扣命量错）。
        let (own, opp) = {
            let (l, r) = sess.state.sides.split_at_mut(1);
            if side_idx == 0 {
                (&mut l[0], &r[0])
            } else {
                (&mut r[0], &l[0])
            }
        };
        // 2026-10-18：本侧协议阵亡数（命格回正基准）/ 湿润印记层数（真印记注入）/
        // 吸血观测宠物（L4b 真实状态，供「等价交换应对成功」与偷取类效果仿真）。
        let mut protocol_dead = 0usize;
        let mut wet_stacks = 0i32;
        // ★ ADR-442：本拍是否有「阵亡转换」（false→true）。有则本拍不做亡宠恢复顶位——
        // 阵亡回合的卡面出战 = 死者（回放不变量，ADR-440 D1），恢复推迟到下一拍。
        let mut just_fainted_this_payload = false;
        // ADR-429 批3：吸血收集表已退役（battle-core 单点行内直写 + 会话台账）。
        for row in rows {
            let name = row.get("name").and_then(|x| x.as_str()).unwrap_or("");
            if name.is_empty() {
                continue;
            }
            // F-43③b：击杀方特性先行解析（**对侧**按名定位——击杀方在死者对侧；
            // 需在 pet 可变借用前完成——阵亡扣减时把击杀方「付给恶魔的赎价」类追加量
            // 交给引擎规则源）。
            let killer_trait: Option<String> = row
                .get("killerName")
                .and_then(|x| x.as_str())
                .filter(|kn| !kn.is_empty())
                .and_then(|kn| find_by_name(&opp.pets, &aliases_snapshot, 1 - side_idx, kn))
                .and_then(|ki| opp.pets[ki].spec.trait_name.clone());
            // ADR-132 P0-①：行锚**名字优先**（既有语义零变化：精确/唯一包含/台账），
            // 名字全失配时回落 TS 登记的行下标（播种槽位映射——昵称改名/占位补槽场景
            // 名字键必失配，旧实现整行静默丢弃 ⇒ HP/阵亡真值长期缺席）。
            // ADR-178：**实体锚最优先**——行带 `entityId` 时精确命中（身份键，无模糊）；
            // 名字链落点已绑**别的**实体（同侧同名两只：position() 恒取首只）且行下标槽
            // 无锚 ⇒ 改用行下标槽（播种槽位映射逐槽唯一）——同侧同名的 HP/阵亡写串
            // 由此分开。行带实体且目标槽无锚 ⇒ 回填（下一拍起实体链生效）。
            // ADR-329 D1（2026-11-11）：身份解析单点 = `battle_core::protocol_apply::resolve_row`
            //（实体锚 > 名字台账/精确/唯一包含 > 行下标；同名双宠改道逻辑同源）。
            // 本侧口径 = 提供 entityId/index/name 三键（桌面载荷带这三样，**不带 1-based 槽位**）；
            // ffi 口径 = 只给槽位（`RowKey::slot_only`）。同一个函数，两套键 = 显式 policy。
            let key = battle_core::protocol_apply::RowKey {
                entity_id: row.get("entityId").and_then(|x| x.as_u64()),
                slot: None,
                index: row.get("index").and_then(|x| x.as_u64()).map(|i| i as usize),
                name: Some(name),
            };
            let (resolution, resolve_rc) = battle_core::protocol_apply::resolve_row(
                side_idx,
                &own.pets,
                &entity_snapshot,
                &entity_new_binds,
                &aliases_snapshot,
                &key,
            );
            if resolve_rc.entity_row_hit {
                entity_row_hits += 1;
            }
            if resolve_rc.entity_conflict {
                entity_conflicts += 1;
            }
            let battle_core::protocol_apply::RowResolution::Resolved { slot: pet_idx, .. } =
                resolution
            else {
                continue;
            };
            // 锚回填：行带实体、目标槽无锚 ⇒ 登记（冲突不动锚、只计数留痕，已在 resolver 内判定）。
            if let Some(e) = resolve_rc.backfill {
                entity_new_binds.push(((side_idx, pet_idx), e));
                entity_row_backfills += 1;
            }
            // ADR-329 1c：本行标量真值的**单一解析**（键名契约与 ffi 一致）；
            // 写入仍是共享同一份核心函数（`write_pet_hp` / `write_pet_energy_level`）。
            let truth_row = battle_core::protocol_apply::TruthRow::from_json(row);
            // ADR-401 批B-2：状态层重建只做**在场**精灵——离场精灵的协议 buff 快照为空
            //（前序取证 §一手证据「场下时快照为空，回场原样出现」），对离场宠物清空会误删
            //「换人保留」的毒/烧层数。取本行解析前的出战位（同帧换人帧最多滞后一帧，
            // 下一帧快照即校正；状态 tick 发生在回合末，不受帧级滞后影响）。
            let pet_on_field = own.current_idx == pet_idx;
            let pet = &mut own.pets[pet_idx];
            // ADR-132 P0-①：改名（同实例改名 ≠ 换人）——只改 spec.name + 登台账，
            // 槽位（current_idx）/HP/命格/状态全部保留；旧名留台账供后续查询回落。
            if pet.spec.name != name {
                if !pet.spec.name.is_empty() {
                    new_aliases.push(((side_idx, pet.spec.name.clone()), pet_idx));
                }
                renamed += 1;
            }
            pet.spec.name = name.to_string();
            // 2026-10-20（ADR-170 P1,F-188）：协议/图鉴特性名入引擎——旧实现 spec.trait_name
            // 只来自播种配置，缺省时偏振/恶魔的晚宴等特性完全不参与伤害公式（实机
            // 潮涌 95 vs 模型 157~236 = 偏振 ×0.6 未生效）。协议/图鉴是特性真值源。
            if let Some(tn) = row
                .get("traitName")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
            {
                if pet.spec.trait_name.as_deref() != Some(tn) {
                    // 首领化协议观测（ADR-484）：协议特性行切到首领形态特性名（改名链已把
                    // 展示名切到首领形态）⇒ 引擎同步应用首领形态属性基值/类型/标记（不触发
                    // 入场/首领化钩子，效果以协议真值注入为准）。仅命中首领形态信息时生效。
                    let row_name = pet.spec.name.clone();
                    if pet.apply_observed_leader_form(tn) {
                        // 协议改名链给的展示名优先（首领形态信息 name 可能是形态名非物种名）。
                        pet.spec.name = row_name;
                    }
                    pet.spec.trait_name = Some(tn.to_string());
                }
            }
            // ADR-329 1c：标量写入单点 = `battle_core::protocol_apply`（A 桶）。
            // 本侧保留**自己的调用顺序**（hp → 阵亡 → 能量/等级），与 ffi 的
            // 「阵亡 → hp」不同 ⇒ 「阵亡转换行同时带 hp>0」时 current_hp 归属不同，
            // 已登记为差异 D3（ADR-329 §1c 差异表），本批不改行为。
            //
            // issue #187 后续：structural 回灌不写 hp/hpMax（保引擎 step 刚结算值）；
            // 死亡/复活转换仍走下方结构层分支（假杀恢复在 revive 分支按 death_round 判定）。
            if !structural {
                battle_core::protocol_apply::write_pet_hp(pet, &truth_row);
            }
            if let Some(f) = row.get("fainted").and_then(|x| x.as_bool()) {
                // 2026-10-18：协议阵亡计数（每行一次；命格回正基准）。
                if f {
                    protocol_dead += 1;
                }
                if f != pet.fainted {
                    // F-43③b（2026-10-07 用户口径）：命格扣减——注入路径此前直接置 fainted
                    // 绕过引擎 faint_handler ⇒ 命恒 4。现按**引擎规则源**扣减（特性注册表
                    // lives_loss_on_faint_by_traits：诈死0/飓风·赎价2/御驾亲征4/基线1；不朽=基线1，
                    // 官方文本「力竭4回合后复活。」无魔力减免）。
                    if f {
                        let victim_trait = pet.spec.trait_name.clone();
                        let killed_by_opponent = killer_trait.is_some();
                        let loss =
                            battle_core::abilities::trait_registry::lives_loss_on_faint_by_traits(
                                victim_trait.as_deref(),
                                killer_trait.as_deref(),
                                killed_by_opponent,
                                own.lives,
                            );
                        if loss > 0 {
                            // 2026-10-15 命格双杀根修：扣命限底 0 + 计账标记——引擎
                            // process_faints 对已计账死亡跳过二次扣减（单一计账点）。
                            own.lives = (own.lives - loss).max(0);
                        }
                        pet.fainted = true;
                        pet.current_hp = 0;
                        pet.faint_accounted = true;
                        pet.death_round = Some(death_round_on_faint);
                        just_fainted_this_payload = true;
                        just_fainted_sides[side_idx] = true;
                    } else if structural {
                        // 复活方向（行说活着、引擎记着死）：structural 下只恢复**假杀**——
                        // death_round <= 载荷 turn（死亡落在真值覆盖窗口内，含同拍死亡 =
                        // F-136 假杀必需等值拍）；死亡回合晚于窗口（death_round > 载荷 turn，
                        // 引擎超推/载荷滞后）或死亡回合未知 ⇒ 保持死亡。
                        // 恢复需要真值行提供 hp>0（行无 hp 观测 ⇒ 无处可恢复，同样保持死亡）。
                        let death_covered = payload_turn
                            .zip(pet.death_round)
                            .is_some_and(|(turn, death)| death <= turn);
                        let has_hp = truth_row.hp.is_some_and(|hp| hp > 0);
                        if death_covered && has_hp {
                            battle_core::protocol_apply::write_pet_hp(pet, &truth_row);
                            pet.fainted = false;
                            pet.faint_accounted = false;
                            pet.death_round = None;
                        }
                    } else {
                        pet.fainted = false;
                        pet.faint_accounted = false;
                        pet.death_round = None;
                    }
                }
            }
            // ADR-132 P2 · L4a（2026-10-16）：**能量真值覆写**——协议 et=1 块 f26 观测值
            //（TS 侧 energyByName 随行）写入引擎，长回合后引擎仿真能量漂移不再污染
            // 伤害预估/军师（能量上限=引擎规则单源 energy_cap，L1-018；钳制 0..=cap）。
            //
            // ADR-329 1c：能量 / 等级写入单点 = `write_pet_energy_level`（与 ffi 同一份）；
            // ADR-338 的 `level_truth`（0x131a state.f91 当前有效等级，压过引擎规则通道）
            // 也在其中，回执只报「值是否变化」，计数留在本侧。
            // issue #187 后续：structural 只跳过 energy（保引擎 step 刚结算值），等级真值
            // 仍属结构层照写。
            let scalars = if structural {
                let mut level_only = truth_row.clone();
                level_only.energy = None;
                battle_core::protocol_apply::write_pet_energy_level(pet, &level_only)
            } else {
                battle_core::protocol_apply::write_pet_energy_level(pet, &truth_row)
            };
            if scalars.level_truth_changed {
                level_truth_set += 1;
            }
            // ADR-132 P2 · L4b（2026-10-16）：**协议效果入仿真（首族=能耗修正）**——
            // `effects: [{id, stacks}]`（TS 侧印记账本随行）按 **base = id/10** 查映射表：
            // 2032007（「所有技能能耗-1」族：湿润印记/能耗减少）⇒ 该宠全部技能
            // `skill_overrides.cost_delta = -层数`（**按层线性假设**——层数语义未对表，
            // DBT 登记；覆写为协议权威、幂等；既有 override 其他字段保留）。
            // 未映射族计数回执（L4c：消费侧留痕，禁静默）。
            // 2026-10-20（ADR-170 P1,F-187）：**协议能力等级入我方仿真**——旧实现只
            // 映射能耗/吸血，2001xxxx 能力等级全部 effectsUnmapped；我方 `effective_stats`
            // 因此缺魔防/攻击等级，信念模型与实战伤害错位（实机 234 vs 260~382）。
            // 仅注我方侧：敌方能力等级仍由观测 `enemy_stages` 显式入反解，避免双计。
            // 先清我方引擎内的 Typed 能力等级（影子仿真可能已漂移），再按协议快照重建。
            if side_idx == my_idx {
                pet.buffs.retain(|k, _| {
                    !matches!(k, battle_core::models::buff::BuffKey::Typed { .. })
                });
            }
            // ADR-588：敌方能力等级净层数（不写引擎；旁路暂存会话账本，搜索根克隆种子）。
            let mut row_enemy_stash = battle_core::calibration::StatStageStash::default();
            if let Some(effects) = row.get("effects").and_then(|x| x.as_array()) {
                // **ADR-429 批3：效果应用收敛到 battle-core 单点**
                //（`protocol_effects::apply_effects_to_pet`——本块原 wasm 私有实现已删除，
                // 语义逐句迁入单点：特性层 / 状态系三族 / 能力等级仅我方防双计 / 能耗两族 /
                // 吸血帧内最大·循环后覆写 / 湿印记返回侧级聚合）。此处只做 JSON→结构 +
                // 计数/留痕聚合（L1-016：业务规则只有一个实现）。
                let parsed: Vec<battle_core::protocol_effects::ProtocolEffect> = effects
                    .iter()
                    .filter_map(|eff| {
                        let id = eff.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
                        if id == 0 {
                            return None;
                        }
                        Some(battle_core::protocol_effects::ProtocolEffect {
                            id,
                            stacks: eff
                                .get("stacks")
                                .and_then(|x| x.as_i64())
                                .unwrap_or(1) as i32,
                            name: eff
                                .get("name")
                                .and_then(|x| x.as_str())
                                .filter(|s| !s.is_empty())
                                .map(|s| s.to_string()),
                        })
                    })
                    .collect();
                let eff_receipt = battle_core::protocol_effects::apply_effects_to_pet(
                    pet,
                    side_idx == my_idx,
                    pet_on_field,
                    &parsed,
                );
                effects_applied += eff_receipt.applied;
                effects_unmapped += eff_receipt.unmapped;
                // ADR-588：敌方能力等级净层数（我方侧恒空）；行末统一写入会话账本。
                row_enemy_stash =
                    battle_core::calibration::StatStageStash::from_entries(&eff_receipt.enemy_stat_stages);
                // 逐条留痕（同帧同 id 只记一次，带层数/名称/侧别/宠物）——机制覆盖审计
                // 的原始输入（名称从原始 JSON 反查，回执只带 id/层数）。
                for (id, stacks) in &eff_receipt.unmapped_ids {
                    let already = effects_unmapped_ids.iter().any(|v| {
                        v.get("id").and_then(|x| x.as_u64()) == Some(*id)
                            && v.get("side").and_then(|x| x.as_u64()) == Some(side_idx as u64)
                    });
                    if !already {
                        let name = effects.iter().find_map(|eff| {
                            (eff.get("id").and_then(|x| x.as_u64()) == Some(*id))
                                .then(|| eff.get("name").and_then(|x| x.as_str()).unwrap_or(""))
                        });
                        effects_unmapped_ids.push(serde_json::json!({
                            "id": id,
                            "base": id / 10,
                            "stacks": stacks,
                            "name": name.unwrap_or(""),
                            "pet": pet.spec.name,
                            "side": side_idx,
                        }));
                    }
                }
                wet_stacks = wet_stacks.max(eff_receipt.wet_stacks);
                // 吸血：单点已直接写宠（本侧协议键由上方 kept_vamp 预清 ⇒ 覆写即
                // 快照重建）；此处只补会话台账（下一帧清旧依据）与计数。
                if eff_receipt.lifesteal_layers > 0 {
                    new_protocol_vampirism.push((side_idx, pet_idx));
                    vampirism_applied += 1;
                }
            } else {
                // 萌化层数快照重建（DBT-ENGINE-054）：本行无 effects 键 ⇒ 视同协议效果账为空
                // ⇒ 萌化目标 0（解除萌化照常沿链回升）。
                pet.sync_moe_stacks_from_protocol(0);
            }
            // ADR-588：敌方每行一条暂存更新（全 0 = 清旧，快照幂等语义同我方 Typed）。
            if side_idx != my_idx {
                enemy_stage_updates.push((side_idx, pet_idx, row_enemy_stash));
            }
            // ADR-459 P2-1：技能回合态（冷却/蓄力）真值重锚 + 覆盖标记（与 FFI 同源单点）。
            let runtime_truth =
                battle_core::protocol_apply::apply_skill_runtime_truth(pet, &truth_row.skill_runtime);
            skill_runtime_updates.push((side_idx, pet_idx, runtime_truth));
            applied += 1;
        }
        // ── 2026-10-18：协议真值回正（影子仿真不得改写真实命格/印记/吸血）──────────
        // ① 命格：影子仿真自死（伤害随机/错位）会逐回合扣穿命格 → `winner` 误置 → 引擎
        //    整局冻结（实机 R17 起恒 17 回合、面板命 0 却仍有存活）。协议阵亡数是权威
        //    下界 ⇒ lives 只抬到「开局命格 − 协议阵亡数」（不压：特性额外扣减保留；
        //    DBT：协议不携带命格修饰量，额外扣减不可逆推）。
        let expected_lives = (initial_lives[side_idx] - protocol_dead as i32).max(0);
        if own.lives < expected_lives {
            own.lives = expected_lives;
            lives_corrected += 1;
        }
        // ② 湿润印记：协议观测 → **真实队伍印记**（主正印记位）——能耗覆写之外，偷取类
        //    特性/技能（特殊清洁场景/翅刃）需要真实印记状态才能仿真「被偷」；协议无该
        //    印记 ⇒ 清（被偷/消耗）。其他类型印记不覆盖（未映射族留痕）。
        let wet_is_current = own
            .pos_mark
            .as_ref()
            .map(|m| m.r#type == battle_core::models::team_mark::MarkType::Wet)
            .unwrap_or(false);
        if wet_stacks > 0 {
            let cur = own
                .pos_mark
                .as_ref()
                .filter(|m| m.r#type == battle_core::models::team_mark::MarkType::Wet)
                .map(|m| m.stacks);
            if cur != Some(wet_stacks) {
                own.pos_mark = Some(battle_core::models::team_mark::TeamMark {
                    r#type: battle_core::models::team_mark::MarkType::Wet,
                    stacks: wet_stacks,
                });
                marks_applied += 1;
            }
        } else if wet_is_current {
            own.pos_mark = None;
            marks_applied += 1;
        }
        // ③ 吸血（20540010）：**已并入行级单点应用**（ADR-429 批3）——battle-core
        //    `apply_effects_to_pet` 循环后覆写协议键，本侧预清由上方 kept_vamp 承担；
        //    会话台账（new_protocol_vampirism）与计数在行块内维护。
        // ADR-132 P1b（2026-10-16 实机「雪影娃娃(基名)↔雪影冰灵(形态名)」错位根治）：
        // **槽位 + 名字互证**出战位切换——`activeSlots[侧]`+`slotMaps[侧]` 直接定位引擎下标
        // （绕开名字相似度）；`activeNames[侧]` 由协议层给出（同为真值）。2026-10-18 实机
        // 「敌出战恒古卷执政官≠迪莫」：唯一槽位通道在槽表错位时会把引擎钉死在错宠上——
        // 两者**都有且不一致 → 以名字为准**（协议名是施放/换人观测的直接证据）+ 计数留痕；
        // 名字解析不到 → 用槽位；都无 → 不动（不猜）。
        // ADR-178（2026-10-22）：**实体权威出战位**——`activeEntities[侧]`（0x131a creature
        // 出战观察的实例 id）精确命中引擎槽即直接切 `current_idx`（实体 > 名字 > 槽位：
        // 名字是显示层属性，昵称/形态名/进化旧名都会破坏名字键；实体是身份键）。
        // 实体与名字解析不一致 ⇒ 实体胜 + 计数（entityConflicts）留痕。
        let active_entity = v
            .get("activeEntities")
            .and_then(|x| x.get(key))
            .and_then(|x| x.as_u64());
        let entity_active_idx = active_entity.and_then(|e| {
            let i = (0..own.pets.len()).find(|&i| {
                battle_session::entity_at(&entity_snapshot, &entity_new_binds, side_idx, i) == Some(e)
            });
            if i.is_some() {
                entity_active_hits += 1;
            }
            i
        });
        let active_name = v
            .get("activeNames")
            .and_then(|x| x.get(key))
            .and_then(|x| x.as_str())
            .filter(|a| !a.is_empty());
        let name_idx = active_name
            .and_then(|a| find_by_name(&own.pets, &aliases_snapshot, side_idx, a));
        if let (Some(ei), Some(ni)) = (entity_active_idx, name_idx) {
            if ei != ni {
                entity_conflicts += 1;
            }
        }
        let slot_idx = v
            .get("activeSlots")
            .and_then(|x| x.get(key))
            .and_then(|x| x.as_u64())
            .and_then(|slot| {
                v.get("slotMaps")
                    .and_then(|x| x.get(key))
                    .and_then(|x| x.as_array())
                    .and_then(|map| map.get(slot as usize))
                    .and_then(|x| x.as_u64())
                    .map(|i| i as usize)
                    .filter(|&i| i < own.pets.len())
            });
        let chosen_idx = match (entity_active_idx, name_idx, slot_idx) {
            // 实体权威（ADR-178）：身份键精确命中，名字/槽位链仅显示层参考。
            (Some(e), _, _) => Some(e),
            (None, Some(n), Some(s)) if n != s => {
                slot_name_mismatch += 1;
                Some(n)
            }
            (None, Some(n), _) => Some(n),
            (None, None, Some(s)) => Some(s),
            (None, None, None) => None,
        };
        if let Some(idx) = chosen_idx {
            // 2026-10-18：显式协议出战名一律生效（含阵亡回合的卡面出战——回放不变量要求
            // 引擎出战 == 卡面；「0 血僵尸」根因是**旧名残留**（lastCast 滞后），已由 TS
            // 侧「阵亡即清 lastCast/override」根治，不在此处用死宠守卫打补丁）。
            if own.current_idx != idx {
                // ADR-444 D3.1：old 是亡宠、new 存活 ⇒ 走协议换人单点（入场钩子只触发一次）；
                // 延后到侧循环外执行（侧循环持有 split 借用，不能同时借整个 state）。
                let old_was_fainted = own
                    .pets
                    .get(own.current_idx)
                    .map(|p| p.fainted)
                    .unwrap_or(false);
                let new_alive = own.pets.get(idx).map(|p| !p.fainted).unwrap_or(false);
                if old_was_fainted && new_alive {
                    protocol_switch_apply.push((side_idx, own.current_idx, idx));
                } else {
                    own.current_idx = idx;
                }
            }
        }
        // ★ ADR-442（2026-12-01 实机 T4–T10「军师无合法动作 / 薄预估全空」定因）：
        // 协议已判本侧出战阵亡、换人观测又没解析成功时，引擎 current_idx 会停在亡宠上；
        // `legal_action_generator` 对「当前精灵阵亡 + 无 pending」直接返回空集
        // （core/battle-core/src/engine/legal_action_generator.rs:89-91）⇒ 军师/预估整段空白。
        // 这里做**临时**恢复：挑「存活且非占位」的下标最小者顶位，并在回执 activeRecovered
        // 留痕；协议出战名一旦解析成功，上面的 chosen_idx 会立即覆盖回正（不猜具体是哪只，
        // 只保证引擎不停摆）。pending 已存在时不抢答（合法动作会返回换人候选）；
        // **阵亡转换拍（just_fainted_this_payload）不恢复**——阵亡回合卡面出战=死者是回放
        // 不变量（ADR-440 D1），恢复推迟到下一拍。
        let current_dead = own
            .pets
            .get(own.current_idx)
            .map(|p| p.fainted || p.is_placeholder)
            .unwrap_or(true);
        if current_dead && !pending_sides[side_idx] && !just_fainted_sides[side_idx] {
            if let Some(idx) = own.pets.iter().position(|p| !p.fainted && !p.is_placeholder) {
                if own.current_idx != idx {
                    let prev = own.current_idx;
                    own.current_idx = idx;
                    // 阵亡回合的 skip_to_end 会让合法动作继续为空，恢复时一并清掉。
                    own.skip_to_end = false;
                    active_recovered += 1;
                    active_recovery_logs.push(format!(
                        "[ADR-442] {key} 出战位临时恢复：亡宠/占位 #{prev} → #{idx}（协议换人未解析；协议出战名到达即覆盖）"
                    ));
                }
            }
        }
    }
    // ADR-459 P2-1：技能回合态覆盖标记写回会话表（行循环已结束，借用已释放）。
    for (side, pet_idx, rt) in skill_runtime_updates {
        if let Some(table) = sess.skill_runtime_truth.get_mut(side) {
            table.insert(pet_idx, rt);
        }
    }
    // ADR-588：敌方能力等级暂存落会话账本（按行序快照清写；不写 sess.state）。
    for (side, pet_idx, stash) in enemy_stage_updates {
        sess.enemy_stat_stages.record_pet(side, pet_idx, stash);
    }
    // ADR-444 D3：先应用协议换入观测（显式 old/new，解决该侧既有 pending），
    // 再为「本拍阵亡且尚未观测到换入」的侧创建 protocol pending（在 ADR-442 恢复
    // 之后，本拍恢复已按 just_fainted_sides 跳过），最后提升另一侧 deferred。
    // 顺序理由：同帧「阵亡 + 换入」时若先建 pending 又立刻被换入解决，会白造一次
    // pending（日志噪声 + 驱动层多一拍等待）。
    for (side, old_idx, new_idx) in protocol_switch_apply {
        if let Err(e) = battle_core::protocol_switch::apply_protocol_switch(
            &mut sess.state,
            &sess.engine,
            side,
            old_idx,
            new_idx,
        ) {
            sess.state.add_log(format!(
                "[ADR-444] 协议换入应用失败 side={side} old={old_idx} new={new_idx}：{e}（回落直接切位）"
            ));
            if let Some(s) = sess.state.sides.get_mut(side) {
                s.current_idx = new_idx;
            }
        }
    }
    for side in 0..2 {
        if just_fainted_sides[side] {
            battle_core::protocol_switch::apply_protocol_death_switch(&mut sess.state, side);
        }
    }
    battle_core::protocol_switch::promote_deferred_switch(&mut sess.state);
    // 2026-10-18：胜负态按协议真值回正——影子仿真自死会置 `winner`（引擎冻结根因：
    // 实机 R17 起恒 17 回合）。双方仍有存活宠 ⇒ **清 winner**（协议仍在打）；一侧全灭
    // ⇒ 置该侧为胜（与结算语义一致；权威结算仍由 battle_settle 决定，ADR-132 §2）。
    //
    // 2026-11-09 修复（实机 B 局）：旧实现把「占位」当「阵亡」——
    // `alive = any(!fainted && !is_placeholder)`，而敌方 6 槽全占位（大师以下隐藏局）
    // ⇒ alive1=false ⇒ **turn=1 就判我方胜** → finished=true → 军师整局 0 动作。
    // 判据改为三态（Alive / Wiped / Unknown），任一方未知一律不判负（L1-019）。
    // 单点实现 = `boundary_common::truth_winner`（wasm/ffi 共用）。
    // ADR-390：协议奉献累计 → `BattleSide.devotions`。
    // 只写载荷明确给出的侧（前端仅在 roster 完整、侧别可证时才带该键）；
    // 每侧按「协议累计值」**整份覆盖**（累计语义单调，清除引擎仿真漂移）。
    // 协议键五类由 `DevotionType::from_protocol_key` 单点映射；未知键跳过（L1-019）。
    if let Some(map) = v.get("devotions").and_then(|x| x.as_object()) {
        for (key, side_idx) in [("my", my_idx), ("enemy", 1 - my_idx)] {
            let Some(obj) = map.get(key).and_then(|x| x.as_object()) else {
                continue;
            };
            let Some(side) = sess.state.sides.get_mut(side_idx) else {
                continue;
            };
            side.devotions.clear();
            for (kind, val) in obj {
                let Some(t) = battle_core::models::DevotionType::from_protocol_key(kind) else {
                    continue;
                };
                let n = val.as_i64().unwrap_or(0).max(0) as i32;
                if n > 0 {
                    side.devotions.insert(t, n);
                }
            }
        }
    }
    sess.protocol_vampirism.extend(new_protocol_vampirism);
    // ADR-329 1c：胜负回正单点 = `battle_core::protocol_apply::adjust_winner`
    //（三态判据 = `battle_core::truth_winner`；ffi 同一份实现，L1-016）。
    // 历史注释：2026-11-09 修复把「占位」当「阵亡」（大师以下 6 槽全占位 ⇒ turn=1 判我方胜
    // → finished → 军师整局 0 动作）；三态判据任一方未知一律不判负（L1-019）。
    winner_cleared += battle_core::protocol_apply::adjust_winner(&mut sess.state);
    // 别名台账统一写入（借用已结束；容量上限防失控——每局改名 ≤ 12 量级）。
    for (k, idx) in new_aliases {
        if sess.protocol_name_aliases.len() < 128 && !sess.protocol_name_aliases.contains_key(&k) {
            sess.protocol_name_aliases.insert(k, idx);
        }
    }
    // ADR-178：本拍实例锚回填统一写入会话表（行循环内只收集不写——借用分离）。
    for (k, e) in entity_new_binds {
        sess.pet_entity_ids.insert(k, e);
    }
    // ★ ADR-442：临时恢复留痕（引擎 state.log；回执键冻结不加新键）。
    if active_recovered > 0 {
        sess.state.log.extend(active_recovery_logs);
        sess.state
            .log
            .push(format!("[ADR-442] 本拍出战位临时恢复 {active_recovered} 侧（协议换人未解析）"));
    }
    // ADR-298 D4-4（RM-OVL-006 / 1.1.0 执行单 P0-4）：协议真值应用完后刷新
    // pending_switch 补位候选快照——真值可能在快照之后改写「某只已阵亡/占位」，
    // 不刷新则补位推荐/军师合法动作会指向死槽（V-WIN-008/009 R2 簇根修）。
    // 重算留痕走 state.log；回执键冻结（ADR-329 1b）不加新键。
    let _pending_switch_refresh = sess.state.refresh_pending_switch_alive_indices();
    // ADR-474 D1：真值注入即状态改写事件——在执行点主动观测修订号，使 revision 由
    // 改写序列决定（不随读取节奏变化）；读取边界仍保留幂等 observe 兜底其它写入路径。
    let _decision_revision = battle_session::observe_decision_revision(sess);
    let unmapped_ids_json = serde_json::Value::Array(effects_unmapped_ids.clone()).to_string();
    format!(
        "{{\"applied\":{applied},\"renamed\":{renamed},\"renameMisses\":{rename_misses},\"effectsApplied\":{effects_applied},\"effectsUnmapped\":{effects_unmapped},\"effectsUnmappedIds\":{unmapped_ids_json},\"livesCorrected\":{lives_corrected},\"marksApplied\":{marks_applied},\"vampirismApplied\":{vampirism_applied},\"slotNameMismatch\":{slot_name_mismatch},\"unfrozen\":{winner_cleared},\"entityRowHits\":{entity_row_hits},\"entityRowBackfills\":{entity_row_backfills},\"entityActiveHits\":{entity_active_hits},\"entityConflicts\":{entity_conflicts},\"levelTruthSet\":{level_truth_set}}}"
    )
}

// ── ADR-094 · 回合状态机（决策单源）───────────────────────────────────────────
//
// 语义实现单点 = `protocol_wire::round_assembly`（纯函数，黄金向量 + legacy 属性对拍在
// 该 crate 测试锁定）。本节只是 wasm 边界：静态会话（与 battle_session 同款 OnceLock +
// Mutex 模式）+ JSON 解码。TS 侧为**执行器**（桶/行文/历史/日志），按决策序列机械执行；
// 桥接走 V53 同款注册口（mirror 注册，feed 不直接 import wasm——防门面漏转发复发）。

/// 回合状态机会话（主窗 truth feed 每 3s poll 驱动；跨局重置经漏斗链调用 reset）。
static ROUND_ASSEMBLY: std::sync::OnceLock<std::sync::Mutex<RoundAssembler>> =
    std::sync::OnceLock::new();

/// 锁获取（毒化自动恢复——与 battle_session::session_lock 同语义，历史教训修复同款）。
fn round_assembly_lock() -> std::sync::MutexGuard<'static, RoundAssembler> {
    let m = ROUND_ASSEMBLY.get_or_init(|| std::sync::Mutex::new(RoundAssembler::new()));
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// ADR-094 入参：`{"side":"my|enemy|unknown","countsAsAction":bool,"counter":bool}`。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoundAssemblyActionInput {
    side: RoundSide,
    #[serde(default)]
    counts_as_action: bool,
    #[serde(default)]
    counter: bool,
}

/// ADR-094 入参：`{"hint": number|null}`（null/缺项 = turnHint 缓存未就绪）。
#[derive(Deserialize)]
struct RoundAssemblyPollInput {
    hint: Option<u32>,
}

/// 回合动作上报（TS `pushAction` 去重通过后调用）。不产生决策（收束只在 poll 判——
/// 与 TS 基线同口径）。返回状态快照供诊断。
#[wasm_bindgen]
pub fn round_assembly_action(json: &str) -> Result<String, JsValue> {
    let input: RoundAssemblyActionInput =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("bad json: {e}")))?;
    let mut asm = round_assembly_lock();
    asm.note_action(input.side, input.counts_as_action, input.counter);
    serde_json::to_string(&serde_json::json!({ "state": asm.state_snapshot() }))
        .map_err(|e| JsValue::from_str(&format!("encode: {e}")))
}

/// 回合边界判定（TS poll ⑤ 位置——当 poll 动作推入**之前**：旧回合先关门，新动作落
/// 新桶，归属不串轮）。入参同 poll，返回 `{"decisions":[…],"state":{…}}`。
#[wasm_bindgen]
pub fn round_assembly_boundary(json: &str) -> Result<String, JsValue> {
    let input: RoundAssemblyPollInput =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("bad json: {e}")))?;
    let mut asm = round_assembly_lock();
    let decisions = asm.boundary(input.hint);
    serde_json::to_string(&serde_json::json!({
        "decisions": decisions,
        "state": asm.state_snapshot(),
    }))
    .map_err(|e| JsValue::from_str(&format!("encode: {e}")))
}

/// 回合轮询（TS poll ⑦ 位置——当 poll 全部动作推入**之后**：⑦a 收束判定）。返回
/// `{"decisions":[…],"state":{…}}`——TS 执行器按序机械执行（清桶/写历史/发日志）。
/// F-72⑦：hint 入参仅契约兼容保留——回合号只由收束事件推进，禁止 hint→回合号公式。
#[wasm_bindgen]
pub fn round_assembly_poll(json: &str) -> Result<String, JsValue> {
    let input: RoundAssemblyPollInput =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("bad json: {e}")))?;
    let mut asm = round_assembly_lock();
    let decisions = asm.poll(input.hint);
    serde_json::to_string(&serde_json::json!({
        "decisions": decisions,
        "state": asm.state_snapshot(),
    }))
    .map_err(|e| JsValue::from_str(&format!("encode: {e}")))
}

/// 回合状态只读快照（归属层「本回合尚未行动侧」收敛判据 / dumpAllState 诊断用）。
#[wasm_bindgen]
pub fn round_assembly_state() -> String {
    serde_json::to_string(&round_assembly_lock().state_snapshot())
        .unwrap_or_else(|_| "{}".to_string())
}

/// 跨局重置（挂 `applyGameBoundaryCommon` 漏斗链；全清含守卫与 hint 追踪——
/// 跨局残留守卫是 F-72⑤「回合 0 循环」的结构土壤，见 protocol-wire 模块文档）。
#[wasm_bindgen]
pub fn round_assembly_reset() -> String {
    round_assembly_lock().reset();
    serde_json::json!({ "reset": true }).to_string()
}

/// ADR-218 D5.1：回合动作「决策入参」单源推导（无状态纯函数；与 FFI/服务端同一实现）。
///
/// 入参 `{"sideOrDirection":"my|enemy|c2s|s2c|","kind":"cast|switch|damage|faint|magic|forced_switch",
/// "isTrait":bool,"describe":"…"}`；出参 `{"side":"my|enemy|unknown",
/// "countsAsAction":bool,"counter":bool}`。语义 = protocol-wire golden 向量锁定的 FFI 基线
/// （`counter` 仅 cast 行派生 `!is_trait && contains("应对")`；**ADR-582 起
/// `cast + isTrait` 不计行动**——特性是自动行为，防开局入场特性凑齐 bothActed 收束出
/// 幽灵回合 1 导致整局回合 +1 错位）。`forced_switch` = ADR-582 §5 桥级单源化的
/// derive 桥**显式词汇**（TS 桥 `meta.forcedSwitch` 消歧后传入；记录字符串不含该词）。
/// 未知 kind 报错——调用方（TS 桥）自行回退旧文本判据，不猜。
#[wasm_bindgen]
pub fn round_assembly_derive_action(json: &str) -> Result<String, JsValue> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct DeriveInput {
        side_or_direction: String,
        kind: String,
        #[serde(default)]
        is_trait: bool,
        #[serde(default)]
        describe: String,
    }
    let input: DeriveInput =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("bad json: {e}")))?;
    let Some(kind) = RoundActionKind::parse(&input.kind) else {
        return Err(JsValue::from_str(&format!("unknown kind: {}", input.kind)));
    };
    let (side, counts_as_action, counter) = protocol_wire::round_assembly::derive_round_action_input(
        &input.side_or_direction,
        kind,
        input.is_trait,
        &input.describe,
    );
    serde_json::to_string(&serde_json::json!({
        "side": side,
        "countsAsAction": counts_as_action,
        "counter": counter,
    }))
    .map_err(|e| JsValue::from_str(&format!("encode: {e}")))
}

// ── 识别模板（掩码 NCC 路径）——与 FFI 同构（L1-012；桌面走 wasm，Android 走 FFI） ──

/// 全局识别管线（与 FFI `PIPELINE` 同职责：跨调用保持已加载模板）。
static RECOGNITION_PIPELINE: std::sync::OnceLock<
    std::sync::Mutex<battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline>,
> = std::sync::OnceLock::new();

fn recognition_pipeline() -> &'static std::sync::Mutex<
    battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline,
> {
    RECOGNITION_PIPELINE.get_or_init(|| {
        std::sync::Mutex::new(
            battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline::new(),
        )
    })
}

/// 加载**基础掩码模板**（`head-templates_template_index.json` + `head-templates_templates.bin`）。
///
/// 与 FFI `init_masked_templates` 语义一致：成功即置 `use_masked=true`（识别走掩码 NCC 路径），
/// 失败保持 false 且不崩溃（退回同源/phash 路径，B10 语义）。
/// 返回加载条数（0 = 失败或空）。
#[wasm_bindgen]
pub fn init_masked_templates(index_json: &str, bin_data: &[u8]) -> u32 {
    let mut pipeline = recognition_pipeline()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match pipeline.load_masked_templates_from_bytes(index_json, bin_data) {
        Ok(count) => {
            pipeline.set_use_masked(true);
            count as u32
        }
        Err(_) => 0,
    }
}

/// **合并附加样本索引**（识别域训练闭环 M3 产物 `head-templates_template_extra_v*.json|bin`）。
///
/// 与 FFI `init_extra_masked_templates` 同构：基础索引不动，附加条目追加为额外同源模板；
/// **缺 `colorFingerprint` 的条目跳过**（不拿近似值污染粗筛，L1-019）；任一失败 ⇒ 返回 0，
/// 已加载的基础索引用不受影响（安全降级）。返回合并条数。
#[wasm_bindgen]
pub fn init_extra_masked_templates(index_json: &str, bin_data: &[u8]) -> u32 {
    let mut pipeline = recognition_pipeline()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match pipeline.merge_masked_templates_from_bytes(index_json, bin_data) {
        Ok((merged, _skipped)) => merged as u32,
        Err(_) => 0,
    }
}

/// **加载同源头像模板**（`head_template_index.json` + `head_templates.bin`）。
///
/// 与 FFI `init_templates` 同构（L1-012 同形）：掩码池之外的**同源池**（48×48 灰度）
/// 与掩码池共同构成 `match_avatar_masked` 的候选来源；未加载时该池为空——不报错，
/// 但召回面收窄。返回加载条数（0 = 失败或空）。
#[wasm_bindgen]
pub fn init_templates(index_json: &str, bin_data: &[u8]) -> u32 {
    let mut pipeline = recognition_pipeline()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match pipeline.load_templates_from_bytes(index_json, bin_data) {
        Ok(count) => count as u32,
        Err(_) => 0,
    }
}

/// 识别管线就绪状态（诊断面）：`{"maskedCount":N,"sameSourceCount":N,"headBigCount":N,"useMasked":bool}`。
///
/// 供桌面端在「引擎是否真的加载到模板」上留痕——**避免「调了 init 没生效」被静默吞掉**
/// （识别域反复踩过的假阳性：只看接线、不看载荷）。
#[wasm_bindgen]
pub fn recognition_engine_status() -> String {
    let pipeline = recognition_pipeline()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    serde_json::json!({
        "maskedCount": pipeline.masked_templates.len(),
        "sameSourceCount": pipeline.same_source_templates.len(),
        "headBigCount": pipeline.head_big_templates.len(),
        "useMasked": pipeline.use_masked,
    })
    .to_string()
}

/// **整队识别（V2 · 桌面入口）**：与 Android 生产 `recognize_lineup_v2`（UniFFI）**同实现**。
///
/// 入参差异（绑定层成因，非语义分叉，L1-012 同形）：
/// UniFFI 收 `Vec<Record>`；wasm-bindgen 不收结构体，故 ROI 区域拆成
/// 「**元数据 JSON** + **像素扁平缓冲**」两件：
/// - [roi_meta_json]：数组，字段与 FFI `FfiRoiRegionInput` 一一对应，另加 `offset` / `length`
///   指向 [pixels] 内的 RGBA8888 子图（文本区域 `length=0` 即可），例如
///   `[{"id":"left_pet_1_avatar","width":60,"height":60,"screenX":100,"screenY":200,
///      "ocrText":null,"confidence":null,"offset":0,"length":14400}]`
/// - [pixels]：上述子图按 `offset` 拼接的 RGBA8888 字节（**一次拷贝**，避免逐区域
///   大数组 JSON 序列化，L1-015）。
/// - [my_json] / [enemy_json]：本局候选白名单，JSON 数组字符串，元素为 `[pet_name, form_name]`
///   二元组（与 FFI `set_recognition_whitelist` 的**同形同义**入参）；空串 = 该侧全量匹配。
///   此处**按调用传参**而非全局态——桌面同一 wasm 实例被多条链共用，全局白名单会让
///   上一局名单泄漏到下一局。
/// - [in_battle]：对局上下文门禁（结算分支仅在为真时采信，透传 `detect_with_regions`）。
///
/// 返回 `lineup_result_to_json` 契约 JSON（与 FFI 逐字段一致）；解析失败返回 `{"error":"..."}`。
#[wasm_bindgen]
pub fn recognize_lineup_v2(
    ocr_text: &str,
    roi_meta_json: &str,
    pixels: &[u8],
    my_json: &str,
    enemy_json: &str,
    in_battle: bool,
) -> String {
    use battle_ai::image_recognition::recognition_pipeline::{
        lineup_result_to_json, RecognitionWhitelist, RoiRegionInput,
    };

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RoiMeta {
        id: String,
        width: u32,
        height: u32,
        #[serde(default)]
        screen_x: u32,
        #[serde(default)]
        screen_y: u32,
        #[serde(default)]
        ocr_text: Option<String>,
        #[serde(default)]
        confidence: Option<f64>,
        #[serde(default)]
        offset: usize,
        #[serde(default)]
        length: usize,
    }

    let metas: Vec<RoiMeta> = match serde_json::from_str(roi_meta_json) {
        Ok(v) => v,
        Err(e) => return format!(r#"{{"error":"roi_meta_json 解析失败: {e}"}}"#),
    };
    let mut regions = Vec::with_capacity(metas.len());
    for m in &metas {
        let end = m.offset.saturating_add(m.length);
        let rgba = if m.length == 0 {
            Vec::new()
        } else if end <= pixels.len() {
            pixels[m.offset..end].to_vec()
        } else {
            // 越界 ⇒ 该区域像素缺失：显式留痕（不静默截断成半张图，L1-019）。
            eprintln!(
                "[loy_showdown_wasm::recognize_lineup_v2] 区域 {} 像素越界 offset={} length={} 缓冲={}",
                m.id,
                m.offset,
                m.length,
                pixels.len()
            );
            Vec::new()
        };
        regions.push(RoiRegionInput {
            id: m.id.clone(),
            rgba,
            width: m.width,
            height: m.height,
            screen_x: m.screen_x,
            screen_y: m.screen_y,
            ocr_text: m.ocr_text.clone(),
            confidence: m.confidence,
        });
    }

    // 白名单解析：与 FFI `set_recognition_whitelist` 同一口径（空串 = 不设限；
    // 任一侧非法 ⇒ 整体按全量匹配并留痕，不半设——半设会让「一侧全量一侧收窄」静默生效）。
    let parse_side = |s: &str| -> Result<Vec<(String, String)>, String> {
        if s.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str::<Vec<(String, String)>>(s).map_err(|e| e.to_string())
    };
    let whitelist = match (parse_side(my_json), parse_side(enemy_json)) {
        (Ok(my_team), Ok(enemy_team)) => RecognitionWhitelist { my_team, enemy_team },
        (my, enemy) => {
            let mut why = Vec::new();
            if let Err(e) = my {
                why.push(format!("my: {e}"));
            }
            if let Err(e) = enemy {
                why.push(format!("enemy: {e}"));
            }
            eprintln!(
                "[loy_showdown_wasm::recognize_lineup_v2] 白名单解析失败（整体按全量匹配）: {}",
                why.join("; ")
            );
            RecognitionWhitelist::default()
        }
    };
    let wl_ref = if whitelist.is_empty() {
        None
    } else {
        Some(&whitelist)
    };

    let pipeline = recognition_pipeline()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let result = pipeline.recognize_lineup_v2(&regions, ocr_text, wl_ref, in_battle);
    lineup_result_to_json(&result)
}

/// 开启一局本地对战。
///
/// [snap_json]：简化战斗快照 JSON（双方队伍，含六项属性/技能）。
/// [ai_grade]：AI 等级（"Free"/"Standard"/"Elite"）。
/// 返回初始状态 JSON（双方全量宠物 + 日志）。
#[wasm_bindgen]
pub fn battle_start(
    snap_json: &str,
    ai_grade: &str,
    ghost_json: Option<String>,
) -> Result<String, JsValue> {
    // ADR-306 W2：新局复位失同步守卫（降级不跨局）。
    desync_reset();
    battle_session::start(snap_json, ai_grade, ghost_json.as_deref())
        .map_err(|e| JsValue::from_str(&e))
}

/// 生成当前会话的 AI 军师建议（五区块 JSON；与 FFI `session_advice` 同名同义，L1-012）。
///
/// M2 2-2（ADR-044 D1/D2）：军师语义单源 battle-ai，Windows 浮窗④切消费本导出，
/// 取代原 TS 自组装五字段。契约（snake_case）：
/// `{turn, situation_summary, risk_alert, my_recommendation, enemy_prediction, tendency}`。
/// 无活动会话 / 已分胜负 → null。
///
/// **ADR-306 W2 门禁**：引擎已失同步并耗尽自愈 ⇒ 返回**停发载荷**
/// （`state=unavailable` + `reason=engine_desync`，与 ADR-263 技能面停发同结构），
/// 不再输出"看起来正常"的建议（禁止静默 null，也禁止把错位包装成可信）。
#[wasm_bindgen]
pub fn session_advice() -> Option<String> {
    if let Some(gate) = desync_advice_gate() {
        return Some(gate);
    }
    battle_session::advice()
}

/// ADR-460 D3：对当前会话的**当前决策点**打开后台搜索作业（只读快照，永不回写会话）。
///
/// 返回 JSON `{"job_id": N, "stop_payload": null}`：`job_id > 0` = 已打开；`job_id = 0` =
/// 未打开，`stop_payload` 为停发载荷（引擎失同步 / 技能面未校准）或 null（无活动会话 /
/// 已终局）。作业内**没有时间或迭代预算**——推进多少由宿主的 [`advisor_job_step`] 循环
/// 决定（P2 的后台宿主走这里；同步导出 [`session_advice`] 不经此处）。
///
/// **只打开不搜索**：打开后的第一个进度快照是空的（动作表要等首次 `step`）。种子不需要
/// 宿主给：Rust 从决策点指纹派生（`battle_ai::decision_seed`）。同一时刻只有一个在途
/// 作业——再次调用即覆盖上一个决策点的作业（旧 `job_id` 立即失效）。
#[wasm_bindgen]
pub fn advisor_job_start() -> String {
    let (job_id, stop_payload) = match desync_advice_gate() {
        Some(gate) => (0, Some(gate)),
        None => battle_session::advisor_job_start(),
    };
    serde_json::json!({ "job_id": job_id, "stop_payload": stop_payload }).to_string()
}

/// 主窗导出当前决策点的无损快照（postcard 二进制，发给搜索 Worker；ADR-460 P2）。
/// `None` = 无会话 / 当前不可搜索。快照只读——Worker 永不回写主窗。
#[wasm_bindgen]
pub fn advisor_session_snapshot_export() -> Option<Vec<u8>> {
    battle_session::advisor_session_snapshot_export()
}

/// Worker 侧：从无损快照打开军师作业（不经会话）；返回 JSON 同 [`advisor_job_start`]
/// （`{"job_id": N, "stop_payload": null}`）。`None` = 快照不可解码。
#[wasm_bindgen]
pub fn advisor_job_start_from_snapshot(bytes: &[u8]) -> Option<String> {
    battle_session::advisor_job_start_from_snapshot(bytes).map(|(job_id, stop_payload)| {
        serde_json::json!({ "job_id": job_id, "stop_payload": stop_payload }).to_string()
    })
}

/// 推进作业至多 `max_iters` 次迭代并返回进度 JSON（`iterations` / `my_simulations` /
/// `my_root_visits` / `my_actions[]` 等，不含战斗状态）；`null` = 作业不存在。
#[wasm_bindgen]
pub fn advisor_job_step(job_id: u32, max_iters: u32) -> Option<String> {
    battle_session::advisor_job_step(job_id, max_iters)
}

/// 作业进度 JSON（不推进）；`null` = 作业不存在。
#[wasm_bindgen]
pub fn advisor_job_progress(job_id: u32) -> Option<String> {
    battle_session::advisor_job_progress(job_id)
}

/// 由作业当前进度装配五区块建议 JSON（契约同 [`session_advice`]，另带 ADR-460 新增字段：
/// `actions` / `best_action_label` / `search_status` / `sufficiency` / `recommendation_ready`
/// 等；装配不推进搜索）。**装配不便宜**：混合策略区块要跑支付矩阵 rollout（默认态），
/// 宿主不要逐拍装配。`null` = 作业不存在。
#[wasm_bindgen]
pub fn advisor_job_assemble(job_id: u32) -> Option<String> {
    battle_session::advisor_job_assemble(job_id)
}

/// 置位停止令牌（决策点作废 / 对局结束 / 宿主关闭）；之后 `step` 不再推进。
/// 返回作业是否存在。
#[wasm_bindgen]
pub fn advisor_job_stop(job_id: u32) -> bool {
    battle_session::advisor_job_stop(job_id)
}

/// 丢弃作业并释放树内存。返回作业是否存在（已丢弃再调返回 false）。
#[wasm_bindgen]
pub fn advisor_job_drop(job_id: u32) -> bool {
    battle_session::advisor_job_drop(job_id)
}

// ══════════════════════════════════════════════
//  ADR-306 W2：引擎↔协议失同步守卫（与 FFI 同名同义，L1-012）
// ══════════════════════════════════════════════

fn desync_guard() -> &'static std::sync::Mutex<battle_core::desync_guard::DesyncGuard> {
    static G: std::sync::OnceLock<std::sync::Mutex<battle_core::desync_guard::DesyncGuard>> =
        std::sync::OnceLock::new();
    G.get_or_init(|| std::sync::Mutex::new(battle_core::desync_guard::DesyncGuard::new()))
}

/// 新局复位（`battle_start` 内单点调用；降级不跨局）。
pub(crate) fn desync_reset() {
    let mut g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    g.reset();
}

fn desync_advice_gate() -> Option<String> {
    let g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    if !g.is_degraded() {
        return None;
    }
    let d = g.last();
    Some(boundary_common::advisor::engine_desync_payload(
        d.map(|d| d.engine_turn).unwrap_or(0),
        d.map(|d| d.protocol_round).unwrap_or(0),
        d.map(|d| d.delta).unwrap_or(0),
        d.map(|d| d.heal_attempts).unwrap_or(0),
    ))
}

/// **回合收束点对账**（ADR-306 W2；Windows 由 TS 驱动回合，故为显式导出）。
///
/// 入参 = 协议收束回合号。返回结论 JSON：`{level, reason, engineTurn, protocolRound,
/// delta, healAttempts, lagStreak, degraded}`。同一回合重复调用会重复计数 `lagStreak`
/// ——调用方必须**每回合只调一次**（与 FFI `ingest_batch` 的去重同口径）。
#[wasm_bindgen]
pub fn battle_desync_observe(protocol_round: u32, now_usec: f64) -> String {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let engine_turn = {
        let guard = battle_session::session_lock();
        match guard.as_ref() {
            Some(s) => battle_session::desync_engine_turn_in(s),
            None => return "{}".to_string(),
        }
    };
    let mut g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    let at = if now_usec.is_finite() && now_usec > 0.0 { now_usec as u64 } else { 0 };
    // 2026-11-10：统一走「回合收束点」入口（引擎 turn = 下一回合指针 vs 协议最后收束回合，
    // 差 1 是口径差不是失同步）。判定仍是 Rust 单点。
    match serde_json::to_string(&g.observe_round_close(engine_turn, protocol_round as i64, at)) {
        Ok(json) => json,
        Err(_) => "{}".to_string(),
    }
}

/// 失同步守卫快照（含最近 16 条留痕；面板 / sessionTrace 诊断）。
#[wasm_bindgen]
pub fn battle_desync_json() -> String {
    let g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    g.snapshot_json()
}


/// 本回合**合法动作全集**（JSON 信封；`actions` 为空 = 无会话）。
///
/// **契约 v2（ADR-298 D4-1）**：返回 `{turn, state_fingerprint, actions:[...]}`，
/// 不再是裸数组。消费端必须把 `turn + state_fingerprint` 与 `advice`（
/// `ActionRecommendationOut.turn/state_fingerprint`）比对——**不一致 = 两者不是
/// 同一决策点，丢弃建议并显示「待重算」**，不得沿用旧快照（DBT-ML-014 / ADR-298 D4）。
///
/// **身份层键（ADR-474 批次 2 / issue #187）**：信封另带 `identity_fingerprint`
/// （身份层：谁在场 / 谁活着 / 谁阵亡 / 回合推进；hp / energy / 冷却属修订层，校正
/// **不改**本键）。消费端优先用它判定建议是否属于当前决策点：仅修订层变化时沿用建议、
/// 只刷新展示数值；`identity_fingerprint` 不一致才丢弃建议。
///
/// 与 FFI `battle_legal_actions_json` 同名同义（L1-012），语义单源 = 引擎
/// `battle_core::engine::LegalActionGenerator`（经 `battle_ai::deep_advisor::legal_actions`
/// 投影）。技能索引空间 = `runtime_skills`（携带 → 聚能 → 授予技能），明/暗选择技能
/// 展开为两个变体；合法性闸（冷却、能量门槛、蓄力锁定、禁足、随机精灵限制、槽位禁用、
/// 防御共享锁定、眩晕）全部由引擎裁定。
///
/// `actions` 每行：`{action_id,label,energy_cost,note,is_forced_switch,affordable}`。
/// 仅做 JSON 化与 `affordable` 提示，**不裁剪/不改语义**；消费端按
/// CORR-UI-020 分阶段（共鸣/换人/技能/等待）呈现，不做完整序列排序。
#[wasm_bindgen]
pub fn battle_legal_actions_json(side_idx: u8) -> String {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    let Some(sess) = guard.as_ref() else {
        return r#"{"turn":null,"state_fingerprint":null,"identity_fingerprint":null,"actions":[]}"#.to_string();
    };
    legal_actions_json_in(sess, side_idx)
}

/// 本回合合法动作全集（ADR-329 1b 显式入参；只读）。
fn legal_actions_json_in(sess: &battle_session::SessionState, side_idx: u8) -> String {
    let side = usize::from(side_idx).min(1);
    let decision_turn = Some(sess.state.turn);
    let decision_fp = Some(battle_ai::deep_advisor::state_fingerprint(&sess.state));
    // 身份层指纹（issue #187）：只含谁在场/谁活着/谁阵亡，hp/energy/冷却校正不改值。
    let decision_identity_fp = Some(battle_ai::deep_advisor::identity_fingerprint(&sess.state));
    let energy = sess
        .state
        .sides
        .get(side)
        .and_then(|s| s.pets.get(s.current_idx))
        .map(|p| p.energy)
        .unwrap_or(0);
    // ADR-263 D4：技能面可信度随行动下发——未校准（推测面）时面板必须标
    // 「引擎推演，不代表已携带」，不得让用户把池内技当成实际携带。
    let face_calibrated = sess
        .state
        .sides
        .get(side)
        .and_then(|s| s.pets.get(s.current_idx))
        .map(|p| p.skill_face_calibrated())
        .unwrap_or(false);
    let rows: Vec<serde_json::Value> = battle_ai::deep_advisor::legal_actions(&sess.state, side)
        .into_iter()
        .map(|a| {
            // ★ 2026-11-13 局8：**能耗口径统一到 effective**。
            // 合法性闸（legal_action_generator）用 effective，但动作行此前展示/判定都用
            // 图鉴基础值 ⇒ 减耗到 0 的技能仍被标「能量不足 7」（实机冲撞）。
            // 这里用与闸同源的 `preview_effective_energy_cost` 覆盖，二者从此不可能不一致。
            let eff_cost = a
                .skill_index
                .map(|idx| {
                    battle_core::engine::skill_phase_resolver::SkillPhaseResolver::preview_effective_energy_cost(
                        &sess.state, &sess.engine, side, idx,
                    )
                })
                .unwrap_or(a.energy_cost);
            serde_json::json!({
                "action_id": a.action_id,
                "label": a.label,
                "energy_cost": eff_cost,
                "note": a.note,
                "is_forced_switch": a.is_forced_switch,
                "affordable": energy >= eff_cost,
                "skill_face_calibrated": face_calibrated,
                // 批 1（ADR-353）：训练槽位（action_slot v1，61 槽）——引擎单源投影，
                // 消费端禁止从 action_id 反解（L1-016/L1-018）。None = 不在 v1 槽表
                //（Wait/越界：样本保留、训练侧弃用，L1-019）。
                "slot": a.slot,
            })
        })
        .collect();
    serde_json::to_string(&serde_json::json!({
        "turn": decision_turn,
        "state_fingerprint": decision_fp,
        "identity_fingerprint": decision_identity_fp,
        "actions": rows,
    }))
    .unwrap_or_else(|_| r#"{"turn":null,"state_fingerprint":null,"identity_fingerprint":null,"actions":[]}"#.to_string())
}

/// 决策点指纹投影（只读诊断；ADR-474 D8）。
///
/// 返回 `{turn, state_fingerprint, identity_fingerprint, fields:[{key,value},…]}`：`fields`
/// 是指纹输入的逐字段可读形式（各项 `value` 按序拼接 = 指纹输入），与
/// `battle_legal_actions_json` 的 `turn / state_fingerprint` 同一口径（各自取会话锁：跨两次
/// 调用的一致以中间没有状态变化为前提）。`identity_fingerprint` = 身份层键
/// （谁在场/谁活着/谁阵亡），hp/energy/冷却校正不改它（ADR-474 批次 2 / issue #187）。
/// 调用方把它留到下一个
/// 决策点，交给 [`battle_fingerprint_diff_json`] 即可得出两个指纹之间**哪几项变了**。
/// 无会话 ⇒ `{turn:null, state_fingerprint:null, identity_fingerprint:null, fields:[]}`。
#[wasm_bindgen]
pub fn battle_state_projection_json() -> String {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」。
    let guard = battle_session::session_lock();
    let Some(sess) = guard.as_ref() else {
        return r#"{"turn":null,"state_fingerprint":null,"identity_fingerprint":null,"fields":[]}"#.to_string();
    };
    state_projection_json_in(sess)
}

/// 指纹投影的会话级实现（ADR-329 1b 显式入参；只读）。
fn state_projection_json_in(sess: &battle_session::SessionState) -> String {
    let fields = battle_ai::deep_advisor::state_fingerprint_fields(&sess.state);
    serde_json::to_string(&serde_json::json!({
        "turn": sess.state.turn,
        "state_fingerprint": battle_ai::deep_advisor::fingerprint_of_fields(&fields),
        "identity_fingerprint": battle_ai::deep_advisor::identity_fingerprint(&sess.state),
        "fields": fields,
    }))
    .unwrap_or_else(|_| r#"{"turn":null,"state_fingerprint":null,"identity_fingerprint":null,"fields":[]}"#.to_string())
}

/// `battle_fingerprint_diff_json` 入参（上一份投影的 `fields`）的项数上限。
/// 自产投影一局约几十项（6v6 不到 100 项），1024 留足余量；超过按坏入参拒绝，
/// 不让调用方传入的任意大小数据进入会话锁。
/// RM-LINEUP-007 B：我方队卡剧本 → 浮窗计划线视图（纯逻辑在 `battle-ai::team_plan`）。
///
/// [my_gamescript] = 开局冻结的 `team_gamescript/v1` 原始 JSON；
/// [observed_actions_json] = 主窗从协议回合账本投影的我方动作数组
/// `[{kind,text,skill_id?,switch_to_name?}]`。
/// 返回 [`battle_ai::team_plan::PlanLineView`] JSON；空串/无步骤 ⇒ `"null"`。
/// 只用于展示（计划线/偏离提示），不写回任何真值字段、不影响建议/合法集。
#[wasm_bindgen]
pub fn team_plan_line_json(my_gamescript: &str, observed_actions_json: &str) -> String {
    let observed: Vec<battle_ai::team_plan::ObservedPlanAction> =
        serde_json::from_str(observed_actions_json).unwrap_or_default();
    match battle_ai::team_plan::plan_line_view(my_gamescript, &observed) {
        Some(view) => serde_json::to_string(&view).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    }
}

/// RM-LINEUP-007 B：把当前计划步搜索偏置提示写入会话（主窗在开作业/导出快照前调用）。
///
/// 输入同 [`team_plan_line_json`]（冻结的 `team_gamescript/v1` + 我方协议动作账本）；
/// 纯逻辑在 `battle_ai::team_plan::plan_prior_hint` 单源，与计划线共享推进状态机。
/// 只写会话的诊断/搜索提示字段，不改引擎状态/真值/合法集；无剧本、解析失败、
/// 已完成或偏离中 ⇒ 清空提示（不偏置）。返回 JSON 状态供宿主留痕：
/// `{status: no_session|invalid_observed|none|applied, stepIndex?, actions?, warnings?}`。
/// RM-AI-031：confidence 由里程碑实时证据驱动（折叠器未挂 = default 证据，行为同旧）。
#[wasm_bindgen]
pub fn advisor_set_plan_prior(my_gamescript: &str, observed_actions_json: &str) -> String {
    let observed: Vec<battle_ai::team_plan::ObservedPlanAction> =
        match serde_json::from_str(observed_actions_json) {
            Ok(v) => v,
            Err(_) => return r#"{"status":"invalid_observed"}"#.to_string(),
        };
    let Ok(mut guard) = battle_session::session().lock() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    let Some(sess) = guard.as_mut() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    // RM-AI-031：剧本启用（非空）且词表已装而折叠器未挂 ⇒ 组装里程碑折叠器；
    // 剧本清空 ⇒ 折叠器一并丢弃（重新启用从空重建，不继承旧局累积）。
    let script_enabled = !my_gamescript.trim().is_empty();
    if !script_enabled {
        sess.plan_adapter = None;
    } else if sess.plan_adapter.is_none() {
        if let (Some(vocab), Some(bindings)) =
            (sess.goal_vocab.clone(), sess.goal_bindings.clone())
        {
            let (members, opponents) =
                self_play::gamescript_event_adapter::cluster_spaces_from_state(&sess.state);
            // skill_refs 可空（Cast 折叠占位计数；parser 不消费 Cast.skill）。
            sess.plan_adapter = Some(self_play::gamescript_event_adapter::EngineEventAdapter::new(
                vocab,
                bindings,
                members,
                opponents,
                std::collections::HashMap::new(),
            ));
            sess.plan_adapter
                .as_mut()
                .expect("刚组装")
                .ingest(&sess.state, &sess.state.events);
        }
    } else {
        // 已挂：补喂自上次以来的事件增量（幂等游标）。
        sess.plan_adapter
            .as_mut()
            .expect("已挂")
            .ingest(&sess.state, &sess.state.events);
    }
    let evidence = battle_session::plan_milestone_evidence(sess, my_gamescript, &observed);
    let hint = battle_ai::team_plan::plan_prior_hint_with_evidence(my_gamescript, &observed, &evidence);
    // RM-AI-031 呈现路：确定性重规划建议（建议非动作；无触发 None ⇒ JSON null）。
    let replan = battle_ai::team_plan::replan_advice(my_gamescript, &observed, &evidence);
    let status = match &hint {
        Some(h) => {
            sess.plan_prior_hint = Some(h.clone());
            serde_json::json!({
                "status": "applied",
                "stepIndex": h.step_index,
                "goal": h.goal,
                "actions": h.actions.len(),
                "warnings": h.warnings,
                // ADR-591 D2：剧本先验置信度（0..=1；plan_prior_slots 按此缩放槽位偏置）。
                "confidence": h.confidence,
                // RM-AI-031：里程碑实时证据（折叠器未挂 = 全零，行为同旧）。
                "milestonesCompleted": evidence.milestones_completed,
                "milestonesLost": evidence.milestones_lost,
                // RM-AI-031：条件矛盾因子（纯阵容静态 when × 已揭示 False；additive）。
                "conditionContradicted": evidence.condition_contradicted,
                // RM-AI-031 呈现路：确定性重规划建议（additive）。
                "replanAdvice": replan,
                // RM-AI-031 剩余：回合窗估计（eta_rounds_est 首片；引擎杀线快照，
                // 显式 estimate=true 非真值；additive）。
                "etaRoundsEst": battle_ai::goal_layer::estimate_rounds_window(&sess.state, 0),
            })
        }
        None => {
            sess.plan_prior_hint = None;
            serde_json::json!({"status": "none"})
        }
    };
    status.to_string()
}

/// RM-AI-031：goal 词表 + 效果绑定注入（宿主开局/装剧本前喂一次；种子单源 =
/// `assets/seed_data/gamescript_goal_vocab.json` / `gamescript_effect_bindings.json`，
/// 形态同 `install_usage_priors` 宿主注入先例）。已有注入再调用 ⇒ 覆盖并丢弃旧折叠器
/// （词表变了，旧 parser 状态失效——重新启用剧本时从空重建）。
/// 返回 JSON：`{status: no_session|invalid_vocab|invalid_bindings|applied}`。
#[wasm_bindgen]
pub fn advisor_load_goal_vocab(vocab_json: &str, bindings_json: &str) -> String {
    let vocab: battle_core::gamescript::GoalVocabFile = match serde_json::from_str(vocab_json) {
        Ok(v) => v,
        Err(_) => return r#"{"status":"invalid_vocab"}"#.to_string(),
    };
    let bindings: battle_core::gamescript::EffectBindings =
        match serde_json::from_str(bindings_json) {
            Ok(v) => v,
            Err(_) => return r#"{"status":"invalid_bindings"}"#.to_string(),
        };
    let Ok(mut guard) = battle_session::session().lock() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    let Some(sess) = guard.as_mut() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    sess.goal_vocab = Some(vocab);
    sess.goal_bindings = Some(bindings);
    // 词表变更 ⇒ 折叠器失效丢弃（剧本下次 set_plan_prior 时按新词表重建）。
    sess.plan_adapter = None;
    serde_json::json!({"status": "applied"}).to_string()
}

/// S2 首片：设置根层计划先验配置（权重/启用开关；来源固定 Plan）。
///
/// 缺省不调用时 = 权重 0.2 + 启用 + 来源 Plan（与历史逐值一致）。只改配置字段，
/// 不写真值/不限制合法集；`advisor_set_plan_prior` 仍负责写入当前计划步提示。
/// 配置在作业打开时采样烘进搜索机体；作业打开后 set 不影响在途作业，下次
/// `advisor_job_start` 生效。
/// 返回 JSON：`{status: applied|invalid_weight|no_session, weight?, enabled?}`。
#[wasm_bindgen]
pub fn advisor_set_plan_prior_config(weight: f64, enabled: bool) -> String {
    if !weight.is_finite() || weight < 0.0 {
        return r#"{"status":"invalid_weight"}"#.to_string();
    }
    let Ok(mut guard) = battle_session::session().lock() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    let Some(sess) = guard.as_mut() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    sess.plan_prior_config = battle_ai::mcts_agent::PlanPriorConfig {
        weight,
        enabled,
        source: battle_ai::mcts_agent::PlanPriorSource::Plan,
    };
    serde_json::json!({
        "status": "applied",
        "weight": weight,
        "enabled": enabled,
    })
    .to_string()
}

/// ADR-584 P1 后段切片：均衡安全底展示块会话配置（`equity_floor/v1`，默认关）。
///
/// 入参 = `(enabled, budget, min_samples)`：`budget` 夹到 [0,1]（非有限 ⇒ 拒绝），
/// `min_samples` = 门控最少观测样本数。返回 JSON 状态供宿主留痕
/// `{status: no_session|invalid_config|applied, enabled?, budget?, min_samples?}`。
///
/// 时序语义（同 `advisor_set_plan_prior` 先例）：只写会话字段，**作业打开/快照导出时
/// 采样克隆**——打开作业后再调用本 setter **不影响在途作业**；下一次打开才生效。
/// 启用时建立跨回合观测累积上下文（由 `record_enemy_action` 每回合喂敌方指令动作）；
/// 已启用再调用则只更新配置、保留已累积观测；关闭则丢弃上下文（重新启用从空观测开始）。
/// 展示数据、无决策权：不改引擎状态/真值/合法集/建议排序。
#[wasm_bindgen]
pub fn advisor_set_equity_floor(enabled: bool, budget: f64, min_samples: u32) -> String {
    if !budget.is_finite() {
        return r#"{"status":"invalid_config"}"#.to_string();
    }
    let Ok(mut guard) = battle_session::session().lock() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    let Some(sess) = guard.as_mut() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    if enabled {
        match sess.equity_floor.as_mut() {
            Some(ctx) => ctx.set_config(budget, min_samples),
            None => {
                sess.equity_floor = Some(battle_ai::equity_floor::EquityFloorCtx::new(
                    budget,
                    min_samples,
                ))
            }
        }
        let cfg = sess
            .equity_floor
            .as_ref()
            .map(|c| c.config())
            .unwrap_or_default();
        serde_json::json!({
            "status": "applied",
            "enabled": true,
            "budget": cfg.budget,
            "min_samples": cfg.min_samples,
        })
        .to_string()
    } else {
        sess.equity_floor = None;
        serde_json::json!({
            "status": "applied",
            "enabled": false,
            "budget": budget.clamp(0.0, 1.0),
            "min_samples": min_samples,
        })
        .to_string()
    }
}

/// ADR-590：对手倾向有界剥削会话配置（`bounded_exploit/v1`，**会话默认开**——用户
/// 2026-12-30 拍板「决策默认开」；本 setter 是调参/回滚开关）。
///
/// 入参 = `(enabled, budget, min_samples)`：`budget` 夹到 [0,1]（非有限 ⇒ 拒绝），
/// `min_samples` = 置信门控最少观测样本数。返回 JSON 状态供宿主留痕
/// `{status: no_session|invalid_config|applied, enabled?, budget?, min_samples?}`。
///
/// 时序语义（同 `advisor_set_equity_floor` 先例）：只写会话字段，**作业打开/快照导出
/// 时采样克隆**——打开作业后再调用本 setter **不影响在途作业**；下一次打开才生效。
/// 双保险：预算刹车（最终策略 exploitability ≤ ε）+ 置信门控（n < min_samples ⇒
/// 偏移归零）；`enabled=false` 丢弃上下文（重新启用从空观测开始，新局自动复位默认开）。
#[wasm_bindgen]
pub fn advisor_set_bounded_exploit(enabled: bool, budget: f64, min_samples: u32) -> String {
    if !budget.is_finite() {
        return r#"{"status":"invalid_config"}"#.to_string();
    }
    let Ok(mut guard) = battle_session::session().lock() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    let Some(sess) = guard.as_mut() else {
        return r#"{"status":"no_session"}"#.to_string();
    };
    if enabled {
        match sess.bounded_exploit.as_mut() {
            Some(ctx) => ctx.set_config(budget, min_samples),
            None => {
                sess.bounded_exploit =
                    Some(battle_ai::bounded_exploit::BoundedExploitCtx::with_config(
                        battle_ai::bounded_exploit::BoundedExploitSessionConfig::from_setter(
                            budget, min_samples,
                        ),
                    ))
            }
        }
        let cfg = sess
            .bounded_exploit
            .as_ref()
            .map(|c| c.config())
            .unwrap_or_default();
        serde_json::json!({
            "status": "applied",
            "enabled": true,
            "budget": cfg.budget,
            "min_samples": cfg.min_samples,
        })
        .to_string()
    } else {
        sess.bounded_exploit = None;
        serde_json::json!({
            "status": "applied",
            "enabled": false,
            "budget": budget.clamp(0.0, 1.0),
            "min_samples": min_samples,
        })
        .to_string()
    }
}

const MAX_FINGERPRINT_DIFF_FIELDS: usize = 1024;

/// 两份指纹投影的差异：**当前会话状态** vs 调用方留存的上一份投影（只读诊断；ADR-474 D8）。
///
/// [prev_fields_json] = 上一次 [`battle_state_projection_json`] 返回里的 `fields` 数组
/// 序列化后的字符串。返回 `{ok, turn, prev_fingerprint, state_fingerprint,
/// changed:[{key,from,to},…]}`；`from / to` 为 null 表示该键只在其中一份投影里出现。
/// 入参不是合法的投影数组 ⇒ `{ok:false, error:"invalid_input", detail}`；无会话 ⇒
/// `{ok:false, error:"no_session"}`。两种失败都不猜、不静默吞。
/// 入参项数超过 [`MAX_FINGERPRINT_DIFF_FIELDS`] 按 `invalid_input` 拒绝；对入参的哈希与
/// 差异计算在会话锁之外（锁内只取当前会话的 `turn + 投影` 快照）。
#[wasm_bindgen]
pub fn battle_fingerprint_diff_json(prev_fields_json: &str) -> String {
    // 入参解析与尺寸校验留在取会话锁之前（bad json / 无会话的文案与先后保持）。
    let prev: Vec<battle_ai::deep_advisor::FingerprintField> =
        match serde_json::from_str(prev_fields_json) {
            Ok(v) => v,
            Err(e) => {
                return serde_json::json!({
                    "ok": false,
                    "error": "invalid_input",
                    "detail": e.to_string(),
                })
                .to_string()
            }
        };
    if prev.len() > MAX_FINGERPRINT_DIFF_FIELDS {
        return serde_json::json!({
            "ok": false,
            "error": "invalid_input",
            "detail": format!(
                "{} fields，超过上限 {}",
                prev.len(),
                MAX_FINGERPRINT_DIFF_FIELDS
            ),
        })
        .to_string();
    }
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」。
    // 锁内只取快照，随即释放锁；调用方入参的哈希与差异计算在锁外做。
    let cur = {
        let guard = battle_session::session_lock();
        let Some(sess) = guard.as_ref() else {
            return serde_json::json!({ "ok": false, "error": "no_session" }).to_string();
        };
        let snapshot = fingerprint_diff_snapshot(sess);
        drop(guard);
        snapshot
    };
    fingerprint_diff_json_from(&cur, &prev)
}

/// 指纹差异的会话级快照（ADR-329 1b 显式入参；只读，调用方持会话锁）。
///
/// 只取 `(turn, 当前投影)`；对入参与投影的哈希 / 差异计算留给锁外的
/// [`fingerprint_diff_json_from`]（入参由调用方提供，可能较大，不占锁）。
fn fingerprint_diff_snapshot(
    sess: &battle_session::SessionState,
) -> (i32, Vec<battle_ai::deep_advisor::FingerprintField>) {
    (
        sess.state.turn,
        battle_ai::deep_advisor::state_fingerprint_fields(&sess.state),
    )
}

/// 指纹差异的锁外实现（ADR-329 1b 显式入参；只读）。
/// 返回 JSON 形态与字段顺序与旧实现逐字段相同。
fn fingerprint_diff_json_from(
    cur: &(i32, Vec<battle_ai::deep_advisor::FingerprintField>),
    prev: &[battle_ai::deep_advisor::FingerprintField],
) -> String {
    let (turn, fields) = cur;
    serde_json::json!({
        "ok": true,
        "turn": turn,
        "prev_fingerprint": battle_ai::deep_advisor::fingerprint_of_fields(prev),
        "state_fingerprint": battle_ai::deep_advisor::fingerprint_of_fields(fields),
        "changed": battle_ai::deep_advisor::fingerprint_diff(prev, fields),
    })
    .to_string()
}

/// 批 1（ADR-353）· 实时决策样本快照：一次调用原子取「特征 + 合法候选集」。
///
/// 为什么不分别调 `encode_state_features` + `battle_legal_actions_json`：两次调用之间
/// 会话可能被协议帧推进 ⇒ 特征与候选**不是同一决策点**（ADR-298 D4 同款问题）。本导出
/// 单锁单读；`turn + state_fingerprint` 与 `battle_legal_actions_json` / `session_advice`
/// 同一坐标系——消费端（decisionSampler.ts）拿它作样本观测面，可与军师建议按指纹对账。
///
/// 返回 JSON：`{ok, turn, state_fingerprint, encoder_version, features_base64,
/// features_dim, candidates:[legal 行（含 slot）]}`。`features_base64` = f64 LE 字节序
/// base64（与 `encode_state_features` 契约一致，字节序封闭）；`candidates` 行与
/// `battle_legal_actions_json` 完全同构（含 `slot`）。无活动会话 → `{ok:false}`。
#[wasm_bindgen]
pub fn battle_decision_capture_json(side_idx: u8) -> String {
    let guard = battle_session::session_lock();
    let Some(sess) = guard.as_ref() else {
        return r#"{"ok":false,"reason":"no_session"}"#.to_string();
    };
    decision_capture_json_in(sess, side_idx)
}

/// ADR-329 1b 显式入参版（只读；`battle_decision_capture_json` 的实现体）。
fn decision_capture_json_in(sess: &battle_session::SessionState, side_idx: u8) -> String {
    let side = usize::from(side_idx).min(1);
    // v5 冻结口径（ADR-070 R2）——与 battle_session::encode_state_features_in 同一编码器
    // 同一 side 语义；不经过 base64 空串回落（本导出在锁内直接编码，无「无会话」分支）。
    let features = battle_ai::state_encoder::StateEncoder.encode_snapshot_v5(&sess.state, side);
    let features_dim = features.len();
    let mut bytes = Vec::with_capacity(features.len() * 8);
    for v in features {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    let features_base64 = {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(bytes.as_slice())
    };
    let legal_raw = legal_actions_json_in(sess, side_idx);
    let legal: serde_json::Value = serde_json::from_str(&legal_raw)
        .unwrap_or_else(|_| serde_json::json!({"turn": null, "state_fingerprint": null, "actions": []}));
    serde_json::to_string(&serde_json::json!({
        "ok": true,
        "turn": legal.get("turn").cloned().unwrap_or(serde_json::Value::Null),
        "state_fingerprint": legal
            .get("state_fingerprint")
            .cloned()
            .unwrap_or(serde_json::Value::Null),
        "encoder_version": battle_core::state_encoder::StateEncoder::K_ENCODER_VERSION_V5,
        "features_base64": features_base64,
        "features_dim": features_dim,
        "candidates": legal.get("actions").cloned().unwrap_or(serde_json::json!([])),
    }))
    .unwrap_or_else(|_| r#"{"ok":false,"reason":"serialize_failed"}"#.to_string())
}

/// ADR-244 D2：阵亡/脱离补位候选（「换谁上」建议）。
/// JSON：`{available, side, deadPet, source, note, candidates:[{pet,petIndex,hpPct,speed,fainted,placeholder,winRate}]}`；
/// `available=false` = 当前不需要补位（无会话 / 已分胜负 / 非我方待决策）。
#[wasm_bindgen]
pub fn session_switch_options() -> String {
    battle_session::switch_options()
}

/// ADR-244 D4②：牺牲计划（换 A 送掉 → 强制阵亡接 B）。`null` = 不适用。
#[wasm_bindgen]
pub fn session_sacrifice_plans() -> String {
    battle_session::sacrifice_plans()
}

// ══════════════════════════════════════════════
//  ADR-071 S1：LLM 军师上下文组装（advisor_context）
// ══════════════════════════════════════════════

/// [`advisor_context`] 的 JS 入参（2026-10-04 下沉 battle-ai 双端单源后的薄壳别名；
/// 结构体本体与组装逻辑见 `battle_ai::advisor_context_request`，FFI 经 JSON 通道消费同款）。
use battle_ai::advisor_context_request::AdvisorContextRequestInput as AdvisorContextInput;

/// 生成当前会话的 LLM 军师讲解上下文（ADR-071 S1 · 讲解档）。
///
/// 从 wasm 引擎会话态直接提取 A/B/C/D/F 块（与 `session_advice` 同侧，无跨窗
/// 问题），组装 [`battle_ai::llm_context`] 文档：`{ schema_version, chain, mode,
/// g_prompt_version, blocks, system_prompt, user_prompt, stats }`。前端将
/// `system_prompt` / `user_prompt` 直接送 BYOK 链（前缀稳定吃 prompt caching）。
/// 无活动会话 → Err。
#[wasm_bindgen]
pub fn advisor_context(input: JsValue) -> Result<JsValue, JsValue> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let inp: AdvisorContextInput = from_js(input)?;
    // 深度档伤害预览：preview 函数内部自持会话锁——必须先于本函数的锁调用，
    // 否则 wasm 单线程互斥量递归加锁即 panic（不可重入）。
    let deep_preview = if inp.mode == "deep" {
        battle_session::preview_skill_damages(0)
    } else {
        String::new()
    };
    // 敌方侧预览（K 段 [4..8] 对齐）：同样自持会话锁，必须先于下方锁调用
    let enemy_preview = if inp.mode == "deep" {
        battle_session::preview_skill_damages(1)
    } else {
        String::new()
    };
    let guard = battle_session::session_lock();
    let sess = guard
        .as_ref()
        .ok_or_else(|| JsValue::from_str("无活动战斗会话（先 battle_start）"))?;
    advisor_context_in(sess, &inp, &deep_preview, &enemy_preview)
}

/// LLM 军师上下文组装（ADR-329 1b 显式入参；只读）。
fn advisor_context_in(
    sess: &battle_session::SessionState,
    inp: &AdvisorContextInput,
    deep_preview: &str,
    enemy_preview: &str,
) -> Result<JsValue, JsValue> {
    // ADR-263：军师上下文（LLM 讲解/深度档）同一硬闸——推测面不得进入决策输入，
    // 否则 LLM 会按图鉴前 7 推荐本局没带的技（与 session_advice 同源原则）。
    if boundary_common::advisor::skill_face_uncalibrated_payload(&sess.state).is_some() {
        return Err(JsValue::from_str(
            "技能面未校准：本局尚未拿到我方出战宠的携带技能，军师上下文已停发（不推荐未携带技能）",
        ));
    }
    // ADR-459 P2-1：技能回合态真值缺口 ⇒ LLM 讲解/深度档不得以不完整状态生成建议。
    if boundary_common::advisor::state_incomplete_payload(&sess.state, &sess.skill_runtime_truth)
        .is_some()
    {
        return Err(JsValue::from_str(
            "本决策点状态不完整（缺少重锚字段），军师上下文已停发——不补齐不推荐",
        ));
    }
    // ADR-459 P1-2：引擎与协议失同步（自愈耗尽）时 explain / deep 都不得继续生成建议。
    if desync_advice_gate().is_some() {
        return Err(JsValue::from_str("引擎与协议回合失同步：军师上下文已停发"));
    }
    let mut req = battle_ai::advisor_context_request::build_session_request_with_engine(
        &sess.state,
        &sess.engine,
        &sess.battle_log,
        &sess.enemy_model,
        inp,
        deep_preview,
        enemy_preview,
    );
    // ADR-487 Batch C：附加只读信念快照（公开观测可见性；旧调用方缺省不渲染）。
    let cfg = boundary_common::advisor::advisor_belief_host_config();
    let empty = std::collections::BTreeMap::new();
    let opp_slots = sess.observed_skill_slots.get(1).unwrap_or(&empty);
    let revision = battle_session::observe_decision_revision(sess);
    // ADR-504：与建议/作业同口径——仅信念配置启用时携带观测候选约束（未启用 ⇒ 空，
    // 保持旧宽区间快照字节一致）。
    let observed_stat_candidates = if cfg.enabled {
        sess.observed_stat_candidates(1)
    } else {
        Vec::new()
    };
    req.belief_snapshot = Some(boundary_common::advisor::advisor_context_belief_snapshot(
        &sess.state,
        0,
        &sess.enemy_model,
        opp_slots,
        &observed_stat_candidates,
        cfg.visibility_policy,
        &battle_session::advisor_engine_rev(),
        revision,
        None,
    ));
    let doc = battle_ai::llm_context::build_context(&req);
    to_js(&doc)
}

/// 深度参与决策校验（ADR-071 S3 · D2）：LLM 原始输出 → action_id 合法性校验 →
/// 合法采纳 / 回落引擎首选（解析失败、非法动作），并产出 DPO 偏好记录。
///
/// 返回 `{ status, final_action, record }`；无活动会话 → Err。
/// [engine_pick]：引擎首选 action_id（如 `use_skill:0`；None 回退合法集首项）。
/// [enemy_config_source]：同 [`advisor_context`]——用于偏好记录 `has_seed_default`
/// provenance 标记（近似样本不进 gold，L1-019）。
#[wasm_bindgen]
pub fn deep_decision_validate(
    llm_output: &str,
    engine_pick: Option<String>,
    enemy_config_source: String,
) -> Result<JsValue, JsValue> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    let sess = guard
        .as_ref()
        .ok_or_else(|| JsValue::from_str("无活动战斗会话（先 battle_start）"))?;
    deep_decision_validate_in(sess, llm_output, engine_pick.as_deref(), &enemy_config_source)
}

/// 深度决策校验（ADR-329 1b 显式入参；只读）。
fn deep_decision_validate_in(
    sess: &battle_session::SessionState,
    llm_output: &str,
    engine_pick: Option<&str>,
    enemy_config_source: &str,
) -> Result<JsValue, JsValue> {
    let legal = battle_ai::deep_advisor::legal_actions(&sess.state, 0);
    let has_seed_default = enemy_config_source != "protocol";
    // ADR-107：决策时刻状态指纹（DPO 样本可追溯锚，随 record 透出）。
    let fingerprint = battle_ai::deep_advisor::state_fingerprint(&sess.state);
    let (status, record) = battle_ai::deep_advisor::validate_deep_decision(
        llm_output,
        &legal,
        engine_pick,
        has_seed_default,
        Some(&fingerprint),
    );
    let final_action = record.final_action.clone();
    let status_str = match status {
        battle_ai::deep_advisor::DecisionStatus::Accepted => "accepted",
        battle_ai::deep_advisor::DecisionStatus::Fallback => "fallback",
    };
    // json_compatible 序列化（2026-10-04 修复）：`serde_wasm_bindgen::to_value` 默认把
    // `json!` Map 序列化成 JS Map（Object.keys 空、字段访问恒 undefined）——Web 端
    // verdict.status/final_action/record 此前从未真正读到（ADR-071 同型坑复发）。
    to_js_json(serde_json::json!({
        "status": status_str,
        "final_action": final_action,
        "record": record,
    }))
}


/// 提交玩家动作并执行一回合（AI 侧由 MCTS 决策）。
///
/// [action_json]：`{"type":"use_skill","skill_index":0}` / `{"type":"switch_pet","pet_index":1}`
/// / `{"type":"resonance_only"}`。返回回合结果 JSON。
#[wasm_bindgen]
pub fn battle_step(player_action_json: &str) -> Result<String, JsValue> {
    battle_session::step(player_action_json).map_err(|e| JsValue::from_str(&e))
}

/// 双方手动互搏：提交双方动作并执行一回合。
///
/// [side0_action_json] / [side1_action_json]：动作 JSON（同 [battle_step] 格式）。
/// 返回回合结果 JSON：`{ turn, sides, winner, log, finished }`。
#[wasm_bindgen]
pub fn battle_step_both(
    side0_action_json: &str,
    side1_action_json: &str,
) -> Result<String, JsValue> {
    battle_session::step_both(side0_action_json, side1_action_json)
        .map_err(|e| JsValue::from_str(&e))
}

// ── 对手价值网（ADR-179：AI 对手 MCTS 叶评估；bytes 加载 = wasm 无文件系统路径） ──
//
// 红线同 FFI：仅挂对局 AI（side 1）搜索；玩家供建议/预测路径不挂全知网（ADR-140）。
static OPPONENT_VALUE_NET: std::sync::OnceLock<
    std::sync::Mutex<Option<battle_ai::value_network::StateValueEvaluator>>,
> = std::sync::OnceLock::new();

pub(crate) fn clone_opponent_value_net() -> Option<battle_ai::value_network::StateValueEvaluator> {
    let m = OPPONENT_VALUE_NET.get_or_init(|| std::sync::Mutex::new(None));
    match m.lock() {
        Ok(g) => g.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

/// 加载 AI 对手 MCTS 叶评估价值网（`Uint8Array` = 单文件内联权重 ONNX；
/// 3008 维全零试跑守卫，omniscient/类型占位口径与训练同源）。
/// 返回 true = 挂载成功；重复调用 = 覆盖旧网。玩家供建议路径不受影响。
#[wasm_bindgen]
pub fn opponent_value_net_load_bytes(bytes: &[u8]) -> bool {
    let client = match battle_ai::value_network::TractValueNetClient::load_from_bytes_checked(
        bytes,
        battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
    ) {
        Ok(c) => c,
        Err(_) => return false,
    };
    let ve = battle_ai::value_network::StateValueEvaluator::new(Box::new(client), None)
        .with_features_mode(battle_ai::value_network::ValueNetFeatureMode::Omniscient);
    let m = OPPONENT_VALUE_NET.get_or_init(|| std::sync::Mutex::new(None));
    match m.lock() {
        Ok(mut g) => *g = Some(ve),
        Err(poisoned) => *poisoned.into_inner() = Some(ve),
    }
    true
}

/// 卸载对手价值网（对局 AI 回退纯 rollout 叶评估）。返回 true = 已卸载。
#[wasm_bindgen]
pub fn opponent_value_net_clear() -> bool {
    let m = OPPONENT_VALUE_NET.get_or_init(|| std::sync::Mutex::new(None));
    match m.lock() {
        Ok(mut g) => *g = None,
        Err(poisoned) => *poisoned.into_inner() = None,
    }
    true
}

/// 当前是否已挂载（供 UI 呈现 AI 增强状态）。
#[wasm_bindgen]
pub fn opponent_value_net_loaded() -> bool {
    clone_opponent_value_net().is_some()
}

// ── 军师价值网（ADR-179 §八/A+B：玩家侧建议——**observed 口径**，红线合规） ──
//
// 两岗两网（ADR-175 岗位分离）：**格子岗** = post-action 语义 cell-net（nash 覆盖层
// 格子估值）；**叶岗** = decision-point 语义 student（我方建议/敌方预测 MCTS 叶估值）。
// 二者均为 observed 训练口径，evaluate_state 走 Observed 模式 + 曝光快照（SessionState
// .reveals）。任一缺失 = 该岗回退旧行为（格子→rollout；叶→随机 rollout）。
static ADVISOR_CELL_NET: std::sync::OnceLock<
    std::sync::Mutex<Option<battle_ai::value_network::StateValueEvaluator>>,
> = std::sync::OnceLock::new();
static ADVISOR_LEAF_NET: std::sync::OnceLock<
    std::sync::Mutex<Option<battle_ai::value_network::StateValueEvaluator>>,
> = std::sync::OnceLock::new();
/// ADR-469 D3：上次军师价值网加载失败的 Err 串（单槽，读后清空）。
///
/// 为什么需要：`advisor_cell/leaf_net_load_bytes` 只回 bool，Rust 侧 tract 解析失败 /
/// 3008 维守卫失败的具体原因此前被丢弃 ⇒ Worker 侧只能看到 false（双静默），无法定位
/// （L1-019）。失败时把 Err 串写入本槽，前端经 `advisor_net_last_error()` 取走。
static ADVISOR_NET_LAST_ERROR: std::sync::OnceLock<std::sync::Mutex<Option<String>>> =
    std::sync::OnceLock::new();

fn advisor_net_error_slot() -> std::sync::MutexGuard<'static, Option<String>> {
    let m = ADVISOR_NET_LAST_ERROR.get_or_init(|| std::sync::Mutex::new(None));
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn advisor_net_slot(
    slot: &'static std::sync::OnceLock<std::sync::Mutex<Option<battle_ai::value_network::StateValueEvaluator>>>,
) -> std::sync::MutexGuard<'static, Option<battle_ai::value_network::StateValueEvaluator>> {
    let m = slot.get_or_init(|| std::sync::Mutex::new(None));
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

pub(crate) fn clone_advisor_cell_net() -> Option<battle_ai::value_network::StateValueEvaluator> {
    advisor_net_slot(&ADVISOR_CELL_NET).clone()
}

pub(crate) fn clone_advisor_leaf_net() -> Option<battle_ai::value_network::StateValueEvaluator> {
    advisor_net_slot(&ADVISOR_LEAF_NET).clone()
}

fn load_advisor_net_into(
    slot: &'static std::sync::OnceLock<std::sync::Mutex<Option<battle_ai::value_network::StateValueEvaluator>>>,
    bytes: &[u8],
) -> bool {
    let client = match battle_ai::value_network::TractValueNetClient::load_from_bytes_checked(
        bytes,
        battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
    ) {
        Ok(c) => c,
        Err(e) => {
            // ADR-469 D3：失败原因留痕（前端 read-after-false 取走），不再静默丢弃。
            *advisor_net_error_slot() = Some(e);
            return false;
        }
    };
    // Observed 口径（红线）：曝光快照驱动哨兵滤镜，与 features_observed 训练同源。
    let ve = battle_ai::value_network::StateValueEvaluator::new(Box::new(client), None)
        .with_features_mode(battle_ai::value_network::ValueNetFeatureMode::Observed);
    *advisor_net_slot(slot) = Some(ve);
    // 成功即清旧报错：避免上一次失败的串被下一次无关失败读数误读（陈旧原因比无原因更坏）。
    *advisor_net_error_slot() = None;
    true
}

/// 加载军师**格子岗** observed cell-net（`Uint8Array` 单文件 ONNX；3008 守卫）。
/// post-action 语义（MC 回报）——治换人估值虚高（ADR-179 A）。
#[wasm_bindgen]
pub fn advisor_cell_net_load_bytes(bytes: &[u8]) -> bool {
    load_advisor_net_into(&ADVISOR_CELL_NET, bytes)
}

/// 卸载军师格子网（覆盖层回退 rollout 格子）。
#[wasm_bindgen]
pub fn advisor_cell_net_clear() -> bool {
    *advisor_net_slot(&ADVISOR_CELL_NET) = None;
    true
}

/// 军师格子网是否已挂载。
#[wasm_bindgen]
pub fn advisor_cell_net_loaded() -> bool {
    clone_advisor_cell_net().is_some()
}

/// 加载军师**叶岗** observed student（`Uint8Array` 单文件 ONNX；3008 守卫）。
/// decision-point 语义（Nash 根值）——治随机 rollout 换人 artifact（ADR-179 B）。
#[wasm_bindgen]
pub fn advisor_leaf_net_load_bytes(bytes: &[u8]) -> bool {
    load_advisor_net_into(&ADVISOR_LEAF_NET, bytes)
}

/// 卸载军师叶网（搜索回退随机 rollout 叶评估）。
#[wasm_bindgen]
pub fn advisor_leaf_net_clear() -> bool {
    *advisor_net_slot(&ADVISOR_LEAF_NET) = None;
    true
}

/// 军师叶网是否已挂载。
#[wasm_bindgen]
pub fn advisor_leaf_net_loaded() -> bool {
    clone_advisor_leaf_net().is_some()
}

/// 读取并清空上次军师价值网（格子/叶）加载失败的 Rust 侧错误串（ADR-469 D3）。
///
/// **取走语义**：返回即清空槽位；无失败记录时返回空串。前端在
/// `advisor_cell/leaf_net_load_bytes` 返回 false 后立刻调用，把 tract 解析失败 /
/// 3008 维守卫失败的具体原因带进 Worker ready 载荷（L1-019：失败不得静默）。
#[wasm_bindgen]
pub fn advisor_net_last_error() -> String {
    advisor_net_error_slot().take().unwrap_or_default()
}

/// 2026-10-20（F-145）：**回合准备**（引擎 1.5–1.9：复活/变形/传动前特性/技能传动/伤害预计算）。
///
/// 从 `battle_step_both` 拆出，供驱动层在**回合开始**调用——传动结果与实战同拍上屏
///（旧实现只在收束后 step 内执行 ⇒ 传动慢一回合）。幂等：同一回合重复调用返回快照。
/// 会话未建 → 错误（调用方忽略即可）；暂停（阵亡待选）→ 返回 pending 快照，resolve 后重调。
#[wasm_bindgen]
pub fn battle_prepare_turn() -> Result<String, JsValue> {
    battle_session::prepare_turn().map_err(|e| JsValue::from_str(&e))
}

/// 当前会话快照（ADR-082 手动记录模式）：truth 注入（血量/阵亡/出战位）只改会话
/// 内部态、不产生新快照——前端注入后调本导出刷新视图（快照与真值同步）。
/// 无活动会话 → null。
#[wasm_bindgen]
pub fn battle_current_snapshot() -> Option<String> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    current_snapshot_in(guard.as_ref()?)
}

/// 当前会话快照（ADR-329 1b 显式入参；与老快照同口径 `finish_json`）。
fn current_snapshot_in(sess: &battle_session::SessionState) -> Option<String> {
    Some(battle_session::finish_json(sess))
}

/// ADR-452 D10：**无状态**先手规则查询（天气键 → `normal` / `reversed`）。
///
/// 不依赖对局会话（引擎关闭/未播种时仍可判天气规则修正）；未知/未建模天气键返回
/// `unknown`（调用方诚实降级，不静默当 normal）。与 `state_json.first_move_rule` 同源
/// （`Weather::first_move_rule`，L1-016）。
#[wasm_bindgen]
pub fn battle_rule_first_move(weather_key: &str) -> String {
    match battle_core::models::battle_state::Weather::from_key(weather_key) {
        Some(w) => w.first_move_rule().to_string(),
        None => "unknown".to_string(),
    }
}

/// 监督台 C 段（设计稿 §2.2 · 2026-10-08）：读引擎推演的**场面字段状态**——
/// 天气(+剩余回合) / 双方每只精灵的冻结层数·能量·印记 / 队伍 pos/neg 印记。
/// 只读纯查询（wasm/FFI 对称，L1-012）；推演值 ≠ 游戏内精确值，监督台标「引擎⚙」
/// 徽章由人工裁决（override 写回走 D 段 `battle_override_state`，本函数不写状态）。
/// 无活动会话 → null。
#[wasm_bindgen]
pub fn battle_read_field_state() -> Option<String> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    read_field_state_in(guard.as_ref()?)
}

/// 场面字段状态（ADR-329 1b 显式入参；只读纯查询）。
fn read_field_state_in(sess: &battle_session::SessionState) -> Option<String> {
    let st = &sess.state;
    use serde_json::json;
    let side_json = |side_idx: usize| {
        let side = &st.sides[side_idx];
        json!({
            "currentIdx": side.current_idx,
            "marks": {
                "pos": side.pos_mark.as_ref().map(|m| format!("{:?}x{}", m.r#type, m.stacks)),
                "neg": side.neg_mark.as_ref().map(|m| format!("{:?}x{}", m.r#type, m.stacks)),
            },
            "pets": side.pets.iter().map(|p| {
                let freeze: i32 = p.status_effects.iter()
                    .filter(|s| s.r#type == battle_core::models::status_effect::StatusType::Freeze)
                    .map(|s| s.stacks).sum();
                // F-52：增益/减益列表（非 Freeze 的状态效果——引擎按规则推演的「结果」，
                // 用户口径：修正「发生了什么」，增益这类结果应由引擎推出、面板呈现）。
                // 2026-10-18：补 `p.buffs`（能力等级/吸血等 BuffKey 表）——旧实现只读
                // status_effects ⇒ 注入的吸血 buff 在面板完全不显示；文本走 battle-core
                // 单源 `stat_buff_display_text`（三端禁自行换算，L1-016/L1-018）。
                let mut buffs: Vec<String> = p.status_effects.iter()
                    .filter(|s| s.r#type != battle_core::models::status_effect::StatusType::Freeze)
                    .map(|s| if s.stacks != 1 { format!("{:?}x{}", s.r#type, s.stacks) } else { format!("{:?}", s.r#type) })
                    .collect();
                let buff_chips: Vec<serde_json::Value> = p
                    .buffs
                    .iter()
                    .map(|(k, e)| {
                        let text = battle_core::models::snapshot::stat_buff_display_text(k, e);
                        buffs.push(text.clone());
                        serde_json::json!({
                            "key": battle_core::models::snapshot::buff_key_str(k),
                            "text": text,
                            "stacks": e.stacks,
                        })
                    })
                    .collect();
                json!({
                    "name": p.spec.name,
                    "hp": p.current_hp,
                    "hpMax": p.max_hp,
                    "energy": p.energy,
                    "energyCap": p.energy_cap,
                    "freeze": freeze,
                    "buffs": buffs,
                    "buffChips": buff_chips,
                    "fainted": p.fainted,
                    "placeholder": p.is_placeholder,
                    // ADR-451 D3：技能剩余冷却（引擎 `skill_cooldowns` 直出，键=技能名；
                    // 只带 >0 项，空表 = 无冷却）。消费端据此灰显，不本地推断。
                    "cooldowns": p.skill_cooldowns.iter()
                        .filter(|(_, v)| **v > 0)
                        .map(|(k, v)| (k.clone(), *v))
                        .collect::<std::collections::BTreeMap<_, _>>(),
                    // 静态面板 CD（技能表 `self_cooldown`；0 = 无；用于「冷却上限」展示）。
                    "selfCooldowns": p.spec.skills.iter()
                        .filter(|s| s.self_cooldown > 0)
                        .map(|s| (s.name.clone(), s.self_cooldown))
                        .collect::<std::collections::BTreeMap<_, _>>(),
                })
            }).collect::<Vec<_>>(),
        })
    };
    Some(
        json!({
            "turn": st.turn,
            "weather": format!("{:?}", st.weather),
            "weatherTurns": st.weather_turns,
            "sides": [side_json(0), side_json(1)],
        })
        .to_string(),
    )
}

/// 2026-10-19（用户口径）：回合末毒伤 → **毒层反推**探针。
///
/// 引擎回合末中毒公式（`turn_end_phase_resolver::apply_poison_damage`）：
/// `floor(maxHp × 3% × 层数) × 属性克制 × 偏振减免`，印记与状态各自独立 tick
///（可叠加；复方汤剂等特性增加 tick 次数）。本探针返回单层伤害与实际引擎层数，
/// 供主窗按协议 et=4 毒伤行反推「毒印记 + 中毒」合计层数（协议未给层数时）。
///
/// 返回 JSON：`{ maxHp, typeModifier, damageModifier, perLayerDamage, totalTicks,
/// markStacks, statusStacks, inferredLayers }`；无会话/非法侧 → None。
#[wasm_bindgen]
pub fn battle_poison_probe(side: &str, damage: i32) -> Option<String> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    poison_probe_in(guard.as_ref()?, side, damage)
}

/// 毒层反推探针（ADR-329 1b 显式入参；只读）。
fn poison_probe_in(
    sess: &battle_session::SessionState,
    side: &str,
    damage: i32,
) -> Option<String> {
    let st = &sess.state;
    let home = st.home_side_idx.unwrap_or(0).min(1);
    let side_idx = if side == "enemy" { 1 - home } else { home };
    if side_idx >= st.sides.len() {
        return None;
    }
    let pet = st.sides[side_idx].current_pet();
    let max_hp = pet.max_hp.max(0);
    // 不因刚被毒死而早退：致死 tick 同样需要反推层数（max_hp/类型仍在会话里）。
    if max_hp <= 0 {
        return None;
    }
    let type_modifier = (sess.engine.type_resolver)("poison", &pet.spec.types);
    let modifier = sess.engine.ability_hooks.get_incoming_damage_modifier(
        st,
        side_idx,
        "poison",
        battle_core::abilities::ability_hooks::DamageSource::StatusTick,
        0,
    );
    // 每层基础伤害（与引擎同式：floor(maxHp×3%) 再乘克制/减免后 floor）。
    let base = (max_hp as f64 * 0.03).floor() as i32;
    let per_layer = ((base as f64) * type_modifier * modifier).floor() as i32;
    let extra_ticks = sess
        .engine
        .ability_hooks
        .get_poison_tick_extra_count(st, side_idx)
        .max(0);
    let total_ticks = 1 + extra_ticks;
    let denom = per_layer.saturating_mul(total_ticks);
    let inferred = if denom > 0 && damage > 0 {
        (damage as f64 / denom as f64).round().max(0.0) as i32
    } else {
        0
    };
    let mark_stacks = st.sides[side_idx].stacks_of(battle_core::models::team_mark::MarkType::Poison);
    let status_stacks = pet
        .status_stacks(battle_core::models::status_effect::StatusType::Poison);
    Some(
        serde_json::json!({
            "maxHp": max_hp,
            "typeModifier": type_modifier,
            "damageModifier": modifier,
            "perLayerDamage": per_layer,
            "totalTicks": total_ticks,
            "markStacks": mark_stacks,
            "statusStacks": status_stacks,
            "inferredLayers": inferred,
        })
        .to_string(),
    )
}

/// ADR-456 P0：状态结算预览（只读）。
///
/// 给定某侧当前在场精灵 + 显式状态层数（协议真值覆盖），返回本回合末
/// DoT 逐项伤害 / 合计 / 冻结死线 / 雪天 +2 / 免疫来源。**不写回任何状态**
///（ADR-452 E 层）。`stacks_json` 为 `StatusStacksInput`（camelCase，字段可缺省）；
/// 坏 JSON ⇒ `{"ok":false,"reason":"bad_stacks_json"}`（不 panic）。无会话 ⇒ None。
///
/// 实现单点 = `battle_core::status_preview::preview_status_settlement`
///（公式复用引擎回合末 tick 单点，预览侧不复制公式）。
#[wasm_bindgen]
pub fn battle_status_settlement(side: &str, stacks_json: Option<String>) -> Option<String> {
    let guard = battle_session::session_lock();
    status_settlement_in(guard.as_ref()?, side, stacks_json.as_deref())
}

/// 状态结算预览（ADR-329 1b 显式入参；只读）。
fn status_settlement_in(
    sess: &battle_session::SessionState,
    side: &str,
    stacks_json: Option<&str>,
) -> Option<String> {
    let st = &sess.state;
    let home = st.home_side_idx.unwrap_or(0).min(1);
    let side_idx = if side == "enemy" { 1 - home } else { home };
    let input = match stacks_json {
        Some(raw) => match serde_json::from_str::<battle_core::status_preview::StatusStacksInput>(
            raw,
        ) {
            Ok(value) => Some(value),
            Err(_) => return Some(r#"{"ok":false,"reason":"bad_stacks_json"}"#.to_string()),
        },
        None => None,
    };
    let preview =
        battle_core::status_preview::preview_status_settlement(st, &sess.engine, side_idx, input);
    serde_json::to_string(&preview).ok()
}

/// 2026-10-19（用户口径）：**传动/号位面板**探针（含替补）。
///
/// 返回某侧某只精灵的 4 技号位现状 + 位置相关加成 + 后续 3 回合基础传动预览：
/// - `order`：当前号位顺序（`skill_slot_order`，0 基技能下标）；替补 = 上场时的初始序；
/// - `skills[]`：按号位排列——基础威力/能耗、传动值、位置固定威力加成、永久威力/能耗修正、
///   号位预估威力/能耗（公式 = floor(base×mult) + 永久威力 + 位置加成；**不含特性/能力等级**）；
/// - `previewOrders` / `previewNames`：按基础传动算法推演的第 1..3 回合号位（不包含
///   特性锁定/覆写——UI 标注「基础预览」）。
///
/// 通过克隆状态并把 current_idx 指向目标宠实现替补查询（只读，不改会话）。
///
/// 实现单点 = `boundary_common::skill_board`（2026-11-07 起；与 FFI
/// `skill_board_json` 同名同义，Android 由此获得同一份数据）。
#[wasm_bindgen]
pub fn battle_skill_board(side: &str, pet_idx: usize) -> Option<String> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    skill_board_in(guard.as_ref()?, side, pet_idx)
}

/// 号位/传动面板探针（ADR-329 1b 显式入参；只读）。
fn skill_board_in(
    sess: &battle_session::SessionState,
    side: &str,
    pet_idx: usize,
) -> Option<String> {
    let home = sess.state.home_side_idx.unwrap_or(0).min(1);
    let side_idx = if side == "enemy" { 1 - home } else { home };
    let view = boundary_common::skill_board::skill_board(
        &sess.state,
        &sess.engine,
        side_idx,
        pet_idx,
    )?;
    serde_json::to_string(&view).ok()
}

/// **传动（技能槽轮换）模拟**（ADR-335；与 FFI `transmission_simulate_json` 同名同义）。
///
/// 输入 JSON：`{initialValues:[…], skillNames:[…], maxRounds:5, lockedSlots:[…],
/// overrides:{pos:val}}`（见 `boundary_common::transmission::TransmissionSimulateInput`）。
/// 输出 JSON：`{"ok":true,"simulation":{initialState,roundStates,lastChangedRound}}`
/// 或 `{"ok":false,"error":"…"}`（不 panic；客户端据此显式降级）。
///
/// 实现单点 = `boundary_common::transmission`（复用引擎
/// `transmission_calculator::apply_transmission`，**不复制算法**）。工具页此前各持一份
/// 本地实现，且边界行为与引擎不一致（全槽传动值 > 0 时引擎整体轮换、本地判「不动」）；
/// 2026-11-10 用户裁定以引擎为准，本导出即唯一入口。
#[wasm_bindgen]
pub fn battle_transmission_simulate(input_json: &str) -> String {
    boundary_common::transmission::simulate_json(input_json)
}

/// **触发进化之力（首领化）**——「确认即变形」入口（用户 2026-11-11 口径）。
///
/// 与"提交技能时顺带触发"不同：确认后**立即**首领化，之后照常选技能。
/// 返回 `true` = 分支进化（已挂 `pending_evolution_direction`，需再调
/// `battleResolveEvolution` 选方向）；`false` = 已直接变形或失败（日志已记）。
///
/// 逻辑单点 = `BattleEngine::activate_evolution_power`（与共鸣阶段同源）。
#[wasm_bindgen]
pub fn battle_activate_evolution_power(side_idx: u32) -> bool {
    let mut guard = battle_session::session_lock();
    let Some(sess) = guard.as_mut() else {
        return false;
    };
    let side = (side_idx as usize).min(1);
    sess.engine.activate_evolution_power(&mut sess.state, side)
}

/// **对局验收 scorecard**（A1~A10；与 FFI `acceptance_score_json` 同名同义）。
///
/// 入参/出参见 `boundary_common::acceptance`；`denominator == 0` ⇒ `unknown`/
/// `not_applicable`，绝不显示达标（L1-019）。解析失败 ⇒ `{"error":"invalid_input"}`。
#[wasm_bindgen]
pub fn acceptance_score(input_json: &str) -> String {
    match serde_json::from_str::<boundary_common::acceptance::AcceptanceInput>(input_json) {
        Ok(input) => serde_json::to_string(&boundary_common::acceptance::evaluate(&input))
            .unwrap_or_else(|_| r#"{"error":"serialize_failed"}"#.to_string()),
        Err(e) => {
            // wasm 侧无 stderr 语义：把原因带回调用端（显式失败）。
            format!(r#"{{"error":"invalid_input","detail":{}}}"#, serde_json::json!(e.to_string()))
        }
    }
}

/// **防御候选解析**（面板用；Rust 单点 `panel_content::resolve_defense_candidates`）。
///
/// 入参 JSON：`{"source":"protocol|observed|engine|learnset|usage|imported|none",
/// "actual":[{name,category,type,reduction,counter?,count?,share?}],
/// "pool":[{…}],"assumeExact":false}`。
/// 出参 JSON：`{"candidates":[{name,type,reduction,counter?,count,share,observed,prefill}],
/// "exact":bool,"label":"<机读 kind>"}`。
///
/// **本导出是 L1-016 的收敛入口**：此前 Windows 在 TS `resolveDefenseCandidates`
/// 自行实现同一套合并/排序/截断（Rust 侧 2026-11-08 L0 批已单点并有单测）。
/// 渲染层**禁止**再排序/截断/去重，也**禁止**把 `label` 的机读 kind 在本层译成中文
/// （文案归各端资源，L1-007）。
#[wasm_bindgen]
pub fn battle_resolve_defense_candidates(input_json: &str) -> String {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Input {
        #[serde(default)]
        source: String,
        #[serde(default)]
        actual: Vec<boundary_common::panel_content::DefenseCandidateInput>,
        #[serde(default)]
        pool: Vec<boundary_common::panel_content::DefenseCandidateInput>,
        #[serde(default)]
        assume_exact: bool,
    }
    match serde_json::from_str::<Input>(input_json) {
        Ok(input) => {
            let res = boundary_common::panel_content::resolve_defense_candidates(
                boundary_common::panel_content::SkillFaceSource::parse(&input.source),
                &input.actual,
                &input.pool,
                input.assume_exact,
            );
            serde_json::to_string(&res)
                .unwrap_or_else(|_| r#"{"error":"serialize_failed"}"#.to_string())
        }
        Err(e) => format!(
            r#"{{"error":"invalid_input","detail":{}}}"#,
            serde_json::json!(e.to_string())
        ),
    }
}

/// **受击威胁表**（面板用 KO 回合表；与 FFI `threat_ko_rows_json` 同名同义）。
///
/// 入参 `items_json` = 引擎伤害预览行（`[{name,damage,hpPercentMin,hpPercentMax}]`）；
/// `my_hp` = 受击方**当前** HP（`null`/≤0 = 未知 ⇒ 不发明区间与 KO 回合）。
///
/// 出参 = `[{name,damage,min,max,hpPctMin,hpPctMax,koTurns}]`，已按伤害降序截断前 4。
/// **两端禁止再排序/截断/换单位**（L1-016）；与军师的
/// `battle_rank_enemy_skill_candidates`（三段威胁分）语义不同，勿混用。
///
/// 2026-11-08 新增（ADR-316 D3）：此前 Windows 在 TS `buildThreatTable` 自行实现同一算法
/// （与 Rust 单点构成第三份实现），本导出即其收敛入口。
#[wasm_bindgen]
pub fn battle_threat_ko_rows(items_json: &str, my_hp: Option<i32>) -> String {
    match serde_json::from_str::<Vec<boundary_common::panel_content::ThreatPreviewItem>>(
        items_json,
    ) {
        Ok(items) => serde_json::to_string(&boundary_common::panel_content::threat_ko_rows(
            &items, my_hp,
        ))
        .unwrap_or_else(|_| "[]".to_string()),
        Err(e) => {
            // wasm 侧无 stderr 语义：显式失败带回原因（调用端按空表降级，不补 0）。
            format!(
                r#"{{"error":"invalid_input","detail":{}}}"#,
                serde_json::json!(e.to_string())
            )
        }
    }
}

/// **面板呈现快照**（`panel_snapshot/v2`；与 FFI `panel_snapshot_json` 同名同义）。
///
/// ADR-351 P3 Batch A：Windows 助手引擎会话在主窗 wasm（`@web/wasm/battleCore`），
/// src-tauri 不持有 live 会话 ⇒ Windows 消费 PanelSnapshot v2 必须由主窗 TS 经
/// 本导出装配（core/wasm 此前零 panel_truth 引用，本导出即其唯一 WASM 入口）。
///
/// 入参 = 采集层已抽出的事实（`PanelInput` 契约 JSON，camelCase）：v2 新增输入全部
/// 可选带默认，v1 形态的旧调用 JSON 原样可解析（§6.2 向后兼容）。
/// 出参 = `PanelSnapshot` JSON（每字段 `{value, source, reason}` 三态；v1 字段行为
/// 逐字不变）。**UI 只允许渲染本快照，禁止再自行合并各源**（L1-003 / L1-016）。
///
/// 失败语义（wasm 侧无 stderr，与 `battle_threat_ko_rows` 同惯例）：
/// 解析失败 ⇒ `{"error":"invalid_input","detail":…}`（调用端按「模型不可用」降级，
/// 不回落裸 OCR）；序列化失败 ⇒ `{"error":"serialize_failed"}`。
#[wasm_bindgen]
pub fn battle_panel_snapshot(input_json: &str) -> String {
    match serde_json::from_str::<protocol_wire::panel_truth::PanelInput>(input_json) {
        Ok(input) => serde_json::to_string(&protocol_wire::panel_truth::build(&input))
            .unwrap_or_else(|_| r#"{"error":"serialize_failed"}"#.to_string()),
        Err(e) => format!(
            r#"{{"error":"invalid_input","detail":{}}}"#,
            serde_json::json!(e.to_string())
        ),
    }
}

/// **愿力冲击变体事实**（与 FFI `wish_strike_fact_json` 同名同义）。
///
/// 只出事实不出标签：`dam_type` → 系别名由消费层类型表映射（L1-007）。
/// 返回 `{"kind":"core"|"counter","damType":N}`；非变体 ⇒ `None`。
#[wasm_bindgen]
pub fn battle_wish_strike_fact(skill_id: u32) -> Option<String> {
    let id = u64::from(skill_id);
    if let Some(dam_type) = protocol_wire::battle_creatures::wish_strike_dam_type(id) {
        return Some(format!(r#"{{"kind":"core","damType":{dam_type}}}"#));
    }
    protocol_wire::battle_creatures::wish_strike_counter_dam_type(id)
        .map(|dam_type| format!(r#"{{"kind":"counter","damType":{dam_type}}}"#))
}

/// 监督台 D 段（设计稿 §2.3 · 2026-10-08）：**人工修正写回**——半手动裁决的唯一写入口。
///
/// [json]：部分更新（缺席字段不动）：
/// `{ "weather": "Snow", "weatherTurns": 3,
///    "pets": [ {"side":0,"index":2,"hp":120,"energy":3,"freeze":2}, … ] }`
/// - weather/weatherTurns：天气与剩余回合（None 解析为清除天气）；
/// - pet.hp：钳 0..max_hp；pet.energy：钳 0..energy_cap；
/// - pet.freeze：**设总层数**（增层追加 Freeze 状态 / 清零移除全部 Freeze）。
/// 成功返回新状态 JSON（与 `battle_read_field_state` 同构）；无会话/坏 JSON → Err。
/// 推演值被人工校准后引擎**继续按规则跑**（修正=校准初值，非接管演算）。
#[wasm_bindgen]
pub fn battle_override_state(json: &str) -> Result<String, JsValue> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    // 入参解析留在取会话之前（bad json / 无会话的文案与先后均保持）。
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("bad json: {e}")))?;
    let mut guard = battle_session::session_lock();
    let sess = guard
        .as_mut()
        .ok_or_else(|| JsValue::from_str("No battle started"))?;
    Ok(battle_override_state_in(sess, &v))
}

/// 场面人工校准写回（ADR-329 1b 显式入参；与老导出同构回执）。
fn battle_override_state_in(sess: &mut battle_session::SessionState, v: &serde_json::Value) -> String {
    let st = &mut sess.state;
    if let Some(w) = v.get("weather").and_then(|x| x.as_str()) {
        st.weather = match w {
            "Snow" => battle_core::models::battle_state::Weather::Snow,
            "Sandstorm" => battle_core::models::battle_state::Weather::Sandstorm,
            "Rain" => battle_core::models::battle_state::Weather::Rain,
            "Thunder" => battle_core::models::battle_state::Weather::Thunder,
            // E5（ADR-206 D6）：霞光梦境此前写回会静默落成 None。
            "Dreamland" | "dreamland" => battle_core::models::battle_state::Weather::Dreamland,
            _ => battle_core::models::battle_state::Weather::None,
        };
        if let Some(t) = v.get("weatherTurns").and_then(|x| x.as_i64()) {
            st.weather_turns = t.max(0) as i32;
        }
    }
    // 2026-11-04（用户报障「合法动作里一直没愿力强化」）：**对局中补注共鸣魔法**。
    // 原因：共鸣魔法真值由协议 0x132c f35 / 0x131a 给出，**晚于**引擎播种
    //（播种在前、首帧观测在后）⇒ 旧路径只能靠「已导入队伍」的 magicId 猜，
    // 未带入时 `has_resonance_magic()` 恒 false，合法动作/伤害预估全程缺愿力。
    // 这里按协议名原位补写（次数按同一张表初始化；已消耗过则不复活次数）。
    if let Some(items) = v.get("resonance").and_then(|x| x.as_array()) {
        for it in items {
            let side_idx = it.get("side").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            let Some(name) = it.get("name").and_then(|x| x.as_str()).map(str::trim) else { continue };
            if name.is_empty() {
                continue;
            }
            let Some(side) = st.sides.get_mut(side_idx.min(1)) else { continue };
            let max_uses = battle_core::engine::resonance_max_uses(Some(name));
            if max_uses <= 0 {
                continue; // 未知/未配置共鸣：不写（不猜，L1-019）
            }
            if side.team_spec.resonance_magic.as_deref() == Some(name) {
                continue; // 已是该类型：不动次数（防重复调用复活）
            }
            side.team_spec.resonance_magic = Some(name.to_string());
            if side.resonance_uses_left <= 0 {
                side.resonance_uses_left = max_uses;
            }
        }
    }
    if let Some(pets) = v.get("pets").and_then(|x| x.as_array()) {
        let override_turn = st.turn;
        for p in pets {
            let side_idx = p.get("side").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            let idx = p.get("index").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            let Some(side) = st.sides.get_mut(side_idx.min(1)) else { continue };
            let Some(pet) = side.pets.get_mut(idx) else { continue };
            if let Some(hp) = p.get("hp").and_then(|x| x.as_i64()) {
                pet.current_hp = (hp.max(0) as i32).min(pet.max_hp);
                if pet.current_hp == 0 {
                    pet.fainted = true;
                    // 与引擎 note_death_rounds 同口径：已有死亡回合不覆盖（防人工通道把
                    // 死亡回合推后延迟假杀恢复）。
                    if pet.death_round.is_none() {
                        pet.death_round = Some(override_turn);
                    }
                }
            }
            if let Some(en) = p.get("energy").and_then(|x| x.as_i64()) {
                pet.energy = (en.max(0) as i32).min(pet.energy_cap);
            }
            if let Some(fz) = p.get("freeze").and_then(|x| x.as_i64()) {
                let target = fz.max(0) as i32;
                pet.status_effects
                    .retain(|s| s.r#type != battle_core::models::status_effect::StatusType::Freeze);
                if target > 0 {
                    // Freeze 状态追加（层数聚合口径与 freeze_death_floor 求和一致）。
                    pet.status_effects.push(
                        battle_core::models::status_effect::StatusEffect {
                            r#type: battle_core::models::status_effect::StatusType::Freeze,
                            stacks: target,
                            ..Default::default()
                        },
                    );
                }
            }
        }
    }
    let st_ref = &sess.state;
    let side_json = |side_idx: usize| {
        let side = &st_ref.sides[side_idx];
        serde_json::json!({
            "currentIdx": side.current_idx,
            "pets": side.pets.iter().map(|p| {
                let freeze: i32 = p.status_effects.iter()
                    .filter(|s| s.r#type == battle_core::models::status_effect::StatusType::Freeze)
                    .map(|s| s.stacks).sum();
                serde_json::json!({
                    "name": p.spec.name, "hp": p.current_hp, "hpMax": p.max_hp,
                    "energy": p.energy, "energyCap": p.energy_cap,
                    "freeze": freeze, "fainted": p.fainted, "placeholder": p.is_placeholder,
                })
            }).collect::<Vec<_>>(),
        })
    };
    serde_json::json!({
        "turn": st_ref.turn,
        "weather": format!("{:?}", st_ref.weather),
        "weatherTurns": st_ref.weather_turns,
        "sides": [side_json(0), side_json(1)],
        // 2026-11-04：共鸣魔法补注结果回读（调用方据此确认「引擎已知愿力强化」，
        // 不再靠「猜是否写入成功」）。
        "resonance": [
            st_ref.sides[0].team_spec.resonance_magic.clone(),
            st_ref.sides[1].team_spec.resonance_magic.clone(),
        ],
        "resonanceUsesLeft": [
            st_ref.sides[0].resonance_uses_left,
            st_ref.sides[1].resonance_uses_left,
        ],
    })
    .to_string()
}

/// 对局中原位补槽（G4 敌方替补增量补全 / 我方改错注入；与 FFI `upsert_side_pet`
/// 同名同义，L1-012；台账 E-8 补齐 WASM 侧三端同能力）。
///
/// [side_idx]：0=我方 / 1=敌方；[pet_idx]：该侧已存在槽位下标（占位保位，不追加）；
/// [pet_json]：`SnapPet` 快照 JSON（含 `is_placeholder` 标记，契约与 FFI 一致）。
/// 返回替换后的完整状态 JSON；越界 / 无活动会话 / 解析失败 → null。
#[wasm_bindgen]
pub fn upsert_side_pet(side_idx: usize, pet_idx: usize, pet_json: &str) -> Option<String> {
    battle_session::upsert_side_pet(side_idx, pet_idx, pet_json)
}

/// 回写技能槽（横幅 / 技能面板确认的真实技能注入引擎；与 FFI `replace_runtime_skill`
/// 同名同义，L1-012；台账 E-8）。
///
/// [skill_json]：`SnapSkill` 契约（基础字段 name/power/type/category/priority/energy_cost
/// + 判定字段 max_hits/has_additional_effects/transmission/has_burst/counter_type/
/// is_combo/is_interrupt/is_charge_skill/is_swift/is_common；缺键即默认值）。
/// `slot_idx` 越界（超 7 槽 / 空档）→ null。返回替换后的完整状态 JSON。
#[wasm_bindgen]
pub fn replace_runtime_skill(
    side_idx: usize,
    pet_idx: usize,
    slot_idx: usize,
    skill_json: &str,
) -> Option<String> {
    battle_session::replace_runtime_skill(side_idx, pet_idx, slot_idx, skill_json)
}

/// **整面**写入某侧某宠的携带技能面（覆盖槽 0..n，多余槽截断；与 FFI `set_carried_skills`
/// 同名同义，L1-012 / L1-018）。
///
/// [skills_json]：`SnapSkill` 数组 JSON（1..=7 条，契约同 `replace_runtime_skill`）。
/// 与逐槽回写的区别：**面级重建**——不再残留引擎原有的图鉴学习面/进化追加尾巴
/// （2026-11-01 实机「技能变图鉴兜底」根因）。空数组 / 超 7 条 / 解析失败 / 越界 → null。
#[wasm_bindgen]
pub fn set_carried_skills(
    side_idx: usize,
    pet_idx: usize,
    skills_json: &str,
) -> Option<String> {
    battle_session::set_carried_skills(side_idx, pet_idx, skills_json)
}

/// 预计伤害预览（双侧视角 + 配置不确定性范围；与 FFI `preview_skill_damages_v2`
/// 同语义，L1-012 · 批1 2026-09-22 呈现层闭环）。
///
/// [side_idx]：视角方（0/1）——该方当前出战精灵逐技能打对侧当前出战的
/// damage + hp_percent（最可能）+ hp_percent_min/max（受击方配置未知时
/// Rust 内部全枚举 IV×性格聚合）。无活动会话 → `[]`。
///
/// 2026-10-11 连击总量口径：`damage`/`hp_percent*` = **单次伤害 × 连击段数**
/// （段数与实时结算同源 `derive_hit_count`，含撕咬低血 +2 段等条件段数）；
/// `hit_count` 透出段数供 UI 呈现「×N 段」。非连击技能恒 1（与屏显单次一致）。
#[wasm_bindgen]
pub fn battle_preview_skill_damages(side_idx: usize) -> String {
    battle_session::preview_skill_damages(side_idx)
}

/// ADR-457：逐技预览 + 星陨构成/所需层数（带回合末结算入参）。
///
/// `settlement_damage` = 协议状态板真值覆盖后的回合末 DoT 合计（0 = 不计）。
/// 与旧导出同形，新增 `starfall_* / combined_* / required_starfall_layers / lethal` 字段。
#[wasm_bindgen]
pub fn battle_preview_skill_damages_v2(
    side_idx: usize,
    settlement_damage: i32,
    starfall_layers: i32,
) -> String {
    battle_session::preview_skill_damages_v2(side_idx, settlement_damage, starfall_layers)
}

/// 替补入场预估（ADR-383；FFI `bench_entry_preview` 同名同义）。
#[wasm_bindgen]
pub fn battle_bench_entry_preview(
    side: &str,
    pet_idx: usize,
    assume_evolution: bool,
) -> String {
    battle_session::bench_entry_preview(side, pet_idx, assume_evolution)
}

/// 阿布「心愿入场 → 首领化守护」纯规则预览（计算器用，无需战斗会话）。
#[wasm_bindgen]
pub fn battle_wish_guardian_preview(
    base_level: i32,
    cost3_count: i32,
    transformed: bool,
) -> String {
    let preview = boundary_common::preview::wish_guardian_preview(
        base_level,
        cost3_count,
        transformed,
    );
    serde_json::to_string(&preview).unwrap_or_else(|_| "{}".to_string())
}

/// 愿力冲击呈现视图（ADR-313；FFI `wish_strike_view_json` 同名同义）。
///
/// [confirmed]：true = 我方确证通道；false = 敌方威胁投影（不读敌方血脉）。
/// [inputs_json] 见 `battle_session::wish_strike_view` 注释。
#[wasm_bindgen]
pub fn battle_wish_strike_view(side_idx: usize, confirmed: bool, inputs_json: &str) -> String {
    battle_session::wish_strike_view(side_idx, confirmed, inputs_json)
}

/// E1（ADR-206 D6）：假设技能三场景预览——normal / after_defense[] / counter
/// 一次返回；候选技能不在 runtime_skills 也可预览。详见 battle_session 内注释。
#[wasm_bindgen]
pub fn battle_preview_skill_variants(attacker_side: usize, skill_json: &str, defense_candidates_json: &str) -> String {
    battle_session::preview_skill_variants(attacker_side, skill_json, defense_candidates_json)
}

/// E2（ADR-206 D6）：敌方候选技能威胁排序（三段威胁分，threat 降序）。
#[wasm_bindgen]
pub fn battle_rank_enemy_skill_candidates(side_idx: usize, candidates_json: &str) -> String {
    battle_session::rank_enemy_skill_candidates(side_idx, candidates_json)
}

/// 敌方配置信念观测事件（ADR-097 P2 · D2 三通道合一）。
///
/// 事件 JSON（[event_json]）：
/// - 公共：`{ type, side, pet_slot, iv_max? }`（side/pet_slot = 被观测精灵；
///   iv_max 缺省 60）；
/// - `type:"damage"`：`+ { direction:"attacker"|"defender", skill_name,
///   observed_damage, hit_count?, our_pet_slot? }`——敌攻我=attacker（约束敌
///   进攻维）/ 我攻敌=defender（约束敌防御维）；observed_damage 为**协议观测
///   整数总量**（连击技须能整除 hit_count，段间增益类连击自动拒收留痕）；
/// - `type:"totals"`：`+ { totals:{hp,attack,magic_attack,defense,magic_defense,speed} }`
///   （0x0102 六维 total 观测，逐维并入）；
/// - `type:"speed"`：`+ { ordering:"enemy_first"|"our_first", our_speed,
///   enemy_stages?: { speed? } }`（先手闭区间语义；our_speed = 我方结算时刻有效速度，
///   先手技回合不得作观测；`enemy_stages.speed` = 敌方速度能力等级净层数，按引擎同源
///   ±10/层折进比较基准（ADR-588 §3），缺键保持旧行为不折算）。
///
/// 返回 `{ status:"applied"|"contradiction"|"rejected", reason, belief:{...} }`：
/// 矛盾 = 保留旧信念 + 计数留痕（L1-019 禁静默清空）；`belief` 为观测后快照
/// （solution_count/applied/contradictions/rejected/last_reason/extremes）。
/// context 装配与 `battle_preview_skill_damages` 同一正向模型（隐变量单口径
/// 近似 = D5 第一步）。无会话 → rejected/no session。
#[wasm_bindgen]
pub fn battle_observe_enemy_event(event_json: &str) -> String {
    battle_session::observe_enemy_event(event_json)
}

/// 敌方配置信念读取（ADR-097 P2 · D6）：解集计数 + 逐维两极 + 对账计数。
///
/// 返回 `{ side, pet_slot, pet_name, has_belief, solution_count, applied,
/// contradictions, rejected, last_reason, extremes:{min,max}|null }`；
/// extremes = 信念解集正向枚举的六维总属性两极（P3 预览收窄将消费同一格式）。
/// 无会话 / 无该精灵 → `{}`。
#[wasm_bindgen]
pub fn battle_enemy_belief_summary(side_idx: usize, pet_slot: usize) -> String {
    battle_session::enemy_belief_summary(side_idx, pet_slot)
}

/// ADR-514 D2：注入敌方培养预设（单解 seed；与 FFI `battle_seed_enemy_belief` 同名同义）。
///
/// 严格校验（任一失败返回 Err，不静默兜底）：性格须为 `try_parse_nature_modifier_strict`
/// 可解析的三段式；六个个体值各 0..=60；source 非空白；`side ∈ 0..=1`（0=我方 1=敌方）；
/// `pet_slot` 须在该侧队伍内（与 `battle_enemy_belief_summary` 同界）。成功返回
/// `{"status":"seeded","seed_source":...,"solutions":1}`。
#[wasm_bindgen]
pub fn battle_seed_enemy_belief(
    side: usize,
    pet_slot: usize,
    nature: &str,
    iv_hp: i32,
    iv_attack: i32,
    iv_magic_attack: i32,
    iv_defense: i32,
    iv_magic_defense: i32,
    iv_speed: i32,
    source: &str,
) -> Result<String, JsValue> {
    battle_session::battle_seed_enemy_belief(
        side,
        pet_slot,
        nature.to_string(),
        iv_hp,
        iv_attack,
        iv_magic_attack,
        iv_defense,
        iv_magic_defense,
        iv_speed,
        source.to_string(),
    )
    .map_err(|e| JsValue::from_str(&e))
}

/// ADR-404 G+H：「若该侧第 `attacker_pet_idx` 只精灵对对方第 `defender_pet_idx` 只使用这些技能」
/// 的预估（`skills_json` = `[SnapSkill 形状]`，与入参同序）。候选技能不在携带面、受击方在场下
/// 都能算——随机技候选按「对所选精灵的预估伤害」排序用。
/// 引擎逻辑在 `boundary_common::preview::skills_against`（FFI 同名同义待接线，Android 欠账 B64）。
#[wasm_bindgen]
pub fn battle_preview_skills_against(
    side: &str,
    attacker_pet_idx: usize,
    defender_pet_idx: usize,
    skills_json: &str,
) -> String {
    battle_session::preview_skills_against(side, attacker_pet_idx, defender_pet_idx, skills_json)
}

/// ★ ADR-423 P0.5：**薄预估**（不依赖引擎会话的只读伤害估算）。
///
/// 输入 = 攻/防有效六维（含能力等级）+ 技能威力/系别/分类/段数（见
/// `boundary_common::quick_estimate::QuickEstimateInput`）；输出 = `damage/totalDamage/
/// hpPercent/assumptions`。用途：引擎会话/号位板/图鉴任一缺失时，面板仍有带假设标注的估算。
/// **纪律**：只读展示，禁止回灌引擎 / 军师 / 合法动作（L1-019 假设不进决策链）。
#[wasm_bindgen]
pub fn battle_quick_damage(json: &str) -> String {
    boundary_common::quick_estimate::estimate_json(json)
}

/// ADR-404 G+H：敌方愿力冲击「威胁最高」——不读取敌方隐藏血脉，对全部属性各算一遍取应对成功
/// 伤害最大者，带回属性供界面标注。引擎逻辑在 `boundary_common::preview::wish_strike_threat`。
#[wasm_bindgen]
pub fn battle_preview_wish_threat(side: &str, attacker_pet_idx: usize, defender_pet_idx: usize) -> String {
    battle_session::preview_wish_threat(side, attacker_pet_idx, defender_pet_idx)
}

/// E8（ADR-206 D3/D8）：速度线数据（理论区间 + 信念收窄）。
#[wasm_bindgen]
pub fn battle_speed_line(side_idx: usize) -> String {
    battle_session::speed_line(side_idx)
}

/// E4（ADR-206 D4）：敌方动作价值表（我方视角胜率 + 最优应对）。
#[wasm_bindgen]
pub fn battle_enemy_action_values() -> String {
    battle_session::enemy_action_values()
}

/// 敌方配置信念整体撤回（ADR-112 防线4 · 观测台账重放前置）。
///
/// 清空全部敌方配置信念（解集 + 对账计数归零），**会话其余状态不动**。用途：修正
/// 交互（删行/改类型/改伤害值/重指归属）撤回错误观测后，前端按存活观测台账全量
/// 重放——撤回 = 删台账条目 → 本函数 → 按序 `battle_observe_enemy_event` 重放。
/// 返回是否成功（无会话 → false）。
#[wasm_bindgen]
pub fn battle_reset_enemy_beliefs() -> bool {
    battle_session::reset_enemy_beliefs()
}

/// 玩家选择替换精灵后恢复对局（暂停-恢复协议）。
///
/// 当 battle_step / battle_step_both 返回的 JSON 含 `pending: { type:'switch', alive:[...] }`
/// 时调用：传入玩家选择的替补索引，引擎完成换人并继续执行剩余回合。
#[wasm_bindgen]
pub fn battle_resolve_switch(pet_index: u32) -> Result<String, JsValue> {
    battle_session::resolve_switch(pet_index as usize).map_err(|e| JsValue::from_str(&e))
}

/// 玩家重新选择本回合技能后恢复对局（夺目额外技能重选暂停-恢复）。
///
/// 当 battle_step / battle_step_both 返回的 JSON 含
/// `pending: { type:'skill_reselect', side_idx, extra_skills:[...] }` 时调用：
/// 传入需要重选的一方（side_idx）与玩家重新选择的技能索引（可指向额外技能 4~6）。
#[wasm_bindgen]
pub fn battle_resolve_skill_reselect(side_idx: u32, skill_index: u32) -> Result<String, JsValue> {
    battle_session::resolve_skill_reselect(side_idx as usize, skill_index as usize)
        .map_err(|e| JsValue::from_str(&e))
}

/// 玩家选择进化方向后恢复对局（分支进化方向暂停-恢复）。
///
/// 当 battle_step / battle_step_both 返回的 JSON 含
/// `pending: { type:'evolution', side_idx, pet_name, directions:[...] }` 时调用：
/// 传入需要选择方向的一方（side_idx）与玩家选择的方向索引（choice 指向 directions）。
#[wasm_bindgen]
pub fn battle_resolve_evolution(side_idx: u32, choice: u32) -> Result<String, JsValue> {
    battle_session::resolve_evolution(side_idx as usize, choice as usize)
        .map_err(|e| JsValue::from_str(&e))
}

/// 结束当前对局（清空会话）。
#[wasm_bindgen]
pub fn battle_end() -> bool {
    battle_session::end()
}

/// 对局开始前导入玩家行为历史记录（对手建模；对齐 FFI load_experience_records）。
///
/// [records_json]：`[{context_key, action_key, timestamp}, ...]`（Web localStorage
/// 持久化）；应在 battle_start 之后立即调用。无活动会话 → false。
#[wasm_bindgen]
pub fn load_experience_records(records_json: &str) -> bool {
    battle_session::load_experience(records_json)
}

/// 合并全局先验经验库（分组记录为主、全量历史按 decay_factor 衰减并入；
/// 对齐 FFI merge_experience_records，冷启动口径 0.3）。
#[wasm_bindgen]
pub fn merge_experience_records(records_json: &str, decay_factor: f64) -> bool {
    battle_session::merge_experience_prior(records_json, decay_factor)
}

/// 对局结束导出本局新增行为记录（take 语义，应在 battle_end 前调用一次；
/// 空 = 无新增）。
#[wasm_bindgen]
pub fn export_experience_records() -> String {
    battle_session::export_experience()
}

/// 编码当前会话战斗状态为 312 维特征（ADR-027，state_snapshot）。
///
/// [side_idx]：视角方索引（0/1）。返回 `base64(f64 LE 字节序, 312×8 字节)`，
/// 与 Flutter/TFLite 训练侧 state_snapshot 解码格式一致；无活动会话 → 空串。
/// 应在 battle_start 之后、battle_end 之前逐回合调用（本地对局逐回合特征采集）。
#[wasm_bindgen]
pub fn encode_state_features(side_idx: u32) -> String {
    battle_session::encode_state_features(side_idx as usize)
}

/// 对位「截断模拟」（实战模式 top-N 关键对位精度升级）。
///
/// [snap_json]：简化战斗快照 JSON（同 [battle_start] 格式；实战模式只放双方各 1 只）。
/// 返回估算结果 JSON `{ damage, hit_count, defender_hp, ko_hits, damage_percent }`；
/// 失败抛错，调用方保留静态估算结果（对齐参考端 catch → originalResult）。
/// 不依赖会话（battle_start/end 无关），可脱离对局独立调用。
/// 特性速度加成预览（引擎侧单点表；速度线/排行工具消费）。
///
/// 返回 JSON 数组：`[{trait_name, kind: "flat"|"multiplier", stacks,
/// flat_value?, multiplier?, description}]`；未知特性 → `[]`。
#[wasm_bindgen]
pub fn trait_speed_bonus_preview(trait_name: &str) -> String {
    serde_json::to_string(
        &battle_core::abilities::trait_speed_preview::trait_speed_bonus_preview(trait_name),
    )
    .unwrap_or_else(|_| "[]".to_string())
}

/// 按咕噜球过滤的特性速度加成预览（ADR-442）。
///
/// 「契约的形状」的速度项取决于咕噜球（普通/高级/国王 +5/10/15%、绝缘 +50）；
/// 未配置/未知球 ⇒ `[]`（不猜）。其余特性与 [trait_speed_bonus_preview] 同表。
#[wasm_bindgen]
pub fn trait_speed_bonus_preview_for_ball(trait_name: &str, ball: &str) -> String {
    serde_json::to_string(
        &battle_core::abilities::trait_speed_preview::trait_speed_bonus_preview_for_ball(
            trait_name, ball,
        ),
    )
    .unwrap_or_else(|_| "[]".to_string())
}

/// 特性威力加成查询（ADR-315；与 FFI `trait_power_preview` 同名同义）。
///
/// [request_json]：`TraitPowerQuery` 的 camelCase JSON（`traitName` 必填）。
/// 返回 `TraitPowerResult` JSON：`{traitName, known, determinate, missing[],
/// powerPercent, powerPercentDelta, fixedPower}`；解析失败 → `{"error":"invalid_input"}`。
///
/// **消费契约**：`determinate=false` 时三通道恒 0，禁止当成「特性不生效」（L1-019）。
#[wasm_bindgen]
pub fn trait_power_preview(request_json: &str) -> String {
    let Ok(query) = serde_json::from_str::<
        battle_core::abilities::trait_power_query::TraitPowerQuery,
    >(request_json) else {
        return r#"{"error":"invalid_input"}"#.to_string();
    };
    let result = battle_core::abilities::trait_power_query::query_trait_power(&query);
    serde_json::to_string(&result)
        .unwrap_or_else(|_| r#"{"error":"serialize failed"}"#.to_string())
}

/// 特性受击侧效果查询（ADR-346；伤害计算器「防守方特性」单一真相源）。
///
/// [request_json]：`TraitIncomingQuery` 的 camelCase JSON（`traitName` 必填）。
/// 返回 `TraitIncomingResult` JSON：`{traitName, known, determinate, missing[],
/// incomingMultiplier, typeModifierOverride}`；解析失败 → `{"error":"invalid_input"}`。
///
/// **方向**：side 0 = 防守方（特性持有者），side 1 = 攻击方。
/// **消费契约**：`determinate=false` 时两通道恒中性（1.0 / null），禁止当成
/// 「不生效」（L1-019），必须转手动填写或提示补条件。
///
/// 注：FFI 导出随 Android 计算器接线（B55）补齐（ADR-346 §三端边界）。
#[wasm_bindgen]
pub fn trait_incoming_preview(request_json: &str) -> String {
    let Ok(query) = serde_json::from_str::<
        battle_core::abilities::trait_incoming_query::TraitIncomingQuery,
    >(request_json) else {
        return r#"{"error":"invalid_input"}"#.to_string();
    };
    let result = battle_core::abilities::trait_incoming_query::query_trait_incoming(&query);
    serde_json::to_string(&result)
        .unwrap_or_else(|_| r#"{"error":"serialize failed"}"#.to_string())
}

/// 免会话 1v1 伤害预览（对位分析/工具消费；引擎全通道含特性）。
///
/// [snap_json]：`{my:{pets:[..]}, enemy:{pets:[..]}}` 1v1 快照；
/// 返回 `[{name, power, type, category, damage, hp_percent, is_choice_skill}]`。
#[wasm_bindgen]
pub fn battle_preview_damage_between(snap_json: &str) -> Result<String, JsValue> {
    battle_session::preview_damage_between(snap_json).map_err(|e| JsValue::from_str(&e))
}

/// 反击伤害预览（听桥 / 硬门；[side_idx] = 携带防御技能的一方，[power] = 被应对技能威力）。
///
/// 返回 `{damage, damage_min, damage_max, hp_percent, hp_percent_min, hp_percent_max}`；
/// 无会话/威力≤0 → `"null"`。公式与实时结算 `resolve_counter_damage` 同源。
#[wasm_bindgen]
pub fn battle_preview_counter_damage(side_idx: usize, power: i32) -> String {
    battle_session::preview_counter_damage(side_idx, power)
}

#[wasm_bindgen]
pub fn battle_simulate_matchup(snap_json: &str) -> Result<String, JsValue> {
    battle_session::simulate_matchup(snap_json).map_err(|e| JsValue::from_str(&e))
}

/// 通用模板兜底规则（L1-018 数值规则单一真相源，对齐 Flutter `template_build_resolver`）。
///
/// [base_stats_json]：六维种族值对象 `{hp,attack,magic_attack,defense,magic_defense,speed}`。
/// 返回 `{ nature: { increased, decreased }, ivs: { 六维 } }`（ivs 恰 3 项 = 60，其余 0；
/// 属性名用引擎枚举名 `hp`/`attack`/`magic_attack`/`defense`/`magic_defense`/`speed`）。
///
/// 各端**禁止**本地复刻该规则表：客户端兜底/默认配置一律调用此导出。
#[wasm_bindgen]
pub fn resolve_template_build(base_stats_json: &str) -> Result<String, JsValue> {
    let base: WasmPetBaseStats = serde_json::from_str(base_stats_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid base stats JSON: {e}")))?;
    let stats = damage_core::PetBaseStats::new(
        base.hp,
        base.attack,
        base.magic_attack,
        base.defense,
        base.magic_defense,
        base.speed,
    );
    let resolved = battle_core::pet_common_build::resolve_template_build(&stats);
    Ok(serde_json::json!({
        "nature": {
            "increased": resolved.nature.increased_stat.map(stat_type_name),
            "decreased": resolved.nature.decreased_stat.map(stat_type_name),
        },
        "ivs": {
            "hp": resolved.ivs.hp,
            "attack": resolved.ivs.attack,
            "magic_attack": resolved.ivs.magic_attack,
            "defense": resolved.ivs.defense,
            "magic_defense": resolved.ivs.magic_defense,
            "speed": resolved.ivs.speed,
        },
    })
    .to_string())
}

/// 技能是否为「明暗分支选择」技能（操作面板据此展示明/暗选择）。
///
/// [skill_name]：技能名称。返回 true 表示该技能为明暗分支技能。
#[wasm_bindgen]
pub fn is_choice_skill(skill_name: &str) -> bool {
    battle_session::is_choice_skill(skill_name)
}

/// 技能明/暗分支效果描述（明/暗分支按钮效果文本；与 is_choice_skill 同构）。
///
/// [skill_name]：技能名称；[choice]："light" / "dark"（其余默认 Light）。
/// 无该技能实现或实现未提供描述 → None（前端兜底通用文案）。
#[wasm_bindgen]
pub fn get_choice_description(skill_name: &str, choice: &str) -> Option<String> {
    battle_session::get_choice_description(skill_name, choice)
}

// build_mcts_agent / type_multiplier：单点实现移至 boundary-common（根部 use 导入，
// 原 wasm 本地副本删除——与 ffi 侧逐字一致，消除双实现漂移面）。

/// 搜索当前状态下的最佳动作（AI 军师，外部快照重播种）。
///
/// [state_json]：简化战斗快照 JSON（同 [battle_start] 格式，双方队伍）。
/// [side_idx]：己方索引（0 或 1）。
/// [ai_grade]：AI 等级（"Free"/"Standard"/"Elite"）。
/// 返回动作 JSON（`use_skill` / `switch_pet` / `resonance_only` / `wait`），无合法动作时返回 null。
#[wasm_bindgen]
pub fn search_best_action(
    state_json: &str,
    side_idx: u8,
    ai_grade: &str,
) -> Result<Option<String>, JsValue> {
    let snap = serde_json::from_str::<battle_session::SnapBattle>(state_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid snapshot JSON: {e}")))?;
    let state = battle_session::build_state(&snap);
    let mut agent = build_mcts_agent(ai_grade);
    let action = agent.search(&state, usize::from(side_idx.min(1)));
    Ok(action.map(|a| battle_session::battle_action_to_json(&a, false).to_string()))
}

/// 搜索**当前会话状态**下的最佳动作（P1-15 · 全保真入口）。
///
/// 与 [search_best_action]（外部快照重播种，r4 后只能按特性初始能量规划）不同：
/// 直接在已进行的本地对战会话（battle_start 建立的会话）当前状态上跑 MCTS，
/// **保留运行时能量 / HP / 增益减益 / 状态效果全量信息**，供「对战中军师建议」
/// 等需要当前回合实际状态的场景使用（与 FFI `search_best_action_on_session` 同契约）。
///
/// [side_idx]：己方索引（0 或 1）。
/// [ai_grade]：AI 等级（"Free"/"Standard"/"Elite"）。
/// 返回动作 JSON（`use_skill` / `switch_pet` / `resonance_only` / `wait`）；
/// 无活动会话 / 已分胜负 / 引擎暂停等待玩家输入时返回 null。
#[wasm_bindgen]
pub fn search_best_action_on_session(side_idx: u8, ai_grade: &str) -> Result<Option<String>, JsValue> {
    Ok(battle_session::search_current_state(
        usize::from(side_idx),
        ai_grade,
    ))
}

/// 军师：当前会话各动作统计（供面板显示；真实 MCTS 数据，`win_rate` 已按访问数闸门）。
///
/// 返回 JSON 数组字符串：`[{action, visits, win_rate, sufficiency, min_visits_for_rate}]`——
/// `win_rate` 在访问数 < `min_visits_for_rate` 时为 `null`（消费端显示访问次数与「样本不足」）；
/// 单合法动作照常搜索，不返回写死的占位值。无可用搜索时返回空串。
#[wasm_bindgen]
pub fn search_action_stats_on_session(side_idx: u8, ai_grade: &str) -> String {
    battle_session::search_current_state_stats(usize::from(side_idx), ai_grade)
        .unwrap_or_default()
}

/// 军师「博弈倾向」：导出本局敌手模型汇总（5 战术风格贝叶斯后验，真实观测数据）。
///
/// 返回 JSON 字符串：`{ observed_turns, history:[{label,kind}], tendency:{...} }`
/// （结构见 battle_session::enemy_model_summary）；无活动会话 / 未观测到敌方动作 → 空串。
#[wasm_bindgen]
pub fn battle_enemy_model_summary() -> String {
    battle_session::enemy_model_summary().unwrap_or_default()
}

/// 军师「敌方预测」：对敌侧（side 1）跑 MCTS，导出 Top-3 动作 + 概率 + 威胁 + 置信度。
///
/// 返回 JSON 字符串：`{ predictions:[{name,probability,threat_level}], confidence }`；
/// [ai_grade] 空串用会话 AI 等级；无可用搜索（无会话/已终局/暂停等待输入）→ 空串。
#[wasm_bindgen]
pub fn battle_enemy_prediction_summary(ai_grade: &str) -> String {
    battle_session::enemy_prediction_summary(ai_grade).unwrap_or_default()
}

// ══════════════════════════════════════════════
//  阵容码编解码契约（ADR-064 D3：Web / Windows 经 WASM 运行时消费）
// ══════════════════════════════════════════════
//
// 协议单一实现 = `core/lineup-code`（ADR-064 D1：填充式 Base64 / 精灵段与整码编解码 / DJB2
// 哈希 / 备注解析 / 性格·血脉·属性·共鸣魔法·随机槽枚举表）。本区**只做边界转换**：
//
// - 复杂入参出参走 `JsValue`（serde-wasm-bindgen；DTO = `lineup-code` 的
//   `#[serde(rename_all = "camelCase")]` 结构，字段名与 Web 既有 TS 接口逐字一致）；
//   标量查询走原生类型（`Option<String>` → `string | undefined`、`bool` / `i32`）。
// - 命名与 `core/ffi` 同构（`lineup_decode_code` 等 snake_case，wasm-bindgen 导出同名 JS
//   函数），便于三端逐名交叉核对（L1-012）。
// - **枚举表双通道**：Web 渲染路径需**同步**表查询（`NatureStatSelector` 无法 await），故表数据
//   经 `core/lineup-code` 的 `dump_tables` 在**构建期**生成 `lineupTables.generated.ts`
//   （tools/gen_lineup_tables.py，ADR-064 D3/D5，入库 + 陈旧闸门）；本区 `lineup_tables_json`
//   只作**运行期兜底核对**（形态 = 原始表行，**不是**构建期派生映射的镜像——避免在 crate 外
//   再造一份派生规则，L1-016 / L2-011），不替代构建期生成。
// - 编解码为**纯函数、不依赖 DB / 种子库**，wasm 实例化后同步可调（异步只发生在加载阶段，
//   由前端 `ensureLineupCodec()` 收口）。
// - 非法码口径（ADR-063 D7 / ADR-064 D4）：整码解码折叠为 `null`（不抛错），分段 API 抛错
//   （消息文案与 Kotlin / TS 逐字一致，由前端 facade 转成用户可见反馈，禁止静默吞掉）。

/// 序列化辅助（**JSON 兼容模式**）：`None` → `null`。
///
/// 默认 serde-wasm-bindgen 会把 `None` 序列化为 `undefined`，而 TS 侧可选字段（如 `magicId`）
/// 声明为 `null`——显式对齐可避免「`null` 语义字段拿到 `undefined`」的跨语言口径漂移。
fn to_js_json<T: Serialize>(value: T) -> Result<JsValue, JsValue> {
    // `serde_wasm_bindgen::Serializer` 的 `serde::Serializer` 实现在**引用**上（`&Serializer`）。
    let serializer = serde_wasm_bindgen::Serializer::json_compatible();
    value
        .serialize(&serializer)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// 性格 `(增益, 减益)` 属性对的序列化形态（tuple 直接序列化为 `[increase, decrease]` 亦可，
/// 但 Web 既有 TS 接口为 `{increase, decrease}`，故显式成结构体保持字段名一致）。
#[derive(Serialize)]
struct LineupNatureModifier<'a> {
    increase: &'a str,
    decrease: &'a str,
}

/// 运行期表数据 dump（原始表行；**构建期**派生映射见 `lineupTables.generated.ts`）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LineupTablesDump<'a> {
    /// 结构版本（与构建期 dump 的 `schemaVersion` 独立；本结构仅运行期核对用）。
    schema_version: u32,
    /// 来源说明。
    source: &'a str,
    /// 性格表 `(id, 中文名, 增益 stat, 减益 stat)`（`id ∈ 1..=30`，表序 = 协议 id 序）。
    nature_table: Vec<(i32, &'a str, &'a str, &'a str)>,
    /// 血脉表 `(id, 中文血脉名, 属性英文枚举名 / leader)`（`id ∈ 2..=19`）。
    blood_table: Vec<(i32, &'a str, &'a str)>,
    /// PERCENT 属性表 `(79..=84, stat key)`（`natureData` 段 / IV 加点空间）。
    percent_attr_table: Vec<(i32, &'a str)>,
    /// 非 PERCENT 属性表 `(1..=6, stat key)`（`posAttr` / `negAttr` 段空间）。
    non_percent_attr_table: Vec<(i32, &'a str)>,
    /// 共鸣魔法表 `(本地枚举名, 道具 itemId)`。
    magic_table: Vec<(&'a str, i32)>,
    /// 游戏 `unit_type` 表 `(unit_type, 属性英文枚举名)`。
    game_unit_type_table: Vec<(i32, &'a str)>,
    /// 随机槽哨兵常量。
    constants: LineupConstants,
}

/// 随机槽哨兵常量（与构建期 dump 的 `constants` 同名同义）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LineupConstants {
    random_pet_base: i32,
    random_skill_game_id: i32,
    random_iv_sentinel: i32,
}

/// 解码阵容码（支持纯码 / 游戏复制全文〔含 `#` 备注行〕；**非法码返回 `null`**，零 panic）。
///
/// 出参 = `DecodedLineup` JSON（camelCase：`version` / `petNum` / `pets` / `magicId` /
/// `teamType`）；返回 `null` 表示格式无效（前端 facade 按 `== null` 判定，见
/// `web-app/src/core/lineupCodeCore.ts`）。
#[wasm_bindgen]
pub fn lineup_decode_code(code: &str) -> JsValue {
    match lineup_code::decode_lineup_code(code) {
        Some(lineup) => to_js_json(lineup).unwrap_or(JsValue::NULL),
        None => JsValue::NULL,
    }
}

/// 编码阵容信息为阵容码（与 [`lineup_decode_code`] 互逆；空槽位只能落在尾部，紧凑语义）。
#[wasm_bindgen]
pub fn lineup_encode_code(lineup: JsValue) -> Result<String, JsValue> {
    let parsed: lineup_code::DecodedLineup = from_js(lineup)?;
    Ok(lineup_code::encode_lineup_code(&parsed))
}

/// 编码阵容信息为阵容码（支持**显式空槽位**，含中间槽位；TS `LineupToEncode` 对等语义）。
///
/// Web 导出侧 `encodeLineupCode({pets: Array<DecodedPetInfo | null>})` 走本函数——中间空槽
/// 必须保留为 35 个 `0`，用 [`lineup_encode_code`] 会把其后槽位前移（语义不同）。
#[wasm_bindgen]
pub fn lineup_encode_code_with_slots(lineup: JsValue) -> Result<String, JsValue> {
    let parsed: lineup_code::LineupToEncode = from_js(lineup)?;
    Ok(lineup_code::encode_lineup_code_with_slots(&parsed))
}

/// 解码单只精灵（35 字符精灵段 + 4 字符属性段）；段长不足 / 非法字符 → 抛错（不 panic）。
#[wasm_bindgen]
pub fn lineup_decode_pet_info(pet: &str, attr: &str) -> Result<JsValue, JsValue> {
    let decoded = lineup_code::decode_pet_info(pet, attr)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    to_js_json(decoded)
}

/// 编码单只精灵（35 字符）；入参 `null` / `undefined` 或 `baseConfId == 0` → 35 个 `0`（空槽位）。
#[wasm_bindgen]
pub fn lineup_encode_pet_info(pet: JsValue) -> Result<String, JsValue> {
    let parsed: Option<lineup_code::DecodedPetInfo> = if pet.is_null() || pet.is_undefined() {
        None
    } else {
        Some(from_js(pet)?)
    };
    Ok(lineup_code::encode_pet_info(parsed.as_ref()))
}

/// 数字 → 指定长度的填充式 Base64 字符串（负数钳 0；`requiredBits` 负数按 0 处理）。
#[wasm_bindgen]
pub fn lineup_encode_filled_base64(num: i32, required_bits: i32) -> String {
    lineup_code::encode_filled_base64(num, required_bits.max(0) as usize)
}

/// 填充式 Base64 字符串 → 数字；字母表外字符 → 抛错（ADR-063 D7，不再静默返回 0）。
#[wasm_bindgen]
pub fn lineup_decode_filled_base64(encoded_str: &str) -> Result<i32, JsValue> {
    lineup_code::decode_filled_base64(encoded_str).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// 阵容码短哈希（DJB2 32 位，i32 溢出语义；空 / 全空白 → `empty` 哨兵）。
#[wasm_bindgen]
pub fn lineup_hash_code(code: &str) -> String {
    lineup_code::hash_lineup_code(code)
}

/// 解析阵容码备注条目（按出场顺序，**不按名去重**；好友对战同名多形态依赖位序对齐）。
///
/// 出参 = `[{petName, skillNames}]` 数组（与 FFI `lineup_parse_comment_entries` 同形）。
#[wasm_bindgen]
pub fn lineup_parse_comment_entries(full_code: &str) -> Result<JsValue, JsValue> {
    to_js_json(lineup_code::parse_pet_comment_entries(full_code))
}

/// 解析 `精灵名 → 技能名列表`（同名后者覆盖；键序稳定 = 字典序）。
///
/// 出参同 [`lineup_parse_comment_entries`]（条目数组）；前端 facade 折叠为 `Map` 以保持
/// 既有 TS API（`Map.get` 语义、插入序），与 FFI 侧 Kotlin 折叠方式一致。
#[wasm_bindgen]
pub fn lineup_parse_skill_names_from_comment(full_code: &str) -> Result<JsValue, JsValue> {
    let entries: Vec<lineup_code::PetCommentEntry> =
        lineup_code::parse_skill_names_from_comment(full_code)
            .into_iter()
            .map(|(pet_name, skill_names)| lineup_code::PetCommentEntry {
                pet_name,
                skill_names,
            })
            .collect();
    to_js_json(entries)
}

/// 解析阵容码备注中的精灵名（按出场顺序，**首现去重**）。
#[wasm_bindgen]
pub fn lineup_parse_pet_names_from_comment(full_code: &str) -> Vec<String> {
    lineup_code::parse_pet_names_from_comment(full_code)
}

/// 游戏性格 ID → 性格中文名；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_nature_id_to_name(id: i32) -> Option<String> {
    lineup_code::nature_id_to_name(id)
}

/// 游戏性格 ID → `{increase, decrease}` stat key 对；表外 → `null`。
#[wasm_bindgen]
pub fn lineup_nature_id_to_modifier(id: i32) -> JsValue {
    match lineup_code::nature_id_to_modifier(id) {
        Some((increase, decrease)) => {
            let pair = LineupNatureModifier {
                increase: &increase,
                decrease: &decrease,
            };
            to_js_json(pair).unwrap_or(JsValue::NULL)
        }
        None => JsValue::NULL,
    }
}

/// 性格中文名 → 游戏性格 ID；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_nature_name_to_id(name: &str) -> Option<i32> {
    lineup_code::nature_name_to_id(name)
}

/// 性格名（含加减项完整名）→ 游戏性格 ID；未知兜底 `1`（两端 `parseNatureId` 口径）。
#[wasm_bindgen]
pub fn lineup_parse_nature_id(nature: &str) -> i32 {
    lineup_code::parse_nature_id(nature)
}

/// `natureId` + `posAttr` / `negAttr` → **实际生效**性格 ID（道具可单独改一侧）；
/// 无法组合出合法性格 → `undefined`。
#[wasm_bindgen]
pub fn lineup_resolve_effective_nature_id(
    nature_id: i32,
    pos_attr_type: i32,
    neg_attr_type: i32,
) -> Option<i32> {
    lineup_code::resolve_effective_nature_id(nature_id, pos_attr_type, neg_attr_type)
}

/// 游戏血脉 ID → 中文血脉名（CORR-LINEUP-001：属性中文名 + 「系血脉」）；`0`/`1` / 表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_blood_id_to_bloodline_name(blood_id: i32) -> Option<String> {
    lineup_code::blood_id_to_bloodline_name(blood_id)
}

/// 游戏血脉 ID → 本地血脉**标识**（`leader` / `type:<属性>`；Web 队伍槽位形态）；
/// `0`/`1` / 表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_blood_id_to_identifier(blood_id: i32) -> Option<String> {
    lineup_code::blood_id_to_bloodline(blood_id)
}

/// 游戏血脉 ID → 属性英文枚举名（`leader` = 首领血脉）；`0`/`1` / 表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_blood_id_to_element(blood_id: i32) -> Option<String> {
    lineup_code::blood_id_to_element(blood_id).map(str::to_string)
}

/// 血脉中文名 → 游戏血脉 ID（`contains()` 反查，含「石/幽灵/恶魔」历史兼容；未知兜底 `1`）。
#[wasm_bindgen]
pub fn lineup_parse_bloodline_id(bloodline: &str) -> i32 {
    lineup_code::parse_bloodline_id(bloodline)
}

/// 本地血脉**标识**（`leader` / `type:<属性>`）→ 游戏血脉 ID；未知 / 缺省 → `1`（无血脉）。
#[wasm_bindgen]
pub fn lineup_bloodline_to_blood_id(bloodline: Option<String>) -> i32 {
    lineup_code::bloodline_to_blood_id(bloodline.as_deref())
}

/// 游戏属性类型（PERCENT 79..=84）→ stat key；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_percent_attr_to_stat(attr_type: i32) -> Option<String> {
    lineup_code::percent_attr_to_stat(attr_type).map(str::to_string)
}

/// 游戏属性类型（非 PERCENT 1..=6）→ stat key；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_non_percent_attr_to_stat(attr_type: i32) -> Option<String> {
    lineup_code::non_percent_attr_to_stat(attr_type).map(str::to_string)
}

/// stat key → 游戏属性类型（PERCENT，`natureData` 段编码用）；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_stat_to_percent_attr(stat: &str) -> Option<i32> {
    lineup_code::stat_to_percent_attr(stat)
}

/// stat key → 游戏属性类型（非 PERCENT，`posAttr` / `negAttr` 段编码用）；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_stat_to_non_percent_attr(stat: &str) -> Option<i32> {
    lineup_code::stat_to_non_percent_attr(stat)
}

/// 共鸣魔法道具 id → 本地枚举名；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_magic_id_to_name(magic_id: i32) -> Option<String> {
    lineup_code::magic_id_to_name(magic_id).map(str::to_string)
}

/// 共鸣魔法本地枚举名 → 道具 id；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_magic_id_by_name(name: &str) -> Option<i32> {
    lineup_code::magic_id_by_name(name)
}

/// 是否表内共鸣魔法（`magicId` 是否可被游戏识别）。
///
/// 注意：[`lineup_encode_code`] **不做**该校验（保 `decode → encode` 逐字符往返，ADR-064
/// 报告「语义分歧 #1」）；导出侧如需「未知魔法不编码」策略，在展示层用本函数过滤。
#[wasm_bindgen]
pub fn lineup_is_known_magic_id(magic_id: i32) -> bool {
    lineup_code::is_known_magic_id(magic_id)
}

/// 游戏 `unit_type` → 属性英文枚举名；占位 / 表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_game_unit_type_to_element(unit_type: i32) -> Option<String> {
    lineup_code::game_unit_type_to_element(unit_type).map(str::to_string)
}

/// 属性英文枚举名 → 游戏 `unit_type`（导出随机槽位编码用）；表外 → `undefined`。
#[wasm_bindgen]
pub fn lineup_element_to_game_unit_type(element: &str) -> Option<i32> {
    lineup_code::element_to_game_unit_type(element)
}

/// 是否随机精灵位（`baseConfId ∈ [10000, 10100)` 哨兵区）。
#[wasm_bindgen]
pub fn lineup_is_random_pet(base_conf_id: i32) -> bool {
    lineup_code::is_random_pet(base_conf_id)
}

/// 随机精灵指定属性（英文枚举名）；非随机位或占位 `unit_type` → `undefined`。
#[wasm_bindgen]
pub fn lineup_random_pet_random_type(base_conf_id: i32) -> Option<String> {
    lineup_code::random_pet_random_type(base_conf_id)
}

/// 随机精灵 `baseConfId` 基准（实际值 = `base + unit_type`）。
#[wasm_bindgen]
pub fn lineup_random_pet_base() -> i32 {
    lineup_code::RANDOM_PET_BASE
}

/// 随机技能哨兵 `game_skill_id`（随机精灵 4 个技能槽均为该值）。
#[wasm_bindgen]
pub fn lineup_random_skill_game_id() -> i32 {
    lineup_code::RANDOM_SKILL_GAME_ID
}

/// 随机精灵个体资质哨兵值（`natureData` 段 / 空属性段 `"0000"` 解码值）。
#[wasm_bindgen]
pub fn lineup_random_iv_sentinel() -> i32 {
    lineup_code::RANDOM_IV_SENTINEL
}

/// 运行期表数据（**原始表行** JSON 字符串，供前端兜底核对 generated TS 是否与引擎一致）。
///
/// 形态与**构建期** `dump_tables`（派生映射，tools/gen_lineup_tables.py 消费）**不同**：
/// 此处只输出 crate 的原始表行（表序稳定），不在 crate 外重造派生规则（L1-016 / L2-011）。
/// 生成物陈旧判定以构建期 dump + `tools/check_lineup_tables_fresh.py` 为准，本函数不替代它。
#[wasm_bindgen]
pub fn lineup_tables_json() -> String {
    let dump = LineupTablesDump {
        schema_version: 1,
        source: "core/lineup-code (ADR-064) · 运行期原始表行（构建期派生映射见 lineupTables.generated.ts）",
        nature_table: lineup_code::nature_table().to_vec(),
        blood_table: lineup_code::bloodline_table().to_vec(),
        percent_attr_table: lineup_code::percent_attr_table().to_vec(),
        non_percent_attr_table: lineup_code::non_percent_attr_table().to_vec(),
        magic_table: lineup_code::magic_name_to_id().to_vec(),
        game_unit_type_table: lineup_code::game_unit_type_table().to_vec(),
        constants: LineupConstants {
            random_pet_base: lineup_code::RANDOM_PET_BASE,
            random_skill_game_id: lineup_code::RANDOM_SKILL_GAME_ID,
            random_iv_sentinel: lineup_code::RANDOM_IV_SENTINEL,
        },
    };
    serde_json::to_string(&dump).unwrap_or_default()
}

// ══════════════════════════════════════════════
//  单元测试（DTO 转换 + 导出函数逻辑）
// ══════════════════════════════════════════════

#[cfg(test)]
mod tests {
    use super::*;

    /// 会话级测试串行锁：wasm 会话是进程内全局单例（SESSION），多个「start→step→查询」
    /// 测试若并行执行会互相踩状态。涉及会话的测试统一先取此锁，串行隔离。
    static SESSION_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 测试串行锁（**毒化自动恢复**）：会话是进程级全局，测试必须串行；但某个用例
    /// 断言失败后锁会被毒化，若用 `.lock().unwrap()` 会让其后所有用例级联失败
    /// （2026-11-11 实测：1 条真失败 → 21 条红，真失败被淹没）。恢复语义与
    /// `battle_session::session_lock` 一致。
    fn test_session_lock() -> std::sync::MutexGuard<'static, ()> {
        SESSION_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    // test_dto_roundtrip_pet_stats / test_parse_rounding_mode_fallback /
    // test_parse_skill_category_fallback / test_parse_element_type：随实现迁入
    // boundary-common（dto.rs / parse.rs 测试模块），此处不再重复。

    #[test]
    fn test_get_type_effectiveness_fire_vs_grass() {
        // 火克草 → 2.0
        let mult = damage_core::type_chart::full_type_chart()
            .multiplier_against(damage_core::ElementType::Fire, &[damage_core::ElementType::Grass]);
        assert!((mult - 2.0).abs() < 1e-10);
    }

    /// ADR-178 回归：同侧同名两只（双圣水守护）——实体锚把两只分开：
    /// ① 首拍行回填（第二行名字链恒落首只 ⇒ 定向改道行下标槽）；② 次拍实体精确
    /// 命中；③ `activeEntities` 实体权威切 current_idx；④ 快照透出 `pets[i].entityId`。
    /// 修复前行为：两行 HP 全写首只 + 出战位按名字恒指首只（实机「板凳技能混进
    /// 推荐」的结构性土壤）。
    #[test]
    fn protocol_truth_entity_anchor_separates_same_name_pets() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let json = r#"{
            "my": {"pets": [
                {"name": "圣水守护", "types": ["water"], "hp": 200, "entity_id": 101, "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]},
                {"name": "圣水守护", "types": ["water"], "hp": 200, "entity_id": 102, "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]}
            ]},
            "enemy": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 150,
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}]
            }]}
        }"#;
        battle_session::start(json, "Free", None).expect("开局成功");
        let payload = r#"{
            "myIndex": 0,
            "sides": {"my": [
                {"name": "圣水守护", "entityId": 101, "hp": 111, "hpMax": 200, "index": 0},
                {"name": "圣水守护", "entityId": 102, "hp": 222, "hpMax": 200, "index": 1}
            ]},
            "activeEntities": {"my": 102}
        }"#;
        // 首拍（播种已带锚）：实体直接精确命中，零回填。
        let receipt = battle_apply_protocol_truth(payload).expect("注入成功");
        let r: serde_json::Value = serde_json::from_str(&receipt).expect("回执 JSON");
        assert_eq!(r["entityRowHits"].as_u64(), Some(2), "播种锚 ⇒ 两行实体命中: {receipt}");
        assert_eq!(r["entityRowBackfills"].as_u64(), Some(0));
        assert_eq!(r["entityActiveHits"].as_u64(), Some(1), "activeEntities 实体命中: {receipt}");
        // 快照：HP 按实体分开 + current_idx 实体权威 + entityId 透出。
        let snap = battle_current_snapshot().expect("快照存在");
        let s: serde_json::Value = serde_json::from_str(&snap).expect("快照 JSON");
        let my_pets = &s["sides"][0]["pets"];
        assert_eq!(my_pets[0]["hp"].as_i64(), Some(111), "实体 101 的 HP 落槽 0");
        assert_eq!(my_pets[1]["hp"].as_i64(), Some(222), "实体 102 的 HP 落槽 1（不再串首只）");
        assert_eq!(my_pets[0]["entityId"].as_u64(), Some(101), "快照透出实体锚 0");
        assert_eq!(my_pets[1]["entityId"].as_u64(), Some(102), "快照透出实体锚 1");
        assert_eq!(s["sides"][0]["current_idx"].as_u64(), Some(1), "出战位 = 实体 102 所在槽");
        let _ = battle_session::end();

        // ── 阶段B：播种不带锚（中盘启动/旧客户端形态）⇒ 注入行回填 + 同名定向改道 ──
        let json_no_anchor = r#"{
            "my": {"pets": [
                {"name": "圣水守护", "types": ["water"], "hp": 200, "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]},
                {"name": "圣水守护", "types": ["water"], "hp": 200, "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]}
            ]},
            "enemy": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 150,
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}]
            }]}
        }"#;
        battle_session::start(json_no_anchor, "Free", None).expect("无锚开局成功");
        let receipt_b = battle_apply_protocol_truth(payload).expect("注入成功");
        let rb: serde_json::Value = serde_json::from_str(&receipt_b).expect("回执 JSON");
        assert_eq!(rb["entityRowBackfills"].as_u64(), Some(2), "无锚 ⇒ 两实体回填: {receipt_b}");
        assert_eq!(
            rb["entityConflicts"].as_u64(),
            Some(1),
            "第二行名字链落首只（已绑 101）⇒ 计一次冲突并定向改道行下标槽: {receipt_b}"
        );
        assert_eq!(rb["entityActiveHits"].as_u64(), Some(1), "回填同拍即可实体切出战位");
        let snap_b = battle_current_snapshot().expect("快照存在");
        let sb: serde_json::Value = serde_json::from_str(&snap_b).expect("快照 JSON");
        let pets_b = &sb["sides"][0]["pets"];
        assert_eq!(pets_b[0]["hp"].as_i64(), Some(111), "回填后实体 101 的 HP 落槽 0");
        assert_eq!(pets_b[1]["hp"].as_i64(), Some(222), "回填后实体 102 的 HP 落槽 1（定向改道生效）");
        assert_eq!(sb["sides"][0]["current_idx"].as_u64(), Some(1), "回填同拍实体权威切出战位");
        let _ = battle_session::end();
    }

    /// [P1-15] 会话态搜索（WASM 镜像）：battle_session 建立后
    /// search_current_state 基于当前会话状态搜索（非快照重播种）。
    /// 验证：无会话 → None；活跃会话 → 合法动作 JSON；结束会话 → None。
    #[test]
    fn session_search_current_state_returns_action() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵B", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        // 清空可能残留的旧会话（单会话全局共享，保证本测试从空会话开始）
        let _ = battle_session::end();
        assert!(
            battle_session::search_current_state(0, "Free").is_none(),
            "无活动会话时应返回 None"
        );
        battle_session::start(json, "Free", None).expect("开局成功");
        let out = battle_session::search_current_state(0, "Free").expect("活跃会话应能搜出动作");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        assert!(
            v["type"] == "use_skill" || v["type"] == "switch_pet" || v["type"] == "resonance_only",
            "动作类型非法: {v}"
        );
        // 结束会话后 → None
        let _ = battle_session::end();
        assert!(
            battle_session::search_current_state(0, "Free").is_none(),
            "会话结束后应返回 None"
        );
    }

    /// 会话态动作统计导出按 Rust 呈现语义闸门（ADR-460 D4；用户 2026-12-07 裁定）：
    /// 单合法动作照常搜索（不再是写死的占位 100%），`win_rate` 只在访问数 ≥
    /// `MIN_VISITS_FOR_RATE` 时才有值，否则为 null 且 `sufficiency = insufficient`。
    #[test]
    fn session_action_stats_gate_win_rate_by_visits() {
        use battle_ai::advisor_presentation::MIN_VISITS_FOR_RATE;
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [{"name": "耗竭一击", "power": 200, "type": "light", "category": "magical", "energy_cost": 99}]
            }]},
            "enemy": {"pets": [{
                "name": "水灵B", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        assert!(
            battle_session::search_current_state_stats(0, "Free").is_none(),
            "无活动会话时应返回 None"
        );
        battle_session::start(json, "Free", None).expect("开局成功");
        let out = battle_session::search_current_state_stats(0, "Free").expect("活跃会话应有统计");
        let rows: Vec<serde_json::Value> = serde_json::from_str(&out).expect("JSON 数组");
        assert_eq!(
            rows.len(),
            1,
            "夹具我方唯一的配招能耗 99 付不起，根层只剩开局补位的默认技能: {out}"
        );
        let row = &rows[0];
        let visits = row["visits"].as_u64().expect("visits");
        assert!(
            visits >= 2,
            "单合法动作也照常搜索，不再是占位的 1 次: {out}"
        );
        let min = u64::from(MIN_VISITS_FOR_RATE);
        assert_eq!(row["min_visits_for_rate"].as_u64(), Some(min));
        let expected_sufficiency = if visits < min {
            "insufficient"
        } else if visits >= u64::from(battle_ai::advisor_presentation::HIGH_CONFIDENCE_VISITS) {
            "high_confidence"
        } else {
            "normal"
        };
        assert_eq!(row["sufficiency"], expected_sufficiency, "{out}");
        let rate = row["win_rate"].as_f64();
        assert_eq!(
            rate.is_some(),
            visits >= min,
            "win_rate 是否有值只取决于访问数: {out}"
        );
        if let Some(r) = rate {
            assert!((0.0..=1.0).contains(&r), "{out}");
        }
        let _ = battle_session::end();
    }

    /// [M2 2-2 · ADR-044] session_advice 五区块导出：无会话 → None；活跃会话 →
    /// 五区块 JSON 键齐（含 my_recommendation.best_action）；会话结束 → None。
    /// FFI 测试 `session_advice_exports_five_blocks` 的同契约镜像（双容器同语义）。
    #[test]
    fn session_advice_exports_five_blocks() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        assert!(
            battle_session::advice().is_none(),
            "无活动会话时应返回 None"
        );
        battle_session::start(json, "Free", None).expect("开局成功");
        let raw = battle_session::advice().expect("活跃会话应产出五区块建议");
        let v: serde_json::Value = serde_json::from_str(&raw).expect("合法 JSON");
        for key in [
            "turn",
            "situation_summary",
            "risk_alert",
            "my_recommendation",
            "enemy_prediction",
            "tendency",
        ] {
            assert!(v.get(key).is_some(), "五区块缺键 {key}: {v}");
        }
        assert!(
            v["my_recommendation"]["best_action"].is_string()
                && !v["my_recommendation"]["best_action"].as_str().unwrap().is_empty(),
            "my_recommendation.best_action 应为非空展示名"
        );
        let _ = battle_session::end();
        assert!(
            battle_session::advice().is_none(),
            "会话结束后应返回 None"
        );
    }

    /// ADR-460 D3：军师搜索作业全流程（wasm 会话 → 作业）——打开当前决策点快照（只打开
    /// 不搜索）→ `step` 推进（首次迭代铺满根层）→ 装配带 ADR-460 新增字段（running）→
    /// 停止后不再推进（finished）→ 丢弃后不可访问；`advice()` 为读操作（P2-2a）：无作业
    /// 时「推演中」（running + 样本 0），有作业时读里程碑缓存的装配结果，停止位翻转强制
    /// 重装配让 finished 可见；无活动会话时打不开。
    /// 作业表是单槽：再次打开覆盖上一个决策点的作业（旧 id 失效）；对局结束清空。
    #[test]
    fn advisor_job_lifecycle_step_assemble_stop_drop() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        // 无活动会话：打不开，无停发载荷。
        let started: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        assert_eq!(started["job_id"], 0, "{started}");
        assert!(started["stop_payload"].is_null(), "{started}");

        battle_session::start(json, "Free", None).expect("开局成功");

        // P2-2a 读操作：尚无作业 ⇒ 「推演中」载荷（与装配输出同构：running + 样本 0 +
        // 不充分），不手拼形状、不走同步搜索。
        let pending: serde_json::Value =
            serde_json::from_str(&battle_session::advice().expect("有会话必有载荷")).unwrap();
        {
            let rec = &pending["my_recommendation"];
            assert_eq!(rec["search_status"], "running", "推演中: {rec}");
            assert_eq!(rec["simulations"], 0, "推演中样本 0（L1-019：0 而非 null）: {rec}");
            assert_eq!(rec["sufficiency"], "insufficient", "{rec}");
            assert_eq!(
                rec["actions"],
                serde_json::json!([]),
                "推演中无动作行: {rec}"
            );
        }

        // 打开作业：只打开不搜索（首个快照为空）；种子由 Rust 从决策点指纹派生（宿主不传）。
        let started: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_id = u32::try_from(started["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(job_id > 0, "应成功打开作业: {started}");
        let progress = |id: u32| -> serde_json::Value {
            serde_json::from_str(&battle_session::advisor_job_progress(id).expect("作业存在")).unwrap()
        };
        let step = |id: u32, n: u32| -> serde_json::Value {
            serde_json::from_str(&battle_session::advisor_job_step(id, n).expect("作业存在")).unwrap()
        };
        let opened = progress(job_id);
        assert_eq!(opened["iterations"], 0, "打开不搜索: {opened}");
        assert_eq!(opened["my_simulations"], 0, "打开不铺根层: {opened}");
        assert_eq!(opened["my_actions"], serde_json::json!([]), "{opened}");

        // step 推进 20 次：首次迭代铺满我方根层，计数增加、未停止。
        let stepped: serde_json::Value = step(job_id, 20);
        assert_eq!(stepped["iterations"], 20, "{stepped}");
        assert_eq!(stepped["stopped"], false);
        // 模拟数 = 根层动作数（首次迭代一次铺满）+ 20 次迭代里轮到我方的次数。
        let my_rows = stepped["my_actions"].as_array().map_or(0, Vec::len) as u64;
        let (my_n, enemy_n) = battle_ai::MY_ENEMY_ITERATION_RATIO;
        let period = u64::from(my_n + enemy_n);
        let my_iters = (20 / period) * u64::from(my_n) + u64::from((20 % period).min(u64::from(my_n)));
        assert!(
            my_rows >= 2 && my_iters >= 1,
            "夹具须为多动作局面，否则测不到「铺根层 + 加深」: {stepped}"
        );
        assert_eq!(
            stepped["my_simulations"],
            my_rows + my_iters,
            "首次迭代铺满我方根层、其后每次迭代 1 次模拟: {stepped}"
        );
        assert!(stepped["my_actions"].is_array());
        assert!(
            stepped["my_actions"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["visits"].as_u64().unwrap_or(0) >= 1),
            "根层每个动作至少 1 次访问: {stepped}"
        );

        // 装配：running、根访问数与进度一致、不推进搜索。
        let advice: serde_json::Value =
            serde_json::from_str(&battle_session::advisor_job_assemble(job_id).unwrap()).unwrap();
        assert_eq!(advice["my_recommendation"]["search_status"], "running");
        assert_eq!(advice["my_recommendation"]["root_visits"], stepped["my_root_visits"]);
        assert_eq!(progress(job_id)["iterations"], 20, "装配不推进搜索");

        // P2-2a 读操作（带里程碑缓存）：advice() 读作业装配，与显式装配一致；
        // 里程碑内再 step 几次后再读 ⇒ 返回**同一份缓存字符串**（零重装配）。
        let read1 = battle_session::advice().expect("有作业必有装配读数");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&read1).unwrap(),
            advice,
            "读操作与显式装配同构"
        );
        let _ = step(job_id, 5);
        let read2 = battle_session::advice().expect("读操作常量级");
        assert_eq!(read2, read1, "样本未过里程碑（20→25 < 20+64）⇒ 缓存命中，逐字相同");
        // 过里程碑：step 到样本数翻倍以上 ⇒ 重装配，数字变新。
        let _ = step(job_id, 120);
        let read3 = battle_session::advice().expect("读操作常量级");
        assert_ne!(read3, read1, "过里程碑必须重装配（模拟数应已变新）");

        // 停止：step 不再推进，装配状态转 finished。
        let pre_stop = progress(job_id);
        assert!(battle_session::advisor_job_stop(job_id));
        let frozen: serde_json::Value =
            serde_json::from_str(&battle_session::advisor_job_step(job_id, 20).unwrap()).unwrap();
        assert_eq!(frozen["iterations"], pre_stop["iterations"], "停止后不得推进: {frozen}");
        assert_eq!(frozen["stopped"], true);
        let advice: serde_json::Value =
            serde_json::from_str(&battle_session::advisor_job_assemble(job_id).unwrap()).unwrap();
        assert_eq!(advice["my_recommendation"]["search_status"], "finished");
        // 停止位翻转强制重装配：advice() 的缓存感知 stopped 变化 ⇒ finished 可见。
        let read_stopped = battle_session::advice().expect("读操作常量级");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&read_stopped).unwrap()["my_recommendation"]
                ["search_status"],
            "finished",
            "停止位翻转必须击穿缓存"
        );

        // 丢弃：释放后不可访问；重复丢弃返回 false。
        assert!(battle_session::advisor_job_drop(job_id));
        assert!(!battle_session::advisor_job_drop(job_id));
        assert!(battle_session::advisor_job_progress(job_id).is_none());

        // 单槽：再次打开 = 覆盖上一个决策点的作业，旧 id 立即失效、新 id 递增。
        let first: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let first_id = u32::try_from(first["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(first_id > job_id, "新作业 id 递增: {first}");
        // 种子由决策点派生：同一决策点打开两次、各 step 同样次数，进度逐值相同（宿主不参与播种）。
        let first_progress = step(first_id, 7);
        assert_eq!(first_progress["iterations"], 7, "{first_progress}");
        let second: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let second_id = u32::try_from(second["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(second_id > first_id, "新作业 id 递增: {second}");
        assert!(battle_session::advisor_job_progress(first_id).is_none(), "旧决策点的作业被覆盖");
        assert_eq!(step(second_id, 7), first_progress, "同决策点同种子 ⇒ 同一条搜索轨迹");

        // 对局结束：在途作业清空（宿主漏调 drop 也不泄漏树内存）。
        let _ = battle_session::end();
        assert!(battle_session::advisor_job_progress(second_id).is_none(), "end 应清空作业表");
    }

    /// RM-LINEUP-007 B：计划步偏置提示 setter → 会话 → 快照 → Worker 作业全链透传。
    #[test]
    fn advisor_plan_prior_setter_and_snapshot_propagation() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"id": "12345", "name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        let no_sess: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior("{}", "[]")).unwrap();
        assert_eq!(no_sess["status"], "no_session", "{no_sess}");

        battle_session::start(json, "Free", None).expect("开局成功");
        let plan = r#"{"schema":"team_gamescript/v1","steps":[{"goal":"setup_weather","actions":[{"type":"skill","ref":12345}]}]}"#;
        let applied: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior(plan, "[]")).unwrap();
        assert_eq!(applied["status"], "applied", "{applied}");
        assert_eq!(applied["stepIndex"], 1, "{applied}");
        assert_eq!(applied["actions"], 1, "{applied}");

        let bytes = battle_session::advisor_session_snapshot_export().expect("可导出快照");
        let snap = battle_ai::decode_snapshot(&bytes).expect("快照可解码");
        let hint = snap.plan_prior.as_ref().expect("快照应携带计划先验提示");
        assert_eq!(hint.step_index, 1);
        assert_eq!(hint.actions[0].ref_id.as_deref(), Some("12345"));
        let (job_id, _) = battle_session::advisor_job_start_from_snapshot(&bytes).expect("可开作业");
        assert!(job_id > 0);
        assert!(battle_session::advisor_job_drop(job_id));

        // 空剧本 ⇒ 清空提示（不偏置），快照同步为空。
        let cleared: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior("", "[]")).unwrap();
        assert_eq!(cleared["status"], "none", "{cleared}");
        let bytes2 = battle_session::advisor_session_snapshot_export().expect("可导出快照");
        let snap2 = battle_ai::decode_snapshot(&bytes2).expect("快照可解码");
        assert!(snap2.plan_prior.is_none(), "清空后快照不得残留旧计划提示");
        let _ = battle_session::end();
    }

    /// RM-AI-031 剩余批：goal 词表注入 → 剧本先验启用组装里程碑折叠器 → evidence
    /// 计数进 confidence 回包；幂等（重复 set_plan_prior 不重复计）与清剧本降级。
    #[test]
    fn advisor_goal_vocab_injection_and_milestone_pipeline() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150, "energy": 10, "energy_cap": 10,
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160, "energy": 10, "energy_cap": 10,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        let no_sess: serde_json::Value = serde_json::from_str(
            &crate::advisor_load_goal_vocab(r#"{"vocab_version":"t","goals":[]}"#, "{}"),
        )
        .unwrap();
        assert_eq!(no_sess["status"], "no_session", "{no_sess}");

        battle_session::start(json, "Free", None).expect("开局成功");
        // 非法词表/绑定 ⇒ 显式拒收（不猜）。
        let bad_v: serde_json::Value = serde_json::from_str(
            &crate::advisor_load_goal_vocab("not-json", "{}"),
        )
        .unwrap();
        assert_eq!(bad_v["status"], "invalid_vocab", "{bad_v}");
        let bad_b: serde_json::Value = serde_json::from_str(
            &crate::advisor_load_goal_vocab(r#"{"vocab_version":"t","goals":[]}"#, "not-json"),
        )
        .unwrap();
        assert_eq!(bad_b["status"], "invalid_bindings", "{bad_b}");

        // 合法注入 + 剧本先验启用 ⇒ 折叠器组装；回包带里程碑证据键（全零起步，
        // 该夹具无天气事件 ⇒ 计数 0，confidence 走偏离滞回=1.0）。
        let vocab = r#"{"vocab_version":"test","goals":[{"id":"setup_weather","name":"开天气","predicate":{"all_of":[{"kind":"weather_active","weather":"<体系天气>"}]}}]}"#;
        let bindings = r#"{"weather_sets":{"体系天气":[5]}}"#;
        let loaded: serde_json::Value =
            serde_json::from_str(&crate::advisor_load_goal_vocab(vocab, bindings)).unwrap();
        assert_eq!(loaded["status"], "applied", "{loaded}");

        let plan = r#"{"schema":"team_gamescript/v1","steps":[{"goal":"setup_weather","actions":[{"type":"skill","ref":12345}]}]}"#;
        let first: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior(plan, "[]")).unwrap();
        assert_eq!(first["status"], "applied", "{first}");
        assert_eq!(first["milestonesCompleted"], 0, "{first}");
        assert_eq!(first["milestonesLost"], 0);
        assert_eq!(first["confidence"], 1.0);

        // 幂等：重复调用不重复计（adapter 游标；无新事件 ⇒ 计数不变）。
        let second: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior(plan, "[]")).unwrap();
        assert_eq!(second["milestonesCompleted"], first["milestonesCompleted"]);

        // 空剧本 ⇒ 折叠器丢弃（清剧本降级）。
        let cleared: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior("", "[]")).unwrap();
        assert_eq!(cleared["status"], "none", "{cleared}");
        let _ = battle_session::end();
    }

    /// RM-AI-031 剩余批 B：条件矛盾管线——剧本当前步 when（纯阵容静态）指向对手
    /// 阵容里不存在的宠 ⇒ eval_when=False ⇒ conditionContradicted=true ⇒ confidence=0；
    /// 条件指向在场对手 ⇒ 正常不判。
    #[test]
    fn advisor_script_when_contradiction_sets_confidence_zero() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150, "energy": 10, "energy_cap": 10,
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160, "energy": 10, "energy_cap": 10,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        battle_session::start(json, "Free", None).expect("开局成功");

        // 条件指向对手阵容里不存在的宠 ⇒ 矛盾 ⇒ confidence 0。
        let bad_plan = r#"{"schema":"team_gamescript/v1","steps":[{"goal":"setup_weather","when":{"text":"对手有龙炎王","status":"explicit","expr":{"kind":"opponent_has_pet","name":"龙炎王"}},"actions":[{"type":"skill","ref":12345}]}]}"#;
        let applied: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior(bad_plan, "[]")).unwrap();
        assert_eq!(applied["status"], "applied", "{applied}");
        assert_eq!(applied["conditionContradicted"], true, "{applied}");
        assert_eq!(applied["confidence"], 0.0, "{applied}");
        // RM-AI-031 呈现路：矛盾触发 replan_advice（建议非动作）。
        assert_eq!(applied["replanAdvice"]["kind"], "condition_contradicted", "{applied}");
        // RM-AI-031 剩余：回合窗估计（eta_rounds_est 首片；additive，显式 estimate 标签）。
        assert_eq!(applied["etaRoundsEst"]["estimate"], true, "{applied}");
        assert!(applied["etaRoundsEst"]["my_lives"].is_i64(), "{applied}");

        // 条件指向在场对手（水灵C）⇒ 不矛盾（confidence 1.0）。
        let good_plan = r#"{"schema":"team_gamescript/v1","steps":[{"goal":"setup_weather","when":{"text":"对手有水灵C","status":"explicit","expr":{"kind":"opponent_has_pet","name":"水灵C"}},"actions":[{"type":"skill","ref":12345}]}]}"#;
        let applied2: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_plan_prior(good_plan, "[]")).unwrap();
        assert_eq!(applied2["status"], "applied", "{applied2}");
        assert_eq!(applied2["conditionContradicted"], false, "{applied2}");
        assert_eq!(applied2["confidence"], 1.0, "{applied2}");
        assert!(applied2["replanAdvice"].is_null(), "无触发 ⇒ replanAdvice null: {applied2}");
        let _ = battle_session::end();
    }

    /// ADR-584 P1 后段切片：均衡安全底 setter → 会话字段 → 作业打开时采样 → 快照透传。
    /// 验证：默认关无键；启用后作业输出 additive `equity_floor`；打开后 set 不影响在途作业；
    /// 新作业/Worker 快照作业按采样配置输出。
    #[test]
    fn advisor_equity_floor_setter_sampling_and_snapshot() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150, "energy": 10, "energy_cap": 10,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "强化", "power": 0, "type": "normal", "category": "status", "energy_cost": 2}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160, "energy": 10, "energy_cap": 10,
                "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7},
                    {"name": "水盾", "power": 0, "type": "water", "category": "defense", "energy_cost": 2}
                ]
            }]}
        }"#;
        let _ = battle_session::end();
        let no_sess: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_equity_floor(true, 0.2, 2)).unwrap();
        assert_eq!(no_sess["status"], "no_session", "{no_sess}");

        battle_session::start(json, "Free", None).expect("开局成功");
        // 默认关：作业输出无 equity_floor 键。
        let started: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_off = started["job_id"].as_u64().unwrap_or(0) as u32;
        let advice_off: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(job_off).expect("可装配")).unwrap();
        assert!(
            advice_off.get("equity_floor").is_none(),
            "默认关不得输出键: {advice_off}"
        );
        assert!(battle_session::advisor_job_drop(job_off));

        // 启用（预算 0.2 / 最少 2 样本）。
        let applied: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_equity_floor(true, 0.2, 2)).unwrap();
        assert_eq!(applied["status"], "applied", "{applied}");
        assert_eq!(applied["enabled"], true);
        assert_eq!(applied["budget"], 0.2);
        assert_eq!(applied["min_samples"], 2);

        // 打开作业（采样配置）→ 输出 additive 块；无观测 ⇒ gate_closed。
        let started: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_on = started["job_id"].as_u64().unwrap_or(0) as u32;
        let advice_on: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(job_on).expect("可装配")).unwrap();
        let floor = advice_on
            .get("equity_floor")
            .unwrap_or_else(|| panic!("启用后应输出 equity_floor: {advice_on}"));
        assert_eq!(floor["schema"], "equity_floor/v1");
        assert_eq!(floor["gate"]["status"], "gate_closed");
        assert_eq!(floor["gate"]["reason"], "min_samples");
        assert_eq!(floor["lambda"], 0.0);
        assert_eq!(floor["budget"], 0.2);

        // 打开后关闭配置：在途作业按打开时采样，不受影响（仍输出且预算 0.2）。
        let disabled: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_equity_floor(false, 0.2, 2)).unwrap();
        assert_eq!(disabled["status"], "applied", "{disabled}");
        assert_eq!(disabled["enabled"], false);
        let advice_inflight: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(job_on).expect("可装配")).unwrap();
        assert_eq!(
            advice_inflight["equity_floor"]["budget"], 0.2,
            "在途作业应按打开时采样的配置输出: {advice_inflight}"
        );
        assert!(battle_session::advisor_job_drop(job_on));

        // 重新打开作业（此时会话已关）⇒ 无键。
        let started: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_off2 = started["job_id"].as_u64().unwrap_or(0) as u32;
        let advice_off2: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(job_off2).expect("可装配")).unwrap();
        assert!(
            advice_off2.get("equity_floor").is_none(),
            "关闭后新作业不得输出键: {advice_off2}"
        );
        assert!(battle_session::advisor_job_drop(job_off2));

        // 再启用（新预算 0.3 / 1 样本）→ 快照透传 → Worker 作业输出同一配置块。
        let _ = crate::advisor_set_equity_floor(true, 0.3, 1);
        let bytes = battle_session::advisor_session_snapshot_export().expect("可导出快照");
        let snap = battle_ai::decode_snapshot(&bytes).expect("快照可解码");
        let snap_ctx = snap
            .equity_floor
            .as_ref()
            .expect("快照应携带均衡安全底上下文");
        assert_eq!(snap_ctx.config().budget, 0.3);
        assert_eq!(snap_ctx.config().min_samples, 1);
        let worker_started: serde_json::Value = serde_json::from_str(
            &crate::advisor_job_start_from_snapshot(&bytes).expect("Worker 可开作业"),
        )
        .unwrap();
        let worker_job = worker_started["job_id"].as_u64().unwrap_or(0) as u32;
        let worker_advice: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(worker_job).expect("可装配"))
                .unwrap();
        assert_eq!(
            worker_advice["equity_floor"]["budget"], 0.3,
            "Worker 作业应沿用快照配置: {worker_advice}"
        );
        assert_eq!(worker_advice["equity_floor"]["schema"], "equity_floor/v1");
        assert!(battle_session::advisor_job_drop(worker_job));

        // 非法预算 ⇒ 拒绝配置（不改会话）。
        let invalid: serde_json::Value = serde_json::from_str(&crate::advisor_set_equity_floor(
            true,
            f64::NAN,
            1,
        ))
        .unwrap();
        assert_eq!(invalid["status"], "invalid_config", "{invalid}");
        let _ = battle_session::end();
    }

    /// ADR-590：对手倾向有界剥削 setter → 会话字段 → 作业打开时采样 → 快照透传。
    /// 与 equity_floor 测试镜像，方向相反：**会话默认开**（输出含 `bounded_exploit` 键、
    /// Stage 2 冻结预算 0.03）→ 回滚关闭无键 → 再启用自定义配置 → 快照/Worker 透传。
    #[test]
    fn advisor_bounded_exploit_default_on_rollback_and_snapshot() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150, "energy": 10, "energy_cap": 10,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "强化", "power": 0, "type": "normal", "category": "status", "energy_cost": 2}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160, "energy": 10, "energy_cap": 10,
                "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7},
                    {"name": "水盾", "power": 0, "type": "water", "category": "defense", "energy_cost": 2}
                ]
            }]}
        }"#;
        let _ = battle_session::end();
        let no_sess: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_bounded_exploit(false, 0.03, 4)).unwrap();
        assert_eq!(no_sess["status"], "no_session", "{no_sess}");

        battle_session::start(json, "Free", None).expect("开局成功");
        // **默认开**：作业输出含 bounded_exploit 键、契约 schema、冻结预算 0.03；
        // 无观测 ⇒ 门控关闭（min_samples）+ λ=0（偏移全零，建议行为不变）。
        let started: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_on = started["job_id"].as_u64().unwrap_or(0) as u32;
        let advice_on: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(job_on).expect("可装配")).unwrap();
        let be = advice_on
            .get("bounded_exploit")
            .unwrap_or_else(|| panic!("默认开应输出 bounded_exploit: {advice_on}"));
        assert_eq!(be["schema"], "bounded_exploit/v1");
        assert_eq!(be["budget"], 0.03);
        assert_eq!(be["lambda"], 0.0, "无观测不得偏移");
        assert_eq!(be["gate"]["status"], "gate_closed");
        assert_eq!(be["gate"]["reason"], "min_samples");
        assert_eq!(be["tendency"]["observed_turns"], 0);
        assert!(
            battle_session::advisor_job_drop(job_on),
            "默认开作业可丢弃"
        );

        // 回滚关闭：新作业无键。
        let disabled: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_bounded_exploit(false, 0.03, 4)).unwrap();
        assert_eq!(disabled["status"], "applied", "{disabled}");
        assert_eq!(disabled["enabled"], false);
        let started: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_off = started["job_id"].as_u64().unwrap_or(0) as u32;
        let advice_off: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(job_off).expect("可装配")).unwrap();
        assert!(
            advice_off.get("bounded_exploit").is_none(),
            "回滚后新作业不得输出键: {advice_off}"
        );
        assert!(battle_session::advisor_job_drop(job_off));

        // 再启用（预算 0.2 / 1 样本）→ 快照透传 → Worker 作业沿用配置。
        let applied: serde_json::Value =
            serde_json::from_str(&crate::advisor_set_bounded_exploit(true, 0.2, 1)).unwrap();
        assert_eq!(applied["status"], "applied", "{applied}");
        assert_eq!(applied["enabled"], true);
        assert_eq!(applied["budget"], 0.2);
        assert_eq!(applied["min_samples"], 1);
        let bytes = battle_session::advisor_session_snapshot_export().expect("可导出快照");
        let snap = battle_ai::decode_snapshot(&bytes).expect("快照可解码");
        let snap_ctx = snap
            .bounded_exploit
            .as_ref()
            .expect("快照应携带有界剥削上下文");
        assert_eq!(snap_ctx.config().budget, 0.2);
        assert_eq!(snap_ctx.config().min_samples, 1);
        let worker_started: serde_json::Value = serde_json::from_str(
            &crate::advisor_job_start_from_snapshot(&bytes).expect("Worker 可开作业"),
        )
        .unwrap();
        let worker_job = worker_started["job_id"].as_u64().unwrap_or(0) as u32;
        let worker_advice: serde_json::Value =
            serde_json::from_str(&crate::advisor_job_assemble(worker_job).expect("可装配"))
                .unwrap();
        assert_eq!(
            worker_advice["bounded_exploit"]["budget"], 0.2,
            "Worker 作业应沿用快照配置: {worker_advice}"
        );
        assert_eq!(worker_advice["bounded_exploit"]["schema"], "bounded_exploit/v1");
        assert!(battle_session::advisor_job_drop(worker_job));

        // 非法预算 ⇒ 拒绝配置（不改会话）。
        let invalid: serde_json::Value = serde_json::from_str(
            &crate::advisor_set_bounded_exploit(true, f64::NAN, 1),
        )
        .unwrap();
        assert_eq!(invalid["status"], "invalid_config", "{invalid}");
        let _ = battle_session::end();
    }

    /// ADR-460 P2：无损快照通道（主窗导出 → Worker 从字节开作业）。会话内直接开的作业与
    /// 快照开的作业同状态、同种子（`decision_seed` 从状态派生，两侧各自算）⇒ 推进相同迭代
    /// 数后进度逐字段相等——「Worker 与主线程同种子结果一致」的 wasm 侧核心证据。
    /// 另验：无会话导出 None；坏字节 / 带尾字节开不了作业。
    ///
    /// 覆盖范围说明（复核 2026-12-08）：本测夹具是 1v1 开局态，嵌套集合（buffs / 状态 /
    /// 习惯账本）全空——`SnapBattle` 开局 JSON 装不下中盘集合，会话也没有注入中盘 map 的
    /// 公开路径。「非空集合下往返两侧作业等价（= 搜索不依赖 map 迭代序）」由 battle-ai 层
    /// 同名属性测试覆盖（`advisor_snapshot::tests::snapshot_round_trip_opens_identical_jobs`，
    /// 富夹具：三变体 buff key + 状态 + 特性计数 + 冷却 + 习惯账本，且断言夹具非空）。本测
    /// 验证通道层（wasm 导出/导入与作业表交互），两层合起来才是完整证据。
    #[test]
    fn advisor_snapshot_channel_matches_in_session_job() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_session::end();
        // 无活动会话：导不出快照。
        assert!(battle_session::advisor_session_snapshot_export().is_none());

        battle_session::start(json, "Standard", None).expect("开局成功");
        let bytes = battle_session::advisor_session_snapshot_export().expect("导出快照");
        assert!(!bytes.is_empty());

        // 快照开的作业：种子从状态派生 ⇒ 与会话内开的作业同轨迹。
        let from_snap: (u32, Option<String>) =
            battle_session::advisor_job_start_from_snapshot(&bytes).expect("快照可开作业");
        let snap_id = from_snap.0;
        assert!(snap_id > 0);
        let snap_progress: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(snap_id, 9).expect("作业存在"),
        )
        .unwrap();
        assert_eq!(snap_progress["iterations"], 9, "{snap_progress}");

        // 会话内开的（另一个决策点作业被覆盖）：同状态同种子 ⇒ 与快照作业逐字段一致。
        let in_session: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let in_session_id = u32::try_from(in_session["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(in_session_id > snap_id, "单槽表 id 递增: {in_session}");
        let in_session_progress: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(in_session_id, 9).expect("作业存在"),
        )
        .unwrap();
        assert_eq!(
            in_session_progress, snap_progress,
            "同状态同种子：快照通道开的作业必须与会话内开的同轨迹"
        );

        // 坏字节 / 带尾字节：开不了（版本错位兜底；正常由握手先拦）。
        assert!(battle_session::advisor_job_start_from_snapshot(&[0xde, 0xad]).is_none());
        let mut padded = bytes.clone();
        padded.push(0x00);
        assert!(battle_session::advisor_job_start_from_snapshot(&padded).is_none());

        let _ = battle_session::end();
    }

    /// ADR-487 宿主通道端到端（wasm）：安装 `belief_domain/v1` + 开启信念配置后——
    /// ① 作业进度透出 `belief`（K=3 双树多世界、effective_worlds/world_weights 可观测）；
    /// ② 快照通道携带公开观测可见性，Worker 侧从快照开出的作业与会话内作业逐字段一致；
    /// ③ 公开施放后 `observed_skill_slots` 记账且快照可见性含已揭示号位（号位保序），
    ///    变形/追加技能不写携带槽。
    #[test]
    fn belief_multiworld_job_progress_and_snapshot_channel() {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                let _ = crate::set_advisor_belief_config(r#"{"enabled":false}"#);
                battle_ai::perception::belief::BeliefDomainStore::global().clear();
                let _ = battle_session::end();
            }
        }
        let _session_guard = test_session_lock();
        let _ = battle_session::end();
        let _ = crate::set_advisor_belief_config(r#"{"enabled":false}"#);
        battle_ai::perception::belief::BeliefDomainStore::global().clear();
        let _guard = Guard;

        let skill = |name: &str, power: i32, category: &str, energy_cost: i32| {
            serde_json::json!({
                "id": name, "name": name, "power": power, "type": "normal",
                "category": category, "priority": 0, "energy_cost": energy_cost,
                "max_hits": null, "has_additional_effects": false, "transmission": 0,
                "has_burst": false, "counter_type": "none", "is_combo": false,
                "is_interrupt": false, "is_charge_skill": false, "is_swift": false,
                "is_common": false, "qiao_bian_scope": null, "self_cooldown": 0
            })
        };
        let domain_json = serde_json::json!({
            "schema": "belief_domain/v1",
            "version": "wasm-test-domain-v1",
            "forms": [
                {
                    "form_uid": "uid-dimo-test", "species": "迪莫A",
                    "base_stats": [60, 60, 60, 60, 60, 60], "types": ["light"],
                    "trait_name": null,
                    "learnable_skills": ["光之冲击", "聚能"]
                },
                {
                    "form_uid": "uid-shuiling-test", "species": "水灵C",
                    "base_stats": [60, 60, 60, 60, 60, 60], "types": ["water"],
                    "trait_name": null,
                    "learnable_skills": ["水幕", "水枪", "撞击", "护盾"]
                }
            ],
            "skills": [
                skill("光之冲击", 90, "magical", 5),
                skill("聚能", 0, "status", 0),
                skill("水幕", 0, "status", 2),
                skill("水枪", 50, "magical", 2),
                skill("撞击", 40, "physical", 1),
                skill("护盾", 0, "defense", 2)
            ]
        })
        .to_string();
        assert!(
            crate::install_belief_world_domain(&domain_json).expect("域安装成功") > 0
        );
        assert!(
            crate::set_advisor_belief_config(r#"{"enabled":true,"k":3}"#).expect("配置成功") > 0
        );

        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "form_uid": "uid-dimo-test", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "form_uid": "uid-shuiling-test", "types": ["water"], "hp": 160,
                "skills": [{"name": "水幕", "power": 0, "type": "water", "category": "status", "energy_cost": 2}]
            }]}
        }"#;
        battle_session::start(json, "Standard", None).expect("开局成功");
        let started: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_id = u32::try_from(started["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(job_id > 0, "应能开多世界作业: {started}");
        let progress: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(job_id, 12).expect("step 可用"),
        )
        .unwrap();
        let belief = &progress["belief"];
        assert_eq!(belief["belief_source"], "belief_world/v1", "{progress}");
        assert_eq!(belief["fallback_reason"], serde_json::Value::Null);
        assert_eq!(belief["k_requested"], 3);
        assert_eq!(belief["worlds_used"], 3);
        let ew = belief["effective_worlds"].as_f64().unwrap_or(0.0);
        assert!(ew > 1.0 && ew <= 3.0 + 1e-9, "effective_worlds={ew}");
        assert_eq!(belief["world_weights"].as_array().map(|a| a.len()), Some(3));
        assert!(progress["my_actions"].as_array().map(|a| !a.is_empty()).unwrap_or(false));
        assert!(progress.get("belief").is_some(), "progress JSON 透出 belief");

        // 快照通道携带公开可见性；Worker 侧与会话内同状态同种子开出的作业逐字段一致。
        let bytes = battle_session::advisor_session_snapshot_export().expect("导出快照");
        let snap = battle_ai::decode_snapshot(&bytes).expect("快照可解码");
        assert!(
            snap.belief_visibility.is_some(),
            "启用信念配置时快照必须携带公开观测可见性"
        );
        let in_session: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let in_session_id =
            u32::try_from(in_session["job_id"].as_u64().unwrap_or(0)).unwrap();
        let in_session_progress: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(in_session_id, 9).expect("作业存在"),
        )
        .unwrap();
        let from_snap = battle_session::advisor_job_start_from_snapshot(&bytes).expect("快照开作业");
        let snap_id = from_snap.0;
        let snap_progress: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(snap_id, 9).expect("作业存在"),
        )
        .unwrap();
        assert_eq!(
            snap_progress, in_session_progress,
            "信念模式下快照通道与会话内作业必须同轨迹（含 belief 块）"
        );
        assert_eq!(snap_progress["belief"]["worlds_used"], 3);

        // 一次公开施放（双方原槽位技能）：观测账号位保序记录，下一快照可见性可见。
        let _ = crate::battle_step_both(
            r#"{"type":"use_skill","skill_index":0}"#,
            r#"{"type":"use_skill","skill_index":0}"#,
        )
        .expect("回合可执行");
        {
            let guard = battle_session::session_lock();
            let sess = guard.as_ref().expect("会话仍在");
            assert_eq!(
                sess.observed_skill_slots[1]
                    .get(&0)
                    .and_then(|faces| faces.get(&0))
                    .map(String::as_str),
                Some("水幕"),
                "敌方公开施放记入号位 0"
            );
            assert_eq!(
                sess.observed_skill_slots[0]
                    .get(&0)
                    .and_then(|faces| faces.get(&0))
                    .map(String::as_str),
                Some("光之冲击")
            );
        }
        let bytes_after = battle_session::advisor_session_snapshot_export();
        if let Some(bytes_after) = bytes_after {
            let snap2 = battle_ai::decode_snapshot(&bytes_after).expect("快照可解码");
            let vis = snap2.belief_visibility.expect("有可见性");
            assert_eq!(
                vis.enemy_revealed_skill_slots
                    .get(&0)
                    .and_then(|m| m.get(&0))
                    .map(String::as_str),
                Some("水幕"),
                "已揭示技能槽按号位出现在快照可见性"
            );
        }
    }

    /// ADR-487 审计锚 / DBT-AI-003 ② / DBT-AI-004 ④（wasm 端到端）：
    /// ① 会话快照始终携带 decision_revision + anchors（rules_hash 编译期指纹 / db_hash
    ///    取已安装域版本 / engine_rev 构建身份）；
    /// ② 同纪元 hp 真值改写 ⇒ 下次读取边界 revision+1，并改变公开决策种子与快照哈希；
    /// ③ 身份层变化（换出战位）⇒ 纪元切换、revision 归零；
    /// ④ 快照通道开出的作业与会话内作业逐字段一致（同锚 / 同修订号）。
    #[test]
    fn decision_revision_and_audit_anchors_flow_through_snapshot_and_progress() {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                let _ = crate::set_advisor_belief_config(r#"{"enabled":false}"#);
                battle_ai::perception::belief::BeliefDomainStore::global().clear();
                let _ = battle_session::end();
            }
        }
        let _session_guard = test_session_lock();
        let _ = battle_session::end();
        let _ = crate::set_advisor_belief_config(r#"{"enabled":false}"#);
        battle_ai::perception::belief::BeliefDomainStore::global().clear();
        let _guard = Guard;
        let skill = |name: &str, power: i32, category: &str, energy_cost: i32| {
            serde_json::json!({
                "id": name, "name": name, "power": power, "type": "normal",
                "category": category, "priority": 0, "energy_cost": energy_cost,
                "max_hits": null, "has_additional_effects": false, "transmission": 0,
                "has_burst": false, "counter_type": "none", "is_combo": false,
                "is_interrupt": false, "is_charge_skill": false, "is_swift": false,
                "is_common": false, "qiao_bian_scope": null, "self_cooldown": 0
            })
        };
        let domain_json = serde_json::json!({
            "schema": "belief_domain/v1",
            "version": "wasm-anchor-test-v1",
            "forms": [
                {"form_uid":"uid-dimo-anchor","species":"迪莫A","base_stats":[60,60,60,60,60,60],"types":["light"],"trait_name":null,"learnable_skills":["光之冲击","聚能"]},
                {"form_uid":"uid-second-anchor","species":"二号","base_stats":[60,60,60,60,60,60],"types":["normal"],"trait_name":null,"learnable_skills":["撞击"]},
                {"form_uid":"uid-shuiling-anchor","species":"水灵C","base_stats":[60,60,60,60,60,60],"types":["water"],"trait_name":null,"learnable_skills":["水幕"]}
            ],
            "skills": [
                skill("光之冲击", 90, "magical", 5),
                skill("聚能", 0, "status", 0),
                skill("撞击", 40, "physical", 1),
                skill("水幕", 0, "status", 2)
            ]
        })
        .to_string();
        assert!(crate::install_belief_world_domain(&domain_json).expect("域安装成功") > 0);
        assert!(
            crate::set_advisor_belief_config(r#"{"enabled":true,"k":3}"#).expect("配置成功") > 0
        );
        let json = r#"{
            "my": {"pets": [
                {"name": "迪莫A", "form_uid": "uid-dimo-anchor", "types": ["light"], "hp": 150,
                 "skills": [
                     {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                     {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                 ]},
                {"name": "二号", "form_uid": "uid-second-anchor", "types": ["normal"], "hp": 140,
                 "skills": [
                     {"name": "撞击", "power": 40, "type": "normal", "category": "physical", "energy_cost": 1}
                 ]}
            ]},
            "enemy": {"pets": [{
                "name": "水灵C", "form_uid": "uid-shuiling-anchor", "types": ["water"], "hp": 160,
                "skills": [{"name": "水幕", "power": 0, "type": "water", "category": "status", "energy_cost": 2}]
            }]}
        }"#;
        battle_session::start(json, "Standard", None).expect("开局成功");

        let rules_hash = battle_core::rules_hash::rules_hash();
        let engine_rev = battle_session::advisor_engine_rev();
        assert!(!engine_rev.is_empty(), "构建身份锚不得为空");

        // ① 初始：rev 0 + 三锚齐全。
        let bytes0 = battle_session::advisor_session_snapshot_export().expect("导出初始快照");
        let snap0 = battle_ai::decode_snapshot(&bytes0).expect("快照可解码");
        assert_eq!(snap0.decision_revision, 0);
        assert_eq!(snap0.anchors.rules_hash, rules_hash);
        assert_eq!(snap0.anchors.db_hash, "wasm-anchor-test-v1");
        assert_eq!(snap0.anchors.engine_rev, engine_rev);
        let started0: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job0 = u32::try_from(started0["job_id"].as_u64().unwrap_or(0)).unwrap();
        let p0: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(job0, 1).expect("job0 step"),
        )
        .unwrap();
        assert_eq!(p0["belief"]["decision_revision"], 0);
        assert_eq!(p0["belief"]["anchors"]["rules_hash"], rules_hash);
        assert_eq!(p0["belief"]["anchors"]["db_hash"], "wasm-anchor-test-v1");
        assert_eq!(p0["belief"]["anchors"]["engine_rev"], engine_rev);

        // ② 同纪元 hp 真值改写（turn / active 不变）⇒ 修订号 +1，种子与快照哈希改变。
        crate::battle_apply_protocol_truth(
            r#"{"myIndex":0,"turn":1,"sides":{"my":[{"name":"迪莫A","hp":120,"hpMax":150,"energy":10,"fainted":false},{"name":"二号","hp":140,"hpMax":140,"energy":10,"fainted":false}],"enemy":[{"name":"水灵C","hp":160,"hpMax":160,"energy":10,"fainted":false}]},"activeSlots":{"my":0,"enemy":0},"slotMaps":{"my":[0,1],"enemy":[0]}}"#,
        )
        .expect("协议注入成功");
        let bytes1 = battle_session::advisor_session_snapshot_export().expect("导出修订快照");
        let snap1 = battle_ai::decode_snapshot(&bytes1).expect("快照可解码");
        assert_eq!(snap1.decision_revision, 1, "同纪元 hp 改写 = 修订 1");
        assert_eq!(snap1.anchors, snap0.anchors);
        let started1: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job1 = u32::try_from(started1["job_id"].as_u64().unwrap_or(0)).unwrap();
        let p1: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(job1, 1).expect("job1 step"),
        )
        .unwrap();
        assert_eq!(p1["belief"]["decision_revision"], 1);
        assert_ne!(
            p1["belief"]["snapshot_hash"], p0["belief"]["snapshot_hash"],
            "revision 变化必须改变 belief 快照哈希"
        );
        assert_ne!(
            p1["belief"]["public_decision_seed"], p0["belief"]["public_decision_seed"],
            "revision 必须参与公开决策种子派生"
        );
        // ④ 快照通道沿用主窗冻结的 revision / anchors，与会话内作业同轨迹。
        let from_snap = battle_session::advisor_job_start_from_snapshot(&bytes1).expect("快照开作业");
        let snap_progress: serde_json::Value = serde_json::from_str(
            &battle_session::advisor_job_step(from_snap.0, 1).expect("snap job step"),
        )
        .unwrap();
        assert_eq!(snap_progress, p1, "快照通道沿用主窗 revision/anchors，同轨迹");

        // ③ 身份层变化（换出战位）⇒ 新纪元，revision 归零。
        crate::battle_apply_protocol_truth(
            r#"{"myIndex":0,"turn":1,"sides":{"my":[{"name":"迪莫A","hp":120,"hpMax":150,"energy":10,"fainted":false},{"name":"二号","hp":140,"hpMax":140,"energy":10,"fainted":false}],"enemy":[{"name":"水灵C","hp":160,"hpMax":160,"energy":10,"fainted":false}]},"activeSlots":{"my":1,"enemy":0},"slotMaps":{"my":[0,1],"enemy":[0]}}"#,
        )
        .expect("协议注入（换出战）成功");
        let bytes2 = battle_session::advisor_session_snapshot_export().expect("导出新纪元快照");
        let snap2 = battle_ai::decode_snapshot(&bytes2).expect("快照可解码");
        assert_eq!(snap2.decision_revision, 0, "身份层变化 ⇒ 新纪元修订号归零");
        assert_eq!(snap2.anchors, snap0.anchors);
        let _ = battle_session::end();
    }

    /// 复核 #82 [high] 回归：**停发判据先于作业缓存**。作业快照是开作业时刻的旧状态，
    /// 终局 / 技能面硬闸翻转不进作业——`advice()` 若先读作业缓存，会把作废建议当
    /// 'ok' 供给。两条翻转都在「作业在途」时触发：① 终局 ⇒ 立即 None；② 技能面翻
    /// assumed ⇒ 停发载荷（reason=skill_face_uncalibrated）。另验：终局后 `start` 的
    /// Done 分支清槽（旧作业 id 失效，不再喂后续读）。
    #[test]
    fn advice_stop_criteria_override_open_job() {
        let _guard = test_session_lock();
        // 敌方 hp 10 / 我方 200 威力 ⇒ 一击终局；敌方技能 0 威力状态技 ⇒ 不会反杀。
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 200, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 10,
                "skills": [{"name": "水幕", "power": 0, "type": "water", "category": "status", "energy_cost": 2}]
            }]}
        }"#;
        let _ = battle_session::end();
        battle_session::start(json, "Standard", None).expect("开局成功");
        let started: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job_id = u32::try_from(started["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(job_id > 0, "正常局面应能开作业: {started}");
        let _ = battle_session::advisor_job_step(job_id, 30);
        let advice_running: serde_json::Value =
            serde_json::from_str(&battle_session::advice().expect("作业在途：正常供给")).unwrap();
        assert!(
            advice_running["my_recommendation"]["root_visits"]
                .as_u64()
                .unwrap_or(0)
                > 0,
            "前置：作业确有读数 {advice_running}"
        );

        // ① 终局：一击致胜。作业仍在表里（progress 可读），但 advice() 必须立即转 None。
        let step_out = crate::battle_step(r#"{"type":"use_skill","skill_index":0}"#)
            .expect("回合可执行");
        let finished = serde_json::from_str::<serde_json::Value>(&step_out)
            .map(|v| v["finished"] == serde_json::json!(true))
            .unwrap_or(false);
        assert!(finished, "夹具须一击终局（否则测试自身失效）: {step_out}");
        assert!(
            battle_session::advisor_job_progress(job_id).is_some(),
            "前置：终局瞬间作业仍在表里（清槽靠下一次 start / end）"
        );
        assert!(
            battle_session::advice().is_none(),
            "终局 ⇒ None——在途作业不得继续供给作废建议"
        );
        // 读后在场断言（复核窄确认 low-a）：拦截必须来自读路径判据而不是「读顺手清表」
        // ——advice() 之后作业仍在表里，清槽只属于下一次 start / end。
        assert!(
            battle_session::advisor_job_progress(job_id).is_some(),
            "读路径拦截不得顺手清表（清槽属于 start 的 Done 分支 / end）"
        );
        // 终局后 start：Done 分支清槽 ⇒ 旧作业 id 失效（不再喂后续读）。
        let after: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        assert_eq!(after["job_id"], 0, "终局后开不了新作业: {after}");
        assert!(
            battle_session::advisor_job_progress(job_id).is_none(),
            "start 的 Done 分支须清槽（复核 #82 [high] 配套）"
        );
        let _ = battle_session::end();

        // ② 技能面硬闸：会话仍活、作业在途，出战宠技能面经 upsert 翻成 assumed ⇒
        //    advice() 必须给停发载荷（而不是作业装配）。
        battle_session::start(json, "Standard", None).expect("第二局开局成功");
        let started2: serde_json::Value = serde_json::from_str(&crate::advisor_job_start()).unwrap();
        let job2 = u32::try_from(started2["job_id"].as_u64().unwrap_or(0)).unwrap();
        assert!(job2 > 0);
        let _ = battle_session::advisor_job_step(job2, 30);
        let flipped = crate::upsert_side_pet(
            0,
            0,
            r#"{ "name": "迪莫A", "types": ["light"], "hp": 150,
                 "skills": [
                    {"name": "光之冲击", "power": 200, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                 ],
                 "skill_face_source": "assumed" }"#,
        );
        assert!(flipped.is_some(), "技能面翻转（assumed）应可注入");
        // 在场前置（复核窄确认 low-b）：拦截判据作用于「作业在场」的读——upsert 不清表。
        assert!(
            battle_session::advisor_job_progress(job2).is_some(),
            "前置：硬闸读数时作业仍在表里（upsert 不清作业表）"
        );
        let gated: serde_json::Value =
            serde_json::from_str(&battle_session::advice().expect("硬闸停发载荷不是 None")).unwrap();
        assert_eq!(gated["state"], "unavailable", "停发载荷: {gated}");
        assert_eq!(gated["reason"], "skill_face_uncalibrated", "{gated}");
        let _ = battle_session::end();
    }

    /// [E-8] G4 注入闭环（WASM 侧，与 FFI 同名同义）：`upsert_side_pet` 占位保位替换 +
    /// `replace_runtime_skill` 技能槽回写。FFI 对应链路的同契约镜像。
    /// 验证：占位槽 upsert 后名称替换 / `is_placeholder` 翻转 / 槽数不增删 / 其余槽不受
    /// 影响；越界拒绝；技能回写原位替换与追加两分支生效、空档拒绝。
    #[test]
    fn upsert_side_pet_and_replace_runtime_skill_on_session() {
        let _guard = test_session_lock();
        // 敌方槽 0 为占位（is_placeholder=true），模拟悬浮助手 G4「开局下发足额占位槽」。
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}
                ]
            }]},
            "enemy": {"pets": [
                {"name": "占位甲", "types": ["normal"], "hp": 100, "skills": [], "is_placeholder": true},
                {"name": "敌方乙", "types": ["fire"], "hp": 140,
                 "skills": [{"name": "火花", "power": 40, "type": "fire", "category": "physical", "energy_cost": 3}]}
            ]}
        }"#;
        let _ = battle_session::end();
        battle_session::start(json, "Free", None).expect("开局成功");

        // 1) upsert 敌方占位槽 0 → 替换为识别出的确定精灵。
        let pet_json = r#"{
            "name": "新识别精灵", "types": ["water"], "hp": 160,
            "skills": [{"name": "水枪", "power": 50, "type": "water", "category": "magical", "energy_cost": 2}]
        }"#;
        let out = battle_session::upsert_side_pet(1, 0, pet_json).expect("upsert 应成功");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        let enemy_pets = v["sides"][1]["pets"]
            .as_array()
            .expect("敌方 pets 数组");
        assert_eq!(enemy_pets.len(), 2, "占位保位：槽数不变");
        assert_eq!(enemy_pets[0]["name"].as_str().unwrap(), "新识别精灵");
        assert_eq!(
            enemy_pets[0]["is_placeholder"].as_bool().unwrap(),
            false,
            "补槽后占位标记应翻转为 false"
        );
        assert_eq!(
            enemy_pets[1]["name"].as_str().unwrap(),
            "敌方乙",
            "其余槽不受影响"
        );

        // 2) 越界（槽位下标不存在）→ None。
        assert!(
            battle_session::upsert_side_pet(1, 5, pet_json).is_none(),
            "越界 upsert 应被拒绝"
        );

        // 3) replace_runtime_skill：敌方乙（side 1 / pet 1）槽 0 原位替换 + 槽 1 追加。
        let skill_json = r#"{"name": "烈焰冲锋", "power": 85, "type": "fire", "category": "physical", "priority": 0, "energy_cost": 4}"#;
        let out =
            battle_session::replace_runtime_skill(1, 1, 0, skill_json).expect("原位替换应成功");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        let skills = v["sides"][1]["pets"][1]["skills"]
            .as_array()
            .expect("skills 数组");
        assert_eq!(skills[0]["name"].as_str().unwrap(), "烈焰冲锋");
        assert_eq!(
            skills[0]["energy_cost"].as_i64().unwrap(),
            4,
            "威力 > 0 时能量消耗按入参（≥1）"
        );

        let skill_append = r#"{"name": "蓄力", "power": 0, "type": "fire", "category": "status", "priority": 0, "energy_cost": 0}"#;
        assert!(
            battle_session::replace_runtime_skill(1, 1, 1, skill_append).is_some(),
            "slot_idx == 当前技能数 → 追加"
        );

        // 4) 空档（跳过槽位）→ None。
        let skill_gap = r#"{"name": "任意", "power": 10, "type": "fire", "category": "physical", "priority": 0, "energy_cost": 1}"#;
        assert!(
            battle_session::replace_runtime_skill(1, 1, 3, skill_gap).is_none(),
            "空档（slot 3 跳过 2）应被拒绝"
        );

        let _ = battle_session::end();
    }

    // ══════════════════════════════════════════════
    //  M4 对手建模（敌手模型 / 敌方预测 / 记录链路）
    // ══════════════════════════════════════════════

    /// 属性克制倍率统一入口正确性（火克草 2.0 / 草抗火 0.5 / 未知兜底 1.0）。
    #[test]
    fn m4_type_multiplier() {
        assert_eq!(type_multiplier("fire", &["grass".to_string()]), 2.0);
        assert_eq!(type_multiplier("grass", &["fire".to_string()]), 0.5);
        assert_eq!(type_multiplier("unknown", &["grass".to_string()]), 1.0);
        assert_eq!(type_multiplier("fire", &["unknown".to_string()]), 1.0);
    }

    /// 最小双方状态（每方 1 只在场精灵 + 1 个技能），用于 label/threat 纯函数测试。
    fn m4_dummy_state() -> battle_core::models::battle_state::BattleState {
        use battle_core::models::battle_pet_spec::BattlePetSpec;
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::BattleSide;
        use battle_core::models::pet_battle_state::PetBattleState;

        fn side(side_idx: usize, pet_name: &str, skill_name: &str, skill_type: &str) -> BattleSide {
            let spec = BattlePetSpec {
                id: format!("pet_{side_idx}"),
                name: pet_name.to_string(),
                types: if side_idx == 0 { vec!["grass".to_string()] } else { vec!["fire".to_string()] },
                skills: vec![BattleSkillSpec {
                    id: format!("skill_{side_idx}"),
                    name: skill_name.to_string(),
                    power: 80,
                    r#type: skill_type.to_string(),
                    category: "physical".to_string(),
                    energy_cost: 3,
                    ..Default::default()
                }],
                ..Default::default()
            };
            BattleSide {
                team_spec: Default::default(),
                pets: vec![PetBattleState {
                    spec,
                    current_hp: 100,
                    max_hp: 100,
                    ..Default::default()
                }],
                current_idx: 0,
                lives: 3,
                ..Default::default()
            }
        }

        battle_core::models::battle_state::BattleState {
            sides: vec![
                side(0, "草苗", "藤鞭", "grass"),
                side(1, "火狐", "火球", "fire"),
            ],
            turn: 1,
            ..Default::default()
        }
    }

    /// 敌方动作 → 展示名解析：技能名 / 「换人→精灵名」/「仅共鸣」。
    #[test]
    fn m4_enemy_action_label() {
        let state = m4_dummy_state();
        let use_skill = battle_core::models::battle_action::BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        assert_eq!(battle_session::enemy_action_label(&state, &use_skill), "火球");
        let switch = battle_core::models::battle_action::BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        };
        // 后备精灵名（Default spec name 为空串的兜底路径不 panic 即可）
        let _ = battle_session::enemy_action_label(&state, &switch);
        let reso = battle_core::models::battle_action::BattleAction::ResonanceOnly;
        assert_eq!(battle_session::enemy_action_label(&state, &reso), "仅共鸣");
    }

    /// 威胁等级：火(敌) vs 草(我) = 克制 2.0 → high；草(敌) vs 草(我) = 普通 → low；
    /// 换人 medium；仅共鸣 low。
    #[test]
    fn m4_enemy_threat_level() {
        let state = m4_dummy_state();
        // 敌火球(fire) 打我草系 → 2.0 → high
        let fire = battle_core::models::battle_action::BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        assert_eq!(battle_session::enemy_threat_level(&state, &fire), "high");
        // 构造敌方为草系技能（我方也草系 → 普通 1.0 → low）
        let mut state_grass = state.clone();
        state_grass.sides[1].pets[0].spec.skills[0].r#type = "grass".to_string();
        let grass = battle_core::models::battle_action::BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        assert_eq!(battle_session::enemy_threat_level(&state_grass, &grass), "low");
        let switch = battle_core::models::battle_action::BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        };
        assert_eq!(battle_session::enemy_threat_level(&state, &switch), "medium");
        let reso = battle_core::models::battle_action::BattleAction::ResonanceOnly;
        assert_eq!(battle_session::enemy_threat_level(&state, &reso), "low");
    }

    /// [M4] 完整链路集成：start → step（玩家出招，回合结算）→ AI 动作被记录进敌手模型，
    /// 倾向汇总 / 敌方预测接口返回结构化 JSON。
    ///
    /// 泛化断言：若引擎在首回合因特性/击破进入玩家侧暂停（pending），则该回合不记录
    /// （行为正确）；否则断言已观测 ≥1 次且 JSON 结构合法。避免与引擎结算细节耦合。
    #[test]
    fn m4_session_enemy_model_records_ai_action() {
        let _guard = test_session_lock();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 300,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵B", "types": ["water"], "hp": 300,
                "skills": [
                    {"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7},
                    {"name": "蓄水", "power": 0, "type": "water", "category": "status", "energy_cost": 0}
                ]
            }]}
        }"#;
        let _ = battle_session::end();
        battle_session::start(json, "Free", None).expect("开局成功");
        // 未观测 → 倾向汇总 None（空串语义由 wasm_bindgen 包装保证）
        assert!(battle_session::enemy_model_summary().is_none());

        let out = battle_session::step(r#"{"type":"use_skill","skill_index":0}"#)
            .expect("首回合应能正常结算");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");

        let pending = v.get("pending").is_some_and(|p| !p.is_null());
        let finished = v["finished"].as_bool().unwrap_or(false);
        if !pending && !finished {
            // 回合完整结算 → 敌方(AI)动作已记录 1 次
            let summary = battle_session::enemy_model_summary().expect("已观测则汇总可用");
            let sv: serde_json::Value = serde_json::from_str(&summary).expect("合法 JSON");
            assert_eq!(sv["observed_turns"], 1);
            assert_eq!(sv["tendency"]["primary_style_label"].as_str().is_some(), true);
            assert_eq!(sv["history"].as_array().map(|a| a.len()).unwrap_or(0), 1);
            // ADR-135 P1-c：聚合习惯快照在档（schema + 三档计数 + Top 身份数组）。
            let habit = &sv["habit"];
            assert_eq!(habit["schema"], "habit_v1");
            assert_eq!(
                habit["kinds"].as_array().map(|a| a.len()),
                Some(3),
                "三档计数（攻击/换人/其他）"
            );
            assert!(habit["topIdentities"].as_array().is_some(), "Top 身份数组在档");
            // 敌方预测：对敌侧 MCTS 搜索 → Top-3 + 置信度结构
            let pred = battle_session::enemy_prediction_summary("Free").expect("活跃会话可预测");
            let pv: serde_json::Value = serde_json::from_str(&pred).expect("合法 JSON");
            let preds = pv["predictions"].as_array().expect("predictions 数组");
            assert!(!preds.is_empty(), "应至少 1 个合法预测");
            assert!(
                pv["confidence"].as_f64().is_some() && pv["confidence"].as_f64().unwrap() >= 0.0,
                "置信度应 >= 0"
            );
            for p in preds {
                assert!(p["name"].as_str().is_some());
                assert!(p["probability"].as_f64().unwrap() > 0.0);
            }
        }
        let _ = battle_session::end();
    }

    // ── 阵容码编解码（ADR-064 D3 WASM 边界：本区只验「接线到 crate」，协议语义由
    //    `core/lineup-code` 金标测试 + 前端门面测试覆盖） ──
    //
    // 注：仅调用**标量 / 字符串 / 可序列化**导出。`lineup_decode_code` 等 `JsValue` 出参函数
    // 在非 wasm 目标不可调用（wasm-bindgen 的 JsValue 无宿主实现），故不在本机 native 测试内。

    /// 标量查询与字符串导出逐项委托到 `core/lineup-code`（含固定向量：哈希 `AB`）。
    #[test]
    fn lineup_exports_delegate_to_crate() {
        assert_eq!(lineup_hash_code("AB"), "005972e8");
        assert_eq!(lineup_nature_id_to_name(2).as_deref(), Some("固执"));
        assert_eq!(lineup_nature_name_to_id("开朗"), Some(23));
        assert_eq!(lineup_resolve_effective_nature_id(1, 0, 3), Some(2));
        assert_eq!(lineup_blood_id_to_identifier(6).as_deref(), Some("type:ground"));
        assert_eq!(lineup_blood_id_to_bloodline_name(6).as_deref(), Some("地系血脉"));
        assert_eq!(lineup_parse_bloodline_id("石系血脉"), 6);
        assert_eq!(lineup_bloodline_to_blood_id(Some("type:ground".to_string())), 6);
        assert_eq!(lineup_bloodline_to_blood_id(None), 1);
        assert_eq!(lineup_percent_attr_to_stat(79).as_deref(), Some("hp"));
        assert_eq!(lineup_non_percent_attr_to_stat(6).as_deref(), Some("speed"));
        assert_eq!(lineup_stat_to_percent_attr("speed"), Some(84));
        assert_eq!(lineup_stat_to_non_percent_attr("magicAttack"), Some(3));
        assert_eq!(lineup_magic_id_by_name("willpowerEnhance"), Some(104002));
        assert_eq!(lineup_magic_id_to_name(104002).as_deref(), Some("willpowerEnhance"));
        assert!(lineup_is_known_magic_id(104002));
        assert_eq!(lineup_element_to_game_unit_type("ghost"), Some(17));
        assert_eq!(
            lineup_game_unit_type_to_element(17).as_deref(),
            Some("ghost")
        );
        assert!(lineup_is_random_pet(10003));
        assert_eq!(
            lineup_random_pet_random_type(10003).as_deref(),
            Some("grass")
        );
        assert_eq!(lineup_random_pet_base(), 10000);
        assert_eq!(lineup_random_iv_sentinel(), 3380);
        assert_eq!(lineup_encode_filled_base64(42, 2), "q~");
        assert_eq!(lineup_decode_filled_base64("q~").unwrap(), 42);
        assert_eq!(
            lineup_parse_pet_names_from_comment("# 甲：{a}\n# 乙：{b}\n# 甲：{c}"),
            vec!["甲".to_string(), "乙".to_string()]
        );
    }

    /// 运行期表 dump：可解析 JSON、行数与 crate 表一致、常量同源（Web 兜底核对入口）。
    #[test]
    fn lineup_tables_json_shape() {
        let json = lineup_tables_json();
        let v: serde_json::Value = serde_json::from_str(&json).expect("合法 JSON");
        assert_eq!(v["natureTable"].as_array().map(Vec::len), Some(30));
        // 与 crate 表**同源断言**（禁止写死数字：BLOOD_TABLE 已从 18 增到 23
        //（20~24 奇遇/变异血脉），硬编码期望只会再次静默过期）。
        assert_eq!(
            v["bloodTable"].as_array().map(Vec::len),
            Some(lineup_code::tables::BLOOD_TABLE.len())
        );
        assert_eq!(v["percentAttrTable"].as_array().map(Vec::len), Some(6));
        assert_eq!(v["nonPercentAttrTable"].as_array().map(Vec::len), Some(6));
        assert_eq!(v["magicTable"].as_array().map(Vec::len), Some(3));
        assert_eq!(
            v["gameUnitTypeTable"].as_array().map(Vec::len),
            Some(lineup_code::tables::GAME_UNIT_TYPE_TABLE.len())
        );
        assert_eq!(v["constants"]["randomPetBase"], serde_json::json!(10000));
        assert_eq!(v["constants"]["randomSkillGameId"], serde_json::json!(886263092));
        assert_eq!(v["constants"]["randomIvSentinel"], serde_json::json!(3380));
        assert_eq!(v["natureTable"][1], serde_json::json!([2, "固执", "attack", "magicAttack"]));
    }

    // ── ADR-097 P2 会话信念层测试（2026-10-11）──────────────────────────

    /// 敌方「真值」配置（反推方不可见；测试仅供构造观测与校验存活）。
    fn belief_test_snap() -> (String, damage_core::PetStats) {
        let base = damage_core::PetBaseStats::new(100, 120, 100, 100, 100, 100);
        // ADR-327（2026-10-10）：个体值合法域 = 原始 {0,7,8,9,10} → 公式 {0,42,48,54,60}，
        // 反解枚举只在合法档位上探测。旧夹具用 (20,31,10,17,12,25) 这类**非法档位**，
        // ADR-327 后真值落在枚举网格之外 ⇒ 观测伤害永远「模型无候选」⇒ 误判矛盾
        //（2026-11-11 定位：21 条红里 4 条 belief 用例的共同根因，是测试夹具过期，非产品缺陷）。
        let ivs = damage_core::IndividualValues::new(60, 60, 48, 60, 48, 60);
        let nature = damage_core::NatureModifier::new(
            Some(damage_core::StatType::Attack),
            Some(damage_core::StatType::Defense),
        );
        let true_stats = damage_core::calculate_pet_stats(&base, &ivs, &nature, damage_core::RoundingMode::Normal);
        let snap = format!(
            r#"{{
                "my": {{"pets": [{{
                    "name": "迪莫A", "types": ["light"], "hp": 350,
                    "attack": 160, "magic_attack": 140, "defense": 130, "magic_defense": 120, "speed": 180,
                    "skills": [{{"name": "光刃", "power": 110, "type": "light", "category": "physical", "energy_cost": 5}}]
                }}]}},
                "enemy": {{"pets": [{{
                    "name": "敌T", "types": ["water"], "hp": {hp},
                    "attack": {attack}, "magic_attack": {magic_attack},
                    "defense": {defense}, "magic_defense": {magic_defense}, "speed": {speed},
                    "nature_name": "固执 物攻+ 魔攻-",
                    "base_stats": {{"hp": 100, "attack": 120, "magic_attack": 100, "defense": 100, "magic_defense": 100, "speed": 100}},
                    "skills": [{{"name": "水刃", "power": 90, "type": "water", "category": "physical", "energy_cost": 7}}]
                }}]}}
            }}"#,
            hp = true_stats.hp,
            attack = true_stats.attack,
            magic_attack = true_stats.magic_attack,
            defense = true_stats.defense,
            magic_defense = true_stats.magic_defense,
            speed = true_stats.speed,
        );
        (snap, true_stats)
    }

    /// 两条正交伤害观测（敌攻我 + 我攻敌）→ 敌方性格唯一钉死 + 两极含真值。
    /// 观测取自会话预览（与观测链同一正向模型，闭环自证）。
    /// P3：预览区间随信念收窄——观测前全枚举拉开 min<max，钉死后 min==max==most。
    #[test]
    fn belief_two_observations_pin_enemy() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, true_stats) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        // 观测前：全枚举拉开区间（信念不存在 ⇒ 走现状路径）
        let pv_before: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let row_before = &pv_before[0];
        assert!(
            row_before["hp_percent_min"].as_f64().unwrap()
                < row_before["hp_percent_max"].as_f64().unwrap(),
            "观测前全枚举应拉开区间: {} .. {}",
            row_before["hp_percent_min"],
            row_before["hp_percent_max"]
        );

        // 观测①：敌攻我（attacker 方向，敌方物攻维）
        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed1 = enemy_pv[0]["damage"].as_i64().expect("敌方技伤害") as i32;
        assert!(observed1 > 0);
        let ev1 = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed1}}}"#
        );
        let r1: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(&ev1)).unwrap();
        assert_eq!(r1["status"], "applied", "首条观测应生效: {r1}");
        let count1 = r1["belief"]["solution_count"].as_i64().unwrap();
        assert!(count1 > 1, "单维观测后应剩多解（实际 {count1}）");

        // 观测②：我攻敌（defender 方向，敌方防御维）→ 与①（物攻维）正交
        let my_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let observed2 = my_pv[0]["damage"].as_i64().expect("我方技伤害") as i32;
        assert!(observed2 > 0);
        let ev2 = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"defender","skill_name":"光刃","observed_damage":{observed2}}}"#
        );
        let r2: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(&ev2)).unwrap();
        assert_eq!(r2["status"], "applied", "第二观测应生效: {r2}");
        assert_eq!(
            r2["belief"]["solution_count"].as_i64().unwrap(),
            1,
            "物攻维 ∩ 防御维 两正交观测应唯一钉死性格: {r2}"
        );

        // 信念读取：两极区间含真值六维（attack/defense 检查两维）
        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["has_belief"], true);
        assert_eq!(s["applied"], 2);
        let ext = &s["extremes"];
        assert!(ext["min"]["attack"].as_i64().unwrap() <= true_stats.attack as i64);
        assert!(true_stats.attack as i64 <= ext["max"]["attack"].as_i64().unwrap());
        assert!(ext["min"]["defense"].as_i64().unwrap() <= true_stats.defense as i64);
        assert!(true_stats.defense as i64 <= ext["max"]["defense"].as_i64().unwrap());

        // P3 · D4：预览区间随信念收窄——攻/防钉死后伤害已定，但 hp_percent 仍受
        // 未约束的 HP 维影响 ⇒ 区间**收窄**而非单点；再补 totals 观测（六维全钉死）
        // 后 hp_percent 才收敛为单点（且 = most，真值已注入会话）。
        let pv_after: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let row_after = &pv_after[0];
        let width_before = row_before["hp_percent_max"].as_f64().unwrap()
            - row_before["hp_percent_min"].as_f64().unwrap();
        let width_after = row_after["hp_percent_max"].as_f64().unwrap()
            - row_after["hp_percent_min"].as_f64().unwrap();
        assert!(
            width_after < width_before,
            "两观测后区间应收窄（{width_before} → {width_after}）"
        );

        // 观测③：totals（0x0102 六维 total，真值）→ 六维全钉死
        let ev3 = format!(
            r#"{{"type":"totals","side":1,"pet_slot":0,"totals":{{"hp":{hp},"attack":{attack},"magic_attack":{magic_attack},"defense":{defense},"magic_defense":{magic_defense},"speed":{speed}}}}}"#,
            hp = true_stats.hp,
            attack = true_stats.attack,
            magic_attack = true_stats.magic_attack,
            defense = true_stats.defense,
            magic_defense = true_stats.magic_defense,
            speed = true_stats.speed,
        );
        let r3: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(&ev3)).unwrap();
        assert_eq!(r3["status"], "applied", "totals 观测应生效: {r3}");

        let pv_final: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let row_final = &pv_final[0];
        assert_eq!(
            row_final["hp_percent_min"].as_f64().unwrap(),
            row_final["hp_percent_max"].as_f64().unwrap(),
            "六维全钉死后 hp_percent 收敛单点: {}",
            row_final["hp_percent_min"]
        );
        assert_eq!(
            row_final["hp_percent_min"].as_f64().unwrap(),
            row_final["hp_percent"].as_f64().unwrap(),
            "真值已注入会话 ⇒ 单点与 most 一致"
        );
        let _ = battle_session::end();
    }

    /// ADR-170 P1（F-186）：防御方最终减伤乘区必须进反解——旧实现固定 final_modifier=1.0，
    /// 防御技能/特性减伤下的观测会落在模型区间下方并被误判 contradiction。
    #[test]
    fn belief_applies_defender_incoming_damage_modifier() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        // 基准：未减伤时敌→我伤害
        let pv_base: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let base_damage = pv_base[0]["damage"].as_i64().unwrap() as i32;
        assert!(base_damage > 0);

        // 我方防御技能减伤 ×0.3（与引擎主伤害消费同一字段）
        assert!(battle_session::set_test_incoming_modifier(0, 0, 0.3));
        let pv_reduced: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed = pv_reduced[0]["damage"].as_i64().unwrap() as i32;
        assert!(
            observed < base_damage,
            "预览应消费防御减伤（{base_damage} → {observed}）"
        );

        let ev = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed}}}"#
        );
        let r: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(&ev)).unwrap();
        assert_eq!(
            r["status"], "applied",
            "减伤观测应精确反解而非误判矛盾: {r}"
        );
        assert_eq!(r["belief"]["contradictions"].as_i64().unwrap(), 0);
        assert!(r["belief"]["solution_count"].as_i64().unwrap() > 0);
        let _ = battle_session::end();
    }

    /// ADR-338（2026-11-10）：协议等级真值（`state.f91`）经真值行 `level` 键写
    /// `level_truth`，伤害预估按实际等级——冥古龙降级后伤害必须逐档下移
    /// （CORR-BATTLE-066 D4「不能全部按照 60 级」）。
    #[test]
    fn protocol_level_truth_drives_damage_preview() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let base: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let base_damage = base[0]["damage"].as_i64().unwrap() as i32;

        // 敌方降级到 20 级（模拟冥古龙叠层后）⇒ 敌→我伤害应明显下降。
        let payload = r#"{"sides":{"my":[],"enemy":[{"name":"敌T","level":20}]}}"#;
        let out = battle_apply_protocol_truth(payload).expect("注入成功");
        assert!(
            out.contains("\"levelTruthSet\":1"),
            "等级真值应计入回执: {out}"
        );

        let after: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let after_damage = after[0]["damage"].as_i64().unwrap() as i32;
        assert!(
            after_damage < base_damage,
            "敌方等级 60→20 后其输出伤害应下降（{base_damage} → {after_damage}）"
        );
        let _ = battle_session::end();
    }

    /// ADR-170 P1（F-187）：协议能力等级（2001xxxx）必须进入我方引擎态；旧实现全部
    /// effectsUnmapped ⇒ 我方防御/攻击等级缺失，信念模型与实战伤害错位。
    #[test]
    fn protocol_stat_stage_effects_inject_into_engine() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let base: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let base_damage = base[0]["damage"].as_i64().unwrap() as i32;

        // 我方物防 -5 层（20010070 = 物防降低 10%/层）
        let payload = r#"{"sides":{"my":[{"name":"迪莫A","effects":[{"id":20010070,"stacks":5}]}],"enemy":[]}}"#;
        let out = battle_apply_protocol_truth(payload).expect("注入成功");
        assert!(out.contains("\"effectsApplied\":1"), "能力等级应计 applied: {out}");

        let after: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let after_damage = after[0]["damage"].as_i64().unwrap() as i32;
        assert!(
            after_damage > base_damage,
            "物防-5 后敌→我伤害应上升（{base_damage} → {after_damage}）"
        );

        // 幂等：重复注入同一快照，不叠加层数
        let _ = battle_apply_protocol_truth(payload).expect("重复注入");
        let again: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        assert_eq!(
            again[0]["damage"].as_i64().unwrap() as i32,
            after_damage,
            "同一协议快照重复注入不得叠加能力等级"
        );
        let _ = battle_session::end();
    }

    /// ADR-588：双侧 effects 注入后——
    /// ① 我方能力等级照旧入引擎；敌方**不写会话态**的五维能力等级 Typed（防双计红线：
    ///    恒空不变量只覆盖五维能力等级 Typed——敌方 Vampirism / Positive PowerUpPercent /
    ///    trait_buffs 本就合法落引擎）；
    /// ② 搜索克隆（军师快照 / Worker 快照 / 敌方预测）敌方 Typed 非空（含速度阶固定值）；
    /// ③ 重复注入幂等不叠层；④ belief 观测入口（observe_enemy_event）基线不受种子影响。
    #[test]
    fn enemy_stat_stages_seed_search_clone_only_not_session() {
        use battle_core::models::buff::{BuffKey, BuffType};
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let typed = |buff_type: BuffType| BuffKey::Typed {
            buff_type,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        };
        // 真实不变量：会话态敌方不得出现「source=protocol 的五维能力等级 Typed」
        // （其它 Typed / Positive / trait_buffs 本就合法落引擎）。
        let has_protocol_capability_typed =
            |pet: &battle_core::models::pet_battle_state::PetBattleState| -> bool {
                pet.buffs.keys().any(|k| {
                    matches!(
                        k,
                        BuffKey::Typed { buff_type, source: Some(src), .. }
                            if src == "protocol"
                                && matches!(
                                    buff_type,
                                    BuffType::Attack
                                        | BuffType::MagicAttack
                                        | BuffType::Defense
                                        | BuffType::MagicDefense
                                        | BuffType::Speed
                                )
                    )
                })
            };
        // 基线：敌方打我伤害（会话态无任何等级 buff）与敌方有效速度。
        let base_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).expect("预览 JSON");
        let base_damage = base_pv[0]["damage"].as_i64().expect("敌方技伤害") as i32;
        let base_speed = {
            let guard = battle_session::session_lock();
            let sess = guard.as_ref().expect("活跃会话");
            sess.state.sides[1].pets[0].effective_stats(&|_| 0.0).speed
        };

        // 双侧 effects：我方物攻 +2 入引擎；敌方物防 -3 / 速度 +2 / 物攻 +2 只暂存账本。
        let payload = r#"{"myIndex":0,"sides":{
            "my":[{"name":"迪莫A","effects":[{"id":20010010,"stacks":2}]}],
            "enemy":[{"name":"敌T","effects":[
                {"id":20010070,"stacks":3},
                {"id":20010100,"stacks":2},
                {"id":20010010,"stacks":2}
            ]}]
        }}"#;
        let out = battle_apply_protocol_truth(payload).expect("注入成功");
        assert!(
            out.contains("\"effectsApplied\":1"),
            "仅我方能力等级计 applied: {out}"
        );
        // ① 会话态：我方入引擎 + 敌方无五维能力等级 Typed + 账本暂存 + 敌方有效速度未变
        {
            let guard = battle_session::session_lock();
            let sess = guard.as_ref().expect("活跃会话");
            let my_attack = sess.state.sides[0].pets[0]
                .buffs
                .get(&typed(BuffType::Attack))
                .map(|e| e.stacks);
            assert_eq!(my_attack, Some(2), "我方能力等级照旧入引擎");
            assert!(
                !has_protocol_capability_typed(&sess.state.sides[1].pets[0]),
                "会话态敌方不得有五维能力等级 Typed（防双计红线）"
            );
            assert_eq!(
                sess.state.sides[1].pets[0].effective_stats(&|_| 0.0).speed,
                base_speed,
                "会话态敌方不得带速度阶"
            );
            let stash = sess.enemy_stat_stages.get(1, 0).expect("敌方能力等级已暂存");
            assert_eq!(
                (stash.attack, stash.defense, stash.speed),
                (2, -3, 2),
                "账本净层数"
            );
        }

        // ② 搜索克隆：Worker 快照（advice_snapshot_in 路径）与敌方预测克隆都种子非空。
        let bytes = battle_session::advisor_session_snapshot_export().expect("可导出军师快照");
        let snap = battle_ai::decode_snapshot(&bytes).expect("军师快照可解码");
        let pred_state = {
            let guard = battle_session::session_lock();
            let sess = guard.as_ref().expect("活跃会话");
            let pred_state = battle_session::enemy_prediction_summary_in(sess, "Free")
                .expect("活跃会话可预测")
                .0;
            // 取克隆后会话态必须仍无五维能力等级 Typed（种子只动克隆）
            assert!(
                !has_protocol_capability_typed(&sess.state.sides[1].pets[0]),
                "取搜索克隆不得回写会话态"
            );
            pred_state
        };
        for (label, state) in [("worker_snapshot", snap.state), ("prediction", pred_state)] {
            let foe = &state.sides[1].pets[0];
            assert!(
                !foe.buffs.is_empty(),
                "{label} 搜索克隆敌方 Typed 必须非空"
            );
            assert_eq!(
                foe.buffs.get(&typed(BuffType::Attack)).map(|e| e.stacks),
                Some(2),
                "{label} 敌方物攻阶"
            );
            assert_eq!(
                foe.buffs.get(&typed(BuffType::Defense)).map(|e| e.stacks),
                Some(-3),
                "{label} 敌方物防阶"
            );
            assert_eq!(
                foe.buffs.get(&typed(BuffType::Speed)).map(|e| e.stacks),
                Some(2),
                "{label} 敌方速度阶"
            );
            assert_eq!(
                foe.effective_stats(&|_| 0.0).speed,
                base_speed + 20,
                "{label} 速度阶走固定值通道（+10/层）"
            );
        }

        // ③ 幂等：重复注入同一快照，账本与搜索克隆种子均不叠层。
        let _ = battle_apply_protocol_truth(payload).expect("重复注入");
        {
            let guard = battle_session::session_lock();
            let sess = guard.as_ref().expect("活跃会话");
            let stash = sess.enemy_stat_stages.get(1, 0).expect("账本仍在");
            assert_eq!(
                (stash.attack, stash.defense, stash.speed),
                (2, -3, 2),
                "重复注入不叠层"
            );
            assert!(!has_protocol_capability_typed(&sess.state.sides[1].pets[0]));
        }
        let bytes2 = battle_session::advisor_session_snapshot_export().expect("可导出军师快照");
        let snap2 = battle_ai::decode_snapshot(&bytes2).expect("军师快照可解码");
        assert_eq!(
            snap2.state.sides[1].pets[0]
                .buffs
                .get(&typed(BuffType::Speed))
                .map(|e| e.stacks),
            Some(2),
            "重复种子不叠加"
        );

        // ④ belief 观测入口不受种子影响：会话态基线伤害不变，观测按原伤害 applied。
        let after_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).expect("预览 JSON");
        assert_eq!(
            after_pv[0]["damage"].as_i64().expect("敌方技伤害") as i32,
            base_damage,
            "敌方等级暂存不得污染会话态伤害预览/反解基线"
        );
        let ev = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{base_damage}}}"#
        );
        let obs: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(&ev)).expect("观测 JSON");
        assert_eq!(obs["status"], "applied", "belief 观测应按基线伤害生效: {obs}");
        {
            let guard = battle_session::session_lock();
            let sess = guard.as_ref().expect("活跃会话");
            assert!(
                !has_protocol_capability_typed(&sess.state.sides[1].pets[0]),
                "belief 观测入口后会话态敌方仍无五维能力等级 Typed"
            );
        }
        let _ = battle_session::end();
    }

    /// ADR-429 批3：回合/天气合成键——`turn` 只进不退（引擎语义 = 已收束 + 1，
    /// 与 Android 载荷同契约）；`weather.key` 未建模拒写（不猜）。
    #[test]
    fn protocol_turn_and_weather_truth_keys() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let read_turn = || {
            let fs: serde_json::Value =
                serde_json::from_str(&battle_read_field_state().expect("field state")).unwrap();
            fs["turn"].as_i64()
        };
        let read_weather = || {
            let fs: serde_json::Value =
                serde_json::from_str(&battle_read_field_state().expect("field state")).unwrap();
            fs["weather"].as_str().map(|s| s.to_string())
        };
        let t0 = read_turn().unwrap_or(1);

        // 已收束 3 回合 ⇒ turn = 4；同值/回退不写。
        battle_apply_protocol_truth(r#"{"turn":4,"weather":{"key":"rain","expireRound":50}}"#)
            .expect("注入成功");
        assert_eq!(read_turn(), Some(t0.max(4)));
        assert_eq!(read_weather().as_deref(), Some("Rain"));
        battle_apply_protocol_truth(r#"{"turn":4}"#).expect("同值");
        assert_eq!(read_turn(), Some(t0.max(4)), "同值不重复计");
        battle_apply_protocol_truth(r#"{"turn":2}"#).expect("回退");
        assert_eq!(read_turn(), Some(t0.max(4)), "回退不写");
        // 未建模键拒写（保持 Rain）；"none" 清天气。
        battle_apply_protocol_truth(r#"{"weather":{"key":"dreamland"}}"#).expect("未建模键");
        assert_eq!(read_weather().as_deref(), Some("Rain"), "未建模键不动引擎");
        battle_apply_protocol_truth(r#"{"weather":{"key":"none"}}"#).expect("清天气");
        assert_eq!(read_weather().as_deref(), Some("None"));

        let _ = battle_session::end();
    }

    /// ADR-484：协议特性行切到首领形态特性名 ⇒ 引擎应用首领形态（标记/特性/面板基值）。
    #[test]
    fn protocol_truth_leader_trait_applies_leader_form_panel() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let snap = r#"{
            "my": {"pets": [{
                "name": "千棘盔", "types": ["water", "poison"], "hp": 420,
                "attack": 60, "magic_attack": 170, "defense": 100, "magic_defense": 150, "speed": 150,
                "trait_name": "溶解扩散",
                "nature_name": "无修正",
                "base_stats": {"hp": 117, "attack": 41, "magic_attack": 100, "defense": 74, "magic_defense": 107, "speed": 105},
                "ivs": {"hp": 60, "attack": 0, "magic_attack": 0, "defense": 60, "magic_defense": 0, "speed": 60},
                "leader_forms": ["千棘海针"],
                "leader_form_infos": [{
                    "name": "千棘海针", "trait_name": "溶解腐蚀", "types": ["water", "poison"],
                    "base_stats": {"hp": 117, "attack": 32, "magic_attack": 86, "defense": 94, "magic_defense": 133, "speed": 100}
                }],
                "skills": [{"name": "撞击", "power": 40, "type": "normal", "category": "physical", "energy_cost": 2}]
            }]},
            "enemy": {"pets": [{
                "name": "敌T", "types": ["normal"], "hp": 200,
                "skills": [{"name": "撞击", "power": 40, "type": "normal", "category": "physical", "energy_cost": 2}]
            }]}
        }"#;
        battle_session::start(snap, "Free", None).expect("开局成功");
        battle_apply_protocol_truth(
            r#"{"myIndex":0,"sides":{"my":[{"name":"千棘盔","hp":420,"hpMax":420,"fainted":false,"traitName":"溶解腐蚀"}],"enemy":[]}}"#,
        )
        .expect("注入成功");
        let s: serde_json::Value =
            serde_json::from_str(&battle_current_snapshot().expect("快照存在")).unwrap();
        let pet = &s["sides"][0]["pets"][0];
        assert_eq!(pet["is_leader_transformed"].as_bool(), Some(true), "应置首领化标记");
        assert_eq!(pet["trait_name"].as_str(), Some("溶解腐蚀"), "特性切到首领形态特性");
        let expected = damage_core::calculate_pet_stats_at(
            &damage_core::PetBaseStats::new(117, 32, 86, 94, 133, 100),
            &damage_core::IndividualValues::new(60, 0, 0, 60, 0, 60),
            &damage_core::NatureModifier::neutral(),
            damage_core::cultivation::Cultivation::pvp(),
            damage_core::RoundingMode::Normal,
        );
        assert_eq!(
            pet["stats"]["magic_attack"].as_i64(),
            Some(expected.magic_attack as i64),
            "首领化后魔攻面板按首领形态种族值重算"
        );
        let _ = battle_session::end();
    }

    /// issue #187 后续（structural 回灌 + death_round 感知恢复）：
    /// structural 载荷不写 hp/hpMax/energy（保引擎 step 刚结算值），结构层照写。
    #[test]
    fn protocol_truth_structural_skips_hp_hp_max_energy() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        battle_session::start(&handle_snap(300), "Free", None).expect("开局成功");
        battle_apply_protocol_truth(
            r#"{"turn":2,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":177,"hpMax":350,"energy":4,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("全量注入");
        let snap = || -> serde_json::Value {
            serde_json::from_str(&battle_current_snapshot().expect("快照存在")).expect("快照 JSON")
        };
        let before = snap();
        assert!(
            !before.to_string().contains("death_round"),
            "death_round 属内部字段（serde skip），不得进入快照契约: {before}"
        );
        assert_eq!(before["sides"][0]["pets"][0]["hp"].as_i64(), Some(177));
        assert_eq!(before["sides"][0]["pets"][0]["max_hp"].as_i64(), Some(350));
        assert_eq!(before["sides"][0]["pets"][0]["energy"].as_i64(), Some(4));

        // structural 注入带不同 hp/hpMax/energy（滞后真值）⇒ 跳过写入。
        let out = battle_apply_protocol_truth(
            r#"{"turn":2,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":50,"hpMax":200,"energy":0,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("structural 注入");
        assert!(out.contains("\"applied\":1"), "structural 行仍应用: {out}");
        let after = snap();
        assert_eq!(after["sides"][0]["pets"][0]["hp"].as_i64(), Some(177), "structural 不得写 hp");
        assert_eq!(
            after["sides"][0]["pets"][0]["max_hp"].as_i64(),
            Some(350),
            "structural 不得写 hpMax"
        );
        assert_eq!(after["sides"][0]["pets"][0]["energy"].as_i64(), Some(4), "structural 不得写 energy");
        let _ = battle_session::end();
    }

    /// issue #187 后续：structural 行说活着而引擎记着死，且 death_round <= 载荷 turn
    /// （死亡落在真值覆盖窗口内 = 假杀，F-136 场景）⇒ 用该行 hp 恢复并解除阵亡。
    #[test]
    fn protocol_truth_structural_restores_fake_kill_by_death_round() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        battle_session::start(&handle_snap(300), "Free", None).expect("开局成功");
        let snap = || -> serde_json::Value {
            serde_json::from_str(&battle_current_snapshot().expect("快照存在")).expect("快照 JSON")
        };
        // 真值判死（turn=3）⇒ 引擎记 death_round=3。
        battle_apply_protocol_truth(
            r#"{"turn":3,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":0,"fainted":true}],"enemy":[]}}"#,
        )
        .expect("全量注入判死");
        let dead = snap();
        assert_eq!(dead["sides"][0]["pets"][0]["fainted"].as_bool(), Some(true));
        assert_eq!(dead["sides"][0]["pets"][0]["hp"].as_i64(), Some(0));

        // structural 行说活着 + turn=3（覆盖 death_round=3）⇒ 假杀恢复。
        battle_apply_protocol_truth(
            r#"{"turn":3,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":171,"hpMax":300,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("structural 恢复注入");
        let revived = snap();
        assert_eq!(
            revived["sides"][0]["pets"][0]["fainted"].as_bool(),
            Some(false),
            "死亡窗口内假杀应解除阵亡"
        );
        assert_eq!(revived["sides"][0]["pets"][0]["hp"].as_i64(), Some(171), "恢复该行 hp");
        let _ = battle_session::end();
    }

    /// issue #187 后续复核补测：structural 假杀恢复的门控边界——
    /// 无 hp / hp=0 / 无载荷 turn / death_round 未知 ⇒ 均保持死亡；补回死亡回合后等值拍可恢复。
    #[test]
    fn protocol_truth_structural_revive_gates_edges() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        battle_session::start(&handle_snap(300), "Free", None).expect("开局成功");
        let snap = || -> serde_json::Value {
            serde_json::from_str(&battle_current_snapshot().expect("快照存在")).expect("快照 JSON")
        };
        // 判死于 turn=3 ⇒ death_round=3。
        battle_apply_protocol_truth(
            r#"{"turn":3,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":0,"fainted":true}],"enemy":[]}}"#,
        )
        .expect("全量注入判死");

        // ① 行无 hp 键 ⇒ 无处恢复，保持死亡。
        battle_apply_protocol_truth(
            r#"{"turn":3,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","fainted":false}],"enemy":[]}}"#,
        )
        .expect("无 hp 注入");
        assert_eq!(snap()["sides"][0]["pets"][0]["fainted"].as_bool(), Some(true));
        assert_eq!(snap()["sides"][0]["pets"][0]["hp"].as_i64(), Some(0));

        // ② hp=0 ⇒ 不满足 hp>0，保持死亡。
        battle_apply_protocol_truth(
            r#"{"turn":3,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":0,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("hp=0 注入");
        assert_eq!(snap()["sides"][0]["pets"][0]["fainted"].as_bool(), Some(true));

        // ③ 载荷无 turn ⇒ 无法判定覆盖窗口，保持死亡。
        battle_apply_protocol_truth(
            r#"{"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":171,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("无 turn 注入");
        assert_eq!(snap()["sides"][0]["pets"][0]["fainted"].as_bool(), Some(true));
        assert_eq!(snap()["sides"][0]["pets"][0]["hp"].as_i64(), Some(0));

        // ④ death_round 未知（外部直接置死）⇒ 保守保持死亡，不靠未知数据复活。
        {
            let mut guard = battle_session::session_lock();
            let sess = guard.as_mut().expect("会话存在");
            let pet = &mut sess.state.sides[0].pets[0];
            pet.fainted = true;
            pet.current_hp = 0;
            pet.death_round = None;
        }
        battle_apply_protocol_truth(
            r#"{"turn":10,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":171,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("death_round=None 注入");
        assert_eq!(snap()["sides"][0]["pets"][0]["fainted"].as_bool(), Some(true));

        // ⑤ 对照：补回 death_round=3 后同拍 turn=3 可恢复（F-136 假杀等值拍）。
        {
            let mut guard = battle_session::session_lock();
            let sess = guard.as_mut().expect("会话存在");
            sess.state.sides[0].pets[0].death_round = Some(3);
            sess.state.turn = 3;
        }
        battle_apply_protocol_truth(
            r#"{"turn":3,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":171,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("等值拍注入");
        let revived = snap();
        assert_eq!(revived["sides"][0]["pets"][0]["fainted"].as_bool(), Some(false));
        assert_eq!(revived["sides"][0]["pets"][0]["hp"].as_i64(), Some(171));
        let _ = battle_session::end();
    }

    /// issue #187 后续：death_round > 载荷 turn（死亡回合晚于真值覆盖窗口＝引擎超推/
    /// 载荷滞后）⇒ structural 保持死亡；非 structural 全量注入维持旧复活语义（回落兼容）。
    #[test]
    fn protocol_truth_structural_keeps_death_when_truth_lags() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        battle_session::start(&handle_snap(300), "Free", None).expect("开局成功");
        let snap = || -> serde_json::Value {
            serde_json::from_str(&battle_current_snapshot().expect("快照存在")).expect("快照 JSON")
        };
        // 判死于 turn=5 ⇒ death_round=5。
        battle_apply_protocol_truth(
            r#"{"turn":5,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":0,"fainted":true}],"enemy":[]}}"#,
        )
        .expect("全量注入判死");
        // structural 行说活着但载荷 turn=4（滞后本回合、未覆盖死亡回合）⇒ 保持死亡。
        battle_apply_protocol_truth(
            r#"{"turn":4,"structural":true,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":171,"hpMax":300,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("structural 滞后注入");
        let held = snap();
        assert_eq!(
            held["sides"][0]["pets"][0]["fainted"].as_bool(),
            Some(true),
            "death_round > 载荷 turn ⇒ 保持死亡"
        );
        assert_eq!(held["sides"][0]["pets"][0]["hp"].as_i64(), Some(0));

        // 全量注入（非 structural）行为不变：仍按旧语义复活并写 hp。
        battle_apply_protocol_truth(
            r#"{"turn":4,"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":171,"hpMax":300,"fainted":false}],"enemy":[]}}"#,
        )
        .expect("全量复活注入");
        let full = snap();
        assert_eq!(
            full["sides"][0]["pets"][0]["fainted"].as_bool(),
            Some(false),
            "全量注入保持旧复活语义"
        );
        assert_eq!(full["sides"][0]["pets"][0]["hp"].as_i64(), Some(171));
        let _ = battle_session::end();
    }

    /// ADR-401 批B-2（审计族2）：协议 buff id（中毒/灼烧/冻结）必须映射进引擎状态层——
    /// 旧实现落 `effectsUnmapped` ⇒ 回合末 3%/2% tick 与冻毙线（maxHp×层/20）全不生效。
    #[test]
    fn protocol_status_buffs_inject_into_engine() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        // 我方在场（唯一宠 = 迪莫A）中毒 5 层 + 冻结 3 层：协议 buff 账形状。
        let payload = r#"{"sides":{"my":[{"name":"迪莫A","effects":[{"id":20070010,"stacks":5},{"id":20580010,"stacks":3}]}],"enemy":[]}}"#;
        let out = battle_apply_protocol_truth(payload).expect("注入成功");
        assert!(out.contains("\"effectsApplied\":2"), "状态族应计 applied: {out}");
        assert!(
            !out.contains("\"base\":2007001") && !out.contains("\"base\":2058001"),
            "中毒/冻结不得再落 unmapped: {out}"
        );

        // 状态层可读：freeze 单列，其余状态进 buffs 文本（field state 契约）。
        let fs: serde_json::Value =
            serde_json::from_str(&battle_read_field_state().expect("field state")).unwrap();
        let pets = fs["sides"][0]["pets"].as_array().expect("pets");
        assert_eq!(pets[0]["freeze"].as_i64(), Some(3), "冻结层数应写入引擎: {fs}");
        let buffs = pets[0]["buffs"].as_array().expect("buffs");
        assert!(
            buffs.iter().any(|b| b.as_str() == Some("Poisonx5")),
            "中毒 5 层应写入引擎: {buffs:?}"
        );

        // 幂等：同一协议快照重复注入不得叠加层数。
        let _ = battle_apply_protocol_truth(payload).expect("重复注入");
        let fs2: serde_json::Value =
            serde_json::from_str(&battle_read_field_state().expect("field state")).unwrap();
        assert_eq!(
            fs2["sides"][0]["pets"][0]["freeze"].as_i64(),
            Some(3),
            "同一快照重复注入不得叠加状态层数"
        );
        let _ = battle_session::end();
    }

    /// CORR-BATTLE-046②（2026-11-03·用户「引擎有问题应该修」）：折射授予的「能耗减少」
    /// buff（20320220，base 2032022——名字表 bases 全归 [2032007] 能耗族）必须进引擎
    /// cost_delta；旧实现落 effectsUnmapped ⇒ 血能区「减能-N」徽章不亮、仿真能耗偏高。
    #[test]
    fn protocol_cost_reduction_buff_2032022_injects_cost_delta() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        // 基准：我方 0 号技能能耗（无修正）
        let before: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let base_cost = before[0]["energy_cost"].as_i64().unwrap_or(-1);

        // 注入折射「能耗减少」2 层（base 2032022 族）
        let payload =
            r#"{"sides":{"my":[{"name":"迪莫A","effects":[{"id":20320220,"stacks":2,"name":"能耗减少"}]}],"enemy":[]}}"#;
        let out = battle_apply_protocol_truth(payload).expect("注入成功");
        assert!(
            out.contains("\"effectsApplied\":1"),
            "2032022 族应计 applied 而非 unmapped: {out}"
        );
        assert!(!out.contains("20320220"), "不得再进 effectsUnmappedIds: {out}");

        // 引擎侧 cost_delta 生效：快照能耗 = 基准 - 2（下限 0）
        let after: serde_json::Value =
            serde_json::from_str(&battle_current_snapshot().unwrap_or_default())
                .unwrap();
        let my = &after["sides"][0];
        let pet = &my["pets"][0];
        let cost = pet["skills"][0]["energy_cost"].as_i64().unwrap_or(-1);
        if base_cost >= 2 {
            assert_eq!(
                cost,
                base_cost - 2,
                "能耗减少 2 层应写 skill_overrides.cost_delta=-2（基准 {base_cost} → 实际 {cost}）"
            );
        }
        let _ = battle_session::end();
    }

    /// ADR-170 P1（F-188）：协议/图鉴特性名与 trait_buffs 必须进引擎；旧实现缺 trait 时
    /// 偏振/恶魔的晚宴等完全不参与伤害公式（实机 潮涌 95 vs 模型 157~236 = 偏振未生效）。
    #[test]
    fn protocol_trait_name_and_buff_inject_into_engine() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let base: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let base_damage = base[0]["damage"].as_i64().unwrap() as i32;

        // 我方 迪莫A：特性=恶魔的晚宴 + 1 层 trait buff（双攻 +50%）
        let payload = r#"{"sides":{"my":[{"name":"迪莫A","traitName":"恶魔的晚宴","effects":[{"id":20460040,"name":"恶魔的晚宴","stacks":1}]}],"enemy":[]}}"#;
        let out = battle_apply_protocol_truth(payload).expect("注入成功");
        assert!(out.contains("\"effectsApplied\":1"), "特性层数应计 applied: {out}");

        let after: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
        let after_damage = after[0]["damage"].as_i64().unwrap() as i32;
        assert!(
            after_damage > base_damage,
            "恶魔的晚宴 1 层（双攻+50%）后我方伤害应上升（{base_damage} → {after_damage}）"
        );
        let _ = battle_session::end();
    }

    /// 落雷叠层回归：预览必须消费 `skill_overrides.power_delta`（35→75→115）。
    /// 悬浮助手伤害预估读的就是 `preview_skill_damages`，故本测锁定「面板能算叠层落雷」。
    #[test]
    fn preview_uses_accumulated_skill_power_delta() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let base = {
            let pv: serde_json::Value =
                serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
            pv[0]["damage"].as_i64().unwrap() as i32
        };
        let eff_base = {
            let pv: serde_json::Value =
                serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
            pv[0]["effective_power"].as_i64().unwrap()
        };
        assert!(battle_session::set_test_skill_power_delta(0, 0, "光刃", 40));
        let after40 = {
            let pv: serde_json::Value =
                serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
            pv[0]["damage"].as_i64().unwrap() as i32
        };
        assert!(after40 > base, "威力+40 后预览应上升（{base} → {after40}）");
        {
            // ADR-171：面板显示的有效威力/永久增量必须与伤害同源（落雷 35→75）。
            let pv: serde_json::Value =
                serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
            assert_eq!(
                pv[0]["effective_power"].as_i64().unwrap(),
                eff_base + 40,
                "有效威力应随永久增量 +40（面板显示源）"
            );
            assert_eq!(pv[0]["power_delta"].as_i64().unwrap(), 40);
        }
        assert!(battle_session::set_test_skill_power_delta(0, 0, "光刃", 80));
        let after80 = {
            let pv: serde_json::Value =
                serde_json::from_str(&battle_session::preview_skill_damages(0)).unwrap();
            pv[0]["damage"].as_i64().unwrap() as i32
        };
        assert!(after80 > after40, "威力+80 后预览应继续上升（{after40} → {after80}）");
        let _ = battle_session::end();
    }

    /// 矛盾观测：保留旧信念 + 计数留痕（L1-019 禁静默清空）。
    #[test]
    fn belief_contradiction_keeps_old_belief() {        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed1 = enemy_pv[0]["damage"].as_i64().unwrap() as i32;
        let ev1 = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed1}}}"#
        );
        let r1: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(&ev1)).unwrap();
        assert_eq!(r1["status"], "applied");
        let before = r1["belief"]["solution_count"].as_i64().unwrap();

        // 矛盾观测：不可复现的伤害值
        let ev_bad = r#"{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":1}"#;
        let r_bad: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(ev_bad)).unwrap();
        assert_eq!(r_bad["status"], "contradiction", "不可复现观测应计矛盾: {r_bad}");
        assert_eq!(
            r_bad["belief"]["solution_count"].as_i64().unwrap(),
            before,
            "矛盾后必须保留旧信念"
        );
        assert_eq!(r_bad["belief"]["contradictions"].as_i64().unwrap(), 1);
        assert!(r_bad["reason"].as_str().unwrap().contains("contradiction"));
        let _ = battle_session::end();
    }

    /// ADR-504：观测解集投影为六维候选约束（按槽；只读、不改信念状态）。
    #[test]
    fn observed_stat_candidates_project_from_enemy_beliefs() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");
        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed = enemy_pv[0]["damage"].as_i64().unwrap() as i32;
        let ev = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed}}}"#
        );
        let r: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(&ev)).unwrap();
        assert_eq!(r["status"], "applied", "观测应落入解集: {r}");
        let cands = {
            let guard = battle_session::session_lock();
            guard
                .as_ref()
                .expect("会话存在")
                .observed_stat_candidates(1)
        };
        assert_eq!(cands.len(), 1, "仅观测到槽 0 的候选");
        assert_eq!(cands[0].slot, 0);
        assert!(!cands[0].by_stat.is_empty());
        assert!(cands[0]
            .to_damage_candidates()
            .iter()
            .any(|(stat, _)| *stat == damage_core::StatType::Attack));
        // 对侧（side 0）无候选。
        let opp_none = {
            let guard = battle_session::session_lock();
            guard.as_ref().unwrap().observed_stat_candidates(0)
        };
        assert!(opp_none.is_empty());
        let _ = battle_session::end();
    }

    /// ADR-504：启用信念配置时，主窗快照导出携带观测候选约束；Worker 可从快照开作业。
    #[test]
    fn snapshot_export_carries_observed_stat_candidates() {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                let _ = crate::set_advisor_belief_config(r#"{"enabled":false}"#);
                let _ = battle_session::end();
            }
        }
        let _session_guard = test_session_lock();
        let _guard = Guard;
        let _ = battle_session::end();
        let _ = crate::set_advisor_belief_config(r#"{"enabled":true,"k":3}"#);
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");
        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed = enemy_pv[0]["damage"].as_i64().unwrap() as i32;
        let ev = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed}}}"#
        );
        let r: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(&ev)).unwrap();
        assert_eq!(r["status"], "applied", "观测应落入解集: {r}");
        let bytes = battle_session::advisor_session_snapshot_export().expect("导出快照");
        let decoded = battle_ai::decode_snapshot(&bytes).expect("快照可解码");
        assert_eq!(decoded.observed_stat_candidates.len(), 1);
        assert_eq!(decoded.observed_stat_candidates[0].slot, 0);
        assert!(decoded.observed_stat_candidates[0]
            .to_damage_candidates()
            .iter()
            .any(|(stat, _)| *stat == damage_core::StatType::Attack));
        let from_snap = battle_session::advisor_job_start_from_snapshot(&bytes);
        assert!(from_snap.is_some(), "Worker 应从携带候选的快照打开作业");
    }

    /// 拒收路径：连击不整除 / 未知通道 / 技能未携带，计数 rejected 且信念不变。
    #[test]
    fn belief_rejects_bad_payloads() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        // 不整除（段间增益类连击拒收）
        let ev = r#"{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":100,"hit_count":3}"#;
        let r: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(ev)).unwrap();
        assert_eq!(r["status"], "rejected");
        assert!(r["reason"].as_str().unwrap().contains("divisible"));
        // 敌方未携带的技能
        let ev = r#"{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"不存在技","observed_damage":50}"#;
        let r: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(ev)).unwrap();
        assert_eq!(r["status"], "rejected");
        assert!(r["reason"].as_str().unwrap().contains("not carried"));
        // 未知通道
        let ev = r#"{"type":"bogus","side":1,"pet_slot":0}"#;
        let r: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(ev)).unwrap();
        assert_eq!(r["status"], "rejected");
        assert_eq!(r["belief"]["rejected"].as_i64().unwrap(), 3, "三条拒收均计数");
        assert_eq!(r["belief"]["solution_count"].as_i64().unwrap(), 0, "拒收不产生信念");
        let _ = battle_session::end();
    }

    /// ADR-445 D5：不可比观测按原因计数（不判矛盾、不冻结），summary 可见。
    #[test]
    fn belief_not_comparable_counters_are_visible() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        // 可整除的多段（hit_count=3）⇒ 分类为 not_comparable(multi_hit)，不是 rejected。
        let ev = r#"{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":99,"hit_count":3}"#;
        let r: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(ev)).unwrap();
        assert_eq!(r["status"], "not_comparable", "多段应进不可比而非拒收: {r}");
        assert_eq!(r["reason"], "multi_hit");

        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["not_comparable"]["multi_hit"].as_i64().unwrap(), 1, "{s}");
        assert_eq!(s["applied"].as_i64().unwrap(), 0, "不可比不落账");
        assert_eq!(s["contradictions"].as_i64().unwrap(), 0, "不可比不计矛盾");
        assert!(s["shadow"].is_object(), "影子块恒存在（无等级拒收时为空对象）: {s}");
        let _ = battle_session::end();
    }

    /// 新对局边界：信念随会话复位（禁跨局残留，ADR-094 Reset 同语义）。
    #[test]
    fn belief_resets_on_new_session() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");
        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed1 = enemy_pv[0]["damage"].as_i64().unwrap() as i32;
        let ev1 = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed1}}}"#
        );
        let r1: serde_json::Value = serde_json::from_str(&battle_session::observe_enemy_event(&ev1)).unwrap();
        assert_eq!(r1["status"], "applied");

        // 新对局：同名精灵同槽位，信念必须归零
        let _ = battle_session::end();
        battle_session::start(&snap, "Free", None).expect("开局成功");
        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["has_belief"], false, "新会话信念应复位");
        assert_eq!(s["applied"].as_i64().unwrap(), 0);
        let _ = battle_session::end();
    }

    // ── ADR-514 敌方信念预设 seed 通道测试 ──────────────────────────────

    /// 以 `belief_test_snap` 的敌方真值性格/个体注入预设 seed。
    fn seed_test_belief(side: usize, pet_slot: usize, source: &str) -> Result<String, String> {
        battle_session::battle_seed_enemy_belief(
            side,
            pet_slot,
            "固执 物攻+ 物防-".to_string(),
            60,
            60,
            48,
            60,
            48,
            60,
            source.to_string(),
        )
    }

    /// t1 seed 点值投影：1 解 + seed_source 留痕，summary 可见。
    #[test]
    fn belief_seed_projects_single_solution() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let r: serde_json::Value =
            serde_json::from_str(&seed_test_belief(1, 0, "preset-x").expect("seed 成功"))
                .unwrap();
        assert_eq!(r["status"], "seeded", "{r}");
        assert_eq!(r["seed_source"], "preset-x");
        assert_eq!(r["solutions"].as_i64().unwrap(), 1);

        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["has_belief"], true, "{s}");
        assert_eq!(s["solution_count"].as_i64().unwrap(), 1);
        assert_eq!(s["seed_source"], "preset-x");
        assert_eq!(s["seed_contradictions"].as_i64().unwrap(), 0);
        let _ = battle_session::end();
    }

    /// t2 矛盾弃置：seed 后连喂 2 条矛盾观测 → 弃置（solutions=None/seed_source=null），
    /// 再喂可解观测可从零重建。
    #[test]
    fn belief_seed_evicted_after_two_contradictions() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");
        seed_test_belief(1, 0, "preset-evict").expect("seed 成功");

        let ev_bad = r#"{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":1}"#;
        let r1: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(ev_bad)).unwrap();
        assert_eq!(r1["status"], "contradiction", "首条矛盾应计矛盾: {r1}");
        assert_eq!(r1["belief"]["solution_count"].as_i64().unwrap(), 1, "未达阈值保留旧解");

        let r2: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(ev_bad)).unwrap();
        assert_eq!(r2["status"], "contradiction", "第二条矛盾应触发弃置: {r2}");
        assert!(
            r2["reason"].as_str().unwrap().contains("seed evicted"),
            "reason 应带弃置文案: {r2}"
        );
        assert_eq!(r2["belief"]["solution_count"].as_i64().unwrap(), 0);

        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["solution_count"].as_i64().unwrap(), 0, "{s}");
        assert_eq!(s["has_belief"], false);
        assert_eq!(s["seed_source"], serde_json::Value::Null);
        assert!(
            s["last_reason"].as_str().unwrap().contains("seed evicted"),
            "summary 应留弃置原因: {s}"
        );

        // 弃置后下条可解观测从 None 路径重新生成解。
        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed = enemy_pv[0]["damage"].as_i64().unwrap() as i32;
        let ev_good = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed}}}"#
        );
        let r3: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(&ev_good)).unwrap();
        assert_eq!(r3["status"], "applied", "弃置后应可观测重建: {r3}");
        let s2: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s2["has_belief"], true, "{s2}");
        assert!(s2["solution_count"].as_i64().unwrap() > 0);
        assert_eq!(s2["seed_source"], serde_json::Value::Null);
        let _ = battle_session::end();
    }

    /// t3 无 seed 回归：纯观测路径行为不变（新字段默认 null/0）。
    #[test]
    fn belief_without_seed_keeps_observation_path() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let enemy_pv: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_damages(1)).unwrap();
        let observed = enemy_pv[0]["damage"].as_i64().unwrap() as i32;
        let ev = format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed}}}"#
        );
        let r: serde_json::Value =
            serde_json::from_str(&battle_session::observe_enemy_event(&ev)).unwrap();
        assert_eq!(r["status"], "applied", "{r}");
        assert!(r["belief"]["solution_count"].as_i64().unwrap() > 1);

        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["has_belief"], true, "{s}");
        assert_eq!(s["seed_source"], serde_json::Value::Null);
        assert_eq!(s["seed_contradictions"].as_i64().unwrap(), 0);
        let _ = battle_session::end();
    }

    /// t4 复位：seed → 计数非零 → reset → 同槽重种成功且 seed_contradictions 归零。
    #[test]
    fn belief_seed_resets_cleanly() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");
        seed_test_belief(1, 0, "preset-a").expect("seed 成功");
        let ev_bad = r#"{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":1}"#;
        let _ = battle_session::observe_enemy_event(ev_bad);
        let s_before: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s_before["seed_contradictions"].as_i64().unwrap(), 1);

        assert!(battle_session::reset_enemy_beliefs(), "reset 应成功");
        let s_cleared: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s_cleared["has_belief"], false);
        assert_eq!(s_cleared["seed_source"], serde_json::Value::Null);
        assert_eq!(s_cleared["seed_contradictions"].as_i64().unwrap(), 0);

        seed_test_belief(1, 0, "preset-b").expect("复位后同槽可重种");
        let s_after: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s_after["solution_count"].as_i64().unwrap(), 1);
        assert_eq!(s_after["seed_source"], "preset-b");
        assert_eq!(s_after["seed_contradictions"].as_i64().unwrap(), 0);
        let _ = battle_session::end();
    }

    /// t5 非法入参：严格拒绝（不静默兜底）。
    #[test]
    fn belief_seed_rejects_invalid_inputs() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let (snap, _) = belief_test_snap();
        battle_session::start(&snap, "Free", None).expect("开局成功");

        let bad_nature = battle_session::battle_seed_enemy_belief(
            1, 0, "认真".to_string(), 60, 60, 48, 60, 48, 60, "s".to_string(),
        );
        assert!(bad_nature.is_err(), "性格不可解析应 Err");
        assert!(bad_nature.unwrap_err().contains("nature"));

        let bad_iv = battle_session::battle_seed_enemy_belief(
            1, 0, "固执 物攻+ 物防-".to_string(), 61, 60, 48, 60, 48, 60, "s".to_string(),
        );
        assert!(bad_iv.is_err(), "iv 越界应 Err");
        assert!(bad_iv.unwrap_err().contains("iv_hp"));

        let bad_source = battle_session::battle_seed_enemy_belief(
            1, 0, "固执 物攻+ 物防-".to_string(), 60, 60, 48, 60, 48, 60, "   ".to_string(),
        );
        assert!(bad_source.is_err(), "source 空应 Err");

        // side 越界：仅 0=我方 / 1=敌方，>1 拒绝（不静默钳制）。
        let bad_side = battle_session::battle_seed_enemy_belief(
            2, 0, "固执 物攻+ 物防-".to_string(), 60, 60, 48, 60, 48, 60, "s".to_string(),
        );
        assert!(bad_side.is_err(), "side=2 应 Err");
        assert!(bad_side.unwrap_err().contains("side 越界"), "side 越界文案");

        // pet_slot 越界：与 summary 同界（本夹具敌方仅 1 只 ⇒ 合法 0..=0；
        // 6 为超出队伍长度且超出协议 6 槽域的越界值，summary 同判为无该槽）。
        let bad_slot = battle_session::battle_seed_enemy_belief(
            1, 6, "固执 物攻+ 物防-".to_string(), 60, 60, 48, 60, 48, 60, "s".to_string(),
        );
        assert!(bad_slot.is_err(), "pet_slot 越界应 Err");
        assert!(bad_slot.unwrap_err().contains("pet_slot 越界"), "pet_slot 越界文案");

        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["has_belief"], false, "失败注入不得落状态: {s}");
        let _ = battle_session::end();
    }

    /// E4（ADR-206 D4）：敌方动作价值表——双列同视角（我方胜率）+ 最优应对 + 升序。
    #[test]
    fn enemy_action_values_are_my_win_rate_sorted_asc() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let snap = r#"{
            "my": {"pets": [{
                "name": "白金独角兽", "types": ["ice"], "hp": 379,
                "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 168,
                "base_stats": {"hp": 80, "attack": 90, "magic_attack": 70, "defense": 80, "magic_defense": 80, "speed": 100},
                "skills": [
                    {"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4},
                    {"name": "冰晶护盾", "power": 0, "type": "ice", "category": "defense", "energy_cost": 3}
                ]
            }, {
                "name": "熔岩犬", "types": ["fire"], "hp": 268,
                "attack": 130, "magic_attack": 90, "defense": 90, "magic_defense": 80, "speed": 118,
                "base_stats": {"hp": 70, "attack": 95, "magic_attack": 85, "defense": 75, "magic_defense": 70, "speed": 90},
                "skills": [{"name": "烈焰冲撞", "power": 85, "type": "fire", "category": "physical", "energy_cost": 4}]
            }]},
            "enemy": {"pets": [{
                "name": "石刺蜥", "types": ["ground"], "hp": 300,
                "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": 100,
                "base_stats": {"hp": 70, "attack": 95, "magic_attack": 60, "defense": 85, "magic_defense": 70, "speed": 85},
                "skills": [
                    {"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4},
                    {"name": "硬化", "power": 0, "type": "ground", "category": "defense", "energy_cost": 2}
                ]
            }, {
                "name": "火尾狐", "types": ["fire"], "hp": 250,
                "attack": 120, "magic_attack": 100, "defense": 80, "magic_defense": 85, "speed": 130,
                "base_stats": {"hp": 65, "attack": 90, "magic_attack": 95, "defense": 65, "magic_defense": 75, "speed": 105},
                "skills": [{"name": "喷射火焰", "power": 90, "type": "fire", "category": "special", "energy_cost": 5}]
            }]}
        }"#;
        battle_session::start(snap, "Free", None).expect("开局成功");
        let raw = battle_session::enemy_action_values();
        assert_ne!(raw, "null", "应能建出矩阵: {raw}");
        let out: serde_json::Value = serde_json::from_str(&raw).expect("E4 输出可解析");
        assert_eq!(out["ok"], true, "ok 应为 true: {out}");
        assert!(out["my_action_count"].as_u64().unwrap_or(0) >= 1, "应有我方动作: {out}");
        let rows = out["enemy_actions"].as_array().expect("enemy_actions 数组");
        assert!(!rows.is_empty(), "敌方动作行不应为空: {out}");
        let mut prev = -1.0_f64;
        for r in rows {
            let wr = r["my_win_rate"].as_f64().expect("my_win_rate 数值");
            assert!((0.0..=1.0).contains(&wr), "胜率必须在 [0,1]: {r}");
            assert!(wr >= prev - 1e-9, "必须按胜率升序（最危险在上）: {out}");
            prev = wr;
            assert!(
                !r["action_id"].as_str().unwrap_or("").is_empty(),
                "动作主键不得为空: {r}"
            );
            assert!(
                !r["best_response_id"].as_str().unwrap_or("").is_empty(),
                "应给出我方最优应对: {r}"
            );
        }
        let _ = battle_session::end();
    }

    /// E8（ADR-206 D3/D8）：速度线导出——已知侧给精确值、未知侧给理论区间，
    /// 且占位槽不得出 0~0（L1-019）。
    #[test]
    fn speed_line_exports_known_and_theory_range() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let snap = r#"{
            "my": {"pets": [{
                "name": "白金独角兽", "types": ["ice"], "hp": 379,
                "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 168,
                "base_stats": {"hp": 80, "attack": 90, "magic_attack": 70, "defense": 80, "magic_defense": 80, "speed": 100},
                "skills": [{"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4}]
            }]},
            "enemy": {"pets": [{
                "name": "石刺蜥", "types": ["ground"], "hp": 300,
                "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": 110,
                "base_stats": {"hp": 70, "attack": 95, "magic_attack": 60, "defense": 85, "magic_defense": 70, "speed": 85},
                "skills": [{"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4}]
            }]}
        }"#;
        battle_session::start(snap, "Free", None).expect("开局成功");

        let mine: serde_json::Value =
            serde_json::from_str(&battle_session::speed_line(0)).expect("我方速度线可解析");
        let enemy: serde_json::Value =
            serde_json::from_str(&battle_session::speed_line(1)).expect("敌方速度线可解析");
        let m = &mine[0];
        let e = &enemy[0];
        assert_eq!(m["speed"], 168, "已知侧给精确速度: {mine}");
        assert!(m["theory_min"].is_null() && m["belief_min"].is_null(), "已知侧无区间: {mine}");
        assert!(e["speed"].is_null(), "未知侧不给单值: {enemy}");
        let tmin = e["theory_min"].as_i64().expect("理论下限");
        let tmax = e["theory_max"].as_i64().expect("理论上限");
        assert!(tmin < tmax, "理论区间应非退化: {tmin}~{tmax}");
        assert_eq!(e["narrowed"], false, "无信念时未收窄: {enemy}");
        let _ = battle_session::end();
    }

    /// E1（ADR-206 D6）：假设技能三场景预览。
    /// ① 候选技能不在 runtime_skills 也能演算；② after_defense 走引擎减伤通道
    /// （被挡伤害 < 直接命中）；③ range_source 正确（无信念 ⇒ enumerate）。
    #[test]
    fn preview_skill_variants_three_scenarios() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let snap = r#"{
            "my": {"pets": [{
                "name": "白金独角兽", "types": ["ice"], "hp": 379,
                "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 100,
                "base_stats": {"hp": 80, "attack": 90, "magic_attack": 70, "defense": 80, "magic_defense": 80, "speed": 100},
                "skills": [{"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4}]
            }]},
            "enemy": {"pets": [{
                "name": "石刺蜥", "types": ["ground"], "hp": 300,
                "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": 85,
                "base_stats": {"hp": 70, "attack": 95, "magic_attack": 60, "defense": 85, "magic_defense": 70, "speed": 85},
                "skills": [{"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4}]
            }]}
        }"#;
        battle_session::start(snap, "Free", None).expect("开局成功");
        // 假设技能「冰锥」不在任何 runtime_skills 里（纯外部候选）。
        let skill = r#"{"name":"冰锥","power":40,"type":"ice","category":"physical","energy_cost":2}"#;
        let defs = r#"[{"name":"硬化","reduction":0.5}]"#;
        let out: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_variants(0, skill, defs))
                .expect("E1 输出可解析");
        assert_eq!(out["ok"], true, "应成功: {out}");
        assert_eq!(out["range_source"], "enumerate", "敌方无信念 ⇒ 全枚举: {out}");
        let n = &out["normal"];
        let typical = n["damage"].as_i64().unwrap();
        assert!(typical > 0, "直接命中应 > 0: {out}");
        assert!(
            n["hp_percent_min"].as_f64().unwrap() <= n["hp_percent"].as_f64().unwrap()
                && n["hp_percent"].as_f64().unwrap() <= n["hp_percent_max"].as_f64().unwrap(),
            "区间应包含 most: {out}"
        );
        // 被防御：减伤 50% 通道演算 ⇒ 伤害显著低于直接命中（允许能力修正差异，取 ≤ 0.7×）。
        let ad = &out["after_defense"][0];
        assert_eq!(ad["name"], "硬化");
        assert!(
            ad["damage"].as_i64().unwrap() * 2 <= typical * 7 / 5 + 1,
            "被 50% 减伤挡下应明显更低: normal={typical} defended={ad}"
        );
        // counter：冰锥无应对类型 ⇒ null。
        assert!(out["counter"].is_null(), "非应对技 counter 应为 null: {out}");
        // 敌方视角（attacker_side=1）：未知攻击方 ⇒ 同样可演算。
        let eskill = r#"{"name":"岩崩","power":75,"type":"ground","category":"physical","energy_cost":4}"#;
        let out2: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_variants(1, eskill, "[]"))
                .expect("敌方视角可解析");
        assert_eq!(out2["ok"], true, "敌方视角应成功: {out2}");
        assert!(out2["normal"]["damage"].as_i64().unwrap() > 0);
        // 坏入参：非 JSON ⇒ ok=false 而非 panic。
        let bad: serde_json::Value =
            serde_json::from_str(&battle_session::preview_skill_variants(0, "{bad", "[]")).unwrap();
        assert_eq!(bad["ok"], false);
        let _ = battle_session::end();
    }

    /// E5（ADR-206 D6 · P0 bug）：霞光梦境下速度观测方向必须翻转。
    /// 「敌方先出手」事件在正常天气 ⇒ 敌速 > 我速；梦境下慢者先动 ⇒ 敌速 < 我速。
    /// 修复前：梦境观测会把敌方速度区间解到 > 我速（反向收窄，污染信念）。
    #[test]
    fn dreamland_speed_observation_inverts_ordering() {
        let _guard = test_session_lock();
        let snap = r#"{
            "my": {"pets": [{
                "name": "白金独角兽", "types": ["ice"], "hp": 379,
                "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 100,
                "base_stats": {"hp": 80, "attack": 90, "magic_attack": 70, "defense": 80, "magic_defense": 80, "speed": 100},
                "skills": [{"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4}]
            }]},
            "enemy": {"pets": [{
                "name": "石刺蜥", "types": ["ground"], "hp": 300,
                "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": 85,
                "base_stats": {"hp": 70, "attack": 95, "magic_attack": 60, "defense": 85, "magic_defense": 70, "speed": 85},
                "skills": [{"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4}]
            }]}
        }"#;
        let observe = |ordering: &str| -> serde_json::Value {
            let ev = format!(
                r#"{{"type":"speed","side":1,"pet_slot":0,"ordering":"{ordering}","our_speed":150,"iv_max":60}}"#
            );
            serde_json::from_str(&battle_session::observe_enemy_event(&ev)).expect("观测结果可解析")
        };
        // 正常天气：「敌方先出手」⇒ 敌速全部候选 ≥ 150。
        let _ = battle_session::end();
        battle_session::start(snap, "Free", None).expect("开局成功");
        let r = observe("enemy_first");
        assert_eq!(r["status"], "applied", "{r}");
        let s: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        let min_normal = s["extremes"]["min"]["speed"].as_f64().unwrap();
        assert!(min_normal >= 150.0, "正常天气 enemy_first ⇒ 敌速应 ≥ 150: {s}");

        // 梦境：同一「敌方先出手」事件 ⇒ 慢者先动 ⇒ 敌速全部候选 ≤ 150。
        let _ = battle_session::end();
        battle_session::start(snap, "Free", None).expect("开局成功");
        battle_override_state(r#"{"weather":"Dreamland"}"#).expect("梦境写回成功");
        let r2 = observe("enemy_first");
        assert_eq!(r2["status"], "applied", "{r2}");
        let s2: serde_json::Value =
            serde_json::from_str(&battle_session::enemy_belief_summary(1, 0)).unwrap();
        assert!(s2["has_belief"].as_bool().unwrap(), "梦境观测应落信念: {s2}");
        let max_dream = s2["extremes"]["max"]["speed"].as_f64().unwrap();
        assert!(max_dream <= 150.0, "梦境 enemy_first ⇒ 敌速应 ≤ 150: {s2}");
        // 方向翻转的差分证据：正常 leg 全部候选 ≥ 150（下界贴 150），梦境 leg 全部
        // 候选 ≤ 150（上界贴 150）且解集显著塌缩（EnemyFirst 可行域被反向排除）。
        assert!(
            s2["solution_count"].as_i64().unwrap() < s["solution_count"].as_i64().unwrap(),
            "同事件两种天气 ⇒ 解集应塌缩: normal={}] dream={}]",
            s["solution_count"], s2["solution_count"]
        );
        let _ = battle_session::end();
    }

    /// E5：state JSON 透出 `first_move_rule`；`battle_override_state` 认 Dreamland。
    #[test]
    fn first_move_rule_exported_and_override_accepts_dreamland() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let snap = r#"{
            "my": {"pets": [{"name": "白金独角兽", "types": ["ice"], "hp": 379,
                "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 100,
                "skills": [{"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4}]}]},
            "enemy": {"pets": [{"name": "石刺蜥", "types": ["ground"], "hp": 300,
                "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": 85,
                "skills": [{"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4}]}]}
        }"#;
        battle_session::start(snap, "Free", None).expect("开局成功");
        let st: serde_json::Value =
            serde_json::from_str(&battle_session::sess_state_json_for_test()).unwrap();
        assert_eq!(st["first_move_rule"], "normal", "默认 normal: {st}");
        battle_override_state(r#"{"weather":"Dreamland"}"#).expect("写回成功");
        let st2: serde_json::Value =
            serde_json::from_str(&battle_session::sess_state_json_for_test()).unwrap();
        assert_eq!(st2["weather"], "dreamland", "写回后天气: {st2}");
        assert_eq!(st2["first_move_rule"], "reversed", "梦境 ⇒ reversed: {st2}");
        let _ = battle_session::end();
    }

    /// ADR-452 D10：无状态先手规则导出（不依赖会话；未知键 = unknown）。
    #[test]
    fn rule_first_move_is_stateless_and_unknown_safe() {
        assert_eq!(battle_rule_first_move("dreamland"), "reversed");
        assert_eq!(battle_rule_first_move("Dreamland"), "reversed");
        assert_eq!(battle_rule_first_move("rain"), "normal");
        assert_eq!(battle_rule_first_move("none"), "normal");
        assert_eq!(battle_rule_first_move(""), "normal");
        assert_eq!(battle_rule_first_move("fog"), "unknown");
    }

    // ── ADR-329 1b-2：显式会话句柄（与 core/ffi FfiBattleSessionHandle 对称）─────

    /// 句柄测试快照（双方各 1 只；我方 hp 由入参决定 ⇒ 两个会话易区分）。
    fn handle_snap(my_hp: i32) -> String {
        format!(
            r#"{{
                "my": {{"pets": [{{
                    "name": "迪莫A", "types": ["light"], "hp": {my_hp},
                    "skills": [{{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}}]
                }}]}},
                "enemy": {{"pets": [{{
                    "name": "水灵B", "types": ["water"], "hp": 300,
                    "skills": [{{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}}]
                }}]}}
            }}"#
        )
    }

    /// ADR-459 P2-1：技能回合态真值重锚 + `state_incomplete` 产出方。
    /// 观测覆盖时正常出建议；真值缺 `skillRuntime` 且引擎有冷却 ⇒ 逐决策点停发
    /// （`missingFields` 机读）；后续 READY 观测清除后恢复。
    #[test]
    fn state_incomplete_gate_tracks_skill_runtime_truth() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        battle_session::start(&handle_snap(300), "Free", None).expect("开局成功");
        // ① 观测：我方 光之冲击 IN_CD ⇒ 重锚出冷却；覆盖完整 ⇒ 不因 state_incomplete 停发。
        crate::battle_apply_protocol_truth(
            r#"{"myIndex":0,"sides":{"my":[{"name":"迪莫A","skillRuntime":{"observed":true,"chargingSkillId":0,"skills":[{"name":"光之冲击","state":2}]}}],"enemy":[{"name":"水灵B","skillRuntime":{"observed":true,"chargingSkillId":0,"skills":[{"name":"水炮","state":1}]}}]}}"#,
        )
        .expect("注入成功");
        let first: serde_json::Value = serde_json::from_str(
            &crate::session_advice().expect("覆盖完整时应出建议载荷"),
        )
        .expect("建议为 JSON");
        assert_ne!(
            first["reason"], "state_incomplete",
            "真值覆盖完整时不得 state_incomplete: {first}"
        );
        // ② 同一决策点/回合号不变，后续载荷缺 skillRuntime ⇒ 缺口显式降级（不得沿用旧覆盖冒充）。
        crate::battle_apply_protocol_truth(
            r#"{"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":299}],"enemy":[{"name":"水灵B"}]}}"#,
        )
        .expect("注入成功");
        let gate: serde_json::Value = serde_json::from_str(
            &crate::session_advice().expect("缺覆盖时必须返回停发载荷"),
        )
        .expect("停发载荷为 JSON");
        assert_eq!(gate["state"], "unavailable", "{gate}");
        assert_eq!(gate["reason"], "state_incomplete", "{gate}");
        assert_eq!(gate["missingFields"], serde_json::json!(["skill_cooldowns"]), "{gate}");
        // ③ READY 观测真正覆盖冷却 + 蓄力字段 ⇒ 缺口清除。
        crate::battle_apply_protocol_truth(
            r#"{"myIndex":0,"sides":{"my":[{"name":"迪莫A","skillRuntime":{"observed":true,"chargingSkillId":0,"skills":[{"name":"光之冲击","state":1}]}}],"enemy":[{"name":"水灵B","skillRuntime":{"observed":true,"chargingSkillId":0,"skills":[{"name":"水炮","state":1}]}}]}}"#,
        )
        .expect("注入成功");
        let after: serde_json::Value = serde_json::from_str(
            &crate::session_advice().expect("缺口清除后应恢复正常载荷"),
        )
        .expect("建议为 JSON");
        assert_ne!(after["reason"], "state_incomplete", "{after}");
        let _ = battle_session::end();
    }

    /// ADR-329 1b-2：**双句柄隔离**——会话状态归句柄所有，推进 / 注入只影响本句柄，
    /// 另一句柄快照逐字节不变；且句柄**不碰**进程级全局（老导出语义不变）。
    /// 这是闸 1「线上采集 + 语料回放并存」的 Rust 侧前提（`SESSION` 只允许一个会话）。
    #[test]
    fn wasm_handles_are_isolated() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let a = battle_session::WasmBattleSessionHandle::create(&handle_snap(300), "Free")
            .expect("句柄 A 开局成功");
        let b = battle_session::WasmBattleSessionHandle::create(&handle_snap(300), "Free")
            .expect("句柄 B 开局成功");
        let b_before = b.snapshot_json();
        assert_eq!(a.snapshot_json(), b_before, "同参开局 ⇒ 快照逐字节相同（构造单源）");

        // 推进 A（step 一回合）→ B 不受影响。
        let out = a
            .step(r#"{"type":"use_skill","skill_index":0}"#)
            .expect("A 回合结算成功");
        assert!(serde_json::from_str::<serde_json::Value>(&out).is_ok(), "回合结果为合法 JSON");
        assert_eq!(b.snapshot_json(), b_before, "A 推进后 B 的快照必须逐字节不变");

        // 注入 A 的真值（hp）→ A 读回注入值，B 仍不变。
        a.apply_protocol_truth(r#"{"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":111}]}}"#)
            .expect("A 真值注入成功");
        let a_snap: serde_json::Value = serde_json::from_str(&a.snapshot_json()).expect("A 快照");
        assert_eq!(
            a_snap["sides"][0]["pets"][0]["hp"].as_i64(),
            Some(111),
            "注入应落到 A 自身: {a_snap}"
        );
        assert_eq!(b.snapshot_json(), b_before, "A 注入后 B 的快照仍须逐字节不变");
        assert!(battle_current_snapshot().is_none(), "句柄不写进程级全局（老导出仍无会话）");
    }

    /// ADR-329 1b：回合准备标记是**会话级**字段（原进程级 `PREPARED_TURN` 静态）——
    /// A 准备好本回合后，B 必须仍视为「未准备」（否则回放会话会吞掉线上会话的 pre-action）。
    #[test]
    fn prepared_turn_mark_is_session_scoped() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let a = battle_session::WasmBattleSessionHandle::create(&handle_snap(300), "Free")
            .expect("句柄 A 开局成功");
        let b = battle_session::WasmBattleSessionHandle::create(&handle_snap(300), "Free")
            .expect("句柄 B 开局成功");

        a.prepare_turn().expect("A 回合准备成功");
        let a_mark = a.prepared_turn_for_test();
        assert!(a_mark.is_some(), "A 准备后应带本回合标记");
        assert_eq!(
            b.prepared_turn_for_test(),
            None,
            "B 未准备 ⇒ 标记必须为空（进程级静态会在这里串味）"
        );

        // A 再准备一次：同回合幂等（不重复跑 pre-action），标记保持。
        a.prepare_turn().expect("A 二次准备成功");
        assert_eq!(a.prepared_turn_for_test(), a_mark, "同回合幂等");
        assert_eq!(b.prepared_turn_for_test(), None, "B 始终不受影响");
    }

    /// ADR-329 1b-2：句柄闭环——`step` 推进回合 → `apply_protocol_truth` 回写 hp →
    /// `snapshot_json` 读回；同一时刻另一句柄（回放会话）完全不受影响。
    #[test]
    fn handle_step_and_truth_roundtrip() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let live = battle_session::WasmBattleSessionHandle::create(&handle_snap(300), "Free")
            .expect("live 会话开局成功");
        let replay = battle_session::WasmBattleSessionHandle::create(&handle_snap(300), "Free")
            .expect("replay 会话开局成功");
        let replay_before = replay.snapshot_json();

        // ① step 推进回合。
        let before: serde_json::Value = serde_json::from_str(&live.snapshot_json()).expect("开局快照");
        let turn_before = before["turn"].as_i64().unwrap();
        let out = live
            .step(r#"{"type":"use_skill","skill_index":0}"#)
            .expect("回合结算成功");
        let out_v: serde_json::Value = serde_json::from_str(&out).expect("回合结果合法 JSON");
        assert!(
            out_v["turn"].as_i64().unwrap() >= turn_before,
            "回合号应推进: before={turn_before} out={out_v}"
        );

        // ② 协议真值回写 hp → 同一句柄快照读回（回合号不被注入改动）。
        live.apply_protocol_truth(r#"{"myIndex":0,"sides":{"my":[{"name":"迪莫A","hp":177}]}}"#)
            .expect("真值注入成功");
        let snap: serde_json::Value = serde_json::from_str(&live.snapshot_json()).expect("注入后快照");
        assert_eq!(
            snap["sides"][0]["pets"][0]["hp"].as_i64(),
            Some(177),
            "快照应读回注入的 hp: {snap}"
        );
        assert_eq!(
            snap["turn"].as_i64().unwrap(),
            out_v["turn"].as_i64().unwrap(),
            "真值注入不改回合号"
        );

        // ③ 另一句柄（回放）逐字节不变。
        assert_eq!(replay.snapshot_json(), replay_before, "replay 句柄不受 live 推进/注入影响");

        // ④ 坏载荷 → 显式错误（文案与老导出同前缀，不静默吞掉）。
        let err = live.apply_protocol_truth("{bad").unwrap_err();
        assert!(err.starts_with("bad json:"), "坏载荷应显式失败: {err}");
    }

    /// ADR-351 P3 Batch A：`battle_panel_snapshot` 最小输入 ⇒ schema=v2 快照
    /// （与 FFI `panel_snapshot_json` 同名同义；语义 golden 锚在 protocol-wire
    /// `snapshot_json_shape_is_stable`，此处只锁 WASM 边界装配，不复制全量 golden）。
    #[test]
    fn battle_panel_snapshot_minimal_input_builds_v2() {
        let json = r#"{
            "epoch": 1,
            "turn": 2,
            "engineActive": false,
            "my": [{"slot": 1, "name": "迪莫", "onField": true, "hp": 300, "hpMax": 300}],
            "enemy": [{"slot": 1, "name": "花衣蝶", "onField": false}]
        }"#;
        let out = battle_panel_snapshot(json);
        let v: serde_json::Value = serde_json::from_str(&out).expect("快照 JSON: {out}");
        assert_eq!(v["schema"], "panel_snapshot/v2", "{out}");
        assert_eq!(v["my"]["activeState"], "confirmed", "onField+hp 确证出战: {out}");
        assert_eq!(v["my"]["activeSlot"]["value"], 1, "{out}");
        assert!(v.get("gaps").is_some(), "gaps 键恒在: {out}");

        // v1 形态旧调用（空对象 = 全字段默认）原样可解析（§6.2 向后兼容）。
        let empty = battle_panel_snapshot("{}");
        let ev: serde_json::Value = serde_json::from_str(&empty).expect("空输入快照 JSON: {empty}");
        assert_eq!(ev["schema"], "panel_snapshot/v2", "{empty}");
    }

    /// 坏 JSON ⇒ 显式 `invalid_input` 错误（不静默吞、不回落裸 OCR；与
    /// `battle_threat_ko_rows` 同 wasm 错误惯例）。
    #[test]
    fn battle_panel_snapshot_bad_json_reports_invalid_input() {
        let out = battle_panel_snapshot("{bad");
        let v: serde_json::Value = serde_json::from_str(&out).expect("错误 JSON: {out}");
        assert_eq!(v["error"], "invalid_input", "{out}");
        assert!(
            v["detail"].as_str().is_some_and(|d| !d.is_empty()),
            "失败原因必须带回: {out}"
        );
    }

    /// 批 1（ADR-353）：`battle_decision_capture_json` 契约——一次原子取「特征 + 候选」：
    /// ok/turn/指纹齐全、特征 312 维（v5 冻结口径）、候选行**带引擎单源 slot** 且值域
    /// 合法 [0,61)、同局内无重复；与 `battle_legal_actions_json` 同一决策点坐标
    /// （turn/指纹相等——两次调用间无帧推进时）。
    #[test]
    fn battle_decision_capture_json_contract() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 300,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]}]},
            "enemy": {"pets": [{
                "name": "花衣蝶", "types": ["bug"], "hp": 150,
                "skills": [{"name": "虫群", "power": 70, "type": "bug", "category": "physical", "energy_cost": 4}]
            }]}
        }"#;
        battle_session::start(json, "Free", None).expect("开局成功");

        let out = battle_decision_capture_json(0);
        let v: serde_json::Value =
            serde_json::from_str(&out).unwrap_or_else(|_| panic!("快照 JSON: {out}"));
        assert_eq!(v["ok"], true, "{out}");
        assert!(v["turn"].is_number(), "turn 必须给出: {out}");
        assert!(
            v["state_fingerprint"].is_string(),
            "指纹必须给出（与军师建议同坐标系）: {out}"
        );
        assert_eq!(v["encoder_version"], "v5-312-rust", "{out}");
        assert_eq!(v["features_dim"], 312, "{out}");
        let b64 = v["features_base64"].as_str().expect("特征 base64");
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .expect("base64 可解码");
        assert_eq!(bytes.len(), 312 * 8, "f64 LE 字节序封闭: {out}");

        let cands = v["candidates"].as_array().expect("候选数组");
        assert!(!cands.is_empty(), "开局必有合法动作: {out}");
        let mut slots = std::collections::BTreeSet::new();
        for c in cands {
            let slot = c["slot"].as_u64().unwrap_or_else(|| panic!("行缺 slot: {c}"));
            assert!(slot < 61, "slot 值域 [0,61): {c}");
            assert!(slots.insert(slot), "同局 slot 不重复: {c}");
            assert!(c["action_id"].is_string() && c["label"].is_string(), "{c}");
        }
        // 决策点坐标与 legal_actions 信封一致（同一会话、无帧推进）。
        let legal = battle_legal_actions_json(0);
        let lv: serde_json::Value = serde_json::from_str(&legal).expect("信封 JSON: {legal}");
        assert_eq!(v["turn"], lv["turn"], "同坐标系 turn: {out} vs {legal}");
        assert_eq!(
            v["state_fingerprint"], lv["state_fingerprint"],
            "同坐标系指纹: {out} vs {legal}"
        );

        let _ = battle_session::end();
    }

    /// 批 1（ADR-353）：无会话 → `ok:false`（不伪造观测）。
    #[test]
    fn battle_decision_capture_json_no_session() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let out = battle_decision_capture_json(0);
        let v: serde_json::Value = serde_json::from_str(&out).expect("JSON: {out}");
        assert_eq!(v["ok"], false, "{out}");
    }

    /// ADR-474 D8：指纹投影与合法动作信封同坐标；差异导出报出「变了哪几项」；
    /// 坏入参 / 无会话显式报错（不猜、不静默吞）。
    #[test]
    fn battle_state_projection_and_diff_contract() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 300,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]}]},
            "enemy": {"pets": [{
                "name": "花衣蝶", "types": ["bug"], "hp": 150,
                "skills": [{"name": "虫群", "power": 70, "type": "bug", "category": "physical", "energy_cost": 4}]
            }]}
        }"#;
        battle_session::start(json, "Free", None).expect("开局成功");

        // ① 投影：与合法动作信封同一决策点坐标；字段逐项可读。
        let proj = battle_state_projection_json();
        let p: serde_json::Value =
            serde_json::from_str(&proj).unwrap_or_else(|_| panic!("投影 JSON: {proj}"));
        let legal = battle_legal_actions_json(0);
        let lv: serde_json::Value = serde_json::from_str(&legal).expect("信封 JSON: {legal}");
        assert_eq!(p["turn"], lv["turn"], "{proj} vs {legal}");
        assert_eq!(p["state_fingerprint"], lv["state_fingerprint"], "{proj} vs {legal}");
        let fields = p["fields"].as_array().expect("fields 数组");
        assert!(!fields.is_empty(), "{proj}");
        assert!(
            fields.iter().all(|f| f["key"].is_string() && f["value"].is_string()),
            "{proj}"
        );

        // ② 状态没变 ⇒ 差异为空，两个指纹相同。
        let same = battle_fingerprint_diff_json(&serde_json::to_string(&p["fields"]).expect("序列化"));
        let sv: serde_json::Value =
            serde_json::from_str(&same).unwrap_or_else(|_| panic!("差异 JSON: {same}"));
        assert_eq!(sv["ok"], true, "{same}");
        assert_eq!(sv["prev_fingerprint"], sv["state_fingerprint"], "{same}");
        assert!(sv["changed"].as_array().expect("changed 数组").is_empty(), "{same}");

        // ③ 注入一次 HP 变化 ⇒ 差异指出我方首只的 HP 那一项（from ≠ to）。
        let payload = r#"{"myIndex":0,"sides":{"my":[{"name":"迪莫","hp":120,"hpMax":300,"index":0}]}}"#;
        battle_apply_protocol_truth(payload).expect("注入成功");
        let after = battle_fingerprint_diff_json(&serde_json::to_string(&p["fields"]).expect("序列化"));
        let av: serde_json::Value =
            serde_json::from_str(&after).unwrap_or_else(|_| panic!("差异 JSON: {after}"));
        assert_eq!(av["ok"], true, "{after}");
        assert_ne!(av["prev_fingerprint"], av["state_fingerprint"], "{after}");
        let changed = av["changed"].as_array().expect("changed 数组");
        assert_eq!(changed.len(), 1, "{after}");
        assert_eq!(changed[0]["key"], "s0.p0.hp", "{after}");
        let hp = changed
            .iter()
            .find(|c| c["key"] == "s0.p0.hp")
            .unwrap_or_else(|| panic!("差异必须含 s0.p0.hp: {after}"));
        assert_ne!(hp["from"], hp["to"], "{after}");
        // 每一项差异都必须是真的变了（没有 from == to 的噪音行）。
        assert!(
            changed.iter().all(|c| c["from"] != c["to"]),
            "{after}"
        );

        // ④ 坏入参显式报错。
        let bad = battle_fingerprint_diff_json("{bad");
        let bv: serde_json::Value = serde_json::from_str(&bad).expect("错误也是 JSON");
        assert_eq!(bv["ok"], false, "{bad}");
        assert_eq!(bv["error"], "invalid_input", "{bad}");

        // ④b 入参项数超过上限 ⇒ 同样按坏入参拒绝（不把任意大小的数据带进会话锁）。
        let too_big: Vec<serde_json::Value> = (0..=MAX_FINGERPRINT_DIFF_FIELDS)
            .map(|i| serde_json::json!({ "key": format!("k{i}"), "value": "v" }))
            .collect();
        let big = battle_fingerprint_diff_json(&serde_json::to_string(&too_big).expect("序列化"));
        let bv2: serde_json::Value = serde_json::from_str(&big).expect("错误也是 JSON");
        assert_eq!(bv2["ok"], false, "{big}");
        assert_eq!(bv2["error"], "invalid_input", "{big}");

        // ⑤ 无会话：投影为空壳、差异显式报错。
        let _ = battle_session::end();
        let empty = battle_state_projection_json();
        let ev: serde_json::Value = serde_json::from_str(&empty).expect("JSON");
        assert_eq!(ev["turn"], serde_json::Value::Null, "{empty}");
        assert!(ev["fields"].as_array().expect("数组").is_empty(), "{empty}");
        let no_sess = battle_fingerprint_diff_json("[]");
        let nv: serde_json::Value = serde_json::from_str(&no_sess).expect("JSON");
        assert_eq!(nv["ok"], false, "{no_sess}");
        assert_eq!(nv["error"], "no_session", "{no_sess}");
    }

    /// issue #187（ADR-474 批次 2）：合法动作信封 / 状态投影都必须带身份层指纹。
    /// 无会话 ⇒ 两处均显式 `null`（键存在，不伪造）；有会话 ⇒ 两枚指纹均 16 hex
    /// 且互不相等（投影面不同：全指纹含 hp/energy/冷却修订层），两出口同一口径。
    #[test]
    fn identity_fingerprint_contract_in_envelopes() {
        let _guard = test_session_lock();
        let _ = battle_session::end();

        // ① 无会话：键必须存在且为 null。
        for out in [battle_legal_actions_json(0), battle_state_projection_json()] {
            let v: serde_json::Value = serde_json::from_str(&out).expect("JSON");
            assert!(
                v.get("identity_fingerprint").is_some(),
                "无会话信封必须显式给出 identity_fingerprint: {out}"
            );
            assert_eq!(v["identity_fingerprint"], serde_json::Value::Null, "{out}");
        }

        // ② 有会话：两枚指纹均 16 hex、互不相等（本夹具烟测：两投影面不同 ⇒
        // 值不同的概率压倒性，不是 2^-64 碰撞意义上的不变量；防碰撞由 battle-ai
        // 侧 `identity_fingerprint_ignores_revision_layer_and_tracks_identity` 的
        // 修订层/身份层双向断言承担）。
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 300,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]}]},
            "enemy": {"pets": [{
                "name": "花衣蝶", "types": ["bug"], "hp": 150,
                "skills": [{"name": "虫群", "power": 70, "type": "bug", "category": "physical", "energy_cost": 4}]
            }]}
        }"#;
        battle_session::start(json, "Free", None).expect("开局成功");
        let legal = battle_legal_actions_json(0);
        let proj = battle_state_projection_json();
        let mut identities = Vec::new();
        for out in [&legal, &proj] {
            let v: serde_json::Value = serde_json::from_str(out).expect("JSON");
            let full = v["state_fingerprint"]
                .as_str()
                .unwrap_or_else(|| panic!("state_fingerprint 缺失: {out}"));
            let identity = v["identity_fingerprint"]
                .as_str()
                .unwrap_or_else(|| panic!("identity_fingerprint 缺失: {out}"));
            assert_eq!(full.len(), 16, "全指纹 16 hex: {out}");
            assert_eq!(identity.len(), 16, "身份层指纹 16 hex: {out}");
            assert!(
                full.chars().all(|c| c.is_ascii_hexdigit())
                    && identity.chars().all(|c| c.is_ascii_hexdigit()),
                "指纹必须是十六进制: {out}"
            );
            assert_ne!(
                full, identity,
                "全指纹含修订层、身份层不含，投影面不同不应相等: {out}"
            );
            identities.push(identity.to_string());
        }
        // 两个出口同会话同状态 ⇒ 身份层键必须一致。
        assert_eq!(identities[0], identities[1], "{legal} vs {proj}");

        let _ = battle_session::end();
    }

    /// ADR-390：协议奉献累计注入 → `BattleSide.devotions`（五类语义键）；
    /// 只覆盖载荷给出的侧；空对象清空该侧，未给键的侧保持原值。
    #[test]
    fn protocol_truth_devotions_apply_and_clear_per_side() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let json = r#"{
            "my": {"pets": [{"name": "甲", "types": ["bug"], "hp": 200, "skills": [
                {"name": "虫群", "power": 30, "type": "bug", "category": "physical", "energy_cost": 2}]}]},
            "enemy": {"pets": [{"name": "乙", "types": ["bug"], "hp": 200, "skills": [
                {"name": "撞击", "power": 40, "type": "normal", "category": "physical", "energy_cost": 1}]}]}
        }"#;
        battle_session::start(json, "Free", None).expect("开局成功");
        let payload = r#"{
            "myIndex": 0,
            "devotions": {
                "my": {"power": 2, "combo": 3, "poison": 1, "energy": 4, "lifesteal": 5},
                "enemy": {"power": 1}
            }
        }"#;
        battle_apply_protocol_truth(payload).expect("注入成功");
        let snap = battle_current_snapshot().expect("快照存在");
        let s: serde_json::Value = serde_json::from_str(&snap).expect("快照 JSON");
        let my_dev = &s["sides"][0]["devotions"];
        assert_eq!(my_dev["power"].as_i64(), Some(2));
        assert_eq!(my_dev["combo"].as_i64(), Some(3));
        assert_eq!(my_dev["bind"].as_i64(), Some(1), "协议 poison → 引擎 Bind");
        assert_eq!(my_dev["doze"].as_i64(), Some(4), "协议 energy → 引擎 Doze");
        assert_eq!(my_dev["cocoon"].as_i64(), Some(5), "协议 lifesteal → 引擎 Cocoon");
        assert_eq!(s["sides"][1]["devotions"]["power"].as_i64(), Some(1));

        // 只带 my 空对象：my 清空；enemy 未被提及 ⇒ 保持原值（不把「未观测」当 0）。
        battle_apply_protocol_truth(r#"{"myIndex":0,"devotions":{"my":{}}}"#)
            .expect("二次注入");
        let snap2 = battle_current_snapshot().expect("快照存在");
        let s2: serde_json::Value = serde_json::from_str(&snap2).expect("快照 JSON");
        assert!(
            s2["sides"][0]["devotions"]
                .as_object()
                .map_or(true, |o| o.is_empty()),
            "my 空对象 ⇒ 清空"
        );
        assert_eq!(
            s2["sides"][1]["devotions"]["power"].as_i64(),
            Some(1),
            "未给键的侧不清"
        );
        let _ = battle_session::end();
    }

    /// ADR-469 D3：军师价值网加载失败必须留下 Rust 侧 Err 串，且**读后清空**（取走语义）。
    ///
    /// 实机背景（2026-12-12）：Worker `nets=cell:0/leaf:0` + 吞吐 ≈22 模拟/s（判据 ≥1000），
    /// 离线复验三张 onnx 均能加载 ⇒ 失败点在 Worker fetch / 加载步，而 Rust 侧 Err 串当时
    /// 被丢弃，前端只能看到 false（双静默）。本测试锁「失败必有原因、原因只取一次」。
    #[test]
    fn advisor_net_last_error_records_and_clears() {
        // 前置清空：同进程其他用例（或上一轮）可能留下错误串。
        let _ = advisor_net_last_error();
        let garbage = b"definitely-not-an-onnx-model".to_vec();
        assert!(
            !advisor_cell_net_load_bytes(&garbage),
            "垃圾字节必须走加载失败路径"
        );
        let err = advisor_net_last_error();
        assert!(!err.is_empty(), "失败后必须能读到具体原因（禁止静默）");
        assert_eq!(advisor_net_last_error(), "", "读后清空（取走语义）");
    }


    /// 13 元组超出 std 的 PartialEq 实现上限（12）⇒ 手写逐字段比较（ADR-470 批2 等价性测试用）。
    fn rows_bitwise_eq(
        a: &[(
            String, i32, String, String, i32, f64, bool, i32, i32, f64, bool, i32, i32,
        )],
        b: &[(
            String, i32, String, String, i32, f64, bool, i32, i32, f64, bool, i32, i32,
        )],
    ) -> bool {
        a.len() == b.len()
            && a.iter().zip(b.iter()).all(|(x, y)| {
                x.0 == y.0
                    && x.1 == y.1
                    && x.2 == y.2
                    && x.3 == y.3
                    && x.4 == y.4
                    && x.5 == y.5
                    && x.6 == y.6
                    && x.7 == y.7
                    && x.8 == y.8
                    && x.9 == y.9
                    && x.10 == y.10
                    && x.11 == y.11
                    && x.12 == y.12
            })
    }

    /// ADR-470 批2：外提通道（prepare 一次 + rows_with_prepared）与原 compute 全通道
    /// **逐位等价**——基准形态 + 守方变体形态（枚举循环的真实形态：spec.stats/max_hp
    /// 被替换）+ 攻方变体形态三态全比。任何字段漂移（舍入/元组序/通道缺失）即红。
    #[test]
    fn preview_prepared_rows_equal_full_compute() {
        let _guard = test_session_lock();
        let _ = battle_session::end();
        let json = r#"{
            "my": {"pets": [
                {"name": "花衣蝶", "types": ["fire"], "hp": 445, "skills": [
                    {"name": "火云车", "power": 90, "type": "fire", "category": "physical", "energy_cost": 3},
                    {"name": "烈焰冲击", "power": 100, "type": "fire", "category": "magical", "energy_cost": 4}]},
                {"name": "铠甲虫", "types": ["grass"], "hp": 400, "skills": [
                    {"name": "飞叶快刀", "power": 80, "type": "grass", "category": "physical", "energy_cost": 3}]}
            ]},
            "enemy": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 500,
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                           {"name": "冲顶", "power": 70, "type": "light", "category": "physical", "energy_cost": 2}]
            }]}
        }"#;
        battle_session::start(json, "Free", None).expect("开局成功");
        let guard = battle_session::session_lock();
        let sess = guard.as_ref().expect("会话存在");
        let attacker = &sess.state.sides[0].pets[sess.state.sides[0].current_idx];
        let defender = &sess.state.sides[1].pets[sess.state.sides[1].current_idx];
        let compute = battle_session::preview_compute_fn(&sess.state, &sess.engine, 0);

        // ① 基准形态（真实循环里 prepared 以基准宠物准备一次）。
        let prepared = battle_session::preview_skill_prepared_rows(
            &sess.state, &sess.engine, 0, 1, attacker, defender,
        );
        {
            let full = compute(attacker, defender);
            let lean = battle_session::preview_rows_with_prepared(
                &sess.state, &sess.engine, 0, 1, attacker, defender, &prepared,
            );
            assert!(rows_bitwise_eq(&full, &lean), "基准形态逐位一致");
        }

        // ② 守方变体形态（守方枚举：只改 d 的 spec.stats/max_hp）。
        let mut d = defender.clone();
        d.spec.stats.defense = d.spec.stats.defense * 110 / 100;
        d.spec.stats.magic_defense = d.spec.stats.magic_defense * 90 / 100;
        d.spec.stats.hp = d.spec.stats.hp * 105 / 100;
        d.max_hp = d.spec.stats.hp.max(1);
        {
            let full = compute(attacker, &d);
            let lean = battle_session::preview_rows_with_prepared(
                &sess.state, &sess.engine, 0, 1, attacker, &d, &prepared,
            );
            assert!(rows_bitwise_eq(&full, &lean), "守方变体形态逐位一致（prepared 不重建）");
        }

        // ③ 攻方变体形态（攻方枚举：只改 a 的 spec.stats；power_modifiers 不读
        // spec.stats ⇒ prepared 依然有效）。
        let mut a = attacker.clone();
        a.spec.stats.attack = a.spec.stats.attack * 110 / 100;
        a.spec.stats.magic_attack = a.spec.stats.magic_attack * 90 / 100;
        {
            let full = compute(&a, defender);
            let lean = battle_session::preview_rows_with_prepared(
                &sess.state, &sess.engine, 0, 1, &a, defender, &prepared,
            );
            assert!(rows_bitwise_eq(&full, &lean), "攻方变体形态逐位一致（prepared 不重建）");
        }
    }
}

/// PVE 单回合会话（先手顺序 + 特性叠层 + 觉醒极化/钝化比值乘区）。
///
/// 入参：（our/wild 面板六维 + level + awaken；双方技能 power/category/same_type；
/// our_first；双方 stacks_start；our/wild_type_relation；our/wild_trait_on_se）。
/// 出参：（两向伤害 + 出手/受击时的特性层数 + 本回合实际克制系数）。
#[wasm_bindgen]
pub fn simulate_pve_turn(input: JsValue) -> Result<JsValue, JsValue> {
    let parsed: boundary_common::pve_turn_dto::PveTurnInputDto = from_js(input)?;
    let out = damage_core::pve_turn_sim::simulate_turn(&parsed.into());
    to_js(boundary_common::pve_turn_dto::PveTurnOutputDto::from(out))
}
