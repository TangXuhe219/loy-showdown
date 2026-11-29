//! 模板执行器 v0（AD-7：**单实现 + 参数集**——模板是数据非代码）。
//!
//! 实际实现效果：
//! - [ExecutorParams]：一条剧本的参数集（阶段段序列 + 当前阶段索引），由假设实例化；
//! - [ExecutorParams::preferred_weights]：当前阶段的连续动作桶倾向权重（执行器侧不用硬阈值）；
//! - [ExecutorParams::advance]：按批次推进一阶段（P0 简化；P1 接入回合窗口/引擎事件触发）；
//! - 单一实现服务全部七类模板与复合剧本——**禁止按模板写分支 bot**（防两套代码漂移，
//!   张力 4 的固化形态）。执行器是评估夹具，禁入强度闸（ADR-138 AD-7）。

use super::bucket::{ActionBucket, BUCKET_COUNT};
use super::belief::Hypothesis;
use super::primitive::{PhasePrimitive, PhaseSegment, TemplateKind, TemplateVariant};

/// 执行器参数集（单实现读取的**数据**）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecutorParams {
    pub template: TemplateKind,
    pub variant: TemplateVariant,
    pub phase_seq: Vec<PhaseSegment>,
    pub phase_idx: usize,
}

impl ExecutorParams {
    /// 由假设实例化（复合剧本 = 跨模板段序列；纯模板 = 默认序列）。
    pub fn from_hypothesis(h: &Hypothesis) -> Self {
        Self {
            template: h.template,
            variant: h.variant,
            phase_seq: h.phase_seq.clone(),
            phase_idx: 0,
        }
    }

    pub fn current_phase(&self) -> PhasePrimitive {
        self.phase_seq
            .get(self.phase_idx.min(self.phase_seq.len().saturating_sub(1)))
            .map(|s| s.phase)
            .unwrap_or(PhasePrimitive::Pressure)
    }

    /// 当前阶段的连续动作桶倾向权重（策略口径：不含聚能基线，和为 1）。
    pub fn preferred_weights(&self) -> [f64; BUCKET_COUNT] {
        self.current_phase().preference_weights()
    }

    /// 按批次推进一阶段（末段停留）。
    pub fn advance(&mut self) {
        if self.phase_idx + 1 < self.phase_seq.len() {
            self.phase_idx += 1;
        }
    }

    pub fn reset(&mut self) {
        self.phase_idx = 0;
    }

    pub fn is_terminal(&self) -> bool {
        self.phase_idx + 1 >= self.phase_seq.len()
    }
}

/// 按权重倾向取第一名桶（诊断/黄金快照用；真实执行由上层按权重采样）。
pub fn argmax_bucket(weights: &[f64; BUCKET_COUNT]) -> ActionBucket {
    let mut best = (0usize, f64::NEG_INFINITY);
    for (i, w) in weights.iter().enumerate() {
        if *w > best.1 {
            best = (i, *w);
        }
    }
    ActionBucket::from_index(best.0).unwrap_or(ActionBucket::Other)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executor_reads_params_from_template() {
        let h = Hypothesis::from_template(1, TemplateKind::T2, TemplateVariant::B, 1.0);
        let ex = ExecutorParams::from_hypothesis(&h);
        assert_eq!(ex.current_phase(), PhasePrimitive::Probe, "T2b 借力型前段为 Φ9");
        assert_eq!(argmax_bucket(&ex.preferred_weights()), ActionBucket::Other, "Φ9 主导 A10");
        let mut ex = ex;
        ex.advance();
        assert_eq!(ex.current_phase(), PhasePrimitive::Setup);
        ex.advance();
        assert_eq!(ex.current_phase(), PhasePrimitive::Harvest);
        assert!(!ex.is_terminal(), "v2 序列 Harvest 后回摆签名阶段");
        ex.advance();
        assert_eq!(ex.current_phase(), PhasePrimitive::Setup);
        assert!(ex.is_terminal());
        ex.advance();
        assert_eq!(ex.current_phase(), PhasePrimitive::Setup, "末段停留");
        ex.reset();
        assert_eq!(ex.current_phase(), PhasePrimitive::Probe);
    }

    #[test]
    fn composite_executor_follows_cross_template_segments() {
        let segs = vec![
            PhaseSegment { source: TemplateKind::T1, phase: PhasePrimitive::Pressure },
            PhaseSegment { source: TemplateKind::T4, phase: PhasePrimitive::Attrition },
            PhaseSegment { source: TemplateKind::T1, phase: PhasePrimitive::Harvest },
        ];
        let h = Hypothesis::new(9, TemplateKind::T1, TemplateVariant::Default, segs, 1.0);
        let mut ex = ExecutorParams::from_hypothesis(&h);
        assert_eq!(argmax_bucket(&ex.preferred_weights()), ActionBucket::HighDamage);
        ex.advance();
        assert_eq!(argmax_bucket(&ex.preferred_weights()), ActionBucket::NegativeStatus);
        ex.advance();
        assert_eq!(argmax_bucket(&ex.preferred_weights()), ActionBucket::HighDamage);
    }

    #[test]
    fn single_implementation_serves_all_templates() {
        for t in TemplateKind::ALL {
            for seq in super::super::primitive::default_sequences(t) {
                let segs: Vec<PhaseSegment> =
                    seq.iter().map(|p| PhaseSegment { source: t, phase: *p }).collect();
                let h = Hypothesis::new(1, t, TemplateVariant::Default, segs, 1.0);
                let ex = ExecutorParams::from_hypothesis(&h);
                assert!((ex.preferred_weights().iter().sum::<f64>() - 1.0).abs() < 1e-12);
            }
        }
    }
}
