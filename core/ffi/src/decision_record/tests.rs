//! 边界层单测：join 正确性（撞名/缺失/去重）+ 校验阻断 + 影子三态。

use super::*;

fn advice_value() -> Value {
    json!({
        "my_recommendation": {
            "best_action": "冲撞",
            "action_id": "use_skill:0",
            "win_rate": 0.54,
            "reason": "高胜率",
            "alternatives": [],
            "mixed_strategy": {"冲撞": 0.62, "猛扑": 0.38},
            "action_win_rates": {"冲撞": 0.54, "猛扑": 0.48},
            "action_ids": {"冲撞": "use_skill:0", "猛扑": "use_skill:1"},
            "long_term_win_rate": 0.52,
            "baseline_win_rate": 0.50,
            "action_win_rate_deltas": {"冲撞": 0.04, "猛扑": -0.02},
            "action_visits": {"冲撞": 812, "猛扑": 96},
            "annotations": []
        }
    })
}

fn rows_of(value: &Value) -> Vec<Value> {
    advice_rows_from_json(&value.to_string()).expect("join 不应失败")["rows"]
        .as_array()
        .expect("rows 应为数组")
        .clone()
}

#[test]
fn rows_join_by_action_id_not_label() {
    let out = advice_rows_from_json(&advice_value().to_string()).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["best_action_id"], "use_skill:0");
    assert_eq!(out["rated"], 2);
    assert_eq!(out["unjoined"], 0);

    let rows = rows_of(&advice_value());
    // 行主键是 action_id，不是展示名；按胜率降序。
    assert_eq!(rows[0]["action_id"], "use_skill:0");
    assert_eq!(rows[1]["action_id"], "use_skill:1");
    assert_eq!(rows[0]["mixed_freq"], 0.62);
    assert_eq!(rows[1]["visits"], 96);
}

#[test]
fn rows_accept_bare_recommendation() {
    // 客户端也可直接传 my_recommendation 对象。
    let bare = advice_value()["my_recommendation"].clone();
    let out = advice_rows_from_json(&bare.to_string()).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["rated"], 2);
}

#[test]
fn missing_action_ids_fails_loudly() {
    // 没有 action_ids 就无法把展示名转成主键：显式失败，绝不按名字硬凑。
    let mut value = advice_value();
    value["my_recommendation"]
        .as_object_mut()
        .unwrap()
        .remove("action_ids");
    let out = advice_rows_from_json(&value.to_string()).unwrap();
    assert_eq!(out["ok"], false);
    assert_eq!(out["reason"], "missing_action_ids");
    assert_eq!(out["rated"], 0);
}

#[test]
fn unjoined_labels_are_counted() {
    // 有胜率但缺 action_id 的标签必须可数，否则 join 残缺会被静默吞掉。
    let mut value = advice_value();
    value["my_recommendation"]["action_win_rates"]["谜之技能"] = json!(0.40);
    let out = advice_rows_from_json(&value.to_string()).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["unjoined"], 1);
    assert_eq!(out["rated"], 2);
}

#[test]
fn duplicate_action_id_keeps_higher_rate() {
    // 明/暗分支撞名时两个标签可能映射到同一 action_id：保留高胜率那条并计数。
    let mut value = advice_value();
    value["my_recommendation"]["action_win_rates"]["冲撞·暗"] = json!(0.60);
    value["my_recommendation"]["action_ids"]["冲撞·暗"] = json!("use_skill:0");
    let out = advice_rows_from_json(&value.to_string()).unwrap();
    assert_eq!(out["rated"], 2, "同一 action_id 只保留一行");
    assert_eq!(out["deduped"], 1);
    let rows = out["rows"].as_array().unwrap();
    assert_eq!(rows[0]["win_rate"], 0.60, "撞名合并保留较高胜率");
}

fn snapshot_value() -> Value {
    json!({
        "schema": battle_record::DECISION_SNAPSHOT_SCHEMA,
        "battle": {"battle_id": "b1", "source": "capture"},
        "turn": 7,
        "round_seq": 0,
        "window": "normal",
        "ts_usec": 1_700_000_000_000_000u64,
        "fact": {
            "active": {
                "my": {"name": "迪莫", "hp": 240, "hp_max": 320, "energy": 6, "source": "protocol"}
            },
            "skill_face_source": "carried"
        },
        "legal_actions": [
            {"action_id": "use_skill:0", "energy_cost": 2, "affordable": true, "skill_face_calibrated": true},
            {"action_id": "use_skill:1", "energy_cost": 2, "affordable": true, "skill_face_calibrated": true},
            {"action_id": "switch_pet:2", "energy_cost": 0, "affordable": true, "skill_face_calibrated": true}
        ],
        "legal_action_total": 3,
        "advice": {
            "issued": true,
            "best_action_id": "use_skill:0",
            "baseline_win_rate": 0.54,
            "action_win_rates": [
                {"action_id": "use_skill:0", "win_rate": 0.54, "delta": 0.0, "visits": 812, "mixed_freq": 0.62},
                {"action_id": "use_skill:1", "win_rate": 0.48, "delta": -0.06, "visits": 96, "mixed_freq": 0.38}
            ],
            "ai_grade": "Elite"
        },
        "chosen": {"action_id": "use_skill:1", "source": "human", "latency_ms": 4200},
        "stamp": {
            "engine_rev": "hash-abc",
            "data_version": "2",
            "parser_rev": "p1",
            "app_version": "1.0.32"
        }
    })
}

