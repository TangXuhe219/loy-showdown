//! 阶段原语 Φ1~Φ10 与七类模板默认序列（规划稿 v1.5 §1.1 砍定表）。
//!
//! 实际实现效果：
//! - [PhasePrimitive]：行为签名级原语；[PhasePrimitive::bucket_weights] 给出
//!   **连续**动作桶倾向权重（执行器吃连续权重，不用硬阈值——避免 k=3 小样本抖动）；
//! - [TemplateKind] 七类模板；[default_sequences] 返回默认阶段序列（T2 两条：
//!   A=自造条件 / B=借力——砍定②「拆序列不拆枚举」）；
//! - 复合剧本 = 跨模板阶段组合（[PhaseSegment] 携带来源模板，供模板层时间占比分摊）。
//!
//! 阶段推进（回合窗口/引擎事件）与判别锚阈值 θ_* 属 P1 标定项，P0 只固化
//! 序列与倾向权重（本模块无 IO、可脱离平台单测，L2-004）。

use super::bucket::{ActionBucket, BUCKET_COUNT};

/// 阶段原语（Φ1~Φ10）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PhasePrimitive {
    /// Φ1 压血/逼换
    Pressure,
    /// Φ2 展开/前置（自造条件）
    Setup,
    /// Φ3 轮转
    Pivot,
    /// Φ4 消耗/磨血
    Attrition,
    /// Φ5 控能/封锁
    Denial,
    /// Φ6 叠增益/传递
    StackBuff,
    /// Φ7 天气/锁定
    Lock,
    /// Φ8 收割/终端
    Harvest,
    /// Φ9 试探（辅助）
    Probe,
    /// Φ10 休整/防御（辅助，砍定保留）
    Stall,
}

pub const PHASE_COUNT: usize = 10;

/// 聚能（A11）的**阶段无关基线质量**（P1 标定项；默认 0.10，引擎实测聚能约占
/// 全部动作 11%）。阶段偏好按 `1−REFILL_BASE` 缩放——聚能不承载模板判别信息，
/// 只作为共同资源动作入似然，避免零桶地板系统性惩罚所有假设。
pub const REFILL_BASE: f64 = 0.05;

impl PhasePrimitive {
    pub const ALL: [PhasePrimitive; PHASE_COUNT] = [
        PhasePrimitive::Pressure,
        PhasePrimitive::Setup,
        PhasePrimitive::Pivot,
        PhasePrimitive::Attrition,
        PhasePrimitive::Denial,
        PhasePrimitive::StackBuff,
        PhasePrimitive::Lock,
        PhasePrimitive::Harvest,
        PhasePrimitive::Probe,
        PhasePrimitive::Stall,
    ];

    pub fn index(self) -> usize {
        match self {
            PhasePrimitive::Pressure => 0,
            PhasePrimitive::Setup => 1,
            PhasePrimitive::Pivot => 2,
            PhasePrimitive::Attrition => 3,
            PhasePrimitive::Denial => 4,
            PhasePrimitive::StackBuff => 5,
            PhasePrimitive::Lock => 6,
            PhasePrimitive::Harvest => 7,
            PhasePrimitive::Probe => 8,
            PhasePrimitive::Stall => 9,
        }
    }

