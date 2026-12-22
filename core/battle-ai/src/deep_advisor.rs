//! 深度参与档（ADR-071 S3 · D2 口径）：合法动作集 + LLM 决策校验/回落 + 偏好记录。
//!
//! ## 实际实现效果
//! - [`legal_actions`]：**引擎 [`LegalActionGenerator`] 的投影**——动作形态、合法性闸
//!   （蓄力锁定 / 禁足 / 狂欢开始 / 槽位禁用 / 防御锁定 / 共鸣次数与冷却）、技能索引
//!   空间（`runtime_skills`：携带 → 聚能 → 授予技能）全部由生成器裁定，本函数只做
//!   "动作 → 展示行"的映射（label / energy_cost / note），**禁止在此复写规则**
//!   （L1-016 / L1-018 单一真相源；2026-10-24 由此前的手写简版改为投影，修复
//!   「共鸣＋换人」漏枚举与聚能/明暗/锁定态缺漏）。
//!   `action_id` 由 [`action_id_for`] 单点编码（军师建议 / LLM 校验共用同一词法）。
//!   纯函数、可脱离平台单测（L2-004）。
//! - [`validate_deep_decision`]：LLM 输出 JSON `{action_id, confidence,
//!   rationale[], risk_notes[]}` → 校验 `action_id` ∈ 合法集；**非法/解析失败 →
//!   回落引擎首选**（F9 降级，永不阻塞本地建议——用户裁定 E：深度档减少引擎
//!   干预，但引擎仍是兜底真源）。同时产出 [`PreferenceRecord`]（DPO 偏好对，
//!   ADR-059 供数；仅悬浮助手域消费，CORR-BATTLE-006）。
//! - 偏好记录带 `has_seed_default`（上下文含推测配置标记）——近似样本不污染
//!   gold 铁闸（L1-019 / ADR-059 近似禁入 gold）。

use battle_core::engine::{BattleEngine, LegalActionGenerator, SkillPhaseResolver};
use battle_core::models::battle_action::{action_slot, BattleAction};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::skill_choice::SkillChoice;
use serde::{Deserialize, Serialize};

/// 单个合法动作。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LegalAction {
    /// 动作标识（[`action_id_for`] 编码，例：`use_skill:3:light+resonance` /
    /// `switch_pet:1+resonance` / `resonance_only`）。
    pub action_id: String,
    /// 展示名（技能名〔含明/暗〕/ 换上·精灵名 / 共鸣魔法 / 等待，组合追加「＋共鸣」）。
    pub label: String,
    /// 基础能耗（换人/共鸣为 0）。
    ///
    /// ★ 2026-11-13 局8：**这只是图鉴基础值**，不含特性减耗/敌方增耗/印记/沙暴等通道。
    /// 判断「够不够能量」与展示给用户的能耗必须用边界层算出的 `effective_energy_cost`
    /// （= `SkillPhaseResolver::preview_effective_energy_cost`，与合法性闸同源）。
    pub energy_cost: i32,
    /// 技能在运行时面（携带段）里的下标；换人/共鸣/等待为 None。
    /// 边界层据此把基础能耗替换为 **effective 能耗**（局8 能耗口径统一）。
    #[serde(default)]
    pub skill_index: Option<usize>,
    /// 补充（先手度/连击/共鸣作用对象等）。
    #[serde(default)]
    pub note: String,
    /// ADR-244 D1：`true` = **回合外补位**（阵亡/脱离后的强制换人，不占本回合）；
    /// `false` = 常规换人（占本回合动作）。展示层必须区分——把补位渲染成「换人」
    /// 会让用户以为要牺牲一个回合。
    #[serde(default)]
    pub is_forced_switch: bool,
    /// 训练槽位（[`action_slot`] v1 布局，61 槽；ADR-137 D-A2 冻结）——**引擎单源**，
    /// 消费端禁止从 `action_id` 反解（L1-016/L1-018）。`None` = 该动作不在 v1 槽表
    /// （`Wait` 无槽位；越界同语义——样本保留、训练侧弃用，L1-019）。
    /// 批 1（ADR-353）实时决策样本的 policy 头坐标即此字段。
    #[serde(default)]
    pub slot: Option<u16>,
}

/// 动作 → 结构化标识（**全仓唯一编码点**：合法集 / 军师建议 / LLM 校验共用）。
///
/// 词法 = `base[:variant][+resonance]`，与 ADR-108 P2 既有 `+resonance` 后缀兼容：
/// - `use_skill:{i}` / `use_skill:{i}:light` / `use_skill:{i}:dark`
/// - `switch_pet:{i}`
/// - 末段可追加 `+resonance`（如 `switch_pet:{i}+resonance`、
///   `use_skill:{i}:dark+resonance`）
/// - `resonance_only`
/// - `wait`（眩晕时的空动作）
///
/// `{i}` = **引擎 `runtime_skills` 索引空间**（携带 → 聚能 → 授予技能），与
/// `SkillPhaseResolver::resolve_skill_at` / MCTS 动作空间对齐。
pub fn action_id_for(action: &BattleAction) -> String {
    match action {
        BattleAction::UseSkill {
            skill_index,
            use_resonance,
            skill_choice,
        } => {
            let mut id = format!("use_skill:{skill_index}");
            if let Some(choice) = skill_choice {
                id.push(':');
                id.push_str(&choice.to_string());
            }
            if *use_resonance {
                id.push_str("+resonance");
            }
            id
        }
        BattleAction::SwitchPet {
            pet_index,
            use_resonance,
        } => {
            let mut id = format!("switch_pet:{pet_index}");
            if *use_resonance {
                id.push_str("+resonance");
            }
            id
        }
        BattleAction::ResonanceOnly => "resonance_only".to_string(),
        // 等待（仅眩晕时出现的空动作）：固定词法 `wait`（无索引/无后缀维度）。
        BattleAction::Wait => "wait".to_string(),
    }
}

