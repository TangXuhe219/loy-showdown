//! LLM 军师上下文组装器（ADR-071 S1 · ContextBuilder）。
//!
//! ## 实际实现效果
//! - **纯函数组装**：[`build_context`] 把分块输入（A 规则 / B 图鉴 / C 动态局面 /
//!   D 历史 / E 引擎计算 / F 对手先验）组装为确定性文档 [`LlmContextDocument`]，
//!   同时产出**开箱即用的提示词**（`system_prompt` = G 指令块版本化常量；
//!   `user_prompt` = A→B→…→F→任务 稳定前缀序列化）。前端零拼装（V42 教训：
//!   禁止跨窗 JS 模块态拼装上下文）。
//! - **Provenance 四值**（ADR-071 D6 / L1-019）：`protocol`（协议真值）/
//!   `engine`（引擎确定性计算 / 我方真实配置）/ `seed_default`（种子库默认 =
//!   **推测**）/ `unknown`（未知）。推测值以「推测」形态进提示词，禁止以事实
//!   形态呈现——防 LLM 基于假想敌输出自信结论。
//! - **官方文本不入 LLM**（用户 2026-09-27 裁定 B②）：特性 / 技能的语义材料
//!   只接受**规范化材料**（[`LlmContextRequest::trait_materials`] /
//!   [`skill_materials`]，S2 注入）；未收录时显式标「效果细节未收录」，
//!   **禁止回落官方描述文本**。
//! - **前缀稳定契约**（D7 prompt caching）：同一局的 A/B 块逐字节稳定（相同输入
//!   → 相同序列化；无 HashMap 迭代序泄漏），C/E/F 变化只发生在后缀。
//! - **快照单测**锁定分块输出与 provenance 标注（ADR-071 §六 S1 验收）。
//!
//! ## 口径
//! - A 块直接消费 `battle_core::rule_export::rule_facts()`（锁定测试防漂移），
//!   **原样注入、禁止转述臆造**（CORR-BATTLE-005 消费纪律）。
//! - G 指令块版本化常量（F2）：改动即升 [`G_PROMPT_VERSION`]。
//! - 热路径无关（每次决策点调用一次），clone / 格式化开销可接受（L1-015 不适用）。

use std::collections::BTreeMap;

use battle_core::calibration::{ActivePetCalibration, FieldSource, StateCalibrationView};
use battle_core::rule_export::{rule_facts, RuleFacts};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::perception::belief::snapshot::{BeliefSnapshot, OpponentSlotBelief, StatRangeOut};
use crate::team_plan::TeamPlanBlock;

/// 文档 schema 版本（输出契约变更时递增）。
pub const CONTEXT_SCHEMA_VERSION: u32 = 1;
/// G 指令块版本（提示词常量改动时递增；F2 版本化纪律）。
/// v4（2026-10-23，ADR-184）：效果材料 40 条特性从白板改为已实现，提示内容变更。
/// v6（2026-12-16，七问 Q7）：深档输出收紧为紧凑 JSON（禁围栏/禁额外说明文/短句上限），
/// 配合前端把 JSON 解析为 rationale/risk_notes 人读文本（不再直出反括号结构）。
pub const G_PROMPT_VERSION: &str = "advisor-context-g-v6";

/// 信息来源四值标注（ADR-071 D6）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provenance {
    /// 协议真值（0x3bc 名单 / 0x1324 技能 / 0x130b 换人 / f1·f2 阵亡等）。
    Protocol,
    /// 引擎确定性计算（伤害 / 胜率 / 我方真实配置 / 会话态）。
    Engine,
    /// 种子库默认补全 = **推测**（敌方养成不可知，L1-019 显式近似）。
    SeedDefault,
    /// 协议校准与引擎推演混合（部分动态字段协议已确认、部分仍是引擎值；逐字段来源见
    /// `state_calibration` / C 块「校准：」行，ADR-497）。
    Mixed,
    /// 未知（隐藏特性 / 未揭示技能 / 无记录）。
    Unknown,
}

impl Provenance {
    /// 提示词内的中文标注（推测必须显式带出）。
    pub fn label(self) -> &'static str {
        match self {
            Provenance::Protocol => "协议真值",
            Provenance::Engine => "引擎真值",
            Provenance::SeedDefault => "推测·默认配置",
            Provenance::Mixed => "协议校准+引擎推演混合",
            Provenance::Unknown => "未知",
        }
    }
}

/// 链路（两链独立配置，用户 2026-09-26 口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Chain {
    /// 赛前首发建议链（`suggest_lead` 域）。
    Pregame,
    /// 局内逐回合建议链（`session_advice` 域）。
    InBattle,
}

impl Chain {
    pub fn as_str(self) -> &'static str {
        match self {
            Chain::Pregame => "pregame",
            Chain::InBattle => "inbattle",
        }
    }
}

/// 参与档位（ADR-071 D1 三档；纯本地不经 LLM）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// 本地决策 + LLM 讲解（S1）。
    Explain,
    /// LLM 深度参与 opt-in（S3 · D2）：事实层必供、先验默认不注入、
    /// 输出受限合法动作集，校验失败回落引擎首选。
    Deep,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Explain => "explain",
            Mode::Deep => "deep",
        }
    }
}

// ══════════════════════════ 输入契约 ══════════════════════════

/// 六维种族值切片。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsSlice {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 技能切片（数值 = 引擎真值；描述只接受规范化材料）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillSlice {
    pub name: String,
    /// 属性（中文标签）。
    #[serde(rename = "type")]
    pub type_: String,
    pub power: i32,
    pub energy_cost: i32,
    /// 先手度（0 = 常规；正 = 先手）。
    #[serde(default)]
    pub priority: i32,
    /// 传动值（≠0 参与每回合号位轮转——A③ 裁定：号位影响威力，是信息）。
    #[serde(default)]
    pub transmission: i32,
    /// 是否有附加效果（快照 flag；区分「纯数值技」与「有效果但材料未收录」）。
    #[serde(default)]
    pub has_additional_effects: bool,
    /// 规范化材料（S2 注入；None → 按有无附加效果分流渲染，禁止官方文本回落）。
    #[serde(default)]
    pub material: Option<String>,
}

/// 精灵图鉴切片（B 块单元）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetSlice {
    pub name: String,
    #[serde(default)]
    pub form_name: Option<String>,
    /// 属性（中文标签，如 ["火"] / ["火","飞行"]）。
    pub types: Vec<String>,
    #[serde(default)]
    pub trait_name: Option<String>,
    pub base_stats: StatsSlice,
    /// 该精灵配置的来源（我方 = Engine 真实带入；敌方 = SeedDefault 推测补全）。
    pub config_source: Provenance,
    pub skills: Vec<SkillSlice>,
    /// 热门携带与配置（环境统计先验；ADR-060 common-builds 三级源。
    /// 结构自由（使用率/主流性格/技能组），仅展示用，禁止作决策真值）。
    #[serde(default)]
    pub popular: Option<Value>,
    /// F-111（2026-10-16 用户拍板）：**未揭示技能先验**（参考使用率 top-N 减去已揭示/已知
    /// 技能；内嵌使用率先验表单源，不依赖网关——common-builds 断网时仍有）。渲染为显式
    /// 「非真值」行，供 LLM 威胁预判；G 指令 v3 铁律：先验可引用但禁当已确认事实。
    #[serde(default)]
    pub prior_skills: Option<Vec<String>>,
    /// F-111 扩展（ADR-534）：**参考配装先验**（常见性格 / 常见天分，来自使用率先验表，
    /// 非真值）。渲染为显式「非真值」行，供 LLM 配置预判。
    #[serde(default)]
    pub prior_build: Option<Vec<String>>,
}

/// 动态单精灵状态（C 块单元）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetDynamic {
    pub hp: i32,
    pub max_hp: i32,
    pub energy: i32,
    #[serde(default)]
    pub fainted: bool,
    /// 状态效果（如 ["中毒×2"]）。
    #[serde(default)]
    pub statuses: Vec<String>,
    /// 能力增益/减益（如 ["攻击+2","速度-1"]）。
    #[serde(default)]
    pub buffs: Vec<String>,
    /// 当前技能槽序（技能名列表，按槽位 1..N——传动轮转的可视化，A③）。
    #[serde(default)]
    pub skill_slot_order: Vec<String>,
    /// 技能冷却（名 + 剩余回合）。
    #[serde(default)]
    pub cooldowns: Vec<(String, i32)>,
    /// 特性累积层数（如 `超级电池×3`、`蓄电池×2`、`专注力×5`）——协议/引擎真值；
    /// 旧实现只渲染 `statuses/buffs`，特性层数（直接影响伤害）对纯 LLM 不可见。
    #[serde(default)]
    pub trait_buffs: Vec<String>,
    /// 技能永久覆写（落雷每次入场威力+40 等）：如 ["落雷 威力+80"]。
    #[serde(default)]
    pub skill_overrides: Vec<String>,
    /// 当前是否处于迸发入场窗口（技能自带/特性授予的迸发本次使用会生效，如电弧 +40）。
    #[serde(default)]
    pub burst_window: bool,
}

/// 已揭示信息（只含对局中实际观察到的敌方面）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RevealedInfo {
    /// 敌方已使用过的技能名（协议 0x1324 真值）。
    #[serde(default)]
    pub enemy_skills_seen: Vec<String>,
    /// 敌方已暴露的特性名。
    #[serde(default)]
    pub enemy_traits_revealed: Vec<String>,
}

/// 动态局面（C 块；赛前链 = None）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DynamicInput {
    pub turn: i32,
    /// 天气名（None = 无天气）。
    pub weather: Option<String>,
    /// 天气剩余自然回合（持续/冷却——C 裁定：天气有冷却且可被替换）。
    pub weather_turns: i32,
    pub my_active: PetDynamic,
    pub enemy_active: PetDynamic,
    /// 后备席（存活，含名字/血量比例/状态）。
    pub my_bench: Vec<BenchPet>,
    pub enemy_bench: Vec<BenchPet>,
    pub my_lives: i32,
    pub enemy_lives: i32,
    pub revealed: RevealedInfo,
    /// 敌方动态状态的来源（引擎影子推演 = SeedDefault 推测；协议真值 = Protocol）。
    pub enemy_state_source: Provenance,
}

