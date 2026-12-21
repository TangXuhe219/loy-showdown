//! 对手原型层 · 偏移预算（三原型参数化；规划 `docs/规划_对手原型层_三档决策姿态与合成种群_20261016.md` §2/§3）。
//!
//! 语义：**强底盘（安全底） + 有界偏移**——
//! - 安全底 `safe(a) = min_b V(a,b)`（行 maximin：对手无论怎么打的下限保证，ADR-125「Nash 层为安全底」）；
//! - 偏移 `exploit(a) = Σ_b P̂(b)·V(a,b)`（对**对手动作模型** P̂ 的最优响应）；
//! - 合成 `blended(a) = (1−λ)·safe(a) + λ·exploit(a)`，`λ = budget × confidence × trigger`。
//!
//! 三原型 = 同一条公式的三组参数：**保守**（λ≡0，= 现成 mcts/nash 底盘）/ **激进**（budget 大、
//! `Always`）/ **均衡**（budget 小、`Confirmed`——仅当"读"确有收益（超 margin）才偏移）。
//! λ ∈ [0,1] 且为凸组合 ⇒ **偏移天然有界**（激进 ≠ 无界赌博；上界随 confidence 收缩）。
//!
//! 读源 P̂：本模块只吃分布；**朴素原型读模型** = [`greedy_softmax_dist`]（假设对手对"均匀策略的我"
//! 做软最优响应——即"对手按直觉打最优"），真画像/局内观测接入属后续批次（P-c）。
//!
//! 纯函数、零平台依赖、零 panic（L1-001 / L2-015）；矩阵 API 复用 ADR-087（L1-016）。

/// 偏移触发模式（三原型的差异点之一）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OffsetTrigger {
    /// 常开（激进型）：只要有读模型就偏移。
    Always,
    /// 确认才偏移（均衡型）：仅当"读"确有收益（`exploit_best − safe_best ≥ margin`）时。
    Confirmed,
}

/// 读源（P-c）：朴素合成读 / oracle 习惯读 / **局内观测频率读**。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ReadingSource {
    /// 二阶读（合成，无需观测）：假设对手针对我的"安全底最优行"做软最优响应。
    NaiveSoftGreedy,
    /// **oracle 读**（仅闸内实验）：把 `mass` 概率质量压在对手的**习惯动作列**上——
    /// 列下标由矩阵侧定位（口径 = 第一个技能类动作，与 `HabitualAgent` 的偏置一致）。
    /// oracle 语义 = P̂ 完美已知（**上界实验**，不代表真实收益）。
    OracleHabitual { mass: f64 },
    /// **局内观测频率读**（真读源半边之一）：按**已观测到的对手动作**在该列的频率加权，
    /// 与均匀先验按 `prior_mix` 混合（样本少 ⇒ 回退均匀——不猜，L1-019）。
    ObservedFrequencies { prior_mix: f64 },
    /// **状态条件观测频率读**（RM-AI-020 Batch 0 强 exploiter）：按当前公开状态 bucket
    ///（对手在场物种/能量 HP 分箱/回合分箱）取对应观测频率；bucket 命中样本
    /// `< min_samples` 时回退全局身份频率（仍无则均匀——L1-019 显式降级）。
    ObservedStateFrequencies { prior_mix: f64, min_samples: u32 },
}

/// 观测列 → 分布（`ObservedFrequencies` 用；纯函数）：
/// 命中列的观测计数归一化后占 `1 − prior_mix` 质量，其余均匀铺在全部列上（先验）；
/// **无命中 ⇒ 均匀**（无观测不偏移——L1-019）。
pub fn observed_column_dist(n: usize, matched: &[(usize, u32)], prior_mix: f64) -> Vec<f64> {
    if n == 0 {
        return Vec::new();
    }
    let hits: Vec<(usize, u32)> = matched
        .iter()
        .copied()
        .filter(|(col, cnt)| *col < n && *cnt > 0)
        .collect();
    let total: u64 = hits.iter().map(|(_, c)| u64::from(*c)).sum();
    if total == 0 {
        return uniform_dist(n);
    }
    let prior_mix = prior_mix.clamp(0.0, 1.0);
    let hit_mass = 1.0 - prior_mix;
    let prior = prior_mix / n as f64;
    let mut dist = vec![prior; n];
    for (col, cnt) in hits {
        dist[col] += hit_mass * (f64::from(cnt) / total as f64);
    }
    dist
}

