/// 简易随机数生成器（替代 rand crate，避免网络依赖）。
///
/// 使用 Xorshift32 算法，零外部依赖。
/// 生产构建统一从熵源取种子（P1-8）；仅单元测试构建保留固定种子以便复现。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SimpleRng {
    state: u32,
}

/// 熵源计数器（叠加时间熵，避免同毫秒内连续创建同种子）。
static ENTROPY_COUNTER: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0x9E3779B97F4A7C15);

/// 种子 0 的替身状态。Xorshift32 的零状态是吸收态（`next_u32` 恒为 0），而 0 是调用方
/// 最容易传进来的种子（未初始化的默认值、`Default` 配置）。
const ZERO_SEED_STATE: u32 = 0x9E37_79B9;

impl SimpleRng {
    /// 生产：创建带熵源种子的 RNG（时间 + 全局计数器混合）。
    ///
    /// 用于战斗决策热路径（MCTS 搜索/rollout/平局打破等）：固定种子会让同状态
    /// 每局决策完全可复现（可背板）、ISMCTS 多 world 随机序列同源。
    #[cfg(not(test))]
    pub fn new() -> Self {
        Self::from_entropy()
    }

    /// 测试构建专用：固定种子，保证单测可复现（生产代码禁用）。
    #[cfg(test)]
    pub fn new() -> Self {
        Self { state: 0x12345678 }
    }

    /// 固定种子构造（可复现批处理用，如自对弈训练数据生成，ADR-058 AD-3）。
    ///
    /// **种子逐位保留**：只差一位的两个种子得到两条不同的随机流。唯一例外是种子 0——
    /// Xorshift32 的零状态锁死在 0，映射为固定常量 [`ZERO_SEED_STATE`]（可复现）。
    ///
    /// 2026-12-07 之前这里是 `seed | 1`：最低位被丢掉，`2k` 与 `2k+1` 同流。只差最低位的
    /// 两个派生种子（相邻决策点、相邻对局）因此共享同一条随机流，靠调用方各自规避。
    /// **兼容性**：奇数种子的随机流逐位不变；偶数种子（含派生后为偶数的）自此换流，
    /// 此前落盘的种子态结果要复现须回到这次修改之前的代码。
    pub fn from_seed(seed: u32) -> Self {
        Self {
            state: if seed == 0 { ZERO_SEED_STATE } else { seed },
        }
    }

    /// P1-8：带熵源种子的 RNG（时间 + 全局计数器混合）。
    ///
    /// 每次调用获得不同随机序列（热路径决策用）。
    ///
    /// 时间源用 `web_time`（native 映射 `std::time`；wasm32 映射 `performance.now`）。
    /// 不能用 `std::time::SystemTime`：wasm32-unknown-unknown 上调用即 panic
    /// （`time not implemented on this platform`），使 Web/WASM 的 MCTS 搜索整条链路崩溃
    /// （2026-09-14 修复；对齐本 crate Cargo.toml 既有 web-time 约定与 L1-015 平台差异治理）。
    ///
    /// 零保护走 [`Self::from_seed`]（混合值恰为 0 时换成固定非零状态）。2026-12-07 之前这里
    /// 是 `mix | 1`：同一混合值的奇偶两个版本被压成同一个状态；现在混合值逐位进入状态。
    /// 熵路径没有复现契约，这一变化不影响任何既有承诺。
    pub fn from_entropy() -> Self {
        use std::sync::atomic::Ordering;
        let t = web_time::SystemTime::now()
            .duration_since(web_time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let c = ENTROPY_COUNTER.fetch_add(0x9E3779B97F4A7C15, Ordering::Relaxed);
        let mix = (t ^ c) as u32 ^ ((t ^ c) >> 32) as u32;
        Self::from_seed(mix)
    }

    pub fn next_u32(&mut self) -> u32 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.state = x;
        x
    }

    pub fn next_f64(&mut self) -> f64 {
        self.next_u32() as f64 / u32::MAX as f64
    }

    pub fn gen_range(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.next_f64()
    }

