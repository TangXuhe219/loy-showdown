//! 对局种子驱动的随机抽取（CORR-BATTLE-001 修订版，2026-10-05 用户裁定）。
//!
//! ## 裁定与演进
//! - v1（墙钟）：`web_time` 纳秒取模——跨运行不可复现，ADR-058 实测捕获后废弃；
//! - v2（状态哈希，本次修订对象）：`回合号 + 实例 ID` 熵源——**局内可知量，
//!   先后手/抽取结果完全可推算，对玩家不是随机**。用户 2026-10-05 裁定：引擎需要
//!   真实随机对齐游戏；v2 的根因是盲参考 Dart 时以「测试确定性」为由的私改
//!   （Dart 原生 `Random().nextBool()` 本就是真随机）——**伪随机有什么用？
//!   它唯一正当形态 = 可注入种子的复现通道，而不是可推算的固定哈希**；
//! - v3（本版，对局种子）：唯一保密熵源 = `BattleState.rng_seed`（绑定层播种——
//!   实战真实随机、测试/自对弈/黄金回放固定种子）。turn / 实例 ID 降级为
//!   **分流盐**（区分回合与精灵，不承担随机性）；同种子重放逐位一致
//!   （ADR-058 数据链保持），不同种子不可推算（对齐游戏）。
//!
//! 站点盐每抽取点唯一；同回合多次抽取（循环计数 / 技能槽位等）须把变化量
//! 混入盐，否则会取到相同结果（v2 口径不变）。

use crate::models::battle_state::BattleState;

/// splitmix64 终混（扩散低位，保证不同盐的取点分布均匀）。
fn splitmix64(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// 对局种子驱动的抽取种子（v3）。
///
/// - 保密熵源：`state.rng_seed`（绑定层播种；实战真实随机，回放/测试固定值）
/// - 分流盐：`state.turn` + 双方当前出战 `instance_id` + [salt]
///   （区分回合/精灵/站点——不承担随机性，rng_seed 承担）
/// - 同种子同状态同盐 ⇒ 同结果（复现通道）；种子未知 ⇒ 不可推算（真随机语义）
/// - [salt]：站点常量；同回合多次抽取混入变化量（如 `SALT ^ (i as u64)`）
pub fn mix_seed(state: &BattleState, salt: u64) -> u64 {
    let inst = |side: usize| -> u64 {
        state
            .sides
            .get(side)
            .and_then(|s| s.pets.get(s.current_idx))
            .map(|p| p.instance_id as u64)
            .unwrap_or(0)
    };
    let z = state
        .rng_seed
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add((state.turn as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9))
        .wrapping_add(inst(0))
        .wrapping_add(inst(1).wrapping_mul(0x9E37_79B9_7F4A_7C15))
        .wrapping_add(salt.wrapping_mul(0x94D0_49BB_1331_11EB));
    splitmix64(z)
}

/// 从 `[0, len)` 确定性取一索引（len = 0 返回 0）。
pub fn pick_index(state: &BattleState, salt: u64, len: usize) -> usize {
    if len == 0 {
        return 0;
    }
    (mix_seed(state, salt) % len as u64) as usize
}

/// 无状态取点（供拿不到 `&BattleState` 的纯函数：调用点先 `mix_seed` 再传入）。
pub fn pick_index_from_seed(seed: u64, len: usize) -> usize {
    if len == 0 {
        return 0;
    }
    (seed % len as u64) as usize
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_state::BattleState;

    /// v3 核心语义（2026-10-05 真随机改造）：同种子同状态同盐 ⇒ 同结果（复现通道）；
    /// 种子不同 ⇒ 结果分歧（保密熵源——实战不可推算）；缺省 0 = 确定性（旧快照兼容）。
    #[test]
    fn v3_seed_semantics() {
        let mut a = BattleState::default();
        let mut b = BattleState::default();
        a.rng_seed = 0xDEAD_BEEF_CAFE_1234;
        b.rng_seed = 0x0123_4567_89AB_CDEF;
        // 同种子复现
        assert_eq!(mix_seed(&a, 42), mix_seed(&a, 42));
        // 异种子分歧（单 bit 抽取面：连续多盐至少一个不同——概率性断言的确定性化）
        let mut diff = 0;
        for salt in 0..64u64 {
            if mix_seed(&a, salt) != mix_seed(&b, salt) {
                diff += 1;
            }
        }
        assert!(diff >= 60, "异种子 64 盐抽取应几乎全分歧，实际 {diff}");
        // 缺省 0 确定性（等价固定种子，非随机）
        let c = BattleState::default();
        assert_eq!(mix_seed(&c, 7), mix_seed(&c, 7));
    }

    use super::*;

    #[test]
    fn same_state_same_salt_same_seed() {
        let state = BattleState::default();
        assert_eq!(mix_seed(&state, 7), mix_seed(&state, 7));
        assert_ne!(mix_seed(&state, 7), mix_seed(&state, 8), "不同站点盐必须分流");
    }

    #[test]
    fn seed_changes_with_turn() {
        let mut state = BattleState::default();
        let s1 = mix_seed(&state, 3);
        state.turn += 1;
        let s2 = mix_seed(&state, 3);
        assert_ne!(s1, s2);
    }

    #[test]
    fn pick_index_in_range_and_varies_with_salt() {
        let state = BattleState::default();
        for salt in 0..64u64 {
            let idx = pick_index(&state, salt, 5);
            assert!(idx < 5);
        }
        // 同站点混入循环序号（盐 ^ i）应铺开取值
        let hits: std::collections::HashSet<usize> =
            (0..16u64).map(|i| pick_index(&state, 0xA0 ^ i, 5)).collect();
        assert!(hits.len() >= 3, "16 次抽取只命中 {} 个桶", hits.len());
    }

    #[test]
    fn empty_len_safe() {
        let state = BattleState::default();
        assert_eq!(pick_index(&state, 1, 0), 0);
        assert_eq!(pick_index_from_seed(42, 0), 0);
    }
}