/// 后备席精灵摘要。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchPet {
    pub name: String,
    /// 血量比例 0~100。
    pub hp_percent: i32,
    #[serde(default)]
    pub fainted: bool,
    #[serde(default)]
    pub statuses: Vec<String>,
    /// ADR-497：后备 HP 来源（有校准态时填充；缺省不渲染）。
    #[serde(default)]
    pub hp_source: Option<FieldSource>,
    /// ADR-497：后备阵亡状态来源。
    #[serde(default)]
    pub fainted_source: Option<FieldSource>,
}

/// 组装请求（分块输入全显式——宿主层负责从会话态 / 种子库提取，本模块零 IO）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmContextRequest {
    pub chain: Chain,
    pub mode: Mode,
    pub my_team: Vec<PetSlice>,
    pub enemy_team: Vec<PetSlice>,
    /// 赛前链 = None。
    #[serde(default)]
    pub dynamic: Option<DynamicInput>,
    /// 对局历史（已压缩的逐回合行文；D 块）。
    #[serde(default)]
    pub history: Vec<String>,
    /// 历史行文来源（引擎战报 = Engine；协议行文 = Protocol）。
    #[serde(default)]
    pub history_source: Option<Provenance>,
    /// 引擎计算结果（E 块；讲解档全量——已有建议 JSON 直接嵌入）。
    #[serde(default)]
    pub engine_eval: Option<Value>,
    /// 深度档事实层（合法动作集 + 静态伤害预览；D2 必供，讲解档忽略）。
    #[serde(default)]
    pub fact_layer: Option<Value>,
    /// 深度档先验层（MCTS/value_net；D2 默认不注入，显式开启时才有）。
    #[serde(default)]
    pub prior_layer: Option<Value>,
    /// 对手先验（F 块；无记录 = None → 渲染「无先验」）。
    #[serde(default)]
    pub opponent_prior: Option<Value>,
    /// RM-LINEUP-007 B：我方队卡剧本计划块（`team_gamescript/v1` 解析；缺省不渲染）。
    #[serde(default)]
    pub plan: Option<TeamPlanBlock>,
    /// ADR-487 Batch C：可选信念快照（`belief_snapshot/v1`；additive，旧调用方缺省不渲染）。
    #[serde(default)]
    pub belief_snapshot: Option<BeliefSnapshot>,
    /// 特性规范化材料表（名 → 实现级描述；S2 注入，S1 允许为空）。
    #[serde(default)]
    pub trait_materials: BTreeMap<String, String>,
    /// 技能规范化材料表（同上；S1 允许为空并登记临时债）。
    #[serde(default)]
    pub skill_materials: BTreeMap<String, String>,
    /// 特性标签（名 → 紧凑文本；ADR-463 S5c 宿主注入，缺省空 = 不渲染标签）。
    #[serde(default)]
    pub trait_tags: BTreeMap<String, String>,
    /// 技能标签（名 → 紧凑文本；ADR-463 S5c 宿主注入，缺省空）。
    #[serde(default)]
    pub skill_tags: BTreeMap<String, String>,
    /// F-99（2026-10-16）：**在场精灵名**（双方各一）——B 块材料分级注入的判据：
    /// 在场宠保留全量材料（技能机制解释的主战场）；后备宠省略技能材料文本（保留数值与
    /// 特性材料）。缺省（空）= 旧行为（全量材料，向后兼容；FFI/旧调用方不受影响）。
    #[serde(default)]
    pub active_pet_names: Vec<String>,
    /// ADR-497：校准态逐字段来源视图（宿主层从 `CalibratedBattleState` 投影；缺省 =
    /// 旧调用方，C 块沿用 `enemy_state_source` 单标签 fallback）。
    #[serde(default)]
    pub state_calibration: Option<StateCalibrationView>,
}

// ══════════════════════════ 输出契约 ══════════════════════════

/// 上下文文档（分块 + 开箱即用提示词）。
#[derive(Debug, Clone, Serialize)]
pub struct LlmContextDocument {
    pub schema_version: u32,
    pub chain: &'static str,
    pub mode: &'static str,
    pub g_prompt_version: &'static str,
    /// 分块结构化形态（快照测试 / UI 调试 / provenance 抽验用）。
    pub blocks: Blocks,
    /// G 指令块（system message，直接可用）。
    pub system_prompt: String,
    /// A→B→…→F→任务 稳定前缀用户消息（直接可用；同局 A/B 段逐字节稳定）。
    pub user_prompt: String,
    /// 体量观测（D7 预算约束）。
    pub stats: ContextStats,
}

/// 分块集合（None = 该链路不适用）。
#[derive(Debug, Clone, Serialize)]
pub struct Blocks {
    /// A 规则摘要（实现级，`rule_export` 原样）。
    pub rule: RuleFacts,
    /// B 图鉴切片（含热门配置与 provenance）。
    pub pokedex: PokedexBlock,
    /// C 动态局面（赛前 = None）。
    pub dynamic: Option<DynamicInput>,
    /// D 对局历史（空 = None）。
    pub history: Option<Vec<String>>,
    pub history_source: Option<Provenance>,
    /// E 引擎计算结果（讲解档）。
    pub engine_eval: Option<Value>,
    /// 深度档事实层 / 先验层。
    pub fact_layer: Option<Value>,
    pub prior_layer: Option<Value>,
    /// F 对手先验。
    pub opponent_prior: Option<Value>,
    /// RM-LINEUP-007 B：我方剧本计划块（缺省 None 时不出现在序列化输出中）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<TeamPlanBlock>,
    /// ADR-487 Batch C 信念快照（缺省 None 时不出现在序列化输出中，旧消费方兼容）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub belief: Option<BeliefSnapshot>,
    /// ADR-497：校准态逐字段来源（机器可读；缺省 None 不出现在序列化输出中）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state_calibration: Option<StateCalibrationView>,
}

/// B 块（双方切片）。
#[derive(Debug, Clone, Serialize)]
pub struct PokedexBlock {
    pub my: Vec<PetSlice>,
    pub enemy: Vec<PetSlice>,
}

/// 体量统计。
#[derive(Debug, Clone, Serialize)]
pub struct ContextStats {
    pub user_prompt_chars: usize,
    pub system_prompt_chars: usize,
    /// 分块字符量（块名 → 字符数；BTreeMap 保序）。
    pub block_chars: BTreeMap<String, usize>,
    /// 粗估 token（CJK ≈ 1 char/token，上限口径）。
    pub approx_tokens: usize,
}

// ══════════════════════════ 组装器 ══════════════════════════

/// 组装上下文文档（纯函数；同输入 → 逐字节同输出）。
///
/// 材料合并（S2）：[`crate::materials`] 内嵌材料自动并入 B 块（实现级描述，
/// 替代官方文本），请求侧 `trait_materials` / `skill_materials` **覆盖优先**
/// （宿主可临时扩展；合并结果为 BTreeMap，保序确定性）。
pub fn build_context(req: &LlmContextRequest) -> LlmContextDocument {
    let mut merged_trait_materials = crate::materials::trait_materials_map();
    for (k, v) in &req.trait_materials {
        merged_trait_materials.insert(k.clone(), v.clone());
    }
    let mut merged_skill_materials = crate::materials::skill_materials_map();
    for (k, v) in &req.skill_materials {
        merged_skill_materials.insert(k.clone(), v.clone());
    }
    let rule = rule_facts();
    // F-99（2026-10-16 用户拍板「文档瘦身」）：B 块先渲染（名词表按需注入的扫描源 =
    // 图鉴切片文本——名单相关、**局内稳定** ⇒ A 前缀跨回合逐字节稳定，prompt caching
    // 前提不破，见 `prompt_prefix_stable_across_dynamic_changes`）。
    let section_b = render_pokedex_section(
        req,
        &merged_trait_materials,
        &merged_skill_materials,
    );
    let section_a = render_rule_section(&rule, &section_b.text);
    let section_c = req
        .dynamic
        .as_ref()
        .map(|d| render_dynamic_section(d, req.state_calibration.as_ref()));
    let section_d = (!req.history.is_empty()).then(|| render_history_section(req));
    let section_e = req.engine_eval.as_ref().map(render_engine_eval_section);
    let section_f = req.opponent_prior.as_ref().map(render_prior_section);
    let section_plan = req.plan.as_ref().map(|plan| Section {
        text: crate::team_plan::render_plan_section(plan),
    });
    let section_belief = req.belief_snapshot.as_ref().map(render_belief_section);
    let task = task_instruction(req.chain, req.mode);

    let chars_a = section_a.text.chars().count();
    let chars_b = section_b.text.chars().count();
    let mut user_parts: Vec<String> = vec![section_a.text, section_b.text];
    let mut block_chars = BTreeMap::from([
        ("A_rule".to_string(), chars_a),
        ("B_pokedex".to_string(), chars_b),
    ]);
    if let Some(s) = &section_plan {
        user_parts.push(s.text.clone());
        block_chars.insert("P_plan".to_string(), s.text.chars().count());
    }
    if let Some(s) = &section_c {
        user_parts.push(s.text.clone());
        block_chars.insert("C_dynamic".to_string(), s.text.chars().count());
    }
    if let Some(s) = &section_d {
        user_parts.push(s.text.clone());
        block_chars.insert("D_history".to_string(), s.text.chars().count());
    }
    // E 块按档位分流：讲解档 = 引擎计算结果全量；深度档 = 事实层必供 + 先验层仅显式注入（D2）。
    if req.mode == Mode::Deep {
        let fact = req
            .fact_layer
            .as_ref()
            .expect("深度档必须携带事实层（合法动作集）");
        let fact_section = format!(
            "【引擎事实层·合法动作集】（来源：引擎真值；只能从中选择 action_id）\n{}",
            compact_json(fact)
        );
        block_chars.insert("E_fact".to_string(), fact_section.chars().count());
        user_parts.push(fact_section);
        if let Some(prior) = &req.prior_layer {
            let prior_section = format!(
                "【引擎先验层】（显式注入；来源=本地 MCTS/value_net，中等置信，仅供参考不可迷信）\n{}",
                compact_json(prior)
            );
            block_chars.insert("E_prior".to_string(), prior_section.chars().count());
            user_parts.push(prior_section);
        }
    } else if let Some(s) = &section_e {
        user_parts.push(s.text.clone());
        block_chars.insert("E_engine_eval".to_string(), s.text.chars().count());
    }
    if let Some(s) = &section_f {
        user_parts.push(s.text.clone());
        block_chars.insert("F_prior".to_string(), s.text.chars().count());
    }
    if let Some(s) = &section_belief {
        user_parts.push(s.text.clone());
        block_chars.insert("G_belief".to_string(), s.text.chars().count());
    }
    user_parts.push(task);
    let user_prompt = user_parts.join("\n\n");

    let system_prompt = system_prompt_g(req.mode);
    let user_chars = user_prompt.chars().count();
    let system_chars = system_prompt.chars().count();

    LlmContextDocument {
        schema_version: CONTEXT_SCHEMA_VERSION,
        chain: req.chain.as_str(),
        mode: req.mode.as_str(),
        g_prompt_version: G_PROMPT_VERSION,
        blocks: Blocks {
            rule,
            pokedex: PokedexBlock {
                my: req.my_team.clone(),
                enemy: req.enemy_team.clone(),
            },
            dynamic: req.dynamic.clone(),
            history: (!req.history.is_empty()).then(|| req.history.clone()),
            history_source: req.history_source,
            engine_eval: req.engine_eval.clone(),
            fact_layer: req.fact_layer.clone(),
            prior_layer: req.prior_layer.clone(),
            opponent_prior: req.opponent_prior.clone(),
            plan: req.plan.clone(),
            belief: req.belief_snapshot.clone(),
            state_calibration: req.state_calibration.clone(),
        },
        system_prompt,
        user_prompt,
        stats: ContextStats {
            user_prompt_chars: user_chars,
            system_prompt_chars: system_chars,
            approx_tokens: user_chars + system_chars,
            block_chars,
        },
    }
}