/// 偏移策略（原型参数点）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OffsetPolicy {
    /// 偏移预算 ∈ [0,1]（0 = 纯安全底/保守；1 = 完全按读模型最优响应）。
    pub budget: f64,
    /// 触发模式。
    pub trigger: OffsetTrigger,
    /// 读模型置信度 ∈ [0,1]（λ 的**上界**——模型越不可信，偏移越小；ADR-125 安全底）。
    pub confidence: f64,
    /// `Confirmed` 模式的收益门槛（`exploit_best − safe_best` 达到才偏移）。
    pub margin: f64,
    /// 读源（P-c）。
    pub reading: ReadingSource,
}

/// 单点质量分布（oracle 读用；`mass` 压在 `col`，其余均匀；`col` 越界 ⇒ 均匀——不猜）。
pub fn point_mass_dist(n: usize, col: usize, mass: f64) -> Vec<f64> {
    if n == 0 {
        return Vec::new();
    }
    if col >= n {
        return uniform_dist(n);
    }
    let mass = mass.clamp(0.0, 1.0);
    let rest = if n > 1 {
        (1.0 - mass) / (n - 1) as f64
    } else {
        0.0
    };
    (0..n)
        .map(|j| if j == col { mass } else { rest })
        .collect()
}

impl OffsetPolicy {
    /// 激进原型（常开、大预算）。
    pub fn aggressive(confidence: f64) -> Self {
        Self {
            budget: 1.0,
            trigger: OffsetTrigger::Always,
            confidence,
            margin: 0.0,
            reading: ReadingSource::NaiveSoftGreedy,
        }
    }

    /// 均衡原型（小预算、确认才偏移）。
    pub fn balanced(confidence: f64) -> Self {
        Self {
            budget: 0.5,
            trigger: OffsetTrigger::Confirmed,
            confidence,
            margin: 0.10,
            reading: ReadingSource::NaiveSoftGreedy,
        }
    }

    /// 换读源（P-c；`OracleHabitual` 仅闸内实验）。
    pub fn with_reading(mut self, reading: ReadingSource) -> Self {
        self.reading = reading;
        self
    }

    /// 生效 λ：`budget × confidence`，`Confirmed` 且未达 margin ⇒ 0；恒落 [0,1]（凸组合 ⇒ 有界）。
    pub fn effective_lambda(&self, exploit_gain: f64) -> f64 {
        let trigger_ready = match self.trigger {
            OffsetTrigger::Always => true,
            OffsetTrigger::Confirmed => exploit_gain >= self.margin,
        };
        if !trigger_ready {
            return 0.0;
        }
        (self.budget * self.confidence).clamp(0.0, 1.0)
    }
}

/// 三值分解结果（每行一项，行序 = 矩阵行序）。
#[derive(Debug, Clone, PartialEq)]
pub struct RowBlend {
    /// 安全底：行 maximin。
    pub safe: Vec<f64>,
    /// 对 P̂ 的最优响应期望。
    pub exploit: Vec<f64>,
    /// 凸组合结果（λ 由策略给出）。
    pub blended: Vec<f64>,
    /// 生效 λ（可审计 / 留痕）。
    pub lambda: f64,
}

/// 均匀分布（无读模型时的兜底 —— λ·exploit 退化为"对均匀对手的期望"，偏移无方向性）。
pub fn uniform_dist(n: usize) -> Vec<f64> {
    if n == 0 {
        return Vec::new();
    }
    vec![1.0 / n as f64; n]
}