/// 枚举某侧当前合法动作全集（顺序：技能 → 换人 → 仅共鸣 → 等待；确定性）。
///
/// **语义单源 = 引擎 [`LegalActionGenerator`]**：本函数只把引擎动作投影为展示行。
/// 引擎已裁掉的动作（冷却中 / 能量不足 / 蓄力锁定 / 禁足 / 槽位禁用 / 防御共享
/// 锁定 / 随机精灵限制 / 阵亡占位 / 已分胜负等）不会出现在结果里。
pub fn legal_actions(state: &BattleState, side_idx: usize) -> Vec<LegalAction> {
    let Some(side) = state.sides.get(side_idx) else {
        return Vec::new();
    };
    let actions = LegalActionGenerator.generate_actions(state, side_idx);
    let current = side.pets.get(side.current_idx);
    // 行动技能表只取一次（索引空间与引擎一致：携带 → 聚能 → 授予技能 →
    // 共鸣「愿力强化」授予的愿力冲击；2026-10-31 此前只取 `runtime_skills`，
    // 愿力冲击在军师合法动作里恒缺席）。
    let runtime = battle_core::engine::runtime_skills_for_side(state, side_idx);
    // ADR-244 D1：本侧处于「阵亡/脱离补位」暂停态 ⇒ 这批换人是**回合外补位**（不占本回合）。
    let forced = state
        .pending_switch
        .as_ref()
        .is_some_and(|r| r.choice.is_none() && r.side_idx == side_idx);
    actions
        .into_iter()
        .map(|action| project_action(side, current, &runtime, &action, forced))
        .collect()
}

/// 把合法动作行的 `energy_cost` 覆盖为 **effective 能耗**（与合法性闸同源，ADR-459 P1-3）。
///
/// `LegalAction.energy_cost` 初始值为图鉴基础值；本函数按引擎单点
/// [`SkillPhaseResolver::preview_effective_energy_cost`] 重算，覆盖特性减耗/增耗、
/// 印记、天气等通道。无 `skill_index` 的动作（换人/共鸣/等待）保持原值（0）。
pub fn apply_effective_energy_costs(
    actions: &mut [LegalAction],
    state: &BattleState,
    engine: &BattleEngine,
    side_idx: usize,
) {
    for action in actions {
        if let Some(skill_index) = action.skill_index {
            action.energy_cost = SkillPhaseResolver::preview_effective_energy_cost(
                state, engine, side_idx, skill_index,
            );
        }
    }
}

/// 单个动作的展示行投影（与 [`legal_actions`] 同一实现 [`project_action`]，ADR-460 D4.5）。
///
/// 用途：军师建议里「以 `action_id` 为键」的动作行——label 必须与合法动作集**逐字相同**
/// （技能名〔明/暗〕〔＋共鸣〕 / 换上·X / 共鸣魔法 / 等待），不得另起一套命名。
/// 侧不存在 ⇒ None（与 [`legal_actions`] 返回空同口径）。
pub fn project_single_action(
    state: &BattleState,
    side_idx: usize,
    action: &BattleAction,
) -> Option<LegalAction> {
    let side = state.sides.get(side_idx)?;
    let current = side.pets.get(side.current_idx);
    let runtime = battle_core::engine::runtime_skills_for_side(state, side_idx);
    let forced = state
        .pending_switch
        .as_ref()
        .is_some_and(|r| r.choice.is_none() && r.side_idx == side_idx);
    Some(project_action(side, current, &runtime, action, forced))
}

/// 引擎动作 → 展示行（label / energy_cost / note）。
fn project_action(
    side: &BattleSide,
    current: Option<&PetBattleState>,
    runtime: &[BattleSkillSpec],
    action: &BattleAction,
    forced: bool,
) -> LegalAction {
    match action {
        BattleAction::UseSkill {
            skill_index,
            use_resonance,
            skill_choice,
        } => {
            // 引擎解析口径：skill_replacements（愿力冲击 / 翻垃圾桶填槽）优先，
            // 其后按 runtime 索引取技能。
            let skill = current
                .and_then(|p| {
                    p.skill_replacements
                        .as_ref()
                        .and_then(|r| r.get(&(*skill_index as i32)))
                })
                .cloned()
                .or_else(|| runtime.get(*skill_index).cloned());
            let mut label = skill
                .as_ref()
                .map(|s| s.name.clone())
                .unwrap_or_else(|| format!("技能{skill_index}"));
            if let Some(choice) = skill_choice {
                label.push_str(match choice {
                    SkillChoice::Light => "（明）",
                    SkillChoice::Dark => "（暗）",
                });
            }
            let mut note = String::new();
            if let Some(sk) = skill.as_ref() {
                if sk.priority != 0 {
                    note.push_str(&format!("先手{:+}", sk.priority));
                }
                if let Some(hits) = sk.max_hits {
                    if hits > 1 {
                        note.push_str(&format!("{hits}连击"));
                    }
                }
            }
            if *use_resonance {
                label.push_str("＋共鸣");
                if !note.is_empty() {
                    note.push_str(" · ");
                }
                note.push_str("同回合开启共鸣（作用于当前精灵）");
            }
            LegalAction {
                action_id: action_id_for(action),
                label,
                energy_cost: skill.as_ref().map(|s| s.energy_cost).unwrap_or(0),
                skill_index: match action {
                    BattleAction::UseSkill { skill_index, .. } => Some(*skill_index),
                    _ => None,
                },
                note,
                is_forced_switch: false,
                slot: action_slot(action),
            }
        }
        BattleAction::SwitchPet {
            pet_index,
            use_resonance,
        } => {
            let name = side
                .pets
                .get(*pet_index)
                .map(|p| p.spec.name.as_str())
                .unwrap_or("?");
            let mut label = format!("换上·{name}");
            let mut note = String::new();
            if *use_resonance {
                // 引擎阶段序：2.1 共鸣（作用于当前出战）→ 2.3 换人。
                label.push_str("＋共鸣");
                note.push_str("先开共鸣（作用于当前精灵）再换人");
            }
            if forced {
                // ADR-244：阵亡/脱离后的补位**不占本回合**——必须与常规换人区分，
                // 否则用户会以为要牺牲一个回合。
                note = if note.is_empty() {
                    "阵亡换上（不占回合）".to_string()
                } else {
                    format!("{note} · 阵亡换上（不占回合）")
                };
            }
            LegalAction {
                action_id: action_id_for(action),
                label,
                energy_cost: 0,
                skill_index: None,
                note,
                is_forced_switch: forced,
                slot: action_slot(action),
            }
        }
        BattleAction::ResonanceOnly => LegalAction {
            action_id: action_id_for(action),
            label: "共鸣魔法".to_string(),
            energy_cost: 0,
            skill_index: None,
            note: "仅开共鸣（本回合不出手）".to_string(),
            is_forced_switch: false,
            slot: action_slot(action),
        },
        // 等待（仅眩晕时由引擎产出）：0 能耗、无效果，note 留空
        //（无先手度/连击/共鸣作用对象可补充）。
        BattleAction::Wait => LegalAction {
            action_id: action_id_for(action),
            label: "等待".to_string(),
            energy_cost: 0,
            skill_index: None,
            note: String::new(),
            is_forced_switch: false,
            slot: action_slot(action),
        },
    }
}

