//! 两层信念（模板层 + 实例层）与批次贝叶斯更新（规划稿 v1.5 §1.1/§1.3）。
//!
//! 实际实现效果：
//! - 实例层：`w ∝ w·L`（相对更新走 log 域防下溢；累积对数似然 `cum_log_l` 按
//!   **含系数**的多项对数似然累加，供边际统计量使用——绝对刻度）；
//! - 模板层：`W_j ∝ W_j · Σ_i w_{i|j}^{(更新前)} · L_i`（**更新前**权重 =
//!   模板 j 的边际似然；用更新后权重会得到 E[L²]/E[L] 偏大——N-8 禁令）；
//! - 复合假设的模板层**分摊**（标注用）：按阶段段来源模板的时间占比分摊，
//!   P0 = 段数等分（债：应由 Σk_τ 实测占比替换——T-10 口径）；
//! - `template_posterior` 仅作标注词汇表，**不参与消费端先验混合**（m-5）。

use serde::{Deserialize, Serialize};

use super::bucket::{ActionBucket, BUCKET_COUNT};
use super::primitive::{
    default_sequences, PhasePrimitive, PhaseSegment, TemplateKind, TemplateVariant, REFILL_BASE,
    TEMPLATE_COUNT,
};

/// 假设的实例化参数（求解器产物：剧本方的首发/换人序；None = 纯先验假设）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HypothesisInstantiation {
    /// 剧本方首发槽位（0 起；来自求解器 `LeadSuggestion::lead_slot`）。
    pub lead_slot: Option<usize>,
    /// 阵亡换人序（槽位索引；来自求解器 `best_order[1..]`）。
    pub switch_order: Vec<usize>,
    /// 求解器评分（评估胜率/Δ；None = 未评分）。
    pub solver_score: Option<f64>,
    /// 复合剧本切换点（第几批切换；W-6-② 多切换点候选）。
    pub switch_after: Option<u32>,
    /// 复合剧本第二段起点（phase_seq 下标；与 switch_after 成对使用）。
    pub switch_at_segment: Option<usize>,
}

/// 骨架假设的语义溯源（ADR-466 D6/D7：goal 序列 + 指纹 + 源与词表版本）。
///
/// None（默认）= 纯模板/复合候选（非语义假设）；Some = 生成器经
/// `generate_with_skeletons` 注入的 gamescript 语义假设。语义是信念非真值
/// （L1-020）：meta 只作溯源与标注，不进任何真值链。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GamescriptMeta {
    pub label: String,
    pub goal_seq: String,
    pub fingerprint: Vec<i64>,
    pub provenance: String,
    pub vocab_version: String,
}

/// 一条剧本假设（实例层）。
#[derive(Debug, Clone)]
pub struct Hypothesis {
    pub id: u32,
    /// 主模板（模板层更新的归属；复合 = 首段来源）
    pub template: TemplateKind,
    pub variant: TemplateVariant,
    /// 阶段段序列（纯模板 = 默认序列；复合 = 跨模板组合）
    pub phase_seq: Vec<PhaseSegment>,
    /// per-H 阶段进度（仅用于选择 π_H(·|phase)）
    pub phase_idx: usize,
    /// 生成器先验（创建时冻结；评估按存活集归一化——F-1 除版口径）
    pub w0: f64,
    /// 当前实例权重
    pub w: f64,
    pub alive: bool,
    /// 累积多项对数似然（含系数，绝对刻度）
    pub cum_log_l: f64,
    /// 实例化参数（求解器产物；P0 起由 self-play 适配器注入）。
    pub instantiation: HypothesisInstantiation,
    /// gamescript 语义溯源（ADR-466 S3；None = 非骨架假设，new/from_template 默认 None）。
    pub gamescript: Option<GamescriptMeta>,
}

impl Hypothesis {
    pub fn new(
        id: u32,
        template: TemplateKind,
        variant: TemplateVariant,
        phase_seq: Vec<PhaseSegment>,
        w0: f64,
    ) -> Self {
        debug_assert!(!phase_seq.is_empty(), "阶段序列不得为空");
        Self {
            id,
            template,
            variant,
            phase_seq,
            phase_idx: 0,
            w0,
            w: w0,
            alive: true,
            cum_log_l: 0.0,
            instantiation: HypothesisInstantiation::default(),
            gamescript: None,
        }
    }