    /// 诊断/黄金快照用短码（"Φ1"…"Φ10"）。
    pub fn code(self) -> &'static str {
        match self {
            PhasePrimitive::Pressure => "Φ1",
            PhasePrimitive::Setup => "Φ2",
            PhasePrimitive::Pivot => "Φ3",
            PhasePrimitive::Attrition => "Φ4",
            PhasePrimitive::Denial => "Φ5",
            PhasePrimitive::StackBuff => "Φ6",
            PhasePrimitive::Lock => "Φ7",
            PhasePrimitive::Harvest => "Φ8",
            PhasePrimitive::Probe => "Φ9",
            PhasePrimitive::Stall => "Φ10",
        }
    }

    /// §1.1 表「动作桶倾向」列——**执行器策略**口径（原始阶段偏好，和为 1，
    /// 不含聚能基线；A11=0）。模板执行器/合成夹具真策略用它采样。
    pub fn preference_weights(self) -> [f64; BUCKET_COUNT] {
        let mut w = [0.0; BUCKET_COUNT];
        let mut put = |b: ActionBucket, v: f64| w[b.index()] = v;
        match self {
            PhasePrimitive::Pressure => {
                put(ActionBucket::HighDamage, 0.7);
                put(ActionBucket::Swift, 0.3);
            }
            PhasePrimitive::Setup => {
                put(ActionBucket::SetupBucket, 0.8);
                put(ActionBucket::Buff, 0.2);
            }
            PhasePrimitive::Pivot => {
                put(ActionBucket::SwitchPet, 0.7);
                put(ActionBucket::Buff, 0.3);
            }
            PhasePrimitive::Attrition => {
                put(ActionBucket::NegativeStatus, 0.7);
                put(ActionBucket::Recovery, 0.3);
            }
            PhasePrimitive::Denial => {
                put(ActionBucket::EnergyDenial, 0.7);
                put(ActionBucket::NegativeStatus, 0.3);
            }
            PhasePrimitive::StackBuff => {
                put(ActionBucket::Buff, 0.9);
                put(ActionBucket::HighDamage, 0.1);
            }
            PhasePrimitive::Lock => {
                put(ActionBucket::Weather, 0.6);
                put(ActionBucket::NegativeStatus, 0.3);
                put(ActionBucket::HighDamage, 0.1);
            }
            PhasePrimitive::Harvest => {
                put(ActionBucket::HighDamage, 0.9);
                put(ActionBucket::Swift, 0.1);
            }
            PhasePrimitive::Probe => {
                put(ActionBucket::Other, 0.8);
                put(ActionBucket::HighDamage, 0.2);
            }
            PhasePrimitive::Stall => {
                put(ActionBucket::Recovery, 0.9);
                put(ActionBucket::Buff, 0.1);
            }
        }
        w
    }

    /// **似然**口径：执行器偏好 + 聚能基线质量（A11=REFILL_BASE，其余等比缩放）。
    ///
    /// 聚能是各剧本共同的资源动作，不承载模板判别信息；零质量会让每次聚能都吃
    /// ρ 地板、系统性惩罚所有假设（引擎实测聚能约占全部动作 11%）。基线只进
    /// 似然，**不进执行器策略**（否则聚能会成为「无偏好动作」的兜底，实测 A11
    /// 被抬到 40.8%——那是策略失真，不是真实聚能率）。REFILL_BASE 属 P1 标定项。
    pub fn bucket_weights(self) -> [f64; BUCKET_COUNT] {
        let mut w = self.preference_weights();
        for v in w.iter_mut() {
            *v *= 1.0 - REFILL_BASE;
        }
        w[ActionBucket::Refill.index()] = REFILL_BASE;
        w
    }
}

/// 七类模板（T1~T7）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TemplateKind {
    T1,
    T2,
    T3,
    T4,
    T5,
    T6,
    T7,
}

pub const TEMPLATE_COUNT: usize = 7;

impl TemplateKind {
    pub const ALL: [TemplateKind; TEMPLATE_COUNT] = [
        TemplateKind::T1,
        TemplateKind::T2,
        TemplateKind::T3,
        TemplateKind::T4,
        TemplateKind::T5,
        TemplateKind::T6,
        TemplateKind::T7,
    ];

    pub fn index(self) -> usize {
        match self {
            TemplateKind::T1 => 0,
            TemplateKind::T2 => 1,
            TemplateKind::T3 => 2,
            TemplateKind::T4 => 3,
            TemplateKind::T5 => 4,
            TemplateKind::T6 => 5,
            TemplateKind::T7 => 6,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            TemplateKind::T1 => "T1 快攻",
            TemplateKind::T2 => "T2 条件启动",
            TemplateKind::T3 => "T3 轮转",
            TemplateKind::T4 => "T4 消耗",
            TemplateKind::T5 => "T5 控能",
            TemplateKind::T6 => "T6 强化接力",
            TemplateKind::T7 => "T7 天气锁定",
        }
    }
}

/// 模板变体（T2 的 a/b 子型；其余仅 Default）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TemplateVariant {
    Default,
    /// T2a 自造条件（沙暴地刺类）
    A,
    /// T2b 借力型（空空颅类；前段近似 Φ9）
    B,
}