/// 朴素读模型（二阶读）：**对手对我"可预测动作"做软最优响应**——
/// 先取我的安全底最优行 `â = argmax_a min_b V(a,b)`（对手眼里的"我会怎么打"），
/// 再 `P̂(b) ∝ exp(−V(â,b) / τ)`（对手压我在该行的收益；τ 越小越接近硬最优）。
/// 语义说明：这是"我预计他会针对我的常规打法"——据此选**惩罚该响应**的行，才是"读"。
/// 空矩阵 / 畸形行 ⇒ 均匀分布（不猜，L1-019）。
pub fn greedy_softmax_dist(values: &[Vec<f64>], tau: f64) -> Vec<f64> {
    let n_cols = values.first().map(Vec::len).unwrap_or(0);
    if n_cols == 0 || values.is_empty() {
        return uniform_dist(n_cols);
    }
    // â = 安全底最优行（maximin；并列取最小下标——确定性）
    let mut anchor = 0usize;
    let mut anchor_safe = f64::NEG_INFINITY;
    for (i, row) in values.iter().enumerate() {
        let safe = row.iter().cloned().fold(f64::INFINITY, f64::min);
        if safe > anchor_safe {
            anchor_safe = safe;
            anchor = i;
        }
    }
    let anchor_row = &values[anchor];
    let tau = if tau > 1e-9 { tau } else { 1e-9 };
    let logits: Vec<f64> = anchor_row.iter().map(|v| -v).collect();
    let max = logits.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let exps: Vec<f64> = logits.iter().map(|l| ((l - max) / tau).exp()).collect();
    let sum: f64 = exps.iter().sum();
    if !(sum > 0.0) {
        return uniform_dist(n_cols);
    }
    exps.into_iter().map(|e| e / sum).collect()
}

/// 三值分解 + 合成（λ 由 `policy.effective_lambda(exploit_gain)` 决定；
/// `exploit_gain` = 读的最优响应值 − 安全底最优值，由本函数先算再回填策略判定）。
pub fn blend_rows(values: &[Vec<f64>], dist: &[f64], policy: &OffsetPolicy) -> RowBlend {
    let n_rows = values.len();
    if n_rows == 0 {
        return RowBlend {
            safe: Vec::new(),
            exploit: Vec::new(),
            blended: Vec::new(),
            lambda: 0.0,
        };
    }
    let mut safe = vec![0.0f64; n_rows];
    let mut exploit = vec![0.0f64; n_rows];
    for (i, row) in values.iter().enumerate() {
        safe[i] = row.iter().cloned().fold(f64::INFINITY, f64::min);
        exploit[i] = row
            .iter()
            .zip(dist.iter())
            .map(|(v, p)| v * p)
            .sum::<f64>();
    }
    let safe_best = safe.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let exploit_best = exploit.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let lambda = policy.effective_lambda(exploit_best - safe_best);
    let blended = safe
        .iter()
        .zip(exploit.iter())
        .map(|(s, e)| (1.0 - lambda) * s + lambda * e)
        .collect();
    RowBlend {
        safe,
        exploit,
        blended,
        lambda,
    }
}