    /// 注入求解器实例化参数（首发/换人序/评分）。
    pub fn with_instantiation(mut self, inst: HypothesisInstantiation) -> Self {
        self.instantiation = inst;
        self
    }

    /// 注入 gamescript 语义溯源（骨架假设专用；生成器 E-1 注入路径）。
    pub fn with_gamescript(mut self, meta: GamescriptMeta) -> Self {
        self.gamescript = Some(meta);
        self
    }

    /// 从模板默认序列构造（T2 用 variant 选 a/b）。
    pub fn from_template(id: u32, template: TemplateKind, variant: TemplateVariant, w0: f64) -> Self {
        let seqs = default_sequences(template);
        let phases = match (template, variant) {
            (TemplateKind::T2, TemplateVariant::B) => seqs.get(1).copied().unwrap_or(seqs[0]),
            _ => seqs[0],
        };
        let segments = phases.iter().map(|p| PhaseSegment { source: template, phase: *p }).collect();
        Self::new(id, template, variant, segments, w0)
    }

    pub fn current_phase(&self) -> PhasePrimitive {
        self.phase_seq
            .get(self.phase_idx.min(self.phase_seq.len() - 1))
            .map(|s| s.phase)
            .unwrap_or(PhasePrimitive::Pressure)
    }

    /// 阶段推进（P0：每批推进一格，末段停留；P1 接入回合窗口/引擎事件触发）。
    pub fn advance(&mut self) {
        if self.phase_idx + 1 < self.phase_seq.len() {
            self.phase_idx += 1;
        }
    }

    /// 按批号推进（复合剧本消费 `switch_after`——切换前走第一段，切换后走第二段）。
    ///
    /// `batch_idx` = **已消费批次数**（0 = 首批之前）；纯模板 = `min(batch_idx, len-1)`。
    pub fn advance_at(&mut self, batch_idx: usize) {
        match (self.instantiation.switch_after, self.instantiation.switch_at_segment) {
            (Some(t), Some(boundary)) if boundary > 0 && boundary < self.phase_seq.len() => {
                let t = t as usize;
                self.phase_idx = if batch_idx < t {
                    batch_idx.min(boundary - 1)
                } else {
                    (boundary + (batch_idx - t)).min(self.phase_seq.len() - 1)
                };
            }
            _ => {
                self.phase_idx = batch_idx.min(self.phase_seq.len() - 1);
            }
        }
    }
}

/// 含系数的批次多项对数似然（绝对刻度；跨假设可比较）。
///
/// `pi` = π_H(·|phase)（未平滑）；`rho` = 平滑系数（<1 强制——ρ=1 会硬证伪）。
pub fn multinomial_log_lik(counts: &[u32; BUCKET_COUNT], pi: &[f64; BUCKET_COUNT], rho: f64) -> f64 {
    let k: u32 = counts.iter().sum();
    if k == 0 {
        return 0.0;
    }
    let floor = (1.0 - rho.clamp(0.0, 1.0)) / BUCKET_COUNT as f64;
    let mut ll = ln_factorial(k);
    for (n, p) in counts.iter().zip(pi.iter()) {
        if *n > 0 {
            ll -= ln_factorial(*n);
            let p_hat = (rho * p + floor).max(1e-12);
            ll += (*n as f64) * p_hat.ln();
        }
    }
    ll
}

fn ln_factorial(n: u32) -> f64 {
    (1..=n).map(|i| (i as f64).ln()).sum()
}

/// 一条带**合法动作集**的观测量（引擎夹具/真迹口径）。
///
/// `available` = 该回合对手可执行的桶集合（由公开状态推导：能量/冷却/存活）。
/// 似然必须条件化在该集合上：能量不足时攻击桶不可用，若仍按阶段权重无条件
/// 打分，各剧本会在同一批「只能聚能/换人」的回合上同向失配（引擎夹具实测
/// H0 统计量虚高 ~4.6×、层② TPR 塌到 0.075）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ObservedAction {
    pub bucket: ActionBucket,
    pub available: [bool; BUCKET_COUNT],
}