/// G 指令块（版本化常量；F2：提示词随源码版本化，改动升版本号）。
fn system_prompt_g(mode: Mode) -> String {
    let mut base = format!(
        "你是《洛克王国》对战军师（提示词版本 {G_PROMPT_VERSION}），\
基于用户消息中的材料工作。\n\
铁律（违反任何一条即为错误输出）：\n\
1. 数值（伤害/胜率/血量/能量/威力）只能引用材料中已给出的数字，禁止自行计算或推算新数值；\n\
2. 材料中标注「推测·默认配置」「先验」「环境统计」「非真值」的信息必须按不确定口径表述——可用于威胁预判与备选预案（F-111），禁止当作已确认事实引用；标注「未知」「未收录」「暂无」的信息禁止臆测补全；\n\
3. 机制解释只引用【规则摘要】与已收录的效果材料，禁止编造未出现的技能/特性/机制；\n\
4. 输出简明中文 markdown，面向普通玩家。"
    );
    if mode == Mode::Deep {
        base.push_str("\n\n你的当前任务是【深度参与决策】：从【引擎事实层·合法动作集】中选择一个 action_id，并给出简短理由。\
只输出一个紧凑的 JSON 对象，禁止 markdown 代码围栏、禁止 JSON 之外的任何文字、禁止输出思考过程：\
{\"action_id\":\"<合法动作集内之一>\",\"confidence\":<0~1>,\"rationale\":[\"结论与核心理由\",\"...\"],\"risk_notes\":[\"...\"]}。\
要求：只能选合法动作集内的一个 action_id；rationale 1~3 条短句（每条一句话）；risk_notes 0~2 条短句；整体中文不超过 120 字；不要嵌套结构或 Markdown 排版。");
    } else {
        // F-99（2026-10-16 用户拍板「答案长度上限」）→ ADR-421 P2（2026-11-28）放开：
        // 180 字硬上限会把手牌/威胁/节奏压成一句复读；改为「结论先行 + 3~6 句软目标，
        // 局面复杂可展开到 10 句」，仍禁复述清单。提示词版本随之 v4→v5。
        base.push_str(
            "当前任务：解释引擎给出的建议与局面，不做决策。\
先给结论（1~2 句），再给关键理由；一般 3~6 句，局面复杂时可展开到 10 句。\
可引用材料中的关键数值支撑结论，但不要复述材料清单；若给行动建议，一句话给出可执行动作。",
        );
    }
    base
}

/// 链路任务指令（user_prompt 末尾）。
fn task_instruction(chain: Chain, mode: Mode) -> String {
    let mode_text = match mode {
        Mode::Explain => "解释引擎建议",
        Mode::Deep => "深度参与决策（在合法动作集中选择）",
    };
    match chain {
        Chain::Pregame => format!(
            "【任务】以上是赛前分析材料。请{mode_text}：为什么推荐这个出场序、\
开局应警惕什么、若对手首发不同该如何应变。"
        ),
        Chain::InBattle => format!(
            "【任务】以上是本回合局面材料。请{mode_text}：推荐动作的理由、\
当前最大的威胁与机会、下回合需要提前准备的点。"
        ),
    }
}

// ══════════════════════════ 分块渲染 ══════════════════════════

struct Section {
    text: String,
}

/// A 块：`rule_export` 原样转述（锁定数据，禁止改写条目）。
/// A 块：规则摘要（`rule_export` 原样 + 名词表**按需**）。
///
/// F-99（2026-10-16 用户拍板「文档瘦身」）：名词表（72 条 ≈ 3.7k 字）**按需注入**——
/// 只保留在 `context_text`（= B 图鉴切片文本：精灵/技能/特性名与材料实现描述）中出现过的
/// 词条；无匹配整段省略。扫描源取**图鉴切片而非动态/历史**：名单相关 ⇒ 局内逐字节稳定
///（A 前缀 caching 前提），且本局会出现的机制词都在技能/特性材料文本里。
fn render_rule_section(rule: &RuleFacts, context_text: &str) -> Section {
    let mut lines = vec!["【规则摘要·实现级】（来源：引擎实现结构化转述，锁定数据）".to_string()];
    lines.push("· 回合流程与结算事实：".to_string());
    for f in &rule.flow {
        lines.push(format!("  - {}：{}", f.topic, f.fact));
    }
    lines.push("· 引擎效果能力域（机制分析时只能引用这些能力）：".to_string());
    for v in &rule.vocabulary {
        lines.push(format!("  - {}：{}", v.domain, v.abilities));
    }
    lines.push(format!("· 状态类型：{}", rule.statuses.join("、")));
    lines.push("· 天气：".to_string());
    for w in &rule.weathers {
        lines.push(format!("  - {w}"));
    }
    // ADR-076 P1：属性克制表（攻击视角）+ 机制细则（伤害公式/克制合成/能量/冷却）。
    // 属性对局分析（推荐/针对/配队）必须依据本表，禁止用通用宝可梦系经验补充。
    lines.push("· 属性克制表（攻击视角，克=×2、减半=×0.5、未列=×1）：".to_string());
    for line in &rule.type_chart {
        lines.push(format!("  - {line}"));
    }
    lines.push("· 机制细则（伤害公式/克制合成/能量/冷却等数值规则）：".to_string());
    for m in &rule.mechanics {
        lines.push(format!("  - {}：{}", m.topic, m.fact));
    }
    // S2 名词面：战斗相关词库释义（status/mechanic 子集，静态前缀，Bwiki 对账源）。
    // F-99：按需过滤（见函数注释）——无匹配整段省略；**单词条（暗/明 等）不参与匹配**
    //（单字在任何文本里都可能撞上，属噪声；多字词条才是真机制提及）。
    let nouns = crate::materials::noun_materials_map();
    let matched: Vec<(&String, &String)> = nouns
        .iter()
        .filter(|(term, _)| term.chars().count() >= 2 && context_text.contains(term.as_str()))
        .collect();
    if !matched.is_empty() {
        lines.push("· 名词表（对局机制释义）：".to_string());
        for (term, desc) in matched {
            lines.push(format!("  - {term}：{desc}"));
        }
    }
    Section {
        text: lines.join("\n"),
    }
}

/// B 块：图鉴切片 + 热门配置 + 材料覆盖标注（材料 = 内嵌材料合并请求侧覆盖）。
///
/// F-99（2026-10-16 文档瘦身）：**材料分级**——在场宠（`req.active_pet_names`）全量材料；
/// 后备宠省略技能材料文本（保留技能数值/先手/传动与特性材料）。缺省空名单 = 旧行为全量。
fn render_pokedex_section(
    req: &LlmContextRequest,
    trait_materials: &BTreeMap<String, String>,
    skill_materials: &BTreeMap<String, String>,
) -> Section {
    let active: std::collections::BTreeSet<&str> =
        req.active_pet_names.iter().map(|s| s.as_str()).collect();
    let mut lines = vec!["【图鉴切片】（数值=引擎真值；配置来源逐精灵标注）".to_string()];
    lines.push("· 我方（真实配置）：".to_string());
    for p in &req.my_team {
        let full = active.is_empty() || active.contains(p.name.as_str());
        render_pet(
            &mut lines,
            p,
            trait_materials,
            skill_materials,
            &req.trait_tags,
            &req.skill_tags,
            full,
        );
    }
    lines.push("· 敌方：".to_string());
    for p in &req.enemy_team {
        let full = active.is_empty() || active.contains(p.name.as_str());
        render_pet(
            &mut lines,
            p,
            trait_materials,
            skill_materials,
            &req.trait_tags,
            &req.skill_tags,
            full,
        );
    }
    Section {
        text: lines.join("\n"),
    }
}

