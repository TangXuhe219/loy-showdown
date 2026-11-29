//! `panel_truth_state` —— 面板呈现真值的桌面适配层（P2.3c，2026-11-04）。
//!
//! 职责单一（L1-002）：把 `BattleTruth` 的只读快照**折算成 `PanelInput`**，交给
//! `protocol-wire::panel_truth::build` 产出 `PanelSnapshot`。判定/缺口标注全在 core，
//! 本文件只做字段搬运（与 Android 的 `PanelTruthAdapter.kt` 同契约、不同源）。
//!
//! 与 Android 的差异（已登记，CORR-GOV-004）：Android 事实来自采集探针
//! （roster/creature/skillPools/liveHp）；桌面事实来自 `BattleTruth`（证据仲裁后的
//! roster/active/hp/skillFaces）。**输出契约完全一致**（`panel_snapshot/v2`，
//! ADR-351 P2；本适配层尚未装配 v2 新输入 ⇒ 对应字段出 unknown + 原因，P3 迁移批接入）。
//!
//! ## v1 已知缺口
//!
//! `SkillFace.ids` 只有技能 id、没有名字；桌面 id→名字表在 TS 侧维护，Rust 适配器
//! 拿不到 ⇒ 本版 `skills` 传空、`skillsKind=none`，快照会在 `gaps` 里如实登记
//! `skill_face_unavailable`（L1-019：宁可标未知，也不拿 id 冒充名字）。

use serde_json::Value;

use protocol_wire::panel_truth::{build, PanelInput, SkillFaceKind, SlotFact};

/// 取当前 BattleTruth 快照并折算成 PanelSnapshot（只读；无会话 ⇒ 空快照语义）。
pub fn panel_snapshot_from_truth() -> String {
    let truth_json = match crate::battle_truth_state::snapshot_json() {
        Some(j) => j,
        None => return "{}".to_string(),
    };
    let Ok(root) = serde_json::from_str::<Value>(&truth_json) else {
        return "{}".to_string();
    };
    let input = build_input(&root);
    match serde_json::to_string(&build(&input)) {
        Ok(s) => s,
        Err(_) => "{}".to_string(),
    }
}

/// TS 消费端：面板呈现真值快照（`panel_snapshot/v2`，ADR-351 P2）。
///
/// 与 Android `panel_snapshot_json` 同一契约（v1 契约文档 + ADR-351 表B 扩展）：
/// 每字段 `{value, source, reason}` 三态；UI 只渲染、不再合并各源。
/// 无对局 / 锁失败 ⇒ `{}`（消费端按「模型不可用」处理，不回落裸 OCR）。
#[tauri::command]
pub async fn assistant_panel_snapshot() -> Result<String, String> {
    Ok(panel_snapshot_from_truth())
}

/// 快照 JSON → `PanelInput`（纯映射，无判定）。
fn build_input(root: &Value) -> PanelInput {
    let epoch = root.get("epoch").and_then(Value::as_u64).unwrap_or(0);
    let turn = root.get("currentTurn").and_then(Value::as_u64).map(|v| v as u32);

    // roster 行按 side 分桶（side 缺失 = 归属未定，跳过——不猜）
    let mut my: Vec<SlotFact> = Vec::new();
    let mut enemy: Vec<SlotFact> = Vec::new();
    if let Some(rows) = root.get("roster").and_then(Value::as_array) {
        for row in rows {
            let side = row.get("side").and_then(Value::as_str).unwrap_or("");
            let name = row.get("name").and_then(Value::as_str).unwrap_or("");
            if name.is_empty() || side.is_empty() {
                continue;
            }
            let mut fact = SlotFact::new((0u8).max(1)); // slot 由位置重编
            fact.name = Some(name.to_string());
            fact.form_uid = row
                .get("form")
                .and_then(Value::as_str)
                .filter(|f| !f.is_empty())
                .map(str::to_string);
            match side {
                "my" => my.push(fact),
                "enemy" => enemy.push(fact),
                _ => {}
            }
        }
    }
    // 槽号 = 名单序 1..n（协议 roster 插入序即槽序；超出 6 截断）
    for (i, f) in my.iter_mut().enumerate() {
        f.slot = (i + 1) as u8;
    }
    for (i, f) in enemy.iter_mut().enumerate() {
        f.slot = (i + 1) as u8;
    }
    my.truncate(6);
    enemy.truncate(6);

    // 出场位：只认 active.confirmed（未确认 ⇒ 全部保持 None + gap）
    apply_active(&mut my, root, "my");
    apply_active(&mut enemy, root, "enemy");

    // HP：按名字对齐（快照是 (side, pet, hp, hpMax) 行）
    if let Some(rows) = root.get("hp").and_then(Value::as_array) {
        for row in rows {
            let side = row.get("side").and_then(Value::as_str).unwrap_or("");
            let pet = row.get("pet").and_then(Value::as_str).unwrap_or("");
            let bucket = match side {
                "my" => &mut my,
                "enemy" => &mut enemy,
                _ => continue,
            };
            if let Some(fact) = bucket.iter_mut().find(|f| f.name.as_deref() == Some(pet)) {
                fact.hp = row.get("hp").and_then(Value::as_i64);
                fact.hp_max = row.get("hpMax").and_then(Value::as_i64).filter(|v| *v > 0);
            }
        }
    }

    // `focus`（用户钉选焦点槽）是**交互层事实**，本函数只从协议快照投影字段，
    // 拿不到用户的钉选状态 ⇒ 显式 None（跟随场上），由交互层另行覆盖。
    // v2 输入（speed/damage/rounds/advisor 等，ADR-351 表B）本投影尚无来源 ⇒
    // 保持默认缺省（P3 迁移批接入），快照对应字段出 unknown + 原因（L1-019）。
    PanelInput {
        epoch,
        turn,
        engine_active: false,
        my,
        enemy,
        focus: None,
        ..Default::default()
    }
}

