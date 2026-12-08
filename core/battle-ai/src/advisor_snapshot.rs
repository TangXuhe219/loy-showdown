//! ADR-460 P2：军师会话的无损快照（主窗 → 搜索 Worker 的跨实例通道）。
//!
//! 为什么是二进制：`BattleState` 里有结构体键的 map（如 `HashMap<BuffKey, _>`），JSON 的
//! 键只能是字符串，走 JSON 必然丢类型；postcard 是 serde 的规范二进制编解码（ADR-460
//! D3.6）。展示用的 `state_to_json` 单点导出不受影响（两个用途，见 `battle_state.rs` 的注释）。
//!
//! **无损判据是语义级，不是字节级**（对 ADR-460 §3 P2 验收的修正，2026-12-08）：
//! `BattleState` / `EnemyModel` 含 `HashMap` / `HashSet`，serde 按迭代序序列化，而
//! 迭代序跨实例随机 ⇒ 同一份快照两次编码的字节序可以不同。据此验收改为三条可判的：
//! ① `state_fingerprint` 相等（该函数已对 map 排序，本身与迭代序无关）；② 决策点种子
//! 相等（`decision_seed` 只依赖状态）；③ **作业级等价**——两侧各开作业、同种子推进相同
//! 迭代数，进度逐字段相等（这才直接影响「Worker 与主线程结果一致」，也顺带检验搜索
//! 路径不依赖 map 迭代序）。传输侧的字节序差异无害：每次编码自洽，解码按长度+键值读。
//!
//! 通道语义（D3.5）：主窗仍是引擎会话的唯一所有者；每个决策点向 Worker 发一份本快照，
//! Worker 只读、永不回写。**种子不在快照里**：`decision_seed(&state)` 从状态确定性派生，
//! 两侧各自派生必然一致——「Worker 内 step 与主线程同种子 step 结果相等」的根据。
//!
//! 版本错位的防线：启动握手先比对 wasm 内嵌构建标识（`build_canary`），不一致停发
//! （`engine_version_mismatch`）；解码本身还有一道兜底——postcard 拒绝尾部多余字节，
//! 结构漂移大概率直接解码失败而不是静默错读。

use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};

use crate::enemy_model::EnemyModel;

/// 主窗导出 / Worker 导入的决策点搜索快照（全部字段纯数据，可无损往返）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdvisorSessionSnapshot {
    pub state: BattleState,
    pub enemy_model: EnemyModel,
    /// 军师机体档。P2-2 删时间项后会换成机体配置；先保持与作业表 (`AdvisorJob`) 一致。
    pub ai_grade: String,
    /// 曝光快照：`[侧 0..2][宠槽 0..9][技能槽 0..4]`（与 `SessionState.reveals` 同构）。
    pub reveals: [[[bool; 4]; 9]; 2],
}

/// 编码（postcard 规范二进制；默认特性 `alloc` 下的 `to_allocvec`）。
pub fn encode_snapshot(s: &AdvisorSessionSnapshot) -> Result<Vec<u8>, postcard::Error> {
    postcard::to_allocvec(s)
}

/// 解码错误。postcard 的 `from_bytes` 会**容忍**尾部多余字节（只取前缀），这里显式收紧：
/// `TrailingBytes` = 解码成功但字节没用完（版本错位的兜底信号，见模块注释）。
#[derive(Debug)]
pub enum SnapshotDecodeError {
    Postcard(postcard::Error),
    TrailingBytes(usize),
}

impl std::fmt::Display for SnapshotDecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Postcard(e) => write!(f, "快照解码失败：{e}"),
            Self::TrailingBytes(n) => write!(f, "快照字节有 {n} 字节剩余（版本错位？）"),
        }
    }
}