fn render_pet(
    lines: &mut Vec<String>,
    p: &PetSlice,
    trait_materials: &BTreeMap<String, String>,
    skill_materials: &BTreeMap<String, String>,
    trait_tags: &BTreeMap<String, String>,
    skill_tags: &BTreeMap<String, String>,
    full_materials: bool,
) {
    let form = p.form_name.as_deref().unwrap_or("");
    let types = p.types.join("/");
    let s = &p.base_stats;
    // F-99：后备宠特性材料同为体量项（均 104 字/条）——在场宠给全量材料，后备宠只留特性名。
    let trait_detail = if full_materials {
        p.trait_name
            .as_deref()
            .and_then(|t| trait_materials.get(t))
            .map(|m| m.as_str())
            .unwrap_or("效果细节未收录")
    } else {
        "非在场宠：机制材料省略"
    };
    let trait_tag_text = p
        .trait_name
        .as_deref()
        .and_then(|t| trait_tags.get(t))
        .map(|t| format!("；标签：{t}"))
        .unwrap_or_default();
    lines.push(format!(
        "  - {}{}【{}】特性：{}（{}）｜种族值 攻{} 魔{} 防{} 魔防{} 速{} 血{}｜配置来源：{}{trait_tag_text}",
        p.name,
        if form.is_empty() {
            String::new()
        } else {
            format!("（{form}）")
        },
        types,
        p.trait_name.as_deref().unwrap_or("无"),
        trait_detail,
        s.attack,
        s.magic_attack,
        s.defense,
        s.magic_defense,
        s.speed,
        s.hp,
        p.config_source.label(),
    ));
    for sk in &p.skills {
        let extra = format_skill_extras(sk);
        // F-99：后备宠省略技能材料文本（均 56 字/技为体量大头；机制解释主战场=在场宠）。
        let material = if !full_materials {
            String::new()
        } else {
            match skill_materials.get(&sk.name) {
                Some(m) => format!("；效果：{m}"),
                None if sk.has_additional_effects => "；附加效果细节未收录".to_string(),
                None => "；无附加效果实现（纯数值结算）".to_string(),
            }
        };
        let skill_tag_text = skill_tags
            .get(&sk.name)
            .map(|t| format!("；标签：{t}"))
            .unwrap_or_default();
        lines.push(format!(
            "    · 技能「{}」{}系 威力{} 耗能{}{}{extra}{material}{skill_tag_text}",
            sk.name, sk.type_, sk.power, sk.energy_cost, priority_text(sk.priority),
        ));
    }
    if let Some(pop) = &p.popular {
        lines.push(format!(
            "    · 环境统计（社区对局先验，非真值）：{}",
            compact_json(pop)
        ));
    }
    // F-111：未揭示技能先验（参考使用率，先验表；已揭示/已知技能已在填充侧剔除）。
    if let Some(ps) = &p.prior_skills {
        if !ps.is_empty() {
            lines.push(format!(
                "    · 未揭示技能先验（参考使用率，非真值；可用于威胁预判）：{}",
                ps.join("、")
            ));
        }
    }
    // F-111 扩展（ADR-534）：参考配装先验（性格/天分，非真值）。
    if let Some(pb) = &p.prior_build {
        if !pb.is_empty() {
            lines.push(format!(
                "    · 参考配装先验（非真值；仅供配置预判）：{}",
                pb.join("；")
            ));
        }
    }
}

fn format_skill_extras(sk: &SkillSlice) -> String {
    // 先手度已由 priority_text 内联进主格式；此处仅承载传动标注（A③ 裁定）。
    if sk.transmission != 0 {
        format!("·传动值{:+}", sk.transmission)
    } else {
        String::new()
    }
}

fn priority_text(priority: i32) -> String {
    if priority > 0 {
        format!(" 先手+{priority}")
    } else {
        String::new()
    }
}

/// C 块：动态局面（含天气冷却、号位、provenance）。
fn render_dynamic_section(d: &DynamicInput, calibration: Option<&StateCalibrationView>) -> Section {
    let mut lines = vec!["【动态局面】".to_string()];
    let weather = match (&d.weather, d.weather_turns) {
        (Some(w), n) => format!("{w}（剩余 {n} 回合；可被新天气替换）"),
        (None, _) => "无".to_string(),
    };
    lines.push(format!(
        "· 回合：{}｜天气：{}｜生命格 我{} 敌{}",
        d.turn, weather, d.my_lives, d.enemy_lives
    ));
    // ADR-497：有校准态视图时按**逐字段来源**渲染（协议真值 / 引擎推演）；旧调用方无
    // 视图时保留单标签 fallback（`enemy_state_source`），不静默降级。
    let source_line = |label: &str, c: &ActivePetCalibration| -> String {
        format!(
            "· {label}（校准：出战 {} / HP {} / 能量 {} / 阵亡 {} / 特性 {} / 效果 {}）：",
            c.active.short_label(),
            c.hp.short_label(),
            c.energy.short_label(),
            c.fainted.short_label(),
            c.trait_name.short_label(),
            c.effects.short_label(),
        )
    };
    if let Some(cal) = calibration {
        let truth_round = cal
            .truth_round
            .map(|r| r.to_string())
            .unwrap_or_else(|| "未观测".to_string());
        lines.push(format!(
            "· 校准基准：协议观测回合 {}｜引擎回合 {}（「协议」=已校准，「引擎」=未观测/待协议确认）",
            truth_round, cal.engine_turn
        ));
        lines.push(source_line("我方在场", &cal.my_active));
    } else {
        lines.push("· 我方在场：".to_string());
    }
    render_pet_dynamic(&mut lines, &d.my_active);
    if let Some(cal) = calibration {
        lines.push(source_line("敌方在场", &cal.enemy_active));
    } else {
        lines.push(format!(
            "· 敌方在场（状态来源：{}）：",
            d.enemy_state_source.label()
        ));
    }
    render_pet_dynamic(&mut lines, &d.enemy_active);
    render_bench(&mut lines, "我方后备", &d.my_bench);
    render_bench(&mut lines, "敌方后备", &d.enemy_bench);
    if d.revealed.enemy_skills_seen.is_empty() && d.revealed.enemy_traits_revealed.is_empty() {
        lines.push("· 敌方已揭示信息：暂无（禁止臆测未揭示的技能/特性）".to_string());
    } else {
        lines.push(format!(
            "· 敌方已揭示信息：技能〔{}〕特性〔{}〕",
            d.revealed.enemy_skills_seen.join("、"),
            d.revealed.enemy_traits_revealed.join("、"),
        ));
    }
    Section {
        text: lines.join("\n"),
    }
}

fn render_pet_dynamic(lines: &mut Vec<String>, p: &PetDynamic) {
    let hp_pct = if p.max_hp > 0 {
        p.hp * 100 / p.max_hp
    } else {
        0
    };
    let mut desc = if p.fainted {
        "已阵亡".to_string()
    } else {
        format!("血量 {}/{}（{}%）能量 {}", p.hp, p.max_hp, hp_pct, p.energy)
    };
    if !p.statuses.is_empty() {
        desc.push_str(&format!("｜状态：{}", p.statuses.join("、")));
    }
    if !p.buffs.is_empty() {
        desc.push_str(&format!("｜增减益：{}", p.buffs.join("、")));
    }
    if !p.trait_buffs.is_empty() {
        desc.push_str(&format!("｜特性层数：{}", p.trait_buffs.join("、")));
    }
    if !p.skill_overrides.is_empty() {
        desc.push_str(&format!("｜技能永久变化：{}", p.skill_overrides.join("、")));
    }
    if p.burst_window {
        desc.push_str("｜迸发窗口：开启");
    }
    if !p.cooldowns.is_empty() {
        let cds: Vec<String> = p
            .cooldowns
            .iter()
            .map(|(name, turns)| format!("{name} 剩{turns}回合"))
            .collect();
        desc.push_str(&format!("｜冷却：{}", cds.join("、")));
    }
    lines.push(format!("  - {desc}"));
    if !p.skill_slot_order.is_empty() {
        lines.push(format!(
            "    当前技能槽序（1..N）：{}",
            p.skill_slot_order.join(" | ")
        ));
    }
}

fn render_bench(lines: &mut Vec<String>, label: &str, bench: &[BenchPet]) {
    if bench.is_empty() {
        lines.push(format!("· {label}：无"));
        return;
    }
    let items: Vec<String> = bench
        .iter()
        .map(|b| {
            let status = if b.fainted {
                "已阵亡".to_string()
            } else {
                format!("血量 {}%{}", b.hp_percent, suffix_statuses(&b.statuses))
            };
            let calibration = match (b.hp_source, b.fainted_source) {
                (Some(hp), Some(fainted)) => format!(
                    "｜校准：HP {} / 阵亡 {}",
                    hp.short_label(),
                    fainted.short_label()
                ),
                _ => String::new(),
            };
            format!("{}（{status}{calibration}）", b.name)
        })
        .collect();
    lines.push(format!("· {label}：{}", items.join("、")));
}

fn suffix_statuses(statuses: &[String]) -> String {
    if statuses.is_empty() {
        String::new()
    } else {
        format!("｜{}", statuses.join("、"))
    }
}

/// D 块：对局历史。
fn render_history_section(req: &LlmContextRequest) -> Section {
    let source = req.history_source.unwrap_or(Provenance::Engine);
    let mut lines = vec![format!("【对局历史】（来源：{}，逐回合）", source.label())];
    for (i, line) in req.history.iter().enumerate() {
        lines.push(format!("  {}. {line}", i + 1));
    }
    Section {
        text: lines.join("\n"),
    }
}

/// E 块：引擎计算结果（讲解档全量，JSON 原样）。
fn render_engine_eval_section(eval: &Value) -> Section {
    Section {
        text: format!(
            "【引擎计算结果】（来源：引擎真值；讲解时数值只能引用此处）\n{}",
            compact_json(eval)
        ),
    }
}

/// F 块：对手先验（来源必须按 `prior["source"]` 如实标注，ADR-459 P1-3）。
fn render_prior_section(prior: &Value) -> Section {
    let source = match prior.get("source").and_then(Value::as_str) {
        Some("engine_enemy_model") => {
            let turns = prior
                .get("observed_turns")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if turns == 0 {
                "本局对手模型先验（尚无观测，均匀先验；非本场真值）".to_string()
            } else {
                format!("本局对手模型后验（已观测 {turns} 回合；非本场真值）")
            }
        }
        Some("history") | Some("historical") => "历史对局统计，非本场真值".to_string(),
        Some("external") => "外部输入先验，非本场真值".to_string(),
        _ => "对手先验，非本场真值".to_string(),
    };
    Section {
        text: format!("【对手先验】（来源：{source}）\n{}", compact_json(prior)),
    }
}