impl ObservedAction {
    /// 全动作可用（无状态约束的观测；合成夹具/回放缺合法集时用）。
    pub fn unconstrained(bucket: ActionBucket) -> Self {
        Self { bucket, available: [true; BUCKET_COUNT] }
    }
}

/// 条件化权重：π_H 在合法动作集上重归一。
///
/// 口径：
/// - 合法集内 π 质量和 >0 → π/Σ；
/// - 合法集非空但 π 质量全 0（阶段偏好不在可用桶上，如能量不足只能聚能）→
///   合法集上均匀（不猜、不硬证伪）；
/// - 合法集为空（不应出现）→ 全桶均匀。
pub fn masked_pi(pi: &[f64; BUCKET_COUNT], available: &[bool; BUCKET_COUNT]) -> [f64; BUCKET_COUNT] {
    let mut out = [0.0f64; BUCKET_COUNT];
    let n_avail = available.iter().filter(|v| **v).count();
    if n_avail == 0 {
        return [1.0 / BUCKET_COUNT as f64; BUCKET_COUNT];
    }
    let sum: f64 = pi.iter().zip(available.iter()).filter(|(_, a)| **a).map(|(p, _)| *p).sum();
    if sum <= 0.0 {
        for (i, a) in available.iter().enumerate() {
            if *a {
                out[i] = 1.0 / n_avail as f64;
            }
        }
        return out;
    }
    for i in 0..BUCKET_COUNT {
        if available[i] {
            out[i] = pi[i] / sum;
        }
    }
    out
}

/// **阶段条件化**权重：执行器策略与似然共用的唯一口径。
///
/// - `pref` = 阶段偏好（`preference_weights`，A11=0，和为 1）；
/// - 若合法集中有偏好质量：`q = (1−base)·normalize(pref⊙avail) + base·e_A11`
///   （聚能基线只在「有偏好动作可做」时出现，约占 10%）；
/// - 若合法集中**无偏好质量**（如能量不足只能聚能/换人）：`q = uniform(avail)`
///   ——聚能不得独占，否则 H0 会把「无偏好状态」全判成聚能（实测 A11 40.8% 的
///   失真来源）；
/// - 聚能不可用（极罕见）：base 按比例回摊给偏好桶，保持和为 1。
pub fn masked_pi_phase(
    pref: &[f64; BUCKET_COUNT],
    available: &[bool; BUCKET_COUNT],
    refill_base: f64,
) -> [f64; BUCKET_COUNT] {
    let mut out = [0.0f64; BUCKET_COUNT];
    let avail: Vec<usize> = (0..BUCKET_COUNT).filter(|i| available[*i]).collect();
    if avail.is_empty() {
        return [1.0 / BUCKET_COUNT as f64; BUCKET_COUNT];
    }
    let pref_sum: f64 = avail.iter().map(|i| pref[*i]).sum();
    if pref_sum <= 0.0 {
        for i in &avail {
            out[*i] = 1.0 / avail.len() as f64;
        }
        return out;
    }
    let base = refill_base.clamp(0.0, 1.0);
    for i in &avail {
        out[*i] = (1.0 - base) * pref[*i] / pref_sum;
    }
    if available[ActionBucket::Refill.index()] {
        out[ActionBucket::Refill.index()] += base;
    } else if base < 1.0 {
        for i in &avail {
            out[*i] /= 1.0 - base;
        }
    }
    out
}

/// 单条观测的对数似然（含 ρ 平滑；`q` 已条件化）。
pub fn observed_action_log_lik(action: ActionBucket, q: &[f64; BUCKET_COUNT], rho: f64) -> f64 {
    let floor = (1.0 - rho.clamp(0.0, 1.0)) / BUCKET_COUNT as f64;
    (rho * q[action.index()] + floor).max(1e-12).ln()
}