// 2026-10-17 用户拍板（v2）：尾部去收敛——各模板保留一次 Φ8 收割后回摆到自身
// 签名阶段，避免七类全部收敛到同一个 Φ8（长对局尾段证据饱和）。T7 第二相位同步
// 对齐天气签名（Φ7）；此为 v2 公平实验采用的完整序列。
const T1_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Probe, PhasePrimitive::Pressure, PhasePrimitive::Pressure, PhasePrimitive::Pressure];
const T2A_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Setup, PhasePrimitive::Setup, PhasePrimitive::Harvest, PhasePrimitive::Setup];
const T2B_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Probe, PhasePrimitive::Setup, PhasePrimitive::Harvest, PhasePrimitive::Setup];
const T3_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Pivot, PhasePrimitive::Pivot, PhasePrimitive::Harvest, PhasePrimitive::Pivot];
const T4_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Attrition, PhasePrimitive::Attrition, PhasePrimitive::Harvest, PhasePrimitive::Attrition];
const T5_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Denial, PhasePrimitive::Denial, PhasePrimitive::Harvest, PhasePrimitive::Denial];
const T6_SEQ: &[PhasePrimitive] = &[PhasePrimitive::StackBuff, PhasePrimitive::StackBuff, PhasePrimitive::Harvest, PhasePrimitive::StackBuff];
const T7_SEQ: &[PhasePrimitive] = &[PhasePrimitive::Lock, PhasePrimitive::Lock, PhasePrimitive::Harvest, PhasePrimitive::Lock];

/// 默认阶段序列（T2 返回两条：[A=自造, B=借力]；其余单条）。
pub fn default_sequences(t: TemplateKind) -> &'static [&'static [PhasePrimitive]] {
    match t {
        TemplateKind::T1 => &[T1_SEQ],
        TemplateKind::T2 => &[T2A_SEQ, T2B_SEQ],
        TemplateKind::T3 => &[T3_SEQ],
        TemplateKind::T4 => &[T4_SEQ],
        TemplateKind::T5 => &[T5_SEQ],
        TemplateKind::T6 => &[T6_SEQ],
        TemplateKind::T7 => &[T7_SEQ],
    }
}

/// 复合剧本的阶段段：携带**来源模板**（供模板层时间占比分摊；T-10：占比口径=Σk）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhaseSegment {
    pub source: TemplateKind,
    pub phase: PhasePrimitive,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_primitives_have_normalized_weights() {
        assert_eq!(PhasePrimitive::ALL.len(), PHASE_COUNT);
        for p in PhasePrimitive::ALL {
            let pref = p.preference_weights();
            let sum: f64 = pref.iter().sum();
            assert!((sum - 1.0).abs() < 1e-12, "{:?} 策略权重和应为 1（实际 {sum}）", p);
            assert_eq!(pref[ActionBucket::Refill.index()], 0.0, "执行器策略不含聚能基线");
            let w = p.bucket_weights();
            let sum: f64 = w.iter().sum();
            assert!((sum - 1.0).abs() < 1e-12, "{:?} 似然权重和应为 1（实际 {sum}）", p);
            assert!(
                (w[ActionBucket::Refill.index()] - REFILL_BASE).abs() < 1e-12,
                "{:?} 聚能基线质量应恒为 REFILL_BASE",
                p
            );
        }
    }

    #[test]
    fn seven_templates_and_t2_has_two_sequences() {
        assert_eq!(TemplateKind::ALL.len(), TEMPLATE_COUNT);
        for t in TemplateKind::ALL {
            let seqs = default_sequences(t);
            assert!(!seqs.is_empty());
            for seq in seqs {
                assert!(!seq.is_empty());
                // v2：T1 快攻为纯压制序列（无独立 Φ8 收割）；其余模板保留一次 Φ8。
                assert!(
                    seq.contains(&PhasePrimitive::Harvest) || t == TemplateKind::T1,
                    "v2 默认序列：除 T1 外须包含一次 Φ8 收割"
                );
            }
        }
        assert_eq!(default_sequences(TemplateKind::T2).len(), 2, "T2 拆 a/b 两条");
        assert_eq!(default_sequences(TemplateKind::T1).len(), 1);
    }

    #[test]
    fn phase_segment_carries_source_template() {
        let seg = PhaseSegment { source: TemplateKind::T2, phase: PhasePrimitive::Setup };
        assert_eq!(seg.source, TemplateKind::T2);
    }
}