fn stat_range_text(range: &StatRangeOut) -> String {
    if range.min == range.max {
        range.min.to_string()
    } else {
        format!("[{}..{}]", range.min, range.max)
    }
}

fn render_revealed_slot(slot: &OpponentSlotBelief) -> String {
    let mut bits = vec![format!(
        "槽位{}({}{})",
        slot.slot,
        slot.species.as_deref().unwrap_or("未知"),
        if slot.revealed { "" } else { "，未揭示" }
    )];
    if let Some(interval) = &slot.stat_interval {
        bits.push(format!(
            "HP{} 攻击{} 魔攻{} 防御{} 魔防{} 速度{}（{}）",
            stat_range_text(&interval.hp),
            stat_range_text(&interval.attack),
            stat_range_text(&interval.magic_attack),
            stat_range_text(&interval.defense),
            stat_range_text(&interval.magic_defense),
            stat_range_text(&interval.speed),
            if interval.joint_consistent {
                "联合一致"
            } else {
                "联合不一致"
            }
        ));
    } else if slot.revealed {
        bits.push(format!("无面板区间({})", slot.stats_status));
    }
    for unknown in &slot.unknown_fields {
        bits.push(format!("未知：{}（{}）", unknown.field, unknown.reason));
    }
    bits.join("；")
}

fn belief_truncation_note(total: usize, shown: usize) -> String {
    if total > shown {
        format!("…（共 {total} 项，仅列前 {shown}）")
    } else {
        String::new()
    }
}

/// ADR-487 Batch C · G 块：信念快照（只渲染快照内已观测/后验信息，不读取隐藏真值）。
///
/// 显式区分「已确认（协议）/可能·推断/区间/未知」；旧调用方 `belief_snapshot=None` 时不出现本块。
fn render_belief_section(snapshot: &BeliefSnapshot) -> Section {
    let mut lines = vec![
        "【信念快照·认知边界】（来源：belief_snapshot/v1；已确认=协议真值，可能/推断/区间=后验假设，未知=无证据；禁止把推断或区间当作已确认事实）".to_string(),
    ];
    let id = &snapshot.identity;
    let revision_note = if id.revision > 0 {
        "（同纪元修订号>0：讲解期间如发生修订，以最新事实为准）"
    } else {
        ""
    };
    lines.push(format!(
        "· 决策点身份：turn={} kind={} side={} revision={} hash={}{}",
        id.turn,
        id.decision_kind.as_str(),
        id.side,
        id.revision,
        snapshot.snapshot_hash,
        revision_note
    ));

    lines.push("· 已确认（协议真值）：".to_string());
    if snapshot.revealed.opponent_pets.is_empty() {
        lines.push("  - 暂无已揭示的对手信息".to_string());
    } else {
        for pet in &snapshot.revealed.opponent_pets {
            let mut bits = vec![format!(
                "槽位{}({}{})",
                pet.slot,
                pet.species,
                if pet.active { "，在场" } else { "" }
            )];
            if let Some(form) = &pet.revealed_form {
                bits.push(format!("形态={form}"));
            }
            if !pet.revealed_skill_slots.is_empty() {
                let slots: Vec<String> = pet
                    .revealed_skill_slots
                    .iter()
                    .map(|(idx, name)| format!("{idx}:{name}"))
                    .collect();
                bits.push(format!("已揭示技能号位[{}]", slots.join(" ")));
            } else if !pet.revealed_skills.is_empty() {
                bits.push(format!("已揭示技能[{}]", pet.revealed_skills.join("、")));
            }
            if let Some(trait_name) = &pet.revealed_trait {
                bits.push(format!("已揭示特性={trait_name}"));
            }
            if let (Some(hp), Some(max_hp)) = (pet.hp, pet.max_hp) {
                bits.push(format!("HP={hp}/{max_hp}"));
            }
            if let Some(energy) = pet.energy {
                bits.push(format!("能量={energy}"));
            }
            lines.push(format!("  - {}", bits.join("；")));
        }
    }

    lines.push("· 可能/推断（未确认，仅作后验参考）：".to_string());
    let team = &snapshot.static_hidden.team_belief;
    if team.candidate_probs.is_empty() {
        lines.push("  - 阵容候选：无（未知）".to_string());
    } else {
        let top: Vec<String> = team
            .candidate_probs
            .iter()
            .take(8)
            .map(|c| format!("{} {:.2}", c.species, c.probability))
            .collect();
        lines.push(format!(
            "  - 阵容候选：{}{}",
            top.join("；"),
            belief_truncation_note(team.candidate_probs.len(), 8)
        ));
    }
    if snapshot.intent.hypotheses.is_empty() {
        let status = if snapshot.intent.status.is_empty() {
            "未知".to_string()
        } else {
            format!("无（{}）", snapshot.intent.status)
        };
        lines.push(format!("  - 意图假设：{status}"));
    } else {
        let top: Vec<String> = snapshot
            .intent
            .hypotheses
            .iter()
            .take(4)
            .map(|h| {
                format!(
                    "{}/{} {} w={:.2}",
                    h.template, h.variant, h.phase, h.weight
                )
            })
            .collect();
        let status_note = if snapshot.intent.status == "available"
            || snapshot.intent.status.is_empty()
        {
            String::new()
        } else {
            format!("（状态 {}，未确认）", snapshot.intent.status)
        };
        lines.push(format!(
            "  - 意图假设：{}{}{}",
            status_note,
            top.join("；"),
            belief_truncation_note(snapshot.intent.hypotheses.len(), 4)
        ));
    }
    if snapshot.policy.style_posterior.is_empty() {
        lines.push("  - 对手倾向：无（未知）".to_string());
    } else {
        let top: Vec<String> = snapshot
            .policy
            .style_posterior
            .iter()
            .take(4)
            .map(|s| format!("{} {:.2}", s.style, s.probability))
            .collect();
        lines.push(format!(
            "  - 对手倾向：{}{}（观测回合 {}）",
            top.join("；"),
            belief_truncation_note(snapshot.policy.style_posterior.len(), 4),
            snapshot.policy.observed_turns
        ));
    }

    lines.push("· 面板区间（合法范围，非点值）：".to_string());
    if snapshot.static_hidden.opponent_slots.is_empty() {
        lines.push("  - 无（未知）".to_string());
    } else {
        for slot in &snapshot.static_hidden.opponent_slots {
            lines.push(format!("  - {}", render_revealed_slot(slot)));
        }
    }

    let mut unknown = snapshot.uncertainty.unknown_dimensions.clone();
    unknown.extend(snapshot.static_hidden.unknown_dimensions.iter().cloned());
    unknown.sort();
    unknown.dedup();
    if !unknown.is_empty() {
        lines.push(format!("· 未知：{}", unknown.join("、")));
    }
    if !snapshot.degradations.is_empty() {
        lines.push(format!(
            "· 显式降级/缺失：{}",
            snapshot.degradations.join("；")
        ));
    }
    if !snapshot.provenance.is_empty() {
        let prov: Vec<String> = snapshot
            .provenance
            .iter()
            .map(|(k, v)| format!("{k}={}", v.as_str()))
            .collect();
        lines.push(format!("· 字段来源：{}", prov.join("；")));
    }
    Section {
        text: lines.join("\n"),
    }
}

/// 紧凑 JSON（serde_json 默认 BTreeMap 键序 → 确定性；F12）。
fn compact_json(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "<序列化失败>".to_string())
}