/// 按合成值选行（argmax；并列取**最小下标**——确定性，对弈闸可复现）。
pub fn select_row(blend: &RowBlend) -> Option<usize> {
    if blend.blended.is_empty() {
        return None;
    }
    let mut best = 0usize;
    for (i, v) in blend.blended.iter().enumerate().skip(1) {
        if *v > blend.blended[best] {
            best = i;
        }
    }
    Some(best)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 手造 2×3 矩阵：行 1 = 安全底最优（maximin 0.40），行 0 在列 0/2 高（可读收益 0.55 → 增益 0.15）。
    fn m() -> Vec<Vec<f64>> {
        vec![
            vec![0.55, 0.30, 0.55], // 赌"他会针对我的常规行"→ 反制列 0/2
            vec![0.40, 0.45, 0.40], // maximin（0.40）——对手眼中的"我会怎么打"
        ]
    }

    #[test]
    fn lambda_zero_picks_maximin_row() {
        // 保守：λ≡0 ⇒ 选安全底最高的行（并列取最小下标）
        let p = OffsetPolicy {
            budget: 0.0,
            trigger: OffsetTrigger::Always,
            confidence: 1.0,
            margin: 0.0,
            reading: ReadingSource::NaiveSoftGreedy,
        };
        let b = blend_rows(&m(), &uniform_dist(3), &p);
        assert_eq!(b.lambda, 0.0);
        assert_eq!(select_row(&b), Some(1), "安全底行 = 行 1");
    }

    #[test]
    fn aggressive_reads_soft_greedy_opponent() {
        // 二阶读：对手针对我的常规行（行 1）⇒ P̂ 压列 0/2（我在行 1 那里只有 0.40）
        let dist = greedy_softmax_dist(&m(), 0.02);
        assert!(dist[0] > dist[1] && dist[2] > dist[1], "读应向列 0/2: {dist:?}");
        let p = OffsetPolicy::aggressive(1.0);
        let b = blend_rows(&m(), &dist, &p);
        assert!((b.lambda - 1.0).abs() < 1e-9);
        assert!(b.exploit[0] > b.safe[0] + 0.10, "读应有可读收益: {b:?}");
        assert_eq!(select_row(&b), Some(0), "读中时应反制（行 0）而非贴安全底（行 1）");
    }

    #[test]
    fn confidence_bounds_the_offset() {
        // 置信度 = λ 上界：模型不可信 ⇒ 偏移收缩，回到安全底行
        let dist = greedy_softmax_dist(&m(), 0.02);
        let weak = OffsetPolicy::aggressive(0.2);
        let b = blend_rows(&m(), &dist, &weak);
        assert!((b.lambda - 0.2).abs() < 1e-9, "λ = budget×confidence");
        assert_eq!(select_row(&b), Some(1), "低置信度下安全底应胜出: {:?}", b.blended);
    }

    #[test]
    fn balanced_needs_confirmed_gain() {
        let dist = greedy_softmax_dist(&m(), 0.02);
        let p = OffsetPolicy::balanced(1.0);
        // 有可读收益（增益 0.15 ≥ margin 0.10）⇒ 触发，λ = 0.5
        let b = blend_rows(&m(), &dist, &p);
        assert!((b.lambda - 0.5).abs() < 1e-9, "确认后小预算偏移");
        // 无可读收益矩阵（全 0.5）⇒ 不触发（λ=0，保持安全底）
        let flat = vec![vec![0.5, 0.5], vec![0.5, 0.5]];
        let b2 = blend_rows(&flat, &uniform_dist(2), &p);
        assert_eq!(b2.lambda, 0.0, "无读收益不偏移（均衡型的保守面）");
    }

    // ---- P-c：oracle 习惯读 ----

    #[test]
    fn point_mass_dist_puts_mass_on_column() {
        let d = point_mass_dist(3, 1, 0.9);
        assert!((d[1] - 0.9).abs() < 1e-9);
        assert!((d[0] - 0.05).abs() < 1e-9 && (d[2] - 0.05).abs() < 1e-9);
        assert!((d.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        // 越界 ⇒ 均匀（不猜）；n=1 ⇒ 全质量
        assert_eq!(point_mass_dist(2, 5, 0.9), uniform_dist(2));
        assert_eq!(point_mass_dist(1, 0, 0.9), vec![0.9]);
        assert_eq!(point_mass_dist(0, 0, 0.9), Vec::<f64>::new());
    }

    #[test]
    fn oracle_read_exploits_habit_column() {
        // 对手习惯列 = 列 2（它的第一个技能动作）；行 0 的 0.9 专治列 2。
        // oracle 读 ⇒ P̂ 压在列 2 ⇒ exploit 选行 0；朴素读（软贪心锚行 1）可能不同。
        let m = vec![
            vec![0.20, 0.20, 0.90], // 行 0：专治列 2
            vec![0.60, 0.55, 0.10], // 行 1：maximin（对列 2 很差）
        ];
        let oracle = blend_rows(&m, &point_mass_dist(3, 2, 0.9), &OffsetPolicy::aggressive(1.0).with_reading(ReadingSource::OracleHabitual { mass: 0.9 }));
        assert_eq!(select_row(&oracle), Some(0), "oracle 读应抓住习惯列并反制: {oracle:?}");
        // 读源质量对照：同一矩阵用朴素读（锚 = maximin 行 1 ⇒ 压列 2）也会指向行 0；
        // 故两读源的分野在"习惯列 ≠ 锚行弱点列"的矩阵上（由闸实验覆盖）。
        let naive = blend_rows(&m, &greedy_softmax_dist(&m, 0.05), &OffsetPolicy::aggressive(1.0));
        assert_eq!(naive.lambda, 1.0);
    }

    #[test]
    fn observed_column_dist_mixes_prior_and_hits() {
        // 命中列 1（计数 3）⇒ 0.8 质量压列 1；先验 0.2 均摊
        let d = observed_column_dist(2, &[(1, 3)], 0.2);
        assert!((d[1] - (0.8 + 0.1)).abs() < 1e-9, "{d:?}");
        assert!((d[0] - 0.1).abs() < 1e-9);
        assert!((d.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        // 无命中 / 越界列 / 零计数 ⇒ 均匀（不猜）
        assert_eq!(observed_column_dist(2, &[], 0.2), uniform_dist(2));
        assert_eq!(observed_column_dist(2, &[(5, 3)], 0.2), uniform_dist(2));
        assert_eq!(observed_column_dist(2, &[(0, 0)], 0.2), uniform_dist(2));
        assert_eq!(observed_column_dist(0, &[], 0.2), Vec::<f64>::new());
    }

    #[test]
    fn observed_read_exploits_habit_column() {
        // 对手习惯列 2（观测频率高）⇒ 读源应把质量压列 2，选出专治列 2 的行 0
        let m = vec![
            vec![0.20, 0.20, 0.90],
            vec![0.60, 0.55, 0.10],
        ];
        let dist = observed_column_dist(3, &[(2, 9), (0, 1)], 0.1);
        let b = blend_rows(
            &m,
            &dist,
            &OffsetPolicy::aggressive(1.0).with_reading(ReadingSource::ObservedFrequencies { prior_mix: 0.1 }),
        );
        assert_eq!(select_row(&b), Some(0), "观测读应抓住高频列并反制: {b:?}");
    }

    #[test]
    fn degenerate_inputs_are_safe() {        let p = OffsetPolicy::aggressive(1.0);
        assert!(blend_rows(&[], &[], &p).blended.is_empty());
        assert_eq!(select_row(&blend_rows(&[], &[], &p)), None);
        assert_eq!(uniform_dist(0), Vec::<f64>::new());
        assert_eq!(greedy_softmax_dist(&[], 0.1), Vec::<f64>::new());
        // 畸形行（列数不一致）不 panic：列数随**锚行**（maximin 行可能非首行）；
        // 合成时 `blend_rows` 按 zip 较短者截断（安全）
        let ragged = vec![vec![0.1], vec![0.2, 0.9]];
        let d = greedy_softmax_dist(&ragged, 0.1);
        assert_eq!(d.len(), 2, "锚行 = 行 1（maximin 0.2 > 0.1），列数随锚行");
        assert!((d.iter().sum::<f64>() - 1.0).abs() < 1e-9, "仍是分布");
    }
}
