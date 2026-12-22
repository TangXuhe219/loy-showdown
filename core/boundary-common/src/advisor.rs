//! 军师侧共享装配（E4 · ADR-206 D4）。
//!
//! `battle-ai` 里已经有单点实现（`BattleAdvisor::analyze` / `analyze_enemy_actions`），
//! 但 wasm 与 FFI 各自持有一套会话容器（enemy_model / ai_grade / reveals 存储不同），
//! 边界层唯一需要共享的是「结果 → JSON」的口径（字段名、None 语义）。
//! 本模块只做这一件事，避免两端各写一份 serde 调用后字段漂移（L1-016）。
//!
//! ✅ 符合 L1-001（无平台依赖）、L1-016 / L1-018（军师数值只在引擎算）

use battle_core::models::battle_state::BattleState;

/// E4：敌方动作价值表 JSON（`EnemyActionValuesOut`）。
///
/// 返回 `None` = 矩阵不可构建（任一方裁剪后无动作 / 格子值非有限），
/// 调用方按「暂无价值估算」降级展示（禁止用我方动作表反推冒充）。
pub fn enemy_action_values_json(
    advisor: &battle_ai::BattleAdvisor<'_>,
    state: &BattleState,
) -> Option<String> {
    let out = advisor.analyze_enemy_actions(state)?;
    serde_json::to_string(&out).ok()
}

/// ADR-263：指定侧当前出战宠的技能面是否为真值面（越界/无宠 → `false`）。
pub fn side_skill_face_calibrated(state: &BattleState, side: usize) -> bool {
    state
        .sides
        .get(side.min(1))
        .and_then(|s| s.pets.get(s.current_idx))
        .map(|p| p.skill_face_calibrated())
        .unwrap_or(false)
}

/// 军师停发载荷的 `state` 值（机读；UI 据此走「停发卡」而不是「无建议」）。
pub const ADVICE_STATE_UNAVAILABLE: &str = "unavailable";

/// 军师停发原因码（机读闭集）。
///
/// 新增原因必须**由引擎能判定**才入此枚举；纯 UI 侧的状态（加载中 / 通道死）
/// 不在这里造，避免核心层假装知道平台事实（L1-019 / L2-003）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdviceUnavailableReason {
    /// 我方出战宠技能面是推测面（图鉴/使用率），军师不得推荐未携带技能（ADR-263）。
    SkillFaceUncalibrated,
    /// 引擎与协议回合失同步且自愈耗尽（ADR-306 W2）——继续出建议只会把错位包装成可信。
    EngineDesync,
    /// ADR-459 D3：决策点坐标可对，但该决策依赖的状态字段缺失（冷却 / 蓄力等
    /// 不在 truth 快照内的字段）。**不允许**用「回合号追平」冒充「状态补齐」。
    /// P0 只定义契约；产码在 P2-1（truth 快照补字段后由引擎逐决策点返回）。
    StateIncomplete,
}

/// 停发作用域（ADR-459 D1）：决定「这条停发活多久」。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdviceScope {
    /// 只作用于当前决策点：下个收束点必须重新判定（不得被前端持久化到下一回合）。
    Decision,
    /// 整局作用域：仅允许终局 / 主动退出使用。
    Session,
}

impl AdviceScope {
    pub fn code(self) -> &'static str {
        match self {
            Self::Decision => "decision",
            Self::Session => "session",
        }
    }
}

impl AdviceUnavailableReason {
    /// 全部变体（单测遍历用：任何新增原因都必须显式登记解除策略）。
    pub const ALL: [Self; 3] = [Self::SkillFaceUncalibrated, Self::EngineDesync, Self::StateIncomplete];

    /// 稳定机读码（改名 = 契约破坏，两端文案键同步改）。
    pub fn code(self) -> &'static str {
        match self {
            Self::SkillFaceUncalibrated => "skill_face_uncalibrated",
            Self::EngineDesync => "engine_desync",
            Self::StateIncomplete => "state_incomplete",
        }
    }

    /// 作用域（ADR-459 D1）。当前原因码全部按决策点——终局/无会话走 `reason=null`，
    /// 不进本枚举；`Session` 留给未来确有整局语义的原因。
    pub fn scope(self) -> AdviceScope {
        AdviceScope::Decision
    }

    /// 是否允许同局重试（`false` = 本局内不再尝试，需新会话）。
    pub fn retryable(self) -> bool {
        true
    }

    /// 解除条件（机读）：达到该条件后必须重新判定，不得永久粘滞。
    pub fn cleared_by(self) -> &'static str {
        match self {
            Self::SkillFaceUncalibrated => "skill_face_writeback",
            Self::EngineDesync => "next_decision_point",
            Self::StateIncomplete => "next_decision_point",
        }
    }
}

