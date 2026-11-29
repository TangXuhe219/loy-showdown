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
}

impl AdviceUnavailableReason {
    /// 稳定机读码（改名 = 契约破坏，两端文案键同步改）。
    pub fn code(self) -> &'static str {
        match self {
            Self::SkillFaceUncalibrated => "skill_face_uncalibrated",
            Self::EngineDesync => "engine_desync",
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
    serde_json::json!({
        "state": ADVICE_STATE_UNAVAILABLE,
        "reason": reason.code(),
        "turn": turn,
        // 机读字段：UI 自行组句（含 i18n），核心不产中文（L1-007）。
        "petName": name,
        "situation_summary": format!(
            "技能面未校准（{}）：引擎尚未确认该宠的携带技能（协议/带入/视觉面未落地），军师已停发——不推荐未携带技能",
            name.unwrap_or("我方出战宠")
        ),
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
}
