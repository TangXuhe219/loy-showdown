/// 简易随机数生成器（替代 rand crate，避免网络依赖）。
///
/// 使用 Xorshift32 算法，零外部依赖。
/// 生产构建统一从熵源取种子（P1-8）；仅单元测试构建保留固定种子以便复现。
#[derive(Debug, Clone)]
pub struct SimpleRng {
    state: u32,
}

/// 熵源计数器（叠加时间熵，避免同毫秒内连续创建同种子）。
static ENTROPY_COUNTER: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0x9E3779B97F4A7C15);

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
    /// Xorshift32 种子为 0 会锁死在 0，故最低位强制置 1。
    pub fn from_seed(seed: u32) -> Self {
        Self { state: seed | 1 }
    }

    /// P1-8：带熵源种子的 RNG（时间 + 全局计数器混合）。
    ///
    /// 每次调用获得不同随机序列（热路径决策用）。
    ///
    /// 时间源用 `web_time`（native 映射 `std::time`；wasm32 映射 `performance.now`）。
    /// 不能用 `std::time::SystemTime`：wasm32-unknown-unknown 上调用即 panic
    /// （`time not implemented on this platform`），使 Web/WASM 的 MCTS 搜索整条链路崩溃
    /// （2026-09-14 修复；对齐本 crate Cargo.toml 既有 web-time 约定与 L1-015 平台差异治理）。
    pub fn from_entropy() -> Self {
        use std::sync::atomic::Ordering;
        let t = web_time::SystemTime::now()
            .duration_since(web_time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let c = ENTROPY_COUNTER.fetch_add(0x9E3779B97F4A7C15, Ordering::Relaxed);
        let mix = (t ^ c) as u32 ^ ((t ^ c) >> 32) as u32;
        Self { state: mix | 1 }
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