/// 解码。坏字节 / 截断 / 尾部多余字节 ⇒ `Err`；调用方停发并按 `engine_version_mismatch`
/// 口径处理（正常情况下握手先拦住版本错位，这里是兜底）。
pub fn decode_snapshot(
    bytes: &[u8],
) -> Result<AdvisorSessionSnapshot, SnapshotDecodeError> {
    let (snap, rest) =
        postcard::take_from_bytes(bytes).map_err(SnapshotDecodeError::Postcard)?;
    if !rest.is_empty() {
        return Err(SnapshotDecodeError::TrailingBytes(rest.len()));
    }
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::battle_advisor::decision_seed;
    use crate::deep_advisor::state_fingerprint;
    use crate::enemy_model::EnemyActionKind;

    /// 用真实的 `SnapBattle → build_state` 路径构造状态（技能池 / 六维 / 首发索引都齐），
    /// 不手搓字段——快照的损失风险恰恰在嵌套集合上。
    fn rich_state() -> BattleState {
        let snap_json = r#"{
            "my": { "pets": [
                { "name": "乌拉塔", "types": ["dark"], "hp": 493, "energy": 10, "energy_cap": 10,
                  "attack": 300, "magic_attack": 150, "defense": 200, "magic_defense": 150, "speed": 120,
                  "skills": [
                    { "name": "暗突袭", "power": 70, "type": "dark", "category": "physical", "priority": 0, "energy_cost": 2 },
                    { "name": "夜幕", "power": 0, "type": "dark", "category": "status", "priority": 0, "energy_cost": 0 }
                  ] },
                { "name": "岩甲兽", "types": ["ground"], "hp": 560, "energy": 10, "energy_cap": 10,
                  "attack": 240, "magic_attack": 120, "defense": 260, "magic_defense": 200, "speed": 85,
                  "skills": [ { "name": "岩崩", "power": 75, "type": "ground", "category": "physical", "priority": 0, "energy_cost": 2 } ] }
            ] },
            "enemy": { "pets": [
                { "name": "雷霆狮", "types": ["electric"], "hp": 445, "energy": 10, "energy_cap": 10,
                  "attack": 280, "magic_attack": 170, "defense": 170, "magic_defense": 150, "speed": 155,
                  "skills": [
                    { "name": "雷霆万钧", "power": 80, "type": "electric", "category": "physical", "priority": 0, "energy_cost": 3 },
                    { "name": "电光石火", "power": 40, "type": "electric", "category": "physical", "priority": 1, "energy_cost": 1 }
                  ] }
            ] },
            "rng_seed": 460
        }"#;
        let snap: boundary_common::snapshot::SnapBattle =
            serde_json::from_str(snap_json).expect("夹具快照可解析");
        boundary_common::snapshot::build_state(&snap)
    }

    fn fixture() -> AdvisorSessionSnapshot {
        let mut enemy_model = EnemyModel::new();
        enemy_model.observe_kind(EnemyActionKind::Attack, "雷霆万钧".to_string());
        enemy_model.observe_kind(EnemyActionKind::Switch, "换上·迪莫".to_string());
        let mut reveals = [[[false; 4]; 9]; 2];
        reveals[0][0][0] = true;
        reveals[1][2][3] = true;
        AdvisorSessionSnapshot {
            state: rich_state(),
            enemy_model,
            ai_grade: "Standard".to_string(),
            reveals,
        }
    }

    /// round-trip 三连：状态指纹相等 + 决策点种子相等 + 关键字段逐一相等（语义无损，
    /// 见模块注释——字节级判据对含 HashMap 的结构不成立也不必要）。
    #[test]
    fn snapshot_round_trip_is_lossless() {
        let s = fixture();
        let bytes = encode_snapshot(&s).expect("编码成功");
        let back = decode_snapshot(&bytes).expect("解码成功");
        assert_eq!(
            state_fingerprint(&s.state),
            state_fingerprint(&back.state),
            "状态指纹相等"
        );
        assert_eq!(decision_seed(&s.state), decision_seed(&back.state), "决策点种子相等");
        assert_eq!(back.enemy_model.observed_turns(), 2, "敌方模型历史无损");
        assert_eq!(back.enemy_model.posterior(), s.enemy_model.posterior(), "敌方模型后验无损");
        assert_eq!(back.reveals[1][2][3], true, "曝光快照无损");
        assert_eq!(back.ai_grade, "Standard");
        // 幂等：再走一遍编码→解码，指纹仍相等。
        let bytes2 = encode_snapshot(&back).expect("再编码成功");
        let back2 = decode_snapshot(&bytes2).expect("再解码成功");
        assert_eq!(state_fingerprint(&back.state), state_fingerprint(&back2.state));
        assert_eq!(decision_seed(&back.state), decision_seed(&back2.state));
    }

    /// 作业级等价：原状态与往返状态各开一个作业（同种子、同测试机体），推进相同迭代数，
    /// 进度 JSON 逐字段相等——Worker 通道真正需要的性质；同时检验搜索路径不依赖
    /// map 迭代序（两个同内容不同序的 HashMap 实例走同一搜索）。
    #[test]
    fn snapshot_round_trip_opens_identical_jobs() {
        let s = fixture();
        let back = decode_snapshot(&encode_snapshot(&s).expect("编码成功")).expect("解码成功");
        let seed = decision_seed(&s.state);
        assert_eq!(seed, decision_seed(&back.state));

        // 测试机体（同 advisor_search::tests::machine：随机采样 + 常数评估 + 关前置启发式），
        // 两侧各开一个作业——种子相同，推进相同迭代数，进度必须逐字段相等。
        let machine = || {
            crate::mcts_agent::MctsAgent::new(
                Box::new(crate::opponent_sampler::RandomOpponentSampler::new()),
                None,
                0,
                10,
                |_a, _t| 1.0,
            )
            .without_frontier_heuristics()
        };
        let mut job_a = crate::advisor_search::AdvisorSearchJob::open(
            machine(),
            machine(),
            &s.state,
            0,
            1,
            seed,
        );
        let mut job_b = crate::advisor_search::AdvisorSearchJob::open(
            machine(),
            machine(),
            &back.state,
            0,
            1,
            seed,
        );
        for _ in 0..5 {
            job_a.step(20);
            job_b.step(20);
        }
        let a = serde_json::to_string(&job_a.progress_out()).expect("进度 A 可序列化");
        let b = serde_json::to_string(&job_b.progress_out()).expect("进度 B 可序列化");
        assert_eq!(a, b, "同种子同迭代数的进度必须逐字段相等");
    }

    /// 同一快照两次编码：字节序可以不同（map 迭代序），但两份字节各自解码后的状态
    /// 指纹必须相等——这是「传输侧字节序差异无害」的直接证据。
    #[test]
    fn snapshot_encoding_order_does_not_matter_semantically() {
        let bytes_a = encode_snapshot(&fixture()).expect("编码 A");
        let bytes_b = encode_snapshot(&fixture()).expect("编码 B");
        assert!(!bytes_a.is_empty());
        let a = decode_snapshot(&bytes_a).expect("解码 A");
        let b = decode_snapshot(&bytes_b).expect("解码 B");
        assert_eq!(
            state_fingerprint(&a.state),
            state_fingerprint(&b.state),
            "两份字节（可能不同序）解码后的状态指纹相等"
        );
        assert_eq!(decision_seed(&a.state), decision_seed(&b.state));
    }

    /// 坏字节与「尾部多余字节」都必须解码失败（版本错位的兜底防线，见模块注释）。
    #[test]
    fn snapshot_decode_rejects_garbage_and_trailing_bytes() {
        assert!(decode_snapshot(&[0xde, 0xad, 0xbe, 0xef]).is_err(), "坏字节 ⇒ Err");
        let bytes = encode_snapshot(&fixture()).expect("编码成功");
        let mut padded = bytes.clone();
        padded.push(0x00);
        assert!(decode_snapshot(&padded).is_err(), "尾部多余字节 ⇒ Err");
    }
}