fn check(value: &Value) -> Value {
    serde_json::from_str(&battle_decision_snapshot_check_json(value.to_string())).unwrap()
}

#[test]
fn check_accepts_valid_snapshot_and_reports_shadow() {
    let out = check(&snapshot_value());
    assert_eq!(out["ok"], true);
    assert_eq!(out["blocking"], 0);
    assert_eq!(out["warnings"], 0);
    assert_eq!(out["shadow"]["state"], "rated");
    assert_eq!(out["shadow"]["agree"], false);
    assert!((out["shadow"]["regret"].as_f64().unwrap() - 0.06).abs() < 1e-9);
}

#[test]
fn check_blocks_silent_advice() {
    let mut value = snapshot_value();
    value["advice"]["issued"] = json!(false);
    value["advice"].as_object_mut().unwrap().remove("best_action_id");
    let out = check(&value);
    assert_eq!(out["ok"], false);
    assert_eq!(out["blocking"], 1);
    assert_eq!(out["violations"][0]["kind"], "missing_advice_reason");
    assert_eq!(out["violations"][0]["blocking"], true);
    assert_eq!(out["shadow"]["state"], "advice_absent");
}

#[test]
fn check_marks_unrated_when_chosen_not_evaluated() {
    let mut value = snapshot_value();
    value["chosen"]["action_id"] = json!("switch_pet:2");
    let out = check(&value);
    assert_eq!(out["ok"], true);
    assert_eq!(out["shadow"]["state"], "unrated");
    assert!(out["shadow"]["regret"].is_null());
}

#[test]
fn check_treats_chosen_outside_legal_as_warning() {
    let mut value = snapshot_value();
    value["chosen"]["action_id"] = json!("wait");
    let out = check(&value);
    assert_eq!(out["ok"], true, "非阻断项不得导致拒收");
    assert_eq!(out["blocking"], 0);
    assert_eq!(out["warnings"], 1);
    assert_eq!(out["violations"][0]["kind"], "chosen_not_legal");
}

#[test]
fn check_reports_unparseable_json() {
    let out: Value =
        serde_json::from_str(&battle_decision_snapshot_check_json("{not json".into())).unwrap();
    assert_eq!(out["ok"], false);
    assert!(out["error"].as_str().unwrap().starts_with("parse:"));
}

// ── P0-2b：conf id → action_id 映射 ─────────────────────────────────────────

#[test]
fn slot_match_is_exact_and_rejects_ambiguity() {
    let names = ["火焰冲击", "聚能", "愿力冲击"];
    assert_eq!(match_skill_slot(names.iter().copied(), "聚能"), Ok(1));
    assert_eq!(
        match_skill_slot(names.iter().copied(), "不存在"),
        Err("skill_not_in_face")
    );

    // 面内同名多槽：无法判定是哪个槽 ⇒ 拒绝，不取首个。
    let duplicated = ["聚能", "聚能"];
    assert_eq!(
        match_skill_slot(duplicated.iter().copied(), "聚能"),
        Err("duplicate_skill_name")
    );
}

#[test]
fn action_id_is_encoded_by_single_source() {
    let (id, candidates) = action_ids_for_slot(2, false);
    assert_eq!(id.as_deref(), Some("use_skill:2"));
    assert_eq!(candidates, vec!["use_skill:2".to_string()]);
}

#[test]
fn choice_skill_yields_candidates_not_a_verdict() {
    // 明/暗分支协议侧不可消歧：不得挑一个当答案，否则对拍会假性 rated。
    let (id, candidates) = action_ids_for_slot(1, true);
    assert!(id.is_none(), "不可消歧时不得给结论");
    assert_eq!(
        candidates,
        vec![
            "use_skill:1:light".to_string(),
            "use_skill:1:dark".to_string()
        ]
    );
}

#[test]
fn switch_action_id_is_encoded_by_single_source() {
    let out: Value = serde_json::from_str(&battle_action_id_for_switch(3)).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["action_id"], "switch_pet:3");
}

#[test]
fn skill_slot_action_id_is_encoded_by_single_source() {
    // OCR 路径只给槽位索引，客户端不得自己拼字符串（G1）。
    let out: Value = serde_json::from_str(&battle_action_id_for_skill_slot(2)).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["action_id"], "use_skill:2");
}

#[test]
fn stamp_export_carries_rust_side_versions() {
    // 采集层只能拿到 Rust 侧两项；app_version / data_version 必须由 app 层补。
    let out: Value = serde_json::from_str(&battle_decision_stamp_json()).unwrap();
    assert_eq!(out["ok"], true);
    assert!(out["engine_rev"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty()));
    assert!(out["parser_rev"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty()));
}

#[test]
fn window_is_derived_from_engine_facts_only() {
    // 终局优先于暂停：结算后即使残留 pending_switch 也不该给出可决策窗口。
    assert_eq!(window_label(true, true), "none");
    assert_eq!(window_label(true, false), "none");
    // 玩家侧阵亡补位暂停。
    assert_eq!(window_label(false, true), "forced_switch");
    // 引擎空闲：只说明「没有待决暂停」，不声明回合起点（见函数注释的边界）。
    assert_eq!(window_label(false, false), "normal");
}