/// 组装停发载荷（**结构单点**）。
///
/// 载荷只出机读事实：`state` / `reason` / `turn` / `pet_name`。
/// 用户可见文案由各端资源负责（L1-007）——此处保留下方
/// `situationSummary` 仅为**过渡兼容**（桌面/Android 仍读它），
/// 待两端改用 `reason + petName` 本地化后删除（已登记，L4 收口）。
pub fn advice_unavailable_payload(
    reason: AdviceUnavailableReason,
    turn: i32,
    pet_name: Option<&str>,
) -> String {
    let name = pet_name.map(str::trim).filter(|n| !n.is_empty());
    // 过渡兼容文案按原因分档（旧消费端仍读 summary；新消费端读机读字段自己组句）。
    let summary = match reason {
        AdviceUnavailableReason::SkillFaceUncalibrated => format!(
            "技能面未校准（{}）：引擎尚未确认该宠的携带技能（协议/带入/视觉面未落地），军师已停发——不推荐未携带技能",
            name.unwrap_or("我方出战宠")
        ),
        AdviceUnavailableReason::EngineDesync => {
            "引擎与协议回合失同步，本决策点军师停发——继续推演只会放大偏差".to_string()
        }
        AdviceUnavailableReason::StateIncomplete => {
            "本决策点状态不完整（缺少重锚字段），军师已停发——不补齐不推荐".to_string()
        }
    };
    serde_json::json!({
        "state": ADVICE_STATE_UNAVAILABLE,
        "reason": reason.code(),
        "turn": turn,
        // ADR-459 D1：作用域 / 可重试 / 解除条件——任何置位都必须有代码中存在的解除路径。
        "scope": reason.scope().code(),
        "retryable": reason.retryable(),
        "clearedBy": reason.cleared_by(),
        // 机读字段：UI 自行组句（含 i18n），核心不产中文（L1-007）。
        "petName": name,
        "situation_summary": summary,
        "risk_alert": "",
        "my_recommendation": {},
        "enemy_prediction": {},
        "tendency": {},
    })
    .to_string()
}

/// ADR-263：**军师决策硬闸**——我方出战宠技能面为推测面（图鉴/使用率）⇒ 不产出建议。
///
/// 返回 `Some(JSON)` = 停发载荷（`state=unavailable` + 机读 `reason`），
/// `None` = 技能面为真值面，可正常计算。
///
/// 语义：`runtime_skills()` 对推测面与真携带面同形同权（`carried_skills_override ??
/// spec.skills`），军师若照常枚举就会推荐本局没带的技。可信度是引擎事实
/// （[`battle_core::models::PetBattleState::skill_face_source`]），不再由前端布尔推断。
///
/// **ADR-306 W2**：引擎失同步停发载荷（自愈耗尽后的诚实降级）。
///
/// 与 [`skill_face_uncalibrated_payload`] 同一结构（`state=unavailable` + 机读 `reason`），
/// 额外带 `engineTurn` / `protocolRound` / `delta` / `healAttempts`——面板可以显示
/// 「引擎 11 / 协议 22」，用户/运维一眼看出是错位而不是"没数据"。
///
/// 语义：错过的回合其伤害/效果**已经缺失**，即使后来「追上」也不等于「补齐」——
/// 所以本局停发是终态（新局 `reset` 才恢复），不做「追平即恢复」的假自愈。
pub fn engine_desync_payload(
    engine_turn: i64,
    protocol_round: i64,
    delta: i64,
    heal_attempts: u32,
) -> String {
    let mut v: serde_json::Value = serde_json::from_str(&advice_unavailable_payload(
        AdviceUnavailableReason::EngineDesync,
        engine_turn.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
        None,
    ))
    .unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = v.as_object_mut() {
        obj.insert("engineTurn".into(), serde_json::json!(engine_turn));
        obj.insert("protocolRound".into(), serde_json::json!(protocol_round));
        obj.insert("delta".into(), serde_json::json!(delta));
        obj.insert("healAttempts".into(), serde_json::json!(heal_attempts));
        obj.insert(
            "situation_summary".into(),
            serde_json::json!(format!(
                "引擎与协议回合失同步（引擎 {engine_turn} / 协议 {protocol_round}），本局军师停发——错过的回合效果已缺失，继续推演只会放大偏差"
            )),
        );
    }
    v.to_string()
}

/// ADR-459 P2-1：当前决策点是否依赖未被协议真值覆盖的技能回合态（冷却/蓄力）。
///
/// **只看我方（`home_side_idx`，缺省 0）当前出战且可战精灵**——协议 `skillRuntime`
/// 只在己方视角可观测：己方回合观测（131a）creature 动态栏带完整 SkillState 与 `state.f35`；
/// 敌方动态栏只下发已揭示子集、`state` 恒 0（或空）且常态缺 `f35`（ADR-349 §4 +
/// 2026-12-23 实机复验）。敌方冷却/蓄力继续由引擎规则从公开施放推演，不纳入本门禁
/// （否则敌方一有冷却就误停发；缺口登记见数据债台账）。
///
/// - 无技能回合态观测（`observed=false`）且引擎存在正冷却/蓄力 ⇒ 对应字段缺失；
/// - 观测到但字段/映射不完整（`cooldown_missing` / `charging_missing`）⇒ 对应字段缺失。
///
/// **不随回合号追平清除**：只有后续真值观测真正覆盖对应字段才会改变状态。
/// 返回值顺序稳定（先冷却后蓄力），供 `missingFields` 机读与文案消费。
pub fn runtime_missing_fields(
    state: &BattleState,
    runtime: &battle_core::protocol_apply::RuntimeTruthTable,
) -> Vec<&'static str> {
    let mut missing: Vec<&'static str> = Vec::new();
    let side_idx = state.home_side_idx.unwrap_or(0).min(1);
    let Some(side) = state.sides.get(side_idx) else {
        return missing;
    };
    let Some(pet) = side.pets.get(side.current_idx) else {
        return missing;
    };
    if pet.fainted || pet.is_placeholder {
        return missing;
    }
    let rt = runtime
        .get(side_idx)
        .and_then(|m| m.get(&side.current_idx))
        .copied()
        .unwrap_or_default();
    let has_cd = pet.skill_cooldowns.values().any(|v| *v > 0);
    let has_charge = pet.charging_skill_index.is_some();
    if !rt.observed {
        if has_cd {
            missing.push("skill_cooldowns");
        }
        if has_charge {
            missing.push("charging_skill");
        }
    } else {
        if rt.cooldown_missing {
            missing.push("skill_cooldowns");
        }
        if rt.charging_missing {
            missing.push("charging_skill");
        }
    }
    missing
}