/// LLM 深度决策输出契约。
#[derive(Debug, Clone, Deserialize)]
pub struct DeepDecision {
    pub action_id: String,
    #[serde(default)]
    pub confidence: Option<f64>,
    #[serde(default)]
    pub rationale: Vec<String>,
    #[serde(default)]
    pub risk_notes: Vec<String>,
}

/// 校验/回落结果。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum DecisionStatus {
    /// LLM 选择合法，采纳。
    Accepted,
    /// 回落引擎首选（原因：解析失败 / 非法动作 / LLM 未提供）。
    Fallback,
}

/// DPO 偏好对记录（ADR-059 供数；逐决策点一条）。
#[derive(Debug, Clone, Serialize)]
pub struct PreferenceRecord {
    /// 引擎首选（MCTS/规则侧推荐；讲解档 E 块 top-1）。
    pub engine_pick: Option<String>,
    /// LLM 选择（回落时为 None）。
    pub llm_pick: Option<String>,
    pub llm_confidence: Option<f64>,
    /// 最终生效动作（LLM 合法则同 llm_pick，否则 = engine_pick）。
    pub final_action: Option<String>,
    pub status: DecisionStatus,
    /// 回落原因（fallback 时有）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    /// 决策时刻战斗状态指纹（ADR-107：DPO 样本可追溯锚——同指纹样本对同一决策点，
    /// 回放/一致性校验定位用；模式源自 roco-sandbox `aiSession.TurnEntry.battleStateHash`）。
    /// 由 [`state_fingerprint`] 计算；离线/测试场景可缺省。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state_fingerprint: Option<String>,
    /// 上下文是否含种子库默认推测配置（L1-019：近似样本不进 gold）。
    pub has_seed_default: bool,
    /// 材料与提示词版本（复现/回溯）。
    pub materials_rev: String,
    pub prompt_version: String,
}

/// 指纹投影的一项：`key` 是状态字段的可读路径，`value` 是参与哈希的原文片段。
/// 各项 `value` 按序拼接 = [`state_fingerprint`] 的输入，逐字节相同。
///
/// 反序列化走 serde 的 `deny_unknown_fields`：差异导出的入参只接受 `{key,value}`，
/// 混形载荷（如 `{key,value,from,to}`）显式报 `invalid_input`，而不是静默丢弃多余字段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FingerprintField {
    pub key: String,
    pub value: String,
}

/// 两份指纹投影之间的一项差异。`from` / `to` 为 None = 该键只在其中一份里出现。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FingerprintChange {
    pub key: String,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// 决策时刻战斗状态的指纹投影——[`state_fingerprint`] 的输入，逐字段可读。
///
/// 投影面 = 双方 current_idx/lives + 每只精灵（名/实例 id/HP/能量/阵亡/排序后冷却表），
/// 覆盖决策相关的可观测状态。拆出来的目的只有一个：两个指纹不同时能说出**是哪几项
/// 变了**（ADR-474 D8；此前只有哈希，实机出现同一回合内指纹来回变化却查不出哪个字段
/// 在翻）。冷却表排序后输出——HashMap 迭代序不稳定，不可直接用。
///
/// **指纹只由本函数的输出决定**：改投影面等于改指纹（对齐训练样本的锚），必须同批评估。
pub fn state_fingerprint_fields(state: &BattleState) -> Vec<FingerprintField> {
    let mut out = Vec::new();
    for (si, side) in state.sides.iter().enumerate() {
        out.push(FingerprintField {
            key: format!("s{si}.current_idx"),
            value: format!("|s{si}:i{}", side.current_idx),
        });
        out.push(FingerprintField {
            key: format!("s{si}.lives"),
            value: format!(",l{}", side.lives),
        });
        for (pi, pet) in side.pets.iter().enumerate() {
            out.push(FingerprintField {
                key: format!("s{si}.p{pi}.pet"),
                value: format!("|p{pi}:{}#{}", pet.spec.name, pet.instance_id),
            });
            out.push(FingerprintField {
                key: format!("s{si}.p{pi}.hp"),
                value: format!(",{}/{}", pet.current_hp, pet.max_hp),
            });
            out.push(FingerprintField {
                key: format!("s{si}.p{pi}.energy"),
                value: format!(",e{}", pet.energy),
            });
            out.push(FingerprintField {
                key: format!("s{si}.p{pi}.fainted"),
                value: format!(",f{}", pet.fainted as u8),
            });
            let mut cds: Vec<(&String, &i32)> = pet.skill_cooldowns.iter().collect();
            cds.sort();
            for (k, v) in cds {
                out.push(FingerprintField {
                    key: format!("s{si}.p{pi}.cd.{k}"),
                    value: format!(",c{k}={v}"),
                });
            }
        }
    }
    out
}

/// 决策时刻战斗状态指纹（FNV-1a 64，十六进制 16 位）。
///
/// 输入 = [`state_fingerprint_fields`] 各项 `value` 按序拼接（跨进程确定性由投影内的
/// 冷却表排序保证）。
pub fn state_fingerprint(state: &BattleState) -> String {
    fingerprint_of_fields(&state_fingerprint_fields(state))
}

/// 决策窗口的身份层指纹投影——**从 [`state_fingerprint_fields`] 过滤**得到（不另起字段枚举，
/// 单一投影源，L1-016）。
///
/// 身份层 = 决策窗口的身份：谁在场（`current_idx`）/ 谁还活着（`lives`）/ 出场的哪只
/// （`pet` 名 + 实例 id）/ 谁阵亡（`fainted`）。hp / energy / 技能冷却属**修订层**——
/// 它们变化只代表同一决策窗口内的数值校正，不构成「另一个决策点」。
///
/// 背景（issue #187，2026-12-13 实机定因）：决策点身份此前 = `(turn, 全状态指纹)`，
/// 协议收束回灌滞后会把 hp/energy 覆写回旧值，指纹按 A→B→A 抖动，搜索与 LLM 建议被
/// 整轮推倒重来（17/18 个决策点被顶）。身份层拆出来后，消费方只在身份层变化时才丢弃建议。
pub fn identity_fingerprint_fields(state: &BattleState) -> Vec<FingerprintField> {
    state_fingerprint_fields(state)
        .into_iter()
        // 白名单过滤：新增投影字段必须在此显式归类（默认不进身份层），
        // 避免「投影面加了字段 ⇒ 身份层被动扩大」的隐性行为漂移。
        // `.cd.` 排除是**防碰撞**：冷却键形如 `s0.p0.cd.<技能名>`，技能名恰为
        // `pet` / `lives` / `current_idx` / `fainted`（或以 `.pet` 等结尾）时裸
        // `ends_with` 会把该技能冷却误收进身份层（复核构造性反例；现实键域为中文
        // 技能名到不了，仍显式防住——对该技能会重现「校正顶掉决策点」）。
        .filter(|f| {
            !f.key.contains(".cd.")
                && (f.key.ends_with(".current_idx")
                    || f.key.ends_with(".lives")
                    || f.key.ends_with(".pet")
                    || f.key.ends_with(".fainted"))
        })
        .collect()
}