    pub fn gen_index(&mut self, len: usize) -> usize {
        if len == 0 {
            return 0;
        }
        (self.next_u32() as usize) % len
    }
}

impl Default for SimpleRng {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 独立于实现手算的 Xorshift32 参考步（Marsaglia 2003 的 13 / 17 / 5 三元组）。
    fn reference_step(x: u32) -> u32 {
        let mut x = x;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        x
    }

    /// `from_seed` 不得改动种子的任何一位：输出 = 从种子本身出发的 Xorshift32 序列。
    /// 字面量由实现之外的脚本单独算出（防止实现与用例同错）。
    #[test]
    fn from_seed_keeps_every_bit_of_the_seed() {
        let mut odd = SimpleRng::from_seed(7);
        assert_eq!(
            [odd.next_u32(), odd.next_u32(), odd.next_u32(), odd.next_u32()],
            [0x001C_E0E7, 0x1C09_9207, 0xE765_C143, 0xB6FC_5245]
        );
        let mut even = SimpleRng::from_seed(8);
        assert_eq!(
            [even.next_u32(), even.next_u32(), even.next_u32(), even.next_u32()],
            [0x0021_0108, 0x2002_3008, 0xA663_6229, 0x8EE2_C07A]
        );
        for seed in [1u32, 2, 3, 0x1234_5678, u32::MAX - 1, u32::MAX] {
            let mut rng = SimpleRng::from_seed(seed);
            let mut x = seed;
            for _ in 0..64 {
                x = reference_step(x);
                assert_eq!(rng.next_u32(), x, "种子 {seed} 的输出必须逐位等于参考序列");
            }
        }
    }

    /// 只差最低位的两个种子必须是两条不同的随机流（修复前 `2k` 与 `2k+1` 同流）。
    #[test]
    fn seeds_differing_only_in_low_bit_give_different_streams() {
        for base in [2u32, 6, 100, 1_000, 0x1234_5678, u32::MAX - 1] {
            let mut odd = SimpleRng::from_seed(base | 1);
            let mut even = SimpleRng::from_seed(base & !1);
            for _ in 0..32 {
                assert_ne!(odd.next_u32(), even.next_u32(), "种子 {} 与 {} 不得同流", base | 1, base);
            }
        }
    }

    /// 种子 0 不锁死：输出非零且可复现（两次构造同流）。
    #[test]
    fn zero_seed_does_not_lock_up_and_is_reproducible() {
        let mut a = SimpleRng::from_seed(0);
        let mut b = SimpleRng::from_seed(0);
        let mut zeros = 0usize;
        for _ in 0..4096 {
            let (x, y) = (a.next_u32(), b.next_u32());
            assert_eq!(x, y, "种子 0 的替身状态是常量，必须可复现");
            zeros += usize::from(x == 0);
        }
        // 零状态是吸收态：只要出现一次 0，之后恒为 0。前 4096 步全非零即排除锁死。
        assert_eq!(zeros, 0, "种子 0 的替身状态非零，前 4096 步不得回到吸收态 0");
        // 替身状态本身是一个普通种子：`from_seed(0)` 与 `from_seed(ZERO_SEED_STATE)` 同流。
        assert_eq!(SimpleRng::from_seed(0).state, ZERO_SEED_STATE);
        assert_eq!(SimpleRng::from_seed(0), SimpleRng::from_seed(ZERO_SEED_STATE));
    }

    /// 不同种子互不同流（0 的替身除外），覆盖 u32 两端。
    #[test]
    fn distinct_seeds_give_distinct_streams() {
        let seeds = [1u32, 2, 3, 0x9E37_79B8, 0x9E37_79BA, u32::MAX];
        for (i, &s) in seeds.iter().enumerate() {
            for &t in &seeds[i + 1..] {
                let (mut a, mut b) = (SimpleRng::from_seed(s), SimpleRng::from_seed(t));
                assert_ne!(a.next_u32(), b.next_u32(), "种子 {s} 与 {t} 不得同流");
            }
        }
    }
}