/// ADR-459 D3 / P2-1：`state_incomplete` 停发载荷（带机读 `missingFields`）。
///
/// 仅在存在缺失字段时返回；缺失为空 ⇒ `None`（正常继续）。与技能面/失同步停发同结构，
/// 作用域 = 当前决策点（`scope=decision` / `clearedBy=next_decision_point`），但缺口不会
/// 因为「引擎回合号追上协议」被清掉——必须由真值观测覆盖。
pub fn state_incomplete_payload(
    state: &BattleState,
    runtime: &battle_core::protocol_apply::RuntimeTruthTable,
) -> Option<String> {
    let missing = runtime_missing_fields(state, runtime);
    if missing.is_empty() {
        return None;
    }
    let mut v: serde_json::Value = serde_json::from_str(&advice_unavailable_payload(
        AdviceUnavailableReason::StateIncomplete,
        state.turn,
        None,
    ))
    .ok()?;
    if let Some(obj) = v.as_object_mut() {
        obj.insert("missingFields".into(), serde_json::json!(missing));
    }
    Some(v.to_string())
}

/// 调用方：wasm / ffi 的 `session_advice`（同源单点，L1-012）。
pub fn skill_face_uncalibrated_payload(state: &BattleState) -> Option<String> {
    let side = state.home_side_idx.unwrap_or(0).min(1);
    let Some(s) = state.sides.get(side) else {
        return None;
    };
    let Some(pet) = s.pets.get(s.current_idx) else {
        return None;
    };
    if pet.skill_face_calibrated() {
        return None;
    }
    Some(advice_unavailable_payload(
        AdviceUnavailableReason::SkillFaceUncalibrated,
        state.turn,
        Some(pet.spec.name.as_str()),
    ))
}

// ══════════════════════════════════════════════════
//  ADR-487：信念多世界宿主通道（wasm / FFI 共用单点）
// ══════════════════════════════════════════════════

/// 一次公开施放观测 → `(携带面号位, 施放技能名)`（wasm / FFI 共用单点）。
///
/// 返回 `None` = 非携带面原槽位（追加技能 / 聚能）或本回合变形技（`observed_cast_face_index`
/// 守卫，CORR-BATTLE-093 不冻结变形技）；调用方在 `execute_turn` 前写入会话观测账。
pub fn observed_cast_record(
    state: &BattleState,
    side: usize,
    slot: usize,
    skill_index: usize,
) -> Option<(usize, String)> {
    let face = battle_ai::perception::belief::world_sampler::observed_cast_face_index(
        state,
        side,
        slot,
        skill_index,
    )?;
    let name = state
        .sides
        .get(side)?
        .pets
        .get(slot)?
        .runtime_skills()
        .get(skill_index)?
        .name
        .clone();
    if name.is_empty() {
        None
    } else {
        Some((face, name))
    }
}

/// 公开观测可见性单点构建（wasm / FFI 共用）：协议名单/在场形态 + 会话观测到的公开施放
/// （`observed_skill_slots` 为**对手侧**的 `宠槽 → 号位 → 技能名` 账）。
pub fn belief_visibility_from_observations(
    state: &BattleState,
    side: usize,
    policy: battle_ai::perception::belief::BeliefVisibilityPolicy,
    observed_skill_slots: &std::collections::BTreeMap<
        usize,
        std::collections::BTreeMap<usize, String>,
    >,
) -> battle_ai::perception::belief::ObservedVisibility {
    let mut tracker = battle_ai::perception::belief::BeliefObservationTracker::new(policy);
    tracker.observe_state(state, side);
    for (slot, faces) in observed_skill_slots {
        for (face, name) in faces {
            tracker.observe_cast(*slot, *face, name);
        }
    }
    tracker.visibility()
}

/// 仅由公开状态构建可见性（无施放史时使用；显式降级由调用方留痕）。
pub fn belief_visibility_from_state(
    state: &BattleState,
    side: usize,
    policy: battle_ai::perception::belief::BeliefVisibilityPolicy,
) -> battle_ai::perception::belief::ObservedVisibility {
    let empty = std::collections::BTreeMap::new();
    belief_visibility_from_observations(state, side, policy, &empty)
}