/// 按「合法集分组」的多项式系数（同组动作同分布；跨组乘积）。
///
/// 仅含与假设无关的常数项；用于保持 `cum_log_l` 绝对刻度与批次口径一致。
pub fn grouped_ln_factorial(actions: &[ObservedAction]) -> f64 {
    let mut groups: std::collections::HashMap<u16, [u32; BUCKET_COUNT]> = std::collections::HashMap::new();
    for a in actions {
        let mask = mask_key(&a.available);
        groups.entry(mask).or_insert([0u32; BUCKET_COUNT])[a.bucket.index()] += 1;
    }
    let mut out = 0.0;
    for counts in groups.values() {
        let k: u32 = counts.iter().sum();
        out += ln_factorial(k);
        for n in counts {
            out -= ln_factorial(*n);
        }
    }
    out
}

pub fn mask_key(available: &[bool; BUCKET_COUNT]) -> u16 {
    let mut key = 0u16;
    for (i, a) in available.iter().enumerate() {
        if *a {
            key |= 1 << i;
        }
    }
    key
}

#[derive(Debug, Clone)]
pub struct BeliefState {
    hypotheses: Vec<Hypothesis>,
    /// 模板层后验 W_j（层级更新式；标注词汇表，不参与消费端混合——m-5）
    template_posterior: [f64; TEMPLATE_COUNT],
    /// 已消费批次数（复合剧本 `switch_after` 的推进依据）
    batches_seen: usize,
}

impl BeliefState {
    pub fn new(hypotheses: Vec<Hypothesis>) -> Self {
        let mut st = Self { hypotheses, template_posterior: [0.0; TEMPLATE_COUNT], batches_seen: 0 };
        st.renormalize();
        st.init_template_prior();
        st
    }

    pub fn hypotheses(&self) -> &[Hypothesis] {
        &self.hypotheses
    }

    pub fn alive(&self) -> impl Iterator<Item = &Hypothesis> {
        self.hypotheses.iter().filter(|h| h.alive)
    }

    pub fn template_posterior(&self) -> [f64; TEMPLATE_COUNT] {
        self.template_posterior
    }

    /// 模板层归属边际（标注用）：按阶段段来源模板的时间占比分摊实例权重。
    /// P0 = 段数等分（债：Σk_τ 实测占比——T-10）。
    pub fn template_attribution(&self) -> [f64; TEMPLATE_COUNT] {
        let mut out = [0.0; TEMPLATE_COUNT];
        for h in self.alive() {
            let share = h.w / h.phase_seq.len() as f64;
            for seg in &h.phase_seq {
                out[seg.source.index()] += share;
            }
        }
        out
    }

    /// 批次贝叶斯更新（实例层 + 模板层；N-8：模板层用更新前实例权重）。
    ///
    /// **A11 聚能不入模板证据**（资源层共同动作）：计数先剔除再进入似然。
    pub fn update_batch(&mut self, counts: &[u32; BUCKET_COUNT], rho: f64, advance_phase: bool) {
        let mut ev = *counts;
        ev[ActionBucket::Refill.index()] = 0;
        let pre: Vec<f64> = self.hypotheses.iter().map(|h| if h.alive { h.w } else { 0.0 }).collect();
        let mut logs = vec![f64::NEG_INFINITY; self.hypotheses.len()];
        for (i, h) in self.hypotheses.iter_mut().enumerate() {
            if !h.alive {
                continue;
            }
            logs[i] = multinomial_log_lik(&ev, &h.current_phase().bucket_weights(), rho);
        }
        self.apply_log_likelihoods(pre, logs, advance_phase);
    }

