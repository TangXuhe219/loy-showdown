//! 面板真值回放闸（P3.1，2026-11-04）。
//!
//! ## 闸门职责
//!
//! 「同一份输入事实 ⇒ 同一份 PanelSnapshot」。这不是快照测试的花架子：面板的所有
//! 显示错误最终都能归到「这个字段凭什么是这个值」，把它固化成 golden 后，
//! 任何一次判定口径改动都会在 CI/本地立刻变红，而不是等实机看到怪现象。
//!
//! ## 夹具来源
//!
//! `tests/fixtures/panel_input_*.json` = 采集适配器的 `PanelInput` 输出样本：
//! - `early_battle`：开局瞬间（我方名单到齐、敌方一帧未到、回合号未观测）——
//!   专门锁「未判定 ≠ 槽 1」与「缺口必须显式」；
//! - 真实对局夹具在实机取到 `panelSnapshotJson` 后按同样格式补入（见契约 §6）。
//!
//! 更新 golden 的唯一方式：**先确认判定口径变化是有意的**（改契约 + 升版本），
//! 再改 `expected_*.json`——禁止为了让测试变绿而改断言。

use std::path::PathBuf;

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

fn load(name: &str) -> String {
    std::fs::read_to_string(fixture(name)).unwrap_or_else(|e| panic!("读取夹具失败 {name}: {e}"))
}

/// 开局瞬间：我方名单齐、敌方全空、回合未知。
#[test]
fn replay_early_battle_snapshot_is_stable() {
    let input_json = load("panel_input_early_battle.json");
    let input: protocol_wire::panel_truth::PanelInput =
        serde_json::from_str(&input_json).expect("夹具必须是合法 PanelInput");
    let snap = protocol_wire::panel_truth::build(&input);

    // 回合未知 ⇒ unknown + 原因
    assert_eq!(snap.turn.value, None);
    assert_eq!(snap.turn.reason.as_deref(), Some("turn_unavailable"));

    // 我方有协议 on_field ⇒ 出场槽确证
    assert_eq!(snap.my.active_slot.value, Some(1));
    // 敌方一名未有 ⇒ 严禁回落槽 1
    assert_eq!(snap.enemy.active_slot.value, None);
    assert_eq!(
        snap.enemy.active_slot.reason.as_deref(),
        Some("active_unconfirmed")
    );

    // 缺口必须显式登记（L1-019）：敌方 6 槽身份 + 技能面
    assert!(snap.gaps.iter().any(|g| g == "enemy:1:identity_unavailable"));
    assert!(snap.gaps.iter().any(|g| g == "my:2:skill_face_unavailable"));

    // 我方槽 1 技能面来自协议池
    assert_eq!(snap.my.slots[0].skills.value.as_ref().map(|v| v.len()), Some(4));
    assert_eq!(
        snap.my.slots[0].skills.source,
        protocol_wire::panel_truth::PanelSource::Protocol
    );
    assert_eq!(
        snap.my.slots[0].skills_kind,
        protocol_wire::panel_truth::SkillFaceKind::Pool
    );
}

/// 与 golden 文本逐一对比（结构漂移即红）。
///
/// **更新 golden**：`PANEL_GOLDEN_UPDATE=1 cargo test -p protocol-wire --test panel_truth_replay`
/// —— 只允许在「判定口径变更已评审」时使用；不允许为了让测试变绿而更新。
#[test]
fn replay_early_battle_matches_golden() {
    let input_json = load("panel_input_early_battle.json");
    let input: protocol_wire::panel_truth::PanelInput =
        serde_json::from_str(&input_json).expect("夹具必须是合法 PanelInput");
    let actual = serde_json::to_string_pretty(&protocol_wire::panel_truth::build(&input)).unwrap();
    let golden_path = fixture("panel_snapshot_early_battle.golden.json");
    if std::env::var("PANEL_GOLDEN_UPDATE").as_deref() == Ok("1") {
        std::fs::write(&golden_path, format!("{actual}\n")).expect("写入 golden 失败");
        eprintln!("已更新 golden: {}", golden_path.display());
        return;
    }
    let golden = load("panel_snapshot_early_battle.golden.json");
    assert_eq!(
        actual.trim(),
        golden.trim(),
        "PanelSnapshot 结构漂移：先确认判定口径变化是否有意（改契约/升版本），再更新 golden"
    );
}