/// ADR-487 审计锚单点（wasm / FFI 共用；DBT-AI-003 ② / DBT-AI-004 ④ 收口）。
///
/// - `rules_hash`：编译期引擎规则源码指纹（`battle_core::rules_hash::rules_hash()`；
///   恒非空，与平台/工作区 checkout 无关）；
/// - `db_hash`：宿主数据/种子库内容锚优先（`host_db_hash` 非空，如 FFI 种子库文件
///   FNV-1a64），否则取已安装信念合法域版本（`BeliefDomainStore`，过滤未知占位
///   `"unknown"`）；仍无 ⇒ 空串（显式缺失，由快照 `degradations` 的
///   `anchors:db_hash_missing` 留痕，不伪造）；
/// - `engine_rev`：边界层构建身份（wasm canary / FFI 版本+契约指纹）；
/// - `prior_version`：调用方按**实际消费**的先验包传入（未消费 = None）；
/// - `calibration_version`：当前无校准版本锚 ⇒ None。
pub fn advisor_version_anchors(
    engine_rev: &str,
    host_db_hash: Option<&str>,
    prior_version: Option<String>,
) -> battle_ai::perception::belief::VersionAnchors {
    let host_db = host_db_hash
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let domain_version = battle_ai::perception::belief::BeliefDomainStore::global()
        .snapshot()
        .map(|d| d.version.trim().to_string())
        .filter(|v| {
            !v.is_empty()
                && v != battle_ai::perception::belief::world_sampler::DOMAIN_VERSION_UNKNOWN
        });
    battle_ai::perception::belief::VersionAnchors {
        engine_rev: engine_rev.trim().to_string(),
        rules_hash: battle_core::rules_hash::rules_hash().to_string(),
        db_hash: host_db.or(domain_version).unwrap_or_default(),
        prior_version,
        calibration_version: None,
    }
}

/// 当前已安装先验包的版本锚（`<schema>:<generated_at>`；未安装 ⇒ None）。
pub fn advisor_prior_version() -> Option<String> {
    battle_ai::perception::belief::PriorStore::global()
        .snapshot()
        .map(|s| prior_version_of_bundle(&s.bundle))
}

fn prior_version_of_bundle(bundle: &battle_ai::perception::belief::PriorBundle) -> String {
    if bundle.generated_at.is_empty() {
        bundle.schema_version.clone()
    } else {
        format!("{}:{}", bundle.schema_version, bundle.generated_at)
    }
}

/// ADR-487 Batch C：为 LLM 军师上下文构建只读信念快照（wasm / FFI 共用单点）。
///
/// 只消费公开观测可见性（协议名单/在场形态 + 已揭示号位/特性 + 会话对手模型），
/// 不读取隐藏真值；快照仅作为 additive 材料进入 `LlmContextRequest.belief_snapshot`，
/// 不改变建议决策结果（D4 / observed 红线）。`revision` = ADR-474 D1 同纪元修订号
/// （会话跟踪器观测值）；`host_db_hash` 语义见 [`advisor_version_anchors`]。
pub fn advisor_context_belief_snapshot(
    state: &BattleState,
    side: usize,
    enemy_model: &battle_ai::EnemyModel,
    observed_skill_slots: &std::collections::BTreeMap<
        usize,
        std::collections::BTreeMap<usize, String>,
    >,
    observed_stat_candidates: &[battle_ai::perception::belief::ObservedSlotStatCandidates],
    policy: battle_ai::perception::belief::BeliefVisibilityPolicy,
    engine_rev: &str,
    revision: u32,
    host_db_hash: Option<&str>,
) -> battle_ai::perception::belief::BeliefSnapshot {
    let visibility = belief_visibility_from_observations(state, side, policy, observed_skill_slots);
    let decision_kind = match battle_ai::forced_switch::pending_choice(state) {
        Some((s, _)) if s == side => battle_ai::perception::belief::DecisionKind::ForcedSwitch,
        _ => battle_ai::perception::belief::DecisionKind::ActionSelection,
    };
    let anchors = advisor_version_anchors(engine_rev, host_db_hash, None);
    let input = battle_ai::perception::belief::BeliefSnapshotInput {
        state,
        side,
        decision_kind,
        revision,
        anchors: &anchors,
        visibility: &visibility,
        enemy_model: Some(enemy_model),
        team_belief: None,
        intent: None,
    };
    // ADR-478 I2 / ADR-504：并入宿主观测候选约束（空切片 = 旧行为逐字节一致）。
    battle_ai::perception::belief::build_belief_snapshot_with_stat_candidates(
        &input,
        observed_stat_candidates,
    )
}

/// 军师信念配置宿主单例（wasm / FFI 共用同一模块实现；各自进程内一份）。
fn advice_belief_config_cell(
) -> &'static std::sync::Mutex<(battle_ai::perception::belief::AdvisorBeliefHostConfig, u32)> {
    static CELL: std::sync::OnceLock<
        std::sync::Mutex<(battle_ai::perception::belief::AdvisorBeliefHostConfig, u32)>,
    > = std::sync::OnceLock::new();
    CELL.get_or_init(|| {
        std::sync::Mutex::new((
            battle_ai::perception::belief::AdvisorBeliefHostConfig::default(),
            0,
        ))
    })
}

/// 当前军师信念配置（缺省 `enabled=false`：旧单世界行为不变）。
pub fn advisor_belief_host_config() -> battle_ai::perception::belief::AdvisorBeliefHostConfig {
    advice_belief_config_cell()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .0
        .clone()
}

/// 设置军师信念配置（`advisor_belief_config/v1` JSON）；失败保留旧配置。返回配置序号。
pub fn set_advisor_belief_host_config(json: &str) -> Result<u32, String> {
    let cfg = battle_ai::perception::belief::AdvisorBeliefHostConfig::from_json(json)?;
    let mut guard = advice_belief_config_cell()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    guard.0 = cfg;
    guard.1 += 1;
    Ok(guard.1)
}