    /// 带合法动作集的逐动作贝叶斯更新（引擎夹具 / 真迹口径）。
    ///
    /// 每条观测的 π_H 在该回合合法集上重归一（[masked_pi]）；组间独立、
    /// 组内多项，`cum_log_l` 保留组内多项式系数（绝对刻度）。
    pub fn update_observed(&mut self, actions: &[ObservedAction], rho: f64, advance_phase: bool) {
        if actions.is_empty() {
            return;
        }
        // A11 聚能 = 资源层共同动作，不参与模板判别证据；仅保留 A1~A10。
        let evidence: Vec<ObservedAction> = actions
            .iter()
            .filter(|a| a.bucket != ActionBucket::Refill)
            .copied()
            .collect();
        let pre: Vec<f64> = self.hypotheses.iter().map(|h| if h.alive { h.w } else { 0.0 }).collect();
        if evidence.is_empty() {
            self.apply_log_likelihoods(pre, vec![0.0; self.hypotheses.len()], advance_phase);
            return;
        }
        let coeff = grouped_ln_factorial(&evidence);
        let mut logs = vec![f64::NEG_INFINITY; self.hypotheses.len()];
        for (i, h) in self.hypotheses.iter_mut().enumerate() {
            if !h.alive {
                continue;
            }
            let pref = h.current_phase().preference_weights();
            let mut ll = coeff;
            for a in &evidence {
                let q = masked_pi_phase(&pref, &a.available, REFILL_BASE);
                ll += observed_action_log_lik(a.bucket, &q, rho);
            }
            logs[i] = ll;
        }
        self.apply_log_likelihoods(pre, logs, advance_phase);
    }

    fn apply_log_likelihoods(&mut self, pre: Vec<f64>, logs: Vec<f64>, advance_phase: bool) {
        // 统一在此按「本批日志似然」累加 cum_log_l（调用方传未累加值）。
        let lmax = logs.iter().cloned().filter(|v| v.is_finite()).fold(f64::NEG_INFINITY, f64::max);
        if !lmax.is_finite() {
            return; // 无可更新假设（全剪）；调用方走 gate=0 路径
        }
        for (i, h) in self.hypotheses.iter_mut().enumerate() {
            if !h.alive {
                continue;
            }
            h.cum_log_l += logs[i];
            h.w = pre[i] * (logs[i] - lmax).exp();
        }
        self.renormalize();
        // 模板层：W_j ∝ W_j · Σ_{i∈j} w_{i|j}^{(更新前)} · L_i（相对权重）
        let mut denom = [0.0f64; TEMPLATE_COUNT];
        for (i, h) in self.hypotheses.iter().enumerate() {
            if h.alive {
                denom[h.template.index()] += pre[i];
            }
        }
        let mut marginal = [0.0f64; TEMPLATE_COUNT];
        for (i, h) in self.hypotheses.iter().enumerate() {
            if h.alive && denom[h.template.index()] > 0.0 {
                marginal[h.template.index()] +=
                    (pre[i] / denom[h.template.index()]) * (logs[i] - lmax).exp();
            }
        }
        for j in 0..TEMPLATE_COUNT {
            self.template_posterior[j] *= marginal[j];
        }
        normalize7(&mut self.template_posterior);
        if advance_phase {
            self.batches_seen += 1;
            let seen = self.batches_seen;
            for h in self.hypotheses.iter_mut().filter(|h| h.alive) {
                h.advance_at(seen);
            }
        }
    }

    /// 剪枝（确定性证伪——调用方须持 [super::ledger::PruneEvidence] 类型门禁产物）。
    pub fn prune(&mut self, id: u32) -> bool {
        if let Some(h) = self.hypotheses.iter_mut().find(|h| h.id == id && h.alive) {
            h.alive = false;
            h.w = 0.0;
            self.renormalize();
            return true;
        }
        false
    }

    /// 扩张（expand）：加入新实例并归一化（w0 冻结后按存活集重归一）。
    pub fn add(&mut self, hypothesis: Hypothesis) {
        self.hypotheses.push(hypothesis);
        self.renormalize();
    }

    pub fn is_collapsed(&self) -> bool {
        self.alive().count() == 0
    }

    pub fn renormalize(&mut self) {
        let sum: f64 = self.hypotheses.iter().filter(|h| h.alive).map(|h| h.w).sum();
        if sum > 0.0 {
            for h in self.hypotheses.iter_mut() {
                if h.alive {
                    h.w /= sum;
                }
            }
        }
    }

    fn init_template_prior(&mut self) {
        let mut sums = [0.0f64; TEMPLATE_COUNT];
        for h in self.alive() {
            sums[h.template.index()] += h.w0;
        }
        let total: f64 = sums.iter().sum();
        if total > 0.0 {
            for j in 0..TEMPLATE_COUNT {
                self.template_posterior[j] = sums[j] / total;
            }
        } else {
            self.template_posterior = [1.0 / TEMPLATE_COUNT as f64; TEMPLATE_COUNT];
        }
    }
}

