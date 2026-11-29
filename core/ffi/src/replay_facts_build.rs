// 对局回放事实（replay_facts/v1）构建入口 —— Android / 其它采集宿主的单一实现。
//
// 背景（2026-11-22）：生产库 battle_replay_facts 现有 28 行**全部 platform=windows**，
// Android 采集的局一条都没有 —— Android 侧既没有「逐回合累计快照 → replay_facts」的入口，
// 也没有结算上报。为守住单一实现（L1-016 / ADR-333 P2b：diff 在 Rust 单点做），
// 这里只暴露「喂累计快照」的薄壳，构建逻辑仍走 `battle_core::replay_facts`。

use serde::Deserialize;

use crate::FfiFlowError;

/// 单回合累计快照（Android 采集侧每回合收束点产出一行）。
///
/// 口径与 `battle_core::replay_facts::ReplayFacts::ingest_snapshot` 一致：
/// - `hp` = **本回合变化的槽位** `[side, slot, hp]`（给全量也正确，只是体积大）；
/// - `dead` = **截至本回合的累计阵亡** `[side, slot]`（diff 由 Rust 做，宿主不重复实现）；
/// - `side`：0 = 我方，1 = 敌方；`slot`：0..=5。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoundSnapshotInput {
    turn: i32,
    #[serde(default)]
    my_on_field: Option<u8>,
    #[serde(default)]
    enemy_on_field: Option<u8>,
    #[serde(default)]
    hp: Vec<[i64; 3]>,
    #[serde(default)]
    dead: Vec<[i64; 2]>,
}

/// 从「逐回合累计快照」构建 `replay_facts/v1` JSON。
///
/// 入参 `rounds_json` 示例：
/// `[{"turn":1,"myOnField":0,"enemyOnField":2,"hp":[[0,0,455],[1,2,120]],"dead":[[1,3]]}]`
///
/// 规则（与服务端/Windows 同口径）：
/// - 回合号非正 / 回退 / 重复 / 槽位越界 ⇒ 该条**计入 dropped 并跳过**，不静默丢弃；
/// - 空快照（无任何回合）⇒ `Err`，调用方据此跳过上传（不造空记录）；
/// - `battle_id` 为空 ⇒ `Err`（服务端必拒，提前拦住）。
#[uniffi::export]
pub fn build_replay_facts_json(
    battle_id: String,
    platform: String,
    captured_at: String,
    rounds_json: String,
) -> Result<String, FfiFlowError> {
    // 错误通道用 `FfiFlowError` 而非裸 `String`：UniFFI 0.28 只接受可抛枚举/Object
    //（lib.rs `FfiFlowError` 定义处注释即此先例；裸 `String` 会让全库绑定生成 panic）。
    // 函数名 / 入参 / 成功路径（facts JSON）零变化。
    let id = battle_id.trim();
    if id.is_empty() {
        return Err(FfiFlowError::Message(
            "battleId 为空（0x132c 未到 ⇒ 不上传）".to_string(),
        ));
    }
    let rows: Vec<RoundSnapshotInput> = serde_json::from_str(&rounds_json)
        .map_err(|e| FfiFlowError::Message(format!("roundsJson 解析失败：{e}")))?;

    let mut facts = battle_core::replay_facts::ReplayFacts::new(id, platform, captured_at);
    for row in &rows {
        let hp: Vec<(u8, u8, i32)> = row
            .hp
            .iter()
            .filter_map(|[side, slot, value]| {
                Some((u8::try_from(*side).ok()?, u8::try_from(*slot).ok()?, i32::try_from(*value).ok()?))
            })
            .collect();
        let dead: Vec<(u8, u8)> = row
            .dead
            .iter()
            .filter_map(|[side, slot]| Some((u8::try_from(*side).ok()?, u8::try_from(*slot).ok()?)))
            .collect();
        // 拒收由 builder 计数（dropped），这里不提前返回：一局里个别坏回合不该整局作废。
        let _ = facts.ingest_snapshot(row.turn, row.my_on_field, row.enemy_on_field, &hp, &dead);
    }
    if facts.is_empty() {
        return Err(FfiFlowError::Message("没有可用回合事实（不上传空回放）".to_string()));
    }
    Ok(facts.to_json())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_facts_from_cumulative_snapshots() {
        let rounds = r#"[
            {"turn":1,"myOnField":0,"enemyOnField":2,"hp":[[0,0,455],[1,2,120]],"dead":[]},
            {"turn":2,"myOnField":0,"enemyOnField":2,"hp":[[1,2,0]],"dead":[[1,2]]}
        ]"#;
        let json = build_replay_facts_json(
            "gb_123".to_string(),
            "android".to_string(),
            "2026-11-22T22:30:00+08:00".to_string(),
            rounds.to_string(),
        )
        .expect("should build");
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["schemaVer"], "replay_facts/v1");
        assert_eq!(v["battleId"], "gb_123");
        assert_eq!(v["platform"], "android");
        assert_eq!(v["dropped"], 0);
        let turns = v["turns"].as_array().unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0]["turn"], 1);
        assert_eq!(turns[0]["hp"].as_array().unwrap().len(), 2);
        // 第 2 回合新阵亡 = (1,2)；diff 由 Rust 单点做，宿主只给累计集合
        assert_eq!(turns[1]["deaths"].as_array().unwrap().len(), 1);
        assert_eq!(turns[1]["deaths"][0][0], 1);
        assert_eq!(turns[1]["deaths"][0][1], 2);
    }

    #[test]
    fn rejects_empty_battle_id_and_empty_rounds() {
        assert!(build_replay_facts_json("  ".into(), "android".into(), "t".into(), "[]".into()).is_err());
        assert!(build_replay_facts_json("gb_1".into(), "android".into(), "t".into(), "[]".into()).is_err());
    }

    #[test]
    fn bad_rounds_are_counted_not_fatal() {
        // 回合 0 = 未观测 → 计入 dropped；回合 1 正常保留
        let rounds = r#"[{"turn":0},{"turn":1,"myOnField":0}]"#;
        let json = build_replay_facts_json("gb_2".into(), "android".into(), "t".into(), rounds.into()).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["dropped"], 1);
        assert_eq!(v["turns"].as_array().unwrap().len(), 1);
    }
}