/// 当前配置 JSON（`{generation, config}`；诊断/日志用）。
pub fn advisor_belief_host_config_json() -> String {
    let guard = advice_belief_config_cell()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    serde_json::json!({ "generation": guard.1, "config": guard.0 }).to_string()
}

/// 按宿主配置构建军师作业/同步建议的信念多世界输入（wasm / FFI 共用单点）。
///
/// - `enabled = false` ⇒ `None`（旧单世界行为）；若 `visibility` 传 `Some` 也返回 `None`，
///   由调用方仅在启用时构建可见性（省开销）；
/// - `enabled = true` ⇒ `Some(setup)`：合法域 / 先验包从进程级 `BeliefDomainStore` /
///   `PriorStore` 取当前快照；缺失即传 `None`（作业按 `domain_missing` /
///   `prior_missing_uniform_learnable` 显式回退/降级，L1-019 不静默伪造）。
///
/// `engine_rev` 由边界层传入（wasm/FFI 各自的构建身份）；`revision` = ADR-474 D1 同纪元
/// 修订号（会话跟踪器观测值，写入 `AdvisorBeliefSetup.revision` → `belief_snapshot.
/// identity.revision` 与公开决策种子派生）；`host_db_hash` 语义见 [`advisor_version_anchors`]。
pub fn advisor_belief_setup(
    state: &BattleState,
    side: usize,
    enemy_model: &battle_ai::EnemyModel,
    visibility: battle_ai::perception::belief::ObservedVisibility,
    observed_stat_candidates: &[battle_ai::perception::belief::ObservedSlotStatCandidates],
    config: &battle_ai::perception::belief::AdvisorBeliefHostConfig,
    engine_rev: &str,
    revision: u32,
    host_db_hash: Option<&str>,
) -> Option<battle_ai::AdvisorBeliefSetup> {
    if !config.enabled {
        return None;
    }
    let domain = battle_ai::perception::belief::BeliefDomainStore::global().snapshot();
    let prior_snapshot = if config.use_prior {
        battle_ai::perception::belief::PriorStore::global().snapshot()
    } else {
        None
    };
    let prior = prior_snapshot.as_ref().map(|s| s.bundle.clone());
    let prior_version = prior_snapshot
        .as_ref()
        .map(|s| prior_version_of_bundle(&s.bundle));
    let anchors = advisor_version_anchors(engine_rev, host_db_hash, prior_version);
    Some(build_advisor_belief_setup(
        state,
        side,
        enemy_model,
        visibility,
        observed_stat_candidates.to_vec(),
        config,
        revision,
        anchors,
        domain,
        prior,
    ))
}

/// Worker 快照路径：沿用主窗冻结的 `engine_rev` / `calibration_version` 与修订号；
/// `db_hash` / `prior_version` 按 Worker **实际消费**的域/先验重算（若 Worker 实际
/// 装载的域/先验与主窗快照冻结值不同，锚必须描述实际采样输入，不能沿用主窗旧值——
/// 审计口径 = 实际消费）；`rules_hash` 取当前编译期指纹（同构建握手保证与主窗一致）。
/// 配置仍取 Worker 当前宿主配置，`enabled=false` ⇒ None。
pub fn advisor_belief_setup_with_anchors(
    state: &BattleState,
    side: usize,
    enemy_model: &battle_ai::EnemyModel,
    visibility: battle_ai::perception::belief::ObservedVisibility,
    observed_stat_candidates: &[battle_ai::perception::belief::ObservedSlotStatCandidates],
    config: &battle_ai::perception::belief::AdvisorBeliefHostConfig,
    revision: u32,
    snapshot_anchors: battle_ai::perception::belief::VersionAnchors,
) -> Option<battle_ai::AdvisorBeliefSetup> {
    if !config.enabled {
        return None;
    }
    let domain = battle_ai::perception::belief::BeliefDomainStore::global().snapshot();
    let prior_snapshot = if config.use_prior {
        battle_ai::perception::belief::PriorStore::global().snapshot()
    } else {
        None
    };
    let prior = prior_snapshot.as_ref().map(|s| s.bundle.clone());
    let prior_version = prior_snapshot
        .as_ref()
        .map(|s| prior_version_of_bundle(&s.bundle));
    let mut anchors =
        advisor_version_anchors(&snapshot_anchors.engine_rev, None, prior_version);
    anchors.calibration_version = snapshot_anchors.calibration_version;
    Some(build_advisor_belief_setup(
        state,
        side,
        enemy_model,
        visibility,
        observed_stat_candidates.to_vec(),
        config,
        revision,
        anchors,
        domain,
        prior,
    ))
}