/// 出场槽写入：`active[side].confirmed == true` 且 pet 名命中 ⇒ 该槽 `on_field=true`。
fn apply_active(facts: &mut [SlotFact], root: &Value, side: &str) {
    let Some(active) = root.get("active").and_then(|a| a.get(side)) else {
        return;
    };
    if active.get("confirmed").and_then(Value::as_bool) != Some(true) {
        return; // 未确认 ⇒ 保持 None（不猜）
    }
    let Some(pet) = active.get("pet").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return;
    };
    if let Some(fact) = facts.iter_mut().find(|f| f.name.as_deref() == Some(pet)) {
        fact.on_field = Some(true);
        fact.skills_kind = SkillFaceKind::None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roster_and_active_map_into_slots_without_guessing() {
        let root: Value = serde_json::from_str(
            r#"{
              "epoch": 3,
              "roster": [
                {"name":"迪莫","side":"my"},
                {"name":"花衣蝶","side":"enemy"},
                {"name":"无名","form":""}
              ],
              "active": {
                "my": {"pet":"迪莫","confirmed":true,"source":"protocol"},
                "enemy": {"pet":"花衣蝶","confirmed":false,"source":"none"}
              },
              "hp": [
                {"side":"my","pet":"迪莫","hp":300,"hpMax":400}
              ],
              "currentTurn": 5,
              "turns": [],
              "deaths": [],
              "skillFaces": []
            }"#,
        )
        .unwrap();
        let input = build_input(&root);
        assert_eq!(input.epoch, 3);
        assert_eq!(input.turn, Some(5));
        assert_eq!(input.my.len(), 1, "side 缺失的行必须丢弃（不猜归属）");
        assert_eq!(input.enemy.len(), 1);
        assert_eq!(input.my[0].on_field, Some(true));
        assert_eq!(input.my[0].hp, Some(300));
        assert_eq!(
            input.enemy[0].on_field, None,
            "confirmed=false ⇒ 未判定，不得标 false 也不得标 true"
        );

        let snap = build(&input);
        assert_eq!(snap.my.active_slot.value, Some(1));
        assert_eq!(snap.enemy.active_slot.value, None);
        assert!(snap.gaps.iter().any(|g| g == "enemy:active_unconfirmed"));
        assert!(snap.gaps.iter().any(|g| g == "my:1:skill_face_unavailable"));
    }

    #[test]
    fn empty_snapshot_never_returns_fake_values() {
        let root = serde_json::json!({"epoch": 0, "roster": [], "active": {"my": {}, "enemy": {}}});
        let input = build_input(&root);
        let snap = build(&input);
        assert_eq!(snap.turn.value, None);
        assert!(snap.my.slots.is_empty());
        assert!(snap.gaps.iter().any(|g| g == "turn_unavailable"));
    }
}