fn normalize7(w: &mut [f64; TEMPLATE_COUNT]) {
    let sum: f64 = w.iter().sum();
    if sum > 0.0 {
        for v in w.iter_mut() {
            *v /= sum;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perception::intent::bucket::ActionBucket;

    fn counts3(bucket: ActionBucket) -> [u32; BUCKET_COUNT] {
        let mut c = [0u32; BUCKET_COUNT];
        c[bucket.index()] = 3;
        c
    }

    #[test]
    fn multinomial_log_lik_has_absolute_scale() {
        // 全同分布：系数 ln(3!/(1!1!1!)) + 3·ln(0.1)
        let mut counts = [0u32; BUCKET_COUNT];
        counts[0] = 1;
        counts[1] = 1;
        counts[2] = 1;
        let pi = [0.1; BUCKET_COUNT];
        let ll = multinomial_log_lik(&counts, &pi, 1.0);
        let expected = (6.0f64).ln() + 3.0 * (0.1f64).ln();
        assert!((ll - expected).abs() < 1e-9, "ll={ll} expected={expected}");
    }

    #[test]
    fn update_concentrates_and_normalizes() {
        let h1 = Hypothesis::from_template(1, TemplateKind::T1, TemplateVariant::Default, 0.5);
        let h2 = Hypothesis::from_template(2, TemplateKind::T2, TemplateVariant::A, 0.5);
        let mut st = BeliefState::new(vec![h1, h2]);
        // 观测到高伤动作 3 次（T1 的 Φ1/Φ8 倾向 A1，T2 的 Φ2 倾向 A4）
        st.update_batch(&counts3(ActionBucket::HighDamage), 0.95, true);
        let ws: Vec<f64> = st.alive().map(|h| h.w).collect();
        assert!((ws.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        assert!(ws[0] > ws[1], "高伤观测应抬升 T1（w={ws:?}）");
        assert!((st.template_posterior().iter().sum::<f64>() - 1.0).abs() < 1e-12);
        assert!((st.template_attribution().iter().sum::<f64>() - 1.0).abs() < 1e-12);
    }

    #[test]
    fn template_marginal_formula_uses_pre_weights() {
        // N-8 公式常量锁定：T1 内两假设 w_pre=(0.6,0.4)、L=(3,1)
        // ⇒ 正确边际 M = 0.6·3 + 0.4·1 = 2.2；误用更新后权重得 E[L²]/E[L] = 2.64。
        let pre = [0.6f64, 0.4];
        let l = [3.0f64.ln(), 1.0f64.ln()];
        let m = pre[0] * l[0].exp() + pre[1] * l[1].exp();
        assert!((m - 2.2).abs() < 1e-9, "pre 权重边际应为 2.2（实际 {m}）");
        let post = [0.6 * 3.0 / 2.2, 0.4 * 1.0 / 2.2];
        let wrong = post[0] * l[0].exp() + post[1] * l[1].exp();
        assert!(wrong > m + 0.4, "post 权重口径必偏大（{wrong} vs {m}）");
    }

    #[test]
    fn masked_pi_renormalizes_and_falls_back_uniform() {
        let mut pi = [0.0f64; BUCKET_COUNT];
        pi[0] = 0.6;
        pi[1] = 0.4;
        let mut avail = [false; BUCKET_COUNT];
        avail[0] = true;
        let q = masked_pi(&pi, &avail);
        assert!((q[0] - 1.0).abs() < 1e-12);
        assert_eq!(q[1], 0.0);

        // 合法集内 π 质量全 0（如能量不足只能聚能）→ 合法集上均匀
        let mut only_other = [false; BUCKET_COUNT];
        only_other[ActionBucket::Other.index()] = true;
        let q = masked_pi(&pi, &only_other);
        assert!((q[ActionBucket::Other.index()] - 1.0).abs() < 1e-12);
        assert!((q.iter().sum::<f64>() - 1.0).abs() < 1e-12);

        // 合法集为空 → 全桶均匀（不 panic）
        let q = masked_pi(&pi, &[false; BUCKET_COUNT]);
        assert!((q.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        assert!((q[0] - 1.0 / BUCKET_COUNT as f64).abs() < 1e-12);
    }

    #[test]
    fn masked_pi_phase_keeps_refill_baseline_but_not_as_fallback_sink() {
        let mut pref = [0.0f64; BUCKET_COUNT];
        pref[ActionBucket::HighDamage.index()] = 0.7;
        pref[ActionBucket::Buff.index()] = 0.3;
        let mut avail = [false; BUCKET_COUNT];
        avail[ActionBucket::HighDamage.index()] = true;
        avail[ActionBucket::Refill.index()] = true;
        let q = masked_pi_phase(&pref, &avail, REFILL_BASE);
        assert!((q[ActionBucket::HighDamage.index()] - (1.0 - REFILL_BASE)).abs() < 1e-12);
        assert!((q[ActionBucket::Refill.index()] - REFILL_BASE).abs() < 1e-12);

        // 合法集内无偏好质量（只能聚能/换人）→ 合法集均匀，聚能不得独占
        let mut no_pref = [false; BUCKET_COUNT];
        no_pref[ActionBucket::Refill.index()] = true;
        no_pref[ActionBucket::SwitchPet.index()] = true;
        let q = masked_pi_phase(&pref, &no_pref, REFILL_BASE);
        assert!((q[ActionBucket::Refill.index()] - 0.5).abs() < 1e-12);
        assert!((q[ActionBucket::SwitchPet.index()] - 0.5).abs() < 1e-12);
    }

    #[test]
    fn update_observed_matches_update_batch_when_all_available() {
        let mk = || {
            BeliefState::new(vec![
                Hypothesis::from_template(1, TemplateKind::T1, TemplateVariant::Default, 0.5),
                Hypothesis::from_template(2, TemplateKind::T2, TemplateVariant::A, 0.5),
            ])
        };
        let counts = {
            let mut c = [0u32; BUCKET_COUNT];
            c[ActionBucket::HighDamage.index()] = 2;
            c[ActionBucket::Buff.index()] = 1;
            c
        };
        let actions: Vec<ObservedAction> = vec![
            ObservedAction::unconstrained(ActionBucket::HighDamage),
            ObservedAction::unconstrained(ActionBucket::HighDamage),
            ObservedAction::unconstrained(ActionBucket::Buff),
        ];
        let mut a = mk();
        let mut b = mk();
        a.update_batch(&counts, 0.95, true);
        b.update_observed(&actions, 0.95, true);
        for (ha, hb) in a.hypotheses().iter().zip(b.hypotheses().iter()) {
            assert!((ha.w - hb.w).abs() < 1e-12, "w: {} vs {}", ha.w, hb.w);
            assert!(
                (ha.cum_log_l - hb.cum_log_l).abs() < 1e-9,
                "cum_log_l: {} vs {}",
                ha.cum_log_l,
                hb.cum_log_l
            );
        }
    }

    #[test]
    fn update_observed_uses_availability_conditioning() {
        // 同一观测 A2：全可用时 T1（Φ9: A10 .8 / A1 .2）对它低概率；
        // 合法集只有 A2 时 π 被重归一为 1，似然应更高（不当作剧本偏离）。
        let mk = || {
            BeliefState::new(vec![Hypothesis::from_template(
                1,
                TemplateKind::T1,
                TemplateVariant::Default,
                1.0,
            )])
        };
        let mut a = mk();
        let mut b = mk();
        let obs_all = [ObservedAction::unconstrained(ActionBucket::Swift)];
        let mut avail = [false; BUCKET_COUNT];
        avail[ActionBucket::Swift.index()] = true;
        let obs_masked = [ObservedAction { bucket: ActionBucket::Swift, available: avail }];
        a.update_observed(&obs_all, 1.0, false);
        b.update_observed(&obs_masked, 1.0, false);
        let la = a.hypotheses()[0].cum_log_l;
        let lb = b.hypotheses()[0].cum_log_l;
        assert!(lb > la, "条件化后同观测不应被低概率惩罚（{lb} vs {la}）");
    }
}