#[allow(clippy::too_many_arguments)]
fn build_advisor_belief_setup(
    state: &BattleState,
    side: usize,
    enemy_model: &battle_ai::EnemyModel,
    visibility: battle_ai::perception::belief::ObservedVisibility,
    observed_stat_candidates: Vec<battle_ai::perception::belief::ObservedSlotStatCandidates>,
    config: &battle_ai::perception::belief::AdvisorBeliefHostConfig,
    revision: u32,
    anchors: battle_ai::perception::belief::VersionAnchors,
    domain: Option<std::sync::Arc<battle_ai::perception::belief::BeliefWorldDomain>>,
    prior: Option<std::sync::Arc<battle_ai::perception::belief::PriorBundle>>,
) -> battle_ai::AdvisorBeliefSetup {
    let decision_kind = match battle_ai::forced_switch::pending_choice(state) {
        Some((s, _)) if s == side => battle_ai::perception::belief::DecisionKind::ForcedSwitch,
        _ => battle_ai::perception::belief::DecisionKind::ActionSelection,
    };
    battle_ai::AdvisorBeliefSetup {
        world: config.world_config(),
        domain,
        prior,
        visibility,
        anchors,
        decision_kind,
        revision,
        enemy_model: Some(enemy_model.clone()),
        team_belief: None,
        observed_stat_candidates,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 锚单测串行锁：`BeliefDomainStore` / `PriorStore` 是进程级全局单例，
    /// 两个锚用例会装/清域，并行跑会互踩（cargo test 默认并行）。
    static ADVISOR_ANCHOR_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn state_with_my_source(source: &str) -> BattleState {
        let json = format!(
            r#"{{
                "my": {{"pets": [{{"name": "迪莫", "types": ["light"], "hp": 100,
                                  "skills": [], "skill_face_source": "{source}"}}]}},
                "enemy": {{"pets": [{{"name": "敌", "types": ["fire"], "hp": 100, "skills": []}}]}}
            }}"#
        );
        let snap: crate::snapshot::SnapBattle = serde_json::from_str(&json).expect("快照合法");
        crate::snapshot::build_state(&snap)
    }

    /// ADR-263：推测面 ⇒ 军师停发载荷（机读 reason + 人读文案）；真值面 ⇒ 正常计算。
    #[test]
    fn skill_face_uncalibrated_blocks_advice() {
        let assumed = state_with_my_source("assumed");
        let payload = skill_face_uncalibrated_payload(&assumed).expect("推测面必须停发");
        let v: serde_json::Value = serde_json::from_str(&payload).expect("载荷是 JSON");
        assert_eq!(v["state"], "unavailable");
        assert_eq!(v["reason"], "skill_face_uncalibrated");
        assert!(
            v["situation_summary"]
                .as_str()
                .unwrap_or_default()
                .contains("迪莫"),
            "文案必须点名出战宠，便于用户判断"
        );
        assert!(
            !side_skill_face_calibrated(&assumed, 0),
            "推测面 side 查询必须为 false"
        );

        let carried = state_with_my_source("carried");
        assert!(
            skill_face_uncalibrated_payload(&carried).is_none(),
            "真值面不得停发"
        );
        assert!(side_skill_face_calibrated(&carried, 0));
    }

    /// ADR-459 P2-1：冷却/蓄力真值缺口 ⇒ state_incomplete + missingFields；
    /// 回合号前进不能清缺口；只有真值覆盖才清。
    #[test]
    fn state_incomplete_payload_surfaces_missing_fields_and_not_cleared_by_turn() {
        let mut st = state_with_my_source("carried");
        st.sides[0].pets[0].skill_cooldowns.insert("撞击".to_string(), 1);
        st.sides[0].pets[0].charging_skill_index = Some(0);
        let mut table: battle_core::protocol_apply::RuntimeTruthTable = Default::default();
        let payload = state_incomplete_payload(&st, &table).expect("缺口必须停发");
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(v["state"], "unavailable");
        assert_eq!(v["reason"], "state_incomplete");
        assert_eq!(
            v["missingFields"],
            serde_json::json!(["skill_cooldowns", "charging_skill"])
        );

        // 模拟「回合号追平」：不改真值覆盖表 ⇒ 缺口仍在（禁止冒充补齐）。
        st.turn += 5;
        let still = state_incomplete_payload(&st, &table).expect("不得因回合号前进而清除");
        let v2: serde_json::Value = serde_json::from_str(&still).unwrap();
        assert_eq!(v2["missingFields"], v["missingFields"]);

        // 真值覆盖到当前出战宠（观测完整）⇒ 缺口清除。
        table[0].insert(
            0,
            battle_core::protocol_apply::SkillRuntimeTruth {
                observed: true,
                cooldown_missing: false,
                charging_missing: false,
            },
        );
        assert!(state_incomplete_payload(&st, &table).is_none());
    }

    /// 2026-12-23 实机（WIN-cand-493e6d1）：敌方回合观测（131a）动态栏只含已揭示子集且
    /// `state` 恒 0 ⇒ 敌方冷却无协议真值可重锚；门禁只看我方，不得因敌方引擎冷却误停发。
    /// 我方真值缺口仍必须停发。
    #[test]
    fn state_incomplete_ignores_enemy_side_rule_cooldowns() {
        let mut st = state_with_my_source("carried");
        let home = st.home_side_idx.unwrap_or(0);
        let enemy = 1 - home;
        let enemy_idx = st.sides[enemy].current_idx;
        st.sides[enemy].pets[enemy_idx]
            .skill_cooldowns
            .insert("撞击".to_string(), 1);
        st.sides[enemy].pets[enemy_idx].charging_skill_index = Some(0);
        let table: battle_core::protocol_apply::RuntimeTruthTable = Default::default();
        assert!(
            state_incomplete_payload(&st, &table).is_none(),
            "敌方冷却/蓄力不走协议 skillRuntime 门禁，不得误停发"
        );

        let home_idx = st.sides[home].current_idx;
        st.sides[home].pets[home_idx]
            .skill_cooldowns
            .insert("撞击".to_string(), 1);
        let payload = state_incomplete_payload(&st, &table).expect("我方缺口必须停发");
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(v["missingFields"], serde_json::json!(["skill_cooldowns"]));
    }

    /// 停发载荷必须带**机读**宠物名与回合号，UI 才能自己组句（不做中文解析）。
    #[test]
    fn unavailable_payload_carries_machine_fields() {
        let assumed = state_with_my_source("assumed");
        let payload = skill_face_uncalibrated_payload(&assumed).expect("推测面必须停发");
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(v["petName"], "迪莫");
        assert_eq!(v["turn"], assumed.turn);
        assert_eq!(v["reason"], AdviceUnavailableReason::SkillFaceUncalibrated.code());
        // 固定文案字段只允许作为过渡兼容存在：结构必须是空对象/空串（不承载决策）。
        assert_eq!(v["my_recommendation"], serde_json::json!({}));
        assert_eq!(v["risk_alert"], "");
    }

    /// 空名字不得让 `petName` 变成空串假装「已知」——显式 `null` 交给 UI 兜底文案。
    #[test]
    fn unavailable_payload_blank_name_is_null() {
        let payload = advice_unavailable_payload(
            AdviceUnavailableReason::SkillFaceUncalibrated,
            7,
            Some("   "),
        );
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert!(v["petName"].is_null(), "空白名必须 null，不得传空串");
        assert_eq!(v["turn"], 7);
    }

    /// ADR-459 D1：任何停发原因都必须有解除策略，且载荷带机读作用域 / 可重试 / 解除条件。
    /// 新增枚举变体若忘记登记策略，本测试即失败（禁止「置位后无人清除」）。
    #[test]
    fn every_reason_has_clear_policy_and_machine_fields() {
        for reason in AdviceUnavailableReason::ALL {
            assert!(!reason.cleared_by().is_empty(), "{reason:?} 缺少解除条件");
            assert!(reason.retryable(), "{reason:?} 当前均应可同局重试");
            assert_eq!(reason.scope(), AdviceScope::Decision);
            let payload = advice_unavailable_payload(reason, 3, None);
            let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
            assert_eq!(v["state"], "unavailable");
            assert_eq!(v["reason"], reason.code());
            assert_eq!(v["scope"], "decision");
            assert_eq!(v["retryable"], true);
            assert_eq!(v["clearedBy"], reason.cleared_by());
        }
    }

    /// `state_incomplete` 不得复用技能面文案（原因不同，诊断必须可区分）。
    #[test]
    fn state_incomplete_summary_is_not_skill_face_text() {
        let payload =
            advice_unavailable_payload(AdviceUnavailableReason::StateIncomplete, 5, None);
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        let s = v["situation_summary"].as_str().unwrap_or_default();
        assert!(s.contains("状态不完整"), "实际文案：{s}");
        assert!(!s.contains("技能面"), "不得把状态缺失写成技能面未校准");
    }

    fn domain_json(version: &str) -> String {
        serde_json::json!({
            "schema": "belief_domain/v1",
            "version": version,
            "forms": [{
                "form_uid": "uid-anchor-test",
                "species": "锚测试",
                "base_stats": [60, 60, 60, 60, 60, 60],
                "types": ["normal"],
                "trait_name": null,
                "learnable_skills": ["撞击"]
            }],
            "skills": [{
                "id": "撞击", "name": "撞击", "power": 40, "type": "normal",
                "category": "physical", "priority": 0, "energy_cost": 1,
                "max_hits": null, "has_additional_effects": false, "transmission": 0,
                "has_burst": false, "counter_type": "none", "is_combo": false,
                "is_interrupt": false, "is_charge_skill": false, "is_swift": false,
                "is_common": false, "qiao_bian_scope": null, "self_cooldown": 0
            }]
        })
        .to_string()
    }

    /// DBT-AI-003 ② / DBT-AI-004 ④：审计锚单点——rules_hash 恒非空且等于引擎编译期
    /// 规则指纹；db_hash 宿主种子库锚优先、已安装域版本回退（过滤 unknown）、都无则空。
    #[test]
    fn advisor_version_anchors_prefers_host_db_hash_and_populates_rules_hash() {
        let _serial = ADVISOR_ANCHOR_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let expected_rules = battle_core::rules_hash::rules_hash();
        assert_eq!(expected_rules.len(), 16);
        assert!(expected_rules.chars().all(|c| c.is_ascii_hexdigit()));

        let store = battle_ai::perception::belief::BeliefDomainStore::global();
        store.clear();
        // 无宿主锚、无域：db_hash 显式留空（不伪造）。
        let none = advisor_version_anchors("loy-test", None, None);
        assert_eq!(none.engine_rev, "loy-test");
        assert_eq!(none.rules_hash, expected_rules);
        assert!(none.db_hash.is_empty());

        // 已安装域：回退到域版本（Web 端 web-catalog:<…> / FFI domain.version）。
        store
            .install_json(&domain_json("web-catalog:anchor-test"))
            .expect("域安装成功");
        let from_domain = advisor_version_anchors("loy-test", None, Some("prior@v1".into()));
        assert_eq!(from_domain.db_hash, "web-catalog:anchor-test");
        assert_eq!(from_domain.prior_version.as_deref(), Some("prior@v1"));

        // 宿主种子库锚优先于域版本（FFI 种子库文件内容哈希）。
        let from_host = advisor_version_anchors(
            "loy-ffi",
            Some("0123456789abcdef"),
            None,
        );
        assert_eq!(from_host.db_hash, "0123456789abcdef");
        assert_eq!(from_host.rules_hash, expected_rules);

        // 空串 / 空白宿主锚不覆盖域版本。
        let blank_host = advisor_version_anchors("loy-test", Some("   "), None);
        assert_eq!(blank_host.db_hash, "web-catalog:anchor-test");

        // 域的未知占位（"unknown"）不得冒充真实数据锚。
        store
            .install_json(&domain_json(""))
            .expect("空版本域安装成功");
        let unknown_domain = advisor_version_anchors("loy-test", None, None);
        assert!(unknown_domain.db_hash.is_empty(), "unknown 域版本不得写成 db_hash");
        store.clear();
    }

    /// DBT-AI-003 ② / DBT-AI-004 ④：revision 与版本锚必须写入 `AdvisorBeliefSetup` 与
    /// LLM 上下文信念快照的 `identity`；锚齐全时快照不得出现 `anchors:*_missing` 降级。
    #[test]
    fn context_snapshot_and_setup_carry_revision_and_anchors() {
        let _serial = ADVISOR_ANCHOR_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let state = state_with_my_source("carried");
        let enemy_model = battle_ai::EnemyModel::new();
        let empty = std::collections::BTreeMap::new();
        let policy = battle_ai::perception::belief::BeliefVisibilityPolicy::ProtocolRoster;
        let snap = advisor_context_belief_snapshot(
            &state,
            0,
            &enemy_model,
            &empty,
            &[],
            policy,
            "loy-test-engine",
            3,
            Some("seedhash01234567"),
        );
        assert_eq!(snap.identity.revision, 3, "revision 写入 identity");
        assert_eq!(snap.identity.engine_rev, "loy-test-engine");
        assert_eq!(
            snap.identity.rules_hash,
            battle_core::rules_hash::rules_hash(),
            "rules_hash 写入 identity（非空）"
        );
        assert_eq!(snap.identity.db_hash, "seedhash01234567");
        assert!(
            snap.degradations.iter().all(|d| !d.starts_with("anchors:")),
            "锚齐全不得出现 anchors 缺失降级: {:?}",
            snap.degradations
        );

        let cfg = battle_ai::perception::belief::AdvisorBeliefHostConfig {
            enabled: true,
            k: 3,
            ..Default::default()
        };
        let visibility =
            belief_visibility_from_state(&state, 0, cfg.visibility_policy);
        let setup = advisor_belief_setup(
            &state,
            0,
            &enemy_model,
            visibility.clone(),
            &[],
            &cfg,
            "loy-test-engine",
            2,
            Some("seedhash01234567"),
        )
        .expect("启用配置应产出 setup");
        assert_eq!(setup.revision, 2);
        assert_eq!(setup.anchors.engine_rev, "loy-test-engine");
        assert_eq!(
            setup.anchors.rules_hash,
            battle_core::rules_hash::rules_hash()
        );
        assert_eq!(setup.anchors.db_hash, "seedhash01234567");

        // Worker 快照路径：沿用主窗 engine_rev/revision；db_hash/prior_version 按 Worker
        // 实际装载的域/先验重算（冻结锚与真实消费不一致时以实际消费为准，不沿用旧值）。
        let store = battle_ai::perception::belief::BeliefDomainStore::global();
        store.clear();
        store
            .install_json(&domain_json("worker-domain-v2"))
            .expect("Worker 域安装成功");
        let frozen_anchors = battle_ai::perception::belief::VersionAnchors {
            engine_rev: "main-window-canary".into(),
            rules_hash: "fedcba9876543210".into(),
            db_hash: "frozen-db-hash".into(),
            prior_version: Some("frozen-prior".into()),
            calibration_version: None,
        };
        let from_snap = advisor_belief_setup_with_anchors(
            &state,
            0,
            &enemy_model,
            visibility,
            &[],
            &cfg,
            4,
            frozen_anchors.clone(),
        )
        .expect("启用配置应产出 setup");
        assert_eq!(from_snap.revision, 4, "revision 沿用主窗冻结值");
        assert_eq!(
            from_snap.anchors.engine_rev, "main-window-canary",
            "构建身份沿用主窗快照"
        );
        assert_eq!(
            from_snap.anchors.rules_hash,
            battle_core::rules_hash::rules_hash(),
            "rules_hash 取当前编译期指纹"
        );
        assert_eq!(
            from_snap.anchors.db_hash, "worker-domain-v2",
            "db_hash 描述 Worker 实际消费的域（不沿用主窗冻结旧值）"
        );
        assert_eq!(
            from_snap.anchors.prior_version,
            advisor_prior_version(),
            "prior_version 描述 Worker 实际消费的先验包（不沿用主窗冻结旧值）"
        );
        assert_ne!(
            from_snap.anchors.prior_version.as_deref(),
            Some("frozen-prior"),
            "主窗冻结 prior_version 与实际消费不一致时不得沿用冻结值"
        );
        store.clear();
    }
}