// ══════════════════════════ 测试 ══════════════════════════

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(name: &str, ty: &str, power: i32, transmission: i32) -> SkillSlice {
        SkillSlice {
            name: name.to_string(),
            type_: ty.to_string(),
            power,
            energy_cost: 2,
            priority: 0,
            transmission,
            has_additional_effects: false,
            material: None,
        }
    }

    fn pet(name: &str, source: Provenance, skills: Vec<SkillSlice>) -> PetSlice {
        PetSlice {
            name: name.to_string(),
            form_name: None,
            types: vec!["火".to_string()],
            // 假名特性（必不在材料表/注册表）——保「效果细节未收录」路径确定性。
            trait_name: Some("不存在特性XYZ".to_string()),
            base_stats: StatsSlice {
                hp: 100,
                attack: 80,
                magic_attack: 90,
                defense: 70,
                magic_defense: 70,
                speed: 85,
            },
            config_source: source,
            skills,
            popular: None,
            prior_skills: None,
            prior_build: None,
        }
    }

    fn request(chain: Chain, dynamic: Option<DynamicInput>) -> LlmContextRequest {
        LlmContextRequest {
            chain,
            mode: Mode::Explain,
            my_team: vec![pet("焰狮", Provenance::Engine, vec![skill("烈焰冲撞", "火", 90, 0)])],
            enemy_team: vec![pet(
                "霜狼",
                Provenance::SeedDefault,
                vec![skill("寒冰箭", "冰", 70, 1)],
            )],
            dynamic,
            history: vec!["第1回合：我方焰狮使用了【烈焰冲撞】".to_string()],
            history_source: Some(Provenance::Engine),
            engine_eval: Some(serde_json::json!({"top_action": "use_skill:0", "win_rate_delta": 0.12})),
            fact_layer: None,
            prior_layer: None,
            opponent_prior: None,
            plan: None,
            belief_snapshot: None,
            trait_materials: BTreeMap::new(),
            skill_materials: BTreeMap::new(),
            trait_tags: BTreeMap::new(),
            skill_tags: BTreeMap::new(),
            // 夹具缺省空 = 全量材料（向后兼容路径；分级注入单测另列）。
            active_pet_names: Vec::new(),
            state_calibration: None,
        }
    }

    #[test]
    fn renders_tag_lines_when_present() {
        let mut req = request(Chain::Pregame, None);
        req.trait_tags
            .insert("不存在特性XYZ".to_string(), "治疗[自动]".to_string());
        req.skill_tags.insert(
            "烈焰冲撞".to_string(),
            "爆发[自动]、先制[派生]".to_string(),
        );
        let doc = build_context(&req);
        assert!(
            doc.user_prompt.contains("；标签：治疗[自动]"),
            "特性行应带标签：{}",
            doc.user_prompt
        );
        assert!(
            doc.user_prompt.contains("；标签：爆发[自动]、先制[派生]"),
            "技能行应带标签：{}",
            doc.user_prompt
        );
    }

    /// 2026-12-26：纯 LLM 上下文必须能看见特性累积层数（超级电池）、技能永久覆写（落雷）
    /// 与迸发窗口（电弧）——旧 PetDynamic 只带 statuses/buffs，这些伤害因子对 LLM 不可见。
    #[test]
    fn dynamic_renders_trait_buffs_skill_overrides_and_burst_window() {
        let mut d = dynamic();
        d.enemy_active.trait_buffs = vec!["超级电池×3".to_string()];
        d.enemy_active.skill_overrides = vec!["落雷 威力+80".to_string()];
        d.enemy_active.burst_window = true;
        let doc = build_context(&request(Chain::InBattle, Some(d)));
        assert!(
            doc.user_prompt.contains("特性层数：超级电池×3"),
            "应渲染特性层数：{}",
            doc.user_prompt
        );
        assert!(
            doc.user_prompt.contains("技能永久变化：落雷 威力+80"),
            "应渲染技能永久覆写：{}",
            doc.user_prompt
        );
        assert!(
            doc.user_prompt.contains("迸发窗口：开启"),
            "应渲染迸发窗口：{}",
            doc.user_prompt
        );
    }

    fn dynamic() -> DynamicInput {
        DynamicInput {
            turn: 3,
            weather: Some("雨天".to_string()),
            weather_turns: 2,
            my_active: PetDynamic {
                hp: 80,
                max_hp: 100,
                energy: 6,
                fainted: false,
                statuses: vec![],
                buffs: vec!["攻击+1".to_string()],
                skill_slot_order: vec!["烈焰冲撞".to_string(), "火苗".to_string()],
                cooldowns: vec![],
                trait_buffs: vec![],
                skill_overrides: vec![],
                burst_window: false,
            },
            enemy_active: PetDynamic {
                hp: 55,
                max_hp: 100,
                energy: 4,
                fainted: false,
                statuses: vec![],
                buffs: vec![],
                skill_slot_order: vec!["寒冰箭".to_string(), "冰霜护体".to_string()],
                cooldowns: vec![("冰霜护体".to_string(), 2)],
                trait_buffs: vec![],
                skill_overrides: vec![],
                burst_window: false,
            },
            my_bench: vec![BenchPet {
                name: "岩龟".to_string(),
                hp_percent: 100,
                fainted: false,
                statuses: vec![],
                hp_source: None,
                fainted_source: None,
            }],
            enemy_bench: vec![],
            my_lives: 4,
            enemy_lives: 3,
            revealed: RevealedInfo::default(),
            enemy_state_source: Provenance::SeedDefault,
        }
    }

    /// 快照：分块齐备 + provenance 标注 + 提示词结构（S1 验收主测）。
    #[test]
    fn explain_document_shape_and_provenance() {
        let doc = build_context(&request(Chain::InBattle, Some(dynamic())));

        assert_eq!(doc.schema_version, CONTEXT_SCHEMA_VERSION);
        assert_eq!(doc.chain, "inbattle");
        assert_eq!(doc.g_prompt_version, G_PROMPT_VERSION);
        // A 块 = rule_export 锁定数据原样（11 条流程事实 + 11 域；2026-12-14 新增回合动作互斥/
        // 迅捷与共鸣限次两条，FLOW_FACTS 9→11）。
        assert_eq!(doc.blocks.rule.flow.len(), 11);
        assert_eq!(doc.blocks.rule.vocabulary.len(), 11);
        // S2 名词面（F-99 瘦身后口径）：**按需注入**——只保留与图鉴切片正文相关的词条；
        // 夹具材料未提及机制词 ⇒ 整段省略（体量直降）；注入时也必须是子集（≤12 条）。
        if let Some(pos) = doc.user_prompt.find("· 名词表（对局机制释义）：") {
            let tail = &doc.user_prompt[pos..];
            let entries = tail
                .lines()
                .filter(|l| l.trim_start().starts_with("- "))
                .count();
            assert!(entries <= 12, "F-99：名词表应为相关子集（≤12 条），实际 {entries}");
        }
        // F-99 体量契约：夹具文档显著小于瘦身前（旧实现 A 块含 72 条名词表 ≈ 3.7k 字）。
        assert!(
            doc.stats.user_prompt_chars < 6500,
            "F-99 预算：夹具文档 {} 字（应 < 6500）",
            doc.stats.user_prompt_chars
        );
        // B 块 provenance：我方 engine / 敌方 seed_default。
        assert_eq!(doc.blocks.pokedex.my[0].config_source, Provenance::Engine);
        assert_eq!(
            doc.blocks.pokedex.enemy[0].config_source,
            Provenance::SeedDefault
        );
        // C/D/E 在，F 缺（渲染「无先验」缺席即不进块）。
        assert!(doc.blocks.dynamic.is_some());
        assert!(doc.blocks.history.is_some());
        assert!(doc.blocks.engine_eval.is_some());
        assert!(doc.blocks.opponent_prior.is_none());
        // 提示词结构：system 含版本与铁律；user 分块按序。
        assert!(doc.system_prompt.contains(G_PROMPT_VERSION));
        assert!(doc.system_prompt.contains("禁止自行计算"));
        let user = &doc.user_prompt;
        let a = user.find("【规则摘要·实现级】").unwrap();
        let b = user.find("【图鉴切片】").unwrap();
        let c = user.find("【动态局面】").unwrap();
        let d = user.find("【对局历史】").unwrap();
        let e = user.find("【引擎计算结果】").unwrap();
        let task = user.find("【任务】").unwrap();
        assert!(a < b && b < c && c < d && d < e && e < task);
        // 推测标注必须显式进提示词（L1-019 禁静默近似）。
        assert!(user.contains("推测·默认配置"));
        // 材料未收录显式标注，禁止官方文本回落（B② 裁定）。
        assert!(user.contains("效果细节未收录"));
        // 未知显式（B②/C：已揭示为空 → 暂无）。
        assert!(user.contains("暂无"));
        // 传动值进提示词（A③ 裁定）。
        assert!(user.contains("传动值+1"));
        // 天气冷却进提示词（C 裁定）。
        assert!(user.contains("剩余 2 回合"));
        // 体量统计自洽。
        assert_eq!(
            doc.stats.user_prompt_chars,
            doc.user_prompt.chars().count()
        );
        assert!(doc.stats.approx_tokens > 0);
    }

    /// ADR-497：校准视图存在时，C 块按**逐字段来源**渲染（不再用 enemy_config_source
    /// 冒充动态状态来源）；协议已确认字段与引擎推演字段必须分别可见。
    #[test]
    fn calibration_view_renders_per_field_sources() {
        let mut req = request(Chain::InBattle, Some(dynamic()));
        if let Some(d) = req.dynamic.as_mut() {
            d.my_bench[0].hp_source = Some(FieldSource::Engine);
            d.my_bench[0].fainted_source = Some(FieldSource::Protocol);
        }
        req.state_calibration = Some(StateCalibrationView {
            schema: "calibrated_state/v1".to_string(),
            truth_round: Some(3),
            truth_revision: 7,
            engine_turn: 4,
            turn: FieldSource::Protocol,
            weather: FieldSource::Engine,
            my_active: ActivePetCalibration {
                slot: 0,
                active: FieldSource::Protocol,
                name: FieldSource::Protocol,
                hp: FieldSource::Protocol,
                hp_max: FieldSource::Protocol,
                energy: FieldSource::Engine,
                fainted: FieldSource::Protocol,
                trait_name: FieldSource::Protocol,
                effects: FieldSource::Engine,
            },
            enemy_active: ActivePetCalibration {
                slot: 0,
                active: FieldSource::Protocol,
                name: FieldSource::Protocol,
                hp: FieldSource::Protocol,
                hp_max: FieldSource::Protocol,
                energy: FieldSource::Protocol,
                fainted: FieldSource::Protocol,
                trait_name: FieldSource::Engine,
                effects: FieldSource::Engine,
            },
            my_config: FieldSource::Engine,
            enemy_config: FieldSource::SeedDefault,
        });
        let doc = build_context(&req);
        let user = &doc.user_prompt;
        assert!(user.contains("校准基准：协议观测回合 3｜引擎回合 4"));
        assert!(
            user.contains("· 我方在场（校准：出战 协议 / HP 协议 / 能量 引擎 / 阵亡 协议 / 特性 协议 / 效果 引擎）："),
            "我方逐字段来源未渲染：{user}"
        );
        assert!(
            user.contains("· 敌方在场（校准：出战 协议 / HP 协议 / 能量 协议 / 阵亡 协议 / 特性 引擎 / 效果 引擎）："),
            "敌方逐字段来源未渲染：{user}"
        );
        // 后备席也按字段标注来源（不再让 LLM 把引擎推演当协议事实）。
        assert!(
            user.contains("岩龟（血量 100%｜校准：HP 引擎 / 阵亡 协议）"),
            "后备校准来源未渲染：{user}"
        );
        // 旧单标签行不再出现（不再把协议注入的敌方动态状态标成「推测·默认配置」）。
        assert!(!user.contains("敌方在场（状态来源：推测·默认配置）"));
        assert!(doc.blocks.state_calibration.is_some());
        assert_eq!(
            doc.blocks.state_calibration.as_ref().unwrap().enemy_active.hp,
            FieldSource::Protocol
        );
    }

    /// 旧调用方（无 state_calibration）仍走 fallback 单标签，不静默破坏兼容。
    #[test]
    fn calibration_view_absent_keeps_legacy_enemy_state_source() {
        let doc = build_context(&request(Chain::InBattle, Some(dynamic())));
        assert!(doc.user_prompt.contains("敌方在场（状态来源：推测·默认配置）"));
        assert!(doc.blocks.state_calibration.is_none());
    }

    /// F-99（2026-10-16 文档瘦身）：名词表**按需注入**——材料提及机制词 ⇒ 注入该词条；
    /// 未提及（无关）词条不得出现（子集口径，旧实现全量 72 条）。
    #[test]
    fn noun_table_is_conditional_and_subset() {
        let mut r = request(Chain::InBattle, Some(dynamic()));
        let mut sm = BTreeMap::new();
        sm.insert(
            "烈焰冲撞".to_string(),
            "命中后施加 2 层灼烧；灼烧每回合按层扣血".to_string(),
        );
        r.skill_materials = sm;
        let doc = build_context(&r);
        assert!(
            doc.user_prompt.contains("· 名词表（对局机制释义）："),
            "材料提及机制词 ⇒ 名词表应注入"
        );
        assert!(
            doc.user_prompt.contains("  - 灼烧："),
            "被材料提及的词条必须注入"
        );
        assert!(
            !doc.user_prompt.contains("  - 木桶状态："),
            "未提及的词条不得注入（按需子集）"
        );
    }

    /// F-111（2026-10-16 用户拍板）：未揭示技能先验段——带先验 ⇒ 必渲染（显式非真值标注）；
    /// G 铁律 v3 必含「先验禁当已确认事实」。
    #[test]
    fn prior_skills_render_and_g_rule() {
        let mut r = request(Chain::InBattle, Some(dynamic()));
        r.enemy_team[0].prior_skills = Some(vec!["冰封万里".to_string(), "寒冰护体".to_string()]);
        let doc = build_context(&r);
        assert!(
            doc.user_prompt.contains("· 未揭示技能先验（参考使用率，非真值；可用于威胁预判）：冰封万里、寒冰护体"),
            "先验行必须按非真值口径渲染"
        );
        assert!(
            doc.system_prompt.contains("禁止当作已确认事实引用"),
            "G 铁律 v3 必须含先验禁当事实句"
        );
        // 先验缺席（None/空）⇒ 不渲染该行（不造空段）。
        let doc2 = build_context(&request(Chain::InBattle, Some(dynamic())));
        assert!(!doc2.user_prompt.contains("未揭示技能先验"));
    }

    /// 前缀稳定契约：同局 A/B 段逐字节稳定（prompt caching 前提，D7）。
    #[test]
    fn prompt_prefix_stable_across_dynamic_changes() {        let mut d1 = dynamic();
        let mut d2 = dynamic();
        d2.turn = 4;
        d2.my_active.hp = 60;
        d2.revealed.enemy_skills_seen = vec!["寒冰箭".to_string()];

        let mut r1 = request(Chain::InBattle, Some(d1));
        let mut r2 = request(Chain::InBattle, Some(d2));
        r1.engine_eval = None;
        r2.engine_eval = Some(serde_json::json!({"changed": true}));

        let p1 = build_context(&r1).user_prompt;
        let p2 = build_context(&r2).user_prompt;
        let marker = "【动态局面】";
        let cut1 = &p1[..p1.find(marker).unwrap()];
        let cut2 = &p2[..p2.find(marker).unwrap()];
        assert_eq!(cut1, cut2, "A/B 前缀必须逐字节稳定");
    }

    /// 赛前链：C 块缺席、任务指令切换、历史可空。
    #[test]
    fn pregame_chain_omits_dynamic() {
        let mut req = request(Chain::Pregame, None);
        req.history.clear();
        req.history_source = None;
        let doc = build_context(&req);
        assert!(doc.blocks.dynamic.is_none());
        assert!(doc.blocks.history.is_none());
        assert!(doc.user_prompt.contains("开局应警惕"));
        assert!(!doc.user_prompt.contains("【动态局面】"));
        assert!(!doc.user_prompt.contains("【对局历史】"));
    }

    /// 双次构建逐字节一致（确定性 / F12）。
    #[test]
    fn build_is_deterministic() {
        let req = request(Chain::InBattle, Some(dynamic()));
        let d1 = build_context(&req);
        let d2 = build_context(&req);
        assert_eq!(d1.user_prompt, d2.user_prompt);
        assert_eq!(d1.system_prompt, d2.system_prompt);
        assert_eq!(
            serde_json::to_string(&d1.blocks).unwrap(),
            serde_json::to_string(&d2.blocks).unwrap()
        );
    }

    /// S3 深度档：事实层必供、先验默认缺席、提示词含 JSON 契约（D2）。
    #[test]
    fn deep_mode_fact_layer_and_contract() {
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.mode = Mode::Deep;
        req.fact_layer = Some(serde_json::json!({
            "legal_actions": [{"action_id": "use_skill:0", "label": "火苗", "energy_cost": 2}]
        }));
        req.prior_layer = None; // 先验默认不注入
        req.engine_eval = None; // 讲解档 E 不渲染
        let doc = build_context(&req);
        assert_eq!(doc.mode, "deep");
        assert!(doc.system_prompt.contains("深度参与决策"));
        assert!(doc.system_prompt.contains("action_id"));
        // 2026-12-16（七问 Q7）：深档提示词收紧为紧凑 JSON（禁围栏/禁额外说明文/短句上限）。
        assert!(doc.system_prompt.contains("禁止 markdown 代码围栏"), "{}", doc.system_prompt);
        assert!(doc.system_prompt.contains("不超过 120 字"));
        assert!(doc.user_prompt.contains("【引擎事实层·合法动作集】"));
        assert!(doc.user_prompt.contains("【任务】以上是本回合局面材料。请深度参与决策"));
        assert!(!doc.user_prompt.contains("【引擎先验层】"), "先验默认不注入");
        assert!(!doc.user_prompt.contains("【引擎计算结果】"), "深度档不渲染讲解档 E");

        // 显式开启先验 → 渲染并带置信口径标注。
        req.prior_layer = Some(serde_json::json!({"mcts_top": "switch_pet:1"}));
        let doc = build_context(&req);
        assert!(doc.user_prompt.contains("【引擎先验层】"));
        assert!(doc.user_prompt.contains("中等置信"));
    }

    /// 深度档缺事实层 = 契约违约（D2 必供）。
    #[test]
    #[should_panic(expected = "深度档必须携带事实层")]
    fn deep_mode_requires_fact_layer() {
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.mode = Mode::Deep;
        req.fact_layer = None;
        let _ = build_context(&req);
    }

    /// S2 材料合并：内嵌材料自动进 B 块；请求侧同名覆盖优先（宿主扩展口）。
    #[test]
    fn compendium_materials_merge_and_override() {
        let key = crate::materials::trait_materials_map()
            .keys()
            .next()
            .expect("内嵌特性材料表为空")
            .clone();
        let compendium_text = crate::materials::trait_materials_map()[&key].clone();

        // ① 内嵌材料自动渲染（精灵带该特性 → 材料文本出现在提示词，无「未收录」）。
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.my_team[0].trait_name = Some(key.clone());
        let doc = build_context(&req);
        assert!(doc.user_prompt.contains(&compendium_text), "内嵌材料未渲染");
        // 该精灵行不再标「未收录」（敌方 fixture 仍带假特性名，属预期路径）。

        // ② 请求侧覆盖优先（宿主临时扩展口）。
        req.trait_materials.insert(key.clone(), "覆盖材料文本".to_string());
        let doc = build_context(&req);
        assert!(doc.user_prompt.contains("覆盖材料文本"));
        assert!(!doc.user_prompt.contains(&compendium_text), "覆盖未生效");
    }

    /// ADR-487 Batch C：信念快照分块渲染（已确认/可能/区间/未知/来源 + 修订号）。
    #[test]
    fn belief_snapshot_block_renders_certainty_levels() {
        use crate::perception::belief::snapshot::{
            BeliefSource, IntentHypothesisOut, OpponentRevealedPet,
        };
        use crate::perception::belief::snapshot::{
            IntentBlock, PolicyBlock, RevealedBlock, SnapshotIdentity, StatIntervalOut,
            StaticHiddenBlock, StylePosteriorOut, TeamBeliefOut, UncertaintyBlock, UnknownField,
            WeightedSpecies,
        };
        let snapshot = BeliefSnapshot {
            schema_version: "belief_snapshot/v1".to_string(),
            identity: SnapshotIdentity {
                turn: 3,
                side: 0,
                decision_kind: crate::perception::belief::DecisionKind::ActionSelection,
                revision: 1,
                ..Default::default()
            },
            snapshot_hash: "hash-test".to_string(),
            revealed: RevealedBlock {
                opponent_pets: vec![OpponentRevealedPet {
                    slot: 0,
                    species: "霜狼".to_string(),
                    active: true,
                    hp: Some(55),
                    max_hp: Some(100),
                    energy: Some(4),
                    statuses: None,
                    revealed_skills: Vec::new(),
                    revealed_skill_slots: BTreeMap::from([(1, "寒冰箭".to_string())]),
                    revealed_trait: Some("冻结".to_string()),
                    revealed_form: None,
                }],
                ..Default::default()
            },
            static_hidden: StaticHiddenBlock {
                prior_version: Some("prior@v1".to_string()),
                team_belief: TeamBeliefOut {
                    status: "provided".to_string(),
                    candidate_probs: vec![
                        WeightedSpecies {
                            species: "霜狼".to_string(),
                            probability: 0.75,
                        },
                        WeightedSpecies {
                            species: "雷狼".to_string(),
                            probability: 0.25,
                        },
                    ],
                    ..Default::default()
                },
                opponent_slots: vec![OpponentSlotBelief {
                    slot: 0,
                    revealed: true,
                    species: Some("霜狼".to_string()),
                    stat_interval: Some(StatIntervalOut {
                        hp: StatRangeOut { min: 150, max: 180 },
                        attack: StatRangeOut { min: 80, max: 90 },
                        magic_attack: StatRangeOut { min: 70, max: 70 },
                        defense: StatRangeOut { min: 60, max: 70 },
                        magic_defense: StatRangeOut { min: 60, max: 70 },
                        speed: StatRangeOut { min: 70, max: 80 },
                        assumptions: Vec::new(),
                        joint_consistent: true,
                    }),
                    stats_status: "interval_from_base".to_string(),
                    unknown_fields: vec![UnknownField {
                        field: "nature".to_string(),
                        reason: "not_revealed".to_string(),
                    }],
                    provenance: BTreeMap::new(),
                }],
                unknown_dimensions: vec!["opponent_intent".to_string()],
            },
            intent: IntentBlock {
                status: "available".to_string(),
                hypotheses: vec![IntentHypothesisOut {
                    id: 1,
                    template: "weather".to_string(),
                    variant: "rain".to_string(),
                    phase: "opening".to_string(),
                    weight: 0.6,
                    gamescript_label: None,
                }],
                ..Default::default()
            },
            policy: PolicyBlock {
                status: "available".to_string(),
                observed_turns: 2,
                style_posterior: vec![StylePosteriorOut {
                    style: "控场".to_string(),
                    probability: 0.5,
                }],
                ..Default::default()
            },
            uncertainty: UncertaintyBlock {
                unknown_dimensions: vec!["opponent_skills".to_string()],
                ..Default::default()
            },
            provenance: BTreeMap::from([(
                "revealed.opponent".to_string(),
                BeliefSource::Protocol,
            )]),
            degradations: vec!["world:bench_runtime_state_reset_to_fresh".to_string()],
            ..Default::default()
        };
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.belief_snapshot = Some(snapshot);
        let doc = build_context(&req);
        let prompt = &doc.user_prompt;
        for needle in [
            "【信念快照·认知边界】",
            "已确认（协议真值）",
            "1:寒冰箭",
            "已揭示特性=冻结",
            "HP=55/100",
            "阵容候选",
            "霜狼 0.75",
            "意图假设",
            "weather/rain",
            "对手倾向",
            "控场 0.50",
            "面板区间",
            "[150..180]",
            "未知：opponent_intent、opponent_skills",
            "显式降级/缺失",
            "字段来源",
            "revision=1",
        ] {
            assert!(prompt.contains(needle), "缺少信念渲染片段：{needle}\n{prompt}");
        }
        assert!(!prompt.contains("仅列前"), "未截断时不得出现截断标注");
        assert_eq!(
            doc.blocks.belief.as_ref().map(|b| b.schema_version.as_str()),
            Some("belief_snapshot/v1")
        );
        let v = serde_json::to_value(&doc).expect("文档可序列化");
        assert!(v["blocks"].get("belief").is_some(), "blocks.belief 应随快照输出");
    }

    /// ADR-487 Batch C：旧调用方缺省不渲染；真实快照构建 + 渲染不得泄漏隐藏真值。
    #[test]
    fn belief_snapshot_absent_keeps_old_output_and_never_leaks_hidden_truth() {
        let doc = build_context(&request(Chain::InBattle, Some(dynamic())));
        assert!(!doc.user_prompt.contains("【信念快照"));
        let v = serde_json::to_value(&doc).expect("文档可序列化");
        assert!(
            v["blocks"].get("belief").is_none(),
            "无快照时不应序列化 belief 字段（旧消费方兼容）"
        );

        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::battle_team_spec::BattleTeamSpec;
        use battle_core::models::pet_battle_state::PetBattleState;
        let mk_pet = |name: &str, trait_name: &str| {
            let stat = |v: i32| PetStatsSpec {
                hp: v,
                attack: v,
                magic_attack: v,
                defense: v,
                magic_defense: v,
                speed: v,
            };
            let skill = |skill_name: &str| BattleSkillSpec {
                id: format!("id-{skill_name}"),
                name: skill_name.to_string(),
                power: 60,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                ..Default::default()
            };
            PetBattleState::new(
                BattlePetSpec {
                    id: format!("id-{name}"),
                    name: name.to_string(),
                    types: vec!["normal".to_string()],
                    level: 60,
                    trait_name: Some(trait_name.to_string()),
                    nature_name: Some("无修正".to_string()),
                    skills: vec![skill("普通技能"), skill("隐藏技能SECRET")],
                    stats: stat(180),
                    base_stats: stat(60),
                    ..Default::default()
                },
                1,
                300,
                10,
                10,
            )
        };
        let own = BattleSide::new(
            BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "p0".into(),
                pets: vec![],
                resonance_magic: None,
            },
            vec![mk_pet("我方", "普通特性")],
        );
        let opp = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![],
                resonance_magic: None,
            },
            vec![mk_pet("敌方", "隐藏特性SECRET")],
        );
        let state = BattleState::new(vec![own, opp]);
        let snap = crate::perception::belief::build_belief_snapshot(
            &crate::perception::belief::BeliefSnapshotInput {
                state: &state,
                side: 0,
                decision_kind: crate::perception::belief::DecisionKind::ActionSelection,
                revision: 0,
                anchors: &crate::perception::belief::VersionAnchors::default(),
                visibility: &crate::perception::belief::ObservedVisibility::default(),
                enemy_model: None,
                team_belief: None,
                intent: None,
            },
        );
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.belief_snapshot = Some(snap);
        let doc = build_context(&req);
        assert!(doc.user_prompt.contains("【信念快照·认知边界】"));
        assert!(doc.user_prompt.contains("暂无已揭示的对手信息"));
        assert!(
            !doc.user_prompt.contains("隐藏特性SECRET"),
            "隐藏真值（特性）不得进入 LLM prompt"
        );
        assert!(
            !doc.user_prompt.contains("隐藏技能SECRET"),
            "隐藏真值（技能）不得进入 LLM prompt"
        );
    }

    /// Batch C 复审 low：截断必须显式标注「仅列前 N」；空意图列表措辞不矛盾。
    #[test]
    fn belief_snapshot_truncation_is_marked_and_empty_intent_wording_clear() {
        use crate::perception::belief::snapshot::{
            IntentBlock, IntentHypothesisOut, PolicyBlock, StylePosteriorOut, TeamBeliefOut,
            WeightedSpecies,
        };
        let mut snapshot = BeliefSnapshot {
            schema_version: "belief_snapshot/v1".to_string(),
            ..Default::default()
        };
        snapshot.static_hidden.team_belief = TeamBeliefOut {
            status: "provided".to_string(),
            candidate_probs: (0..10)
                .map(|i| WeightedSpecies {
                    species: format!("候选{i}"),
                    probability: 0.1,
                })
                .collect(),
            ..Default::default()
        };
        snapshot.intent = IntentBlock {
            status: "available".to_string(),
            hypotheses: (0..6)
                .map(|i| IntentHypothesisOut {
                    id: i,
                    template: format!("t{i}"),
                    variant: "v".to_string(),
                    phase: "opening".to_string(),
                    weight: 0.1,
                    gamescript_label: None,
                })
                .collect(),
            ..Default::default()
        };
        snapshot.policy = PolicyBlock {
            status: "available".to_string(),
            observed_turns: 1,
            style_posterior: (0..6)
                .map(|i| StylePosteriorOut {
                    style: format!("风格{i}"),
                    probability: 0.1,
                })
                .collect(),
            ..Default::default()
        };
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.belief_snapshot = Some(snapshot);
        let doc = build_context(&req);
        assert!(doc.user_prompt.contains("共 10 项，仅列前 8"), "{}", doc.user_prompt);
        assert_eq!(
            doc.user_prompt.matches("共 6 项，仅列前 4").count(),
            2,
            "意图/倾向两处截断均应标注: {}",
            doc.user_prompt
        );

        let mut empty_intent = BeliefSnapshot {
            schema_version: "belief_snapshot/v1".to_string(),
            ..Default::default()
        };
        empty_intent.intent = IntentBlock {
            status: "disabled".to_string(),
            hypotheses: Vec::new(),
            ..Default::default()
        };
        let mut req2 = request(Chain::InBattle, Some(dynamic()));
        req2.belief_snapshot = Some(empty_intent);
        let doc2 = build_context(&req2);
        assert!(doc2.user_prompt.contains("意图假设：无（disabled）"));
        assert!(!doc2.user_prompt.contains("disabled（未知/未启用）"));

        let mut disabled_with_hyp = BeliefSnapshot {
            schema_version: "belief_snapshot/v1".to_string(),
            ..Default::default()
        };
        disabled_with_hyp.intent = IntentBlock {
            status: "disabled".to_string(),
            hypotheses: vec![IntentHypothesisOut {
                id: 1,
                template: "t".to_string(),
                variant: "v".to_string(),
                phase: "opening".to_string(),
                weight: 0.4,
                gamescript_label: None,
            }],
            ..Default::default()
        };
        let mut req3 = request(Chain::InBattle, Some(dynamic()));
        req3.belief_snapshot = Some(disabled_with_hyp);
        let doc3 = build_context(&req3);
        assert!(
            doc3.user_prompt.contains("（状态 disabled，未确认）"),
            "{}",
            doc3.user_prompt
        );
    }

    #[test]
    fn prior_section_source_matches_provenance() {
        let zero = render_prior_section(&serde_json::json!({
            "source": "engine_enemy_model",
            "observed_turns": 0,
            "styles": []
        }));
        assert!(zero.text.contains("本局对手模型先验（尚无观测"), "{}", zero.text);
        assert!(!zero.text.contains("历史对局统计"), "{}", zero.text);

        let observed = render_prior_section(&serde_json::json!({
            "source": "engine_enemy_model",
            "observed_turns": 3,
            "styles": []
        }));
        assert!(observed.text.contains("已观测 3 回合"), "{}", observed.text);

        let history = render_prior_section(&serde_json::json!({
            "source": "history",
            "rows": []
        }));
        assert!(history.text.contains("历史对局统计"), "{}", history.text);

        let unknown = render_prior_section(&serde_json::json!({"rows": []}));
        assert!(!unknown.text.contains("历史对局统计"), "{}", unknown.text);
    }

    #[test]
    fn plan_block_is_rendered_and_marked_as_user_prior() {
        let mut req = request(Chain::InBattle, Some(dynamic()));
        req.plan = crate::team_plan::parse_team_plan(
            r#"{"schema":"team_gamescript/v1","steps":[{"goal":"setup","description":"先开天气","actions":[{"type":"skill","ref":7000010}]}]}"#,
            None,
        );
        let doc = build_context(&req);
        assert!(doc.user_prompt.contains("【我方剧本计划（用户手写队卡）】"));
        assert!(doc.user_prompt.contains("技能「聚能」"), "{}", doc.user_prompt);
        assert!(doc.user_prompt.contains("仅作用户意图先验"));
        assert!(doc.stats.block_chars.contains_key("P_plan"));
        assert!(doc.blocks.plan.is_some());
    }
}
