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

/// ADR-487 Batch C：为 LLM 军师上下文构建只读信念快照（wasm / FFI 共用单点）。
///
/// 只消费公开观测可见性（协议名单/在场形态 + 已揭示号位/特性 + 会话对手模型），
/// 不读取隐藏真值；快照仅作为 additive 材料进入 `LlmContextRequest.belief_snapshot`，
/// 不改变建议决策结果（D4 / observed 红线）。
pub fn advisor_context_belief_snapshot(
    state: &BattleState,
    side: usize,
    enemy_model: &battle_ai::EnemyModel,
    observed_skill_slots: &std::collections::BTreeMap<
        usize,
        std::collections::BTreeMap<usize, String>,
    >,
    policy: battle_ai::perception::belief::BeliefVisibilityPolicy,
    engine_rev: &str,
) -> battle_ai::perception::belief::BeliefSnapshot {
    let visibility = belief_visibility_from_observations(state, side, policy, observed_skill_slots);
    let decision_kind = match battle_ai::forced_switch::pending_choice(state) {
        Some((s, _)) if s == side => battle_ai::perception::belief::DecisionKind::ForcedSwitch,
        _ => battle_ai::perception::belief::DecisionKind::ActionSelection,
    };
    let anchors = battle_ai::perception::belief::VersionAnchors {
        engine_rev: engine_rev.to_string(),
        rules_hash: String::new(),
        db_hash: String::new(),
        prior_version: None,
        calibration_version: None,
    };
    let input = battle_ai::perception::belief::BeliefSnapshotInput {
        state,
        side,
        decision_kind,
        revision: 0,
        anchors: &anchors,
        visibility: &visibility,
        enemy_model: Some(enemy_model),
        team_belief: None,
        intent: None,
    };
    battle_ai::perception::belief::build_belief_snapshot(&input)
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
/// `engine_rev` 由边界层传入（wasm/FFI 各自的 `build_canary` / 版本串），仅作审计锚。
pub fn advisor_belief_setup(
    state: &BattleState,
    side: usize,
    enemy_model: &battle_ai::EnemyModel,
    visibility: battle_ai::perception::belief::ObservedVisibility,
    config: &battle_ai::perception::belief::AdvisorBeliefHostConfig,
    engine_rev: &str,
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
    let prior_version = prior.as_ref().map(|b| {
        if b.generated_at.is_empty() {
            b.schema_version.clone()
        } else {
            format!("{}:{}", b.schema_version, b.generated_at)
        }
    });
    let anchors = battle_ai::perception::belief::VersionAnchors {
        engine_rev: engine_rev.to_string(),
        rules_hash: String::new(),
        db_hash: domain.as_ref().map(|d| d.version.clone()).unwrap_or_default(),
        prior_version,
        calibration_version: None,
    };
    let decision_kind = match battle_ai::forced_switch::pending_choice(state) {
        Some((s, _)) if s == side => battle_ai::perception::belief::DecisionKind::ForcedSwitch,
        _ => battle_ai::perception::belief::DecisionKind::ActionSelection,
    };
    Some(battle_ai::AdvisorBeliefSetup {
        world: config.world_config(),
        domain,
        prior,
        visibility,
        anchors,
        decision_kind,
        revision: 0,
        enemy_model: Some(enemy_model.clone()),
        team_belief: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