/// 决策窗口身份层指纹（FNV-1a 64，十六进制 16 位）。
///
/// 输入 = [`identity_fingerprint_fields`] 各项 `value` 按序拼接；与
/// [`state_fingerprint`] 同算法、同投影源（本函数只保留身份层字段）。hp / energy / 冷却
/// 的校正**不改变**本值——消费方据此判定建议是否属于当前决策窗口（issue #187）。
pub fn identity_fingerprint(state: &BattleState) -> String {
    fingerprint_of_fields(&identity_fingerprint_fields(state))
}

/// 对一份指纹投影求哈希，算法与 [`state_fingerprint`] 相同。
/// 单独提供是为了让「调用方留存的上一份投影」也能复算出哈希，不必让调用方自己传。
pub fn fingerprint_of_fields(fields: &[FingerprintField]) -> String {
    let mut buf = String::new();
    for f in fields {
        buf.push_str(&f.value);
    }
    // FNV-1a 64（无外部依赖；provenance 锚足够，非密码学用途）。
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in buf.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// 两份指纹投影的差异：只列值不同、或键只在其中一份里出现的项（键消失 / 新增也算差异，
/// 如实带出，不静默丢弃）；两份相同 ⇒ 空表。以键为锚比较，不依赖两份投影的键序相同。
pub fn fingerprint_diff(prev: &[FingerprintField], cur: &[FingerprintField]) -> Vec<FingerprintChange> {
    let prev_of_key: std::collections::HashMap<&str, &str> =
        prev.iter().map(|f| (f.key.as_str(), f.value.as_str())).collect();
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let mut out = Vec::new();
    for f in cur {
        seen.insert(f.key.as_str());
        match prev_of_key.get(f.key.as_str()) {
            None => out.push(FingerprintChange {
                key: f.key.clone(),
                from: None,
                to: Some(f.value.clone()),
            }),
            Some(&old) if old != f.value => out.push(FingerprintChange {
                key: f.key.clone(),
                from: Some(old.to_string()),
                to: Some(f.value.clone()),
            }),
            _ => {}
        }
    }
    for f in prev {
        if !seen.contains(f.key.as_str()) {
            out.push(FingerprintChange {
                key: f.key.clone(),
                from: Some(f.value.clone()),
                to: None,
            });
        }
    }
    out
}

/// 校验 LLM 深度决策并产出偏好记录。
///
/// [llm_output]：LLM 原始返回文本（可能含 JSON 围栏/杂讯——提取首个 `{..}` 块解析）；
/// [engine_pick]：引擎首选 action_id（回落目标；None 则回落合法集首项）；
/// [state_fingerprint]：决策时刻状态指纹（ADR-107 DPO 锚；None = 离线/测试场景）。
pub fn validate_deep_decision(
    llm_output: &str,
    legal: &[LegalAction],
    engine_pick: Option<&str>,
    has_seed_default: bool,
    state_fingerprint: Option<&str>,
) -> (DecisionStatus, PreferenceRecord) {
    let parsed = extract_json(llm_output).and_then(|s| serde_json::from_str::<DeepDecision>(&s).ok());
    let (status, llm_pick, confidence, reason) = match parsed {
        Some(d) => {
            let legal_hit = legal.iter().any(|a| a.action_id == d.action_id);
            if legal_hit {
                (DecisionStatus::Accepted, Some(d.action_id), d.confidence, None)
            } else {
                (
                    DecisionStatus::Fallback,
                    None,
                    d.confidence,
                    Some(format!("非法动作: {}", d.action_id)),
                )
            }
        }
        None => (
            DecisionStatus::Fallback,
            None,
            None,
            Some("输出解析失败".to_string()),
        ),
    };
    // 最终动作：合法 → LLM 选择；回落 → 引擎首选（仅当其仍在当前合法集内），
    // 否则退化合法集首项。引擎首选可能是上一决策点的旧值（ADR-459 P1-1）。
    let final_action = match &status {
        DecisionStatus::Accepted => llm_pick.clone(),
        DecisionStatus::Fallback => engine_pick
            .and_then(|pick| {
                legal
                    .iter()
                    .any(|a| a.action_id == pick)
                    .then(|| pick.to_string())
            })
            .or_else(|| legal.first().map(|a| a.action_id.clone())),
    };
    let record = PreferenceRecord {
        engine_pick: engine_pick.map(|s| s.to_string()),
        llm_pick,
        llm_confidence: confidence,
        final_action,
        status: status.clone(),
        fallback_reason: reason,
        state_fingerprint: state_fingerprint.map(|s| s.to_string()),
        has_seed_default,
        materials_rev: crate::materials::MATERIAL_REV.to_string(),
        prompt_version: crate::llm_context::G_PROMPT_VERSION.to_string(),
    };
    (status, record)
}

/// 从 LLM 输出中提取首个平衡的 `{..}` JSON 块（容忍 markdown 围栏与前后杂讯）。
fn extract_json(text: &str) -> Option<String> {
    let start = text.find('{')?;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (i, ch) in text[start..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match ch {
            '\\' if in_string => escaped = true,
            '"' => in_string = !in_string,
            '{' if !in_string => depth += 1,
            '}' if !in_string => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(text[start..=start + i].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill(name: &str, cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            energy_cost: cost,
            ..Default::default()
        }
    }

    fn pet(name: &str, skills: Vec<BattleSkillSpec>) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                name: name.to_string(),
                stats: PetStatsSpec::default(),
                skills,
                ..Default::default()
            },
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            ..Default::default()
        }
    }

    fn state() -> BattleState {
        let mut s = BattleState::default();
        s.sides = vec![
            battle_core::models::battle_state::BattleSide {
                pets: vec![
                    pet("甲", vec![skill("火苗", 2), skill("大招", 6)]),
                    pet("乙", vec![skill("水枪", 2)]),
                    pet("丙", vec![skill("撞击", 1)]),
                ],
                current_idx: 0,
                lives: 4,
                resonance_uses_left: 1,
                resonance_cooldown: 0,
                // 引擎 `has_resonance_magic()` 前置：未配置共鸣魔法 ⇒ 不产出任何共鸣动作。
                team_spec: battle_core::models::battle_team_spec::BattleTeamSpec {
                    resonance_magic: Some("愿力强化".to_string()),
                    ..Default::default()
                },
                ..Default::default()
            },
            battle_core::models::battle_state::BattleSide {
                pets: vec![pet("敌", vec![skill("撞击", 1)])],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ];
        s
    }

    /// 合法集枚举：技能 + 存活替补 + 共鸣；冷却技能排除。
    #[test]
    fn legal_actions_enumeration() {
        let mut s = state();
        s.sides[0].pets[0]
            .skill_cooldowns
            .insert("大招".to_string(), 2);
        s.sides[0].pets[2].fainted = true; // 丙阵亡 → 不可换
        let legal = legal_actions(&s, 0);
        let ids: Vec<&str> = legal.iter().map(|a| a.action_id.as_str()).collect();
        assert!(ids.contains(&"use_skill:0"), "冷却外技能应在集内: {ids:?}");
        assert!(!ids.contains(&"use_skill:1"), "冷却中技能应被排除");
        assert!(ids.contains(&"switch_pet:1"), "存活替补应可换");
        assert!(!ids.contains(&"switch_pet:2"), "阵亡替补不可换");
        assert!(ids.contains(&"resonance_only"), "共鸣可用应在集内");
    }

    /// 2026-10-24 回归锚：合法集必须是引擎动作集的**一一投影**（不重复、不遗漏）。
    ///
    /// 守卫场景 = 本批修复的「共鸣＋换人」漏枚举：若日后有人再在投影层做过滤/合并
    /// （或新增动作维度却没同步 action_id），条数或唯一性立刻失败。
    #[test]
    fn legal_actions_is_one_to_one_projection_of_engine() {
        let s = state();
        let engine = LegalActionGenerator.generate_actions(&s, 0);
        let legal = legal_actions(&s, 0);
        assert_eq!(
            legal.len(),
            engine.len(),
            "合法集条数必须等于引擎动作集: legal={:?}",
            legal.iter().map(|a| &a.action_id).collect::<Vec<_>>()
        );
        let unique: std::collections::HashSet<&str> =
            legal.iter().map(|a| a.action_id.as_str()).collect();
        assert_eq!(unique.len(), legal.len(), "action_id 必须唯一（禁止两动作压成同一 id）");
        for action in &engine {
            assert!(
                unique.contains(action_id_for(action).as_str()),
                "引擎动作缺少对应合法行: {action:?}"
            );
        }
    }

    /// 2026-10-24 修复主测：共鸣＋换人（`switch_pet:{i}+resonance`）必须在集内，
    /// 且文案交代「共鸣作用于当前精灵」（引擎阶段序 2.1 共鸣 → 2.3 换人）。
    #[test]
    fn switch_plus_resonance_is_enumerated_with_semantics() {
        let legal = legal_actions(&state(), 0);
        let row = legal
            .iter()
            .find(|a| a.action_id == "switch_pet:1+resonance")
            .expect("共鸣＋换人必须被枚举");
        assert_eq!(row.label, "换上·乙＋共鸣");
        assert!(row.note.contains("当前精灵"), "note 必须说明共鸣作用对象: {}", row.note);
        assert_eq!(row.energy_cost, 0);
        // 同一组合下「技能＋共鸣」仍在（既有口径不回退）。
        assert!(legal.iter().any(|a| a.action_id == "use_skill:0+resonance"));
    }

    /// 2026-10-24：技能轴改为引擎 `runtime_skills` 后，自带通用技能「聚能」必须出现
    /// （旧实现读 `spec.skills` ⇒ 永远不列聚能）。
    #[test]
    fn gather_energy_from_runtime_skills_is_enumerated() {
        let mut s = state();
        // PetBattleState::new 注入 extra_skills 首位「聚能」（索引 = 携带技能数 = 2）。
        s.sides[0].pets[0] = PetBattleState::new(
            s.sides[0].pets[0].spec.clone(),
            0,
            100,
            10,
            10,
        );
        let legal = legal_actions(&s, 0);
        let row = legal
            .iter()
            .find(|a| a.action_id == "use_skill:2")
            .expect("聚能（runtime 索引 2）必须被枚举");
        assert_eq!(row.label, "聚能");
        assert_eq!(row.energy_cost, 0);
    }

    /// 2026-10-24：引擎合法性闸经投影天然生效——禁足时无任何换人行；
    /// 蓄力锁定时只能用已蓄力技能（本例无聚能，故只剩 0 号位）。
    #[test]
    fn engine_legality_gates_are_reflected() {
        let mut s = state();
        s.sides[0].pets[0].switch_lock_turns = 1;
        let legal = legal_actions(&s, 0);
        assert!(
            !legal.iter().any(|a| a.action_id.starts_with("switch_pet:")),
            "禁足态不得列出换人: {:?}",
            legal.iter().map(|a| &a.action_id).collect::<Vec<_>>()
        );

        let mut s = state();
        s.sides[0].pets[0].charging_skill_index = Some(0);
        let legal = legal_actions(&s, 0);
        let ids: Vec<&str> = legal.iter().map(|a| a.action_id.as_str()).collect();
        assert!(ids.contains(&"use_skill:0"), "已蓄力技能可释放: {ids:?}");
        assert!(!ids.contains(&"use_skill:1"), "蓄力锁定下其他技能不可用: {ids:?}");
    }

    /// 2026-10-24：明/暗选择技能展开为两个合法变体（action_id 带 `:light` / `:dark`），
    /// 不再压成一个无分支动作（旧实现丢失该维度）。
    #[test]
    fn choice_skill_variants_are_enumerated() {
        let spec = BattlePetSpec {
            name: "选择者".to_string(),
            stats: PetStatsSpec::default(),
            skills: vec![BattleSkillSpec {
                name: "振翅".to_string(), // 已注册固有选择技能（is_choice_skill）
                energy_cost: 2,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut s = state();
        s.sides[0].pets[0] = PetBattleState::new(spec, 0, 100, 10, 10);
        let ids: Vec<String> = legal_actions(&s, 0)
            .into_iter()
            .map(|a| a.action_id)
            .collect();
        assert!(ids.contains(&"use_skill:0:light".to_string()), "{ids:?}");
        assert!(ids.contains(&"use_skill:0:dark".to_string()), "{ids:?}");
        assert!(
            !ids.contains(&"use_skill:0".to_string()),
            "选择技能不得再产出无分支变体: {ids:?}"
        );
        // 共鸣变体继承分支（引擎口径）。
        assert!(ids.contains(&"use_skill:0:light+resonance".to_string()), "{ids:?}");
    }

    /// ADR S3 验收主测：非法 action_id 被拒并回落引擎首选。
    #[test]
    fn illegal_action_falls_back_to_engine_pick() {
        let legal = legal_actions(&state(), 0);
        let (status, record) = validate_deep_decision(
            r#"{"action_id":"use_skill:99","confidence":0.9,"rationale":["乱选"]}"#,
            &legal,
            Some("use_skill:0"),
            true,
            None,
        );
        assert_eq!(status, DecisionStatus::Fallback);
        assert_eq!(record.final_action.as_deref(), Some("use_skill:0"));
        assert!(record.fallback_reason.unwrap().contains("非法动作"));
        assert!(record.has_seed_default, "provenance 标记必须透传");
        assert!(record.state_fingerprint.is_none(), "未传指纹 ⇒ 字段缺省");
    }

    /// 解析失败同样回落；合法输出被采纳；JSON 围栏容忍。
    #[test]
    fn parse_failure_and_acceptance() {
        let legal = legal_actions(&state(), 0);
        let (status, rec) = validate_deep_decision(
            "我觉得该放大招",
            &legal,
            Some("switch_pet:1"),
            false,
            None,
        );
        assert_eq!(status, DecisionStatus::Fallback);
        assert_eq!(rec.final_action.as_deref(), Some("switch_pet:1"));

        let (status, rec) = validate_deep_decision(
            "```json\n{\"action_id\":\"switch_pet:1\",\"confidence\":0.7}\n```",
            &legal,
            Some("use_skill:0"),
            false,
            Some("deadbeefdeadbeef"),
        );
        assert_eq!(status, DecisionStatus::Accepted);
        assert_eq!(rec.llm_pick.as_deref(), Some("switch_pet:1"));
        assert_eq!(rec.final_action.as_deref(), Some("switch_pet:1"));
        assert!(!rec.has_seed_default);
        assert_eq!(
            rec.state_fingerprint.as_deref(),
            Some("deadbeefdeadbeef"),
            "指纹必须透传进 DPO 记录"
        );
        assert_eq!(rec.materials_rev, crate::materials::MATERIAL_REV);
    }

    /// 引擎首选缺失时回落合法集首项。
    #[test]
    fn fallback_without_engine_pick_uses_first_legal() {
        let legal = legal_actions(&state(), 0);
        let (status, rec) = validate_deep_decision("{{{{", &legal, None, false, None);
        assert_eq!(status, DecisionStatus::Fallback);
        assert_eq!(rec.final_action.as_deref(), Some("use_skill:0"));
    }

    /// ADR-459 P1-1：引擎首选不在当前合法集（旧决策点/能量变更）⇒ 不得作为回落动作。
    #[test]
    fn stale_engine_pick_outside_legal_falls_back_to_first_legal() {
        let legal = legal_actions(&state(), 0);
        let (status, rec) =
            validate_deep_decision("{{{{", &legal, Some("use_skill:99"), false, None);
        assert_eq!(status, DecisionStatus::Fallback);
        assert_eq!(rec.final_action.as_deref(), Some("use_skill:0"));
        assert_eq!(
            rec.engine_pick.as_deref(),
            Some("use_skill:99"),
            "原始首选保留供审计，但不得成为 final_action"
        );
    }

    /// ADR-459 P1-3：effective 能耗覆盖基础值（与合法性闸同源）。
    #[test]
    fn effective_energy_costs_override_base_costs() {
        let mut s = state();
        s.sides[0].pets[0]
            .trait_buffs
            .insert("nextSkillCostDelta".to_string(), -1);
        let engine = BattleEngine::new(None, None, |_atk: &str, _defs: &[String]| 1.0);
        let mut legal = legal_actions(&s, 0);
        apply_effective_energy_costs(&mut legal, &s, &engine, 0);
        let row = legal
            .iter()
            .find(|a| a.action_id == "use_skill:0")
            .expect("火苗应在合法集内");
        assert_eq!(row.energy_cost, 1, "基础 2 + nextSkillCostDelta -1 = 1");
    }

    /// ADR-107：状态指纹确定性（同状态同指纹；任一 HP 变化 ⇒ 指纹变化）。
    #[test]
    fn state_fingerprint_is_deterministic_and_sensitive() {
        let s1 = state();
        let s2 = state();
        assert_eq!(state_fingerprint(&s1), state_fingerprint(&s2), "同状态必须同指纹");
        let mut s3 = state();
        s3.sides[0].pets[0].current_hp -= 1;
        assert_ne!(
            state_fingerprint(&s1),
            state_fingerprint(&s3),
            "HP 变化必须改变指纹"
        );
        assert_eq!(state_fingerprint(&s1).len(), 16, "16 位十六进制");
    }

    /// issue #187（ADR-474 批次 2）：身份层指纹对**修订层**（hp / energy / 冷却）不敏感，
    /// 对**身份层**（current_idx / lives / 出场宠 / fainted）敏感。
    /// 2026-12-13 实机定因：收束回灌滞后覆写 hp/energy ⇒ 全指纹 A→B→A ⇒ 决策点被顶。
    #[test]
    fn identity_fingerprint_ignores_revision_layer_and_tracks_identity() {
        let base = state();

        // ① 修订层：hp / energy / 新增冷却项 —— 身份层不变，全指纹变。
        let mut revised = state();
        revised.sides[0].pets[0].current_hp -= 1;
        revised.sides[0].pets[0].energy -= 1;
        revised.sides[1].pets[0]
            .skill_cooldowns
            .insert("1".to_string(), 2);
        assert_eq!(
            identity_fingerprint(&base),
            identity_fingerprint(&revised),
            "hp/energy/冷却校正不得改变身份层指纹"
        );
        assert_ne!(
            state_fingerprint(&base),
            state_fingerprint(&revised),
            "全状态指纹仍须对修订层敏感（训练样本锚不回退）"
        );

        // ② 身份层：换出战位 / 扣命 / 阵亡 / 换宠（名 + 实例 id）—— 身份层必须变。
        let mut switched = state();
        switched.sides[0].current_idx = 1;
        assert_ne!(identity_fingerprint(&base), identity_fingerprint(&switched));

        let mut lost_life = state();
        lost_life.sides[1].lives -= 1;
        assert_ne!(identity_fingerprint(&base), identity_fingerprint(&lost_life));

        let mut fainted = state();
        fainted.sides[0].pets[2].fainted = true;
        assert_ne!(identity_fingerprint(&base), identity_fingerprint(&fainted));

        let mut renamed = state();
        renamed.sides[0].pets[0].spec.name = "甲改".to_string();
        assert_ne!(identity_fingerprint(&base), identity_fingerprint(&renamed));

        // 实例 id 变化同样属换了个体（同名不同实例不得同身份）。
        let mut swapped_instance = state();
        swapped_instance.sides[0].pets[0].instance_id =
            swapped_instance.sides[0].pets[0].instance_id.wrapping_add(1);
        assert_ne!(
            identity_fingerprint(&base),
            identity_fingerprint(&swapped_instance)
        );

        // ③ 复核反例（防碰撞回归锚）：冷却键的技能名恰为身份类词（`pet`）时，
        // 裸 `ends_with` 白名单会把该技能冷却误收进身份层 ⇒ 该技能冷却校正顶掉决策点。
        // 现实键域为中文技能名到不了；本断言守住过滤器的 `.cd.` 排除不被删。
        let mut cd_named_pet = state();
        cd_named_pet.sides[0].pets[0]
            .skill_cooldowns
            .insert("pet".to_string(), 3);
        assert_eq!(
            identity_fingerprint(&base),
            identity_fingerprint(&cd_named_pet),
            "技能名为身份类词（pet）的冷却仍属修订层，不得进身份层"
        );
        assert_ne!(
            state_fingerprint(&base),
            state_fingerprint(&cd_named_pet),
            "全指纹对冷却敏感不变"
        );

        assert_eq!(identity_fingerprint(&base).len(), 16, "16 位十六进制");
    }

    /// issue #187：身份层字段集 = 全投影字段集 − hp / energy / 冷却三类
    /// （单一投影源过滤，禁止第二套字段枚举）。
    #[test]
    fn identity_fingerprint_fields_are_full_projection_minus_revision_layer() {
        let mut s = state();
        s.sides[0].pets[0]
            .skill_cooldowns
            .insert("1".to_string(), 2);
        let full = state_fingerprint_fields(&s);
        let identity = identity_fingerprint_fields(&s);

        let mut expected: Vec<String> = full
            .iter()
            .filter(|f| {
                !(f.key.ends_with(".hp")
                    || f.key.ends_with(".energy")
                    || f.key.contains(".cd."))
            })
            .map(|f| f.key.clone())
            .collect();
        let mut actual: Vec<String> = identity.iter().map(|f| f.key.clone()).collect();
        expected.sort();
        actual.sort();
        assert_eq!(actual, expected, "身份层键集必须 = 全投影键集减修订层");

        // 逐类确认：hp / energy / cd 全部被剔除，身份四类全部保留。
        assert!(identity.iter().all(|f| !f.key.ends_with(".hp")
            && !f.key.ends_with(".energy")
            && !f.key.contains(".cd.")));
        for key in [
            "s0.current_idx",
            "s0.lives",
            "s0.p0.pet",
            "s0.p0.fainted",
        ] {
            assert!(
                identity.iter().any(|f| f.key == key),
                "身份层必须保留 {key}"
            );
        }
        // 身份指纹 = 自身投影算出的哈希（与过滤结果同源）。
        assert_eq!(
            identity_fingerprint(&s),
            fingerprint_of_fields(&identity_fingerprint_fields(&s))
        );
    }

    /// ADR-474 D8：拆分前的指纹实现，**原样保留**在这里当对照——指纹是对齐训练样本的锚，
    /// 投影拆分不得改变任何一个状态的指纹值。
    fn legacy_fingerprint(state: &BattleState) -> String {
        let mut buf = String::new();
        for (si, side) in state.sides.iter().enumerate() {
            buf.push_str(&format!("|s{si}:i{},l{}", side.current_idx, side.lives));
            for (pi, pet) in side.pets.iter().enumerate() {
                buf.push_str(&format!(
                    "|p{pi}:{}#{},{}/{},e{},f{}",
                    pet.spec.name,
                    pet.instance_id,
                    pet.current_hp,
                    pet.max_hp,
                    pet.energy,
                    pet.fainted as u8
                ));
                let mut cds: Vec<(&String, &i32)> = pet.skill_cooldowns.iter().collect();
                cds.sort();
                for (k, v) in cds {
                    buf.push_str(&format!(",c{k}={v}"));
                }
            }
        }
        // FNV-1a 64（无外部依赖；provenance 锚足够，非密码学用途）。
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in buf.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        format!("{hash:016x}")
    }

    /// ADR-474 D8：投影各项 `value` 按序拼接后哈希，必须与拆分前**逐字节相同**。
    /// 覆盖：夹具原样；双方多宠 + 冷却表乱序插入（验证排序）+ 阵亡 + 换出战位 + 扣命。
    #[test]
    fn fingerprint_fields_concat_is_byte_identical_to_legacy() {
        let mut a = state();
        assert_eq!(state_fingerprint(&a), legacy_fingerprint(&a));
        assert_eq!(fingerprint_of_fields(&state_fingerprint_fields(&a)), state_fingerprint(&a));

        a.sides[0].pets[1].skill_cooldowns.insert("3".to_string(), 2);
        a.sides[0].pets[1].skill_cooldowns.insert("1".to_string(), 0);
        a.sides[0].pets[2].skill_cooldowns.insert("2".to_string(), 5);
        a.sides[1].pets[0].skill_cooldowns.insert("0".to_string(), 1);
        a.sides[1].pets[0].skill_cooldowns.insert("4".to_string(), 3);
        a.sides[0].pets[2].fainted = true;
        a.sides[0].current_idx = 1;
        a.sides[1].lives = 2;
        assert_eq!(state_fingerprint(&a), legacy_fingerprint(&a));
        assert_eq!(fingerprint_of_fields(&state_fingerprint_fields(&a)), state_fingerprint(&a));
    }

    /// ADR-474 D8：投影逐字段可读，键唯一（差异函数以键为锚）。
    #[test]
    fn fingerprint_fields_are_readable_per_field() {
        let s = state();
        let fields = state_fingerprint_fields(&s);
        let value_of = |key: &str| {
            fields
                .iter()
                .find(|f| f.key == key)
                .map(|f| f.value.as_str())
        };
        let hp = &s.sides[0].pets[0];
        assert_eq!(value_of("s0.current_idx"), Some("|s0:i0"));
        assert_eq!(value_of("s0.lives"), Some(",l4"));
        assert_eq!(
            value_of("s0.p0.pet"),
            Some(format!("|p0:{}#{}", hp.spec.name, hp.instance_id).as_str())
        );
        assert_eq!(
            value_of("s0.p0.hp"),
            Some(format!(",{}/{}", hp.current_hp, hp.max_hp).as_str())
        );
        assert_eq!(value_of("s0.p0.energy"), Some(format!(",e{}", hp.energy).as_str()));
        assert_eq!(value_of("s0.p0.fainted"), Some(",f0"));
        assert!(fields.iter().all(|f| !f.key.is_empty() && !f.value.is_empty()));
        let mut keys: Vec<&str> = fields.iter().map(|f| f.key.as_str()).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), fields.len(), "键必须唯一");
    }

    /// ADR-474 D8：差异只列变化项；键新增 / 消失如实带出（另一侧为 None）。
    #[test]
    fn fingerprint_diff_lists_only_changed_fields() {
        let base = state();
        let base_fields = state_fingerprint_fields(&base);
        assert!(fingerprint_diff(&base_fields, &state_fingerprint_fields(&state())).is_empty());

        let mut hurt = state();
        let old_hp = hurt.sides[1].pets[0].current_hp;
        hurt.sides[1].pets[0].current_hp -= 1;
        let max_hp = hurt.sides[1].pets[0].max_hp;
        let diff = fingerprint_diff(&base_fields, &state_fingerprint_fields(&hurt));
        assert_eq!(diff.len(), 1, "{diff:?}");
        assert_eq!(diff[0].key, "s1.p0.hp");
        assert_eq!(diff[0].from, Some(format!(",{old_hp}/{max_hp}")));
        assert_eq!(diff[0].to, Some(format!(",{}/{max_hp}", old_hp - 1)));

        let mut with_cd = state();
        with_cd.sides[0].pets[0].skill_cooldowns.insert("1".to_string(), 2);
        let added = fingerprint_diff(&base_fields, &state_fingerprint_fields(&with_cd));
        assert_eq!(added.len(), 1, "{added:?}");
        assert_eq!(added[0].key, "s0.p0.cd.1");
        assert_eq!(added[0].from, None);
        assert_eq!(added[0].to, Some(",c1=2".to_string()));
        let removed = fingerprint_diff(&state_fingerprint_fields(&with_cd), &base_fields);
        assert_eq!(removed.len(), 1, "{removed:?}");
        assert_eq!(removed[0].key, "s0.p0.cd.1");
        assert_eq!(removed[0].from, Some(",c1=2".to_string()));
        assert_eq!(removed[0].to, None);
    }

    /// 2026-10-31 用户报障（恶血脉迪莫）：携带共鸣「愿力强化」+ 系别血脉 ⇒ 军师合法动作
    /// 必须列出「愿力冲击＋共鸣」（引擎技能面末位授予，索引与 `runtime_skills` 不冲突）。
    #[test]
    fn wish_strike_legal_action_with_resonance() {
        let spec = BattlePetSpec {
            name: "迪莫".to_string(),
            types: vec!["dark".to_string()],
            bloodline_type: Some("type".to_string()),
            bloodline_element: Some("dark".to_string()),
            stats: PetStatsSpec { attack: 120, magic_attack: 60, ..Default::default() },
            skills: vec![skill("夜袭", 2), skill("光刃", 3)],
            ..Default::default()
        };
        let mut s = BattleState::default();
        s.sides = vec![
            battle_core::models::battle_state::BattleSide {
                pets: vec![PetBattleState::new(spec, 0, 500, 10, 10)],
                current_idx: 0,
                lives: 4,
                resonance_uses_left: 2,
                team_spec: battle_core::models::battle_team_spec::BattleTeamSpec {
                    resonance_magic: Some("愿力强化".to_string()),
                    ..Default::default()
                },
                ..Default::default()
            },
            battle_core::models::battle_state::BattleSide {
                pets: vec![pet("敌", vec![skill("撞击", 1)])],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ];
        let wish_idx = battle_core::engine::resonance_wish_strike_index(&s, 0)
            .expect("系别血脉 + 愿力强化 ⇒ 应授予愿力冲击");
        let legal = legal_actions(&s, 0);
        assert!(
            !legal.iter().any(|a| a.action_id == format!("use_skill:{wish_idx}")),
            "愿力冲击不得有裸形态（共鸣次数 / 冷却是唯一来源）: {:?}",
            legal.iter().map(|a| &a.action_id).collect::<Vec<_>>()
        );
        let row = legal
            .iter()
            .find(|a| a.action_id == format!("use_skill:{wish_idx}+resonance"))
            .expect("愿力冲击应以「技能＋共鸣」出现在合法集内");
        assert!(row.label.contains("愿力冲击"), "label={}", row.label);
        assert_eq!(row.energy_cost, 2, "愿力冲击能耗 2");
    }

    /// 批 1（ADR-353）：投影行**必须带引擎单源 slot**（`action_slot` v1，61 槽）——
    /// 实时决策样本的 policy 头坐标即此字段；缺失/越界 = 样本链路断（消费端禁止反解）。
    #[test]
    fn legal_action_rows_carry_engine_slot() {
        let rows = legal_actions(&state(), 0);
        assert!(!rows.is_empty());
        let mut seen = std::collections::BTreeSet::new();
        for r in &rows {
            let slot = r.slot.expect("投影行必须带 slot");
            assert!(slot < 61, "slot 值域 [0,61)：{slot}");
            assert!(seen.insert(slot), "同局 slot 不重复：{slot}");
        }
        // 技能段抽查：火苗 = runtime 索引 0 → slot 0；大招 = 索引 1 → slot 6。
        let fire = rows.iter().find(|r| r.action_id == "use_skill:0").expect("火苗行");
        assert_eq!(fire.slot, Some(0));
        let big = rows.iter().find(|r| r.action_id == "use_skill:1").expect("大招行");
        assert_eq!(big.slot, Some(6));
    }
}
