//! 信念台账（事件日志 + 从初值重放）——规划稿 v1.5 §1.2/§三。
//!
//! 实际实现效果：
//! - 台账 = **事件日志 + 派生状态**；`replay()` 从初值假设集 + 保留事件序列**重算**
//!   （不回滚增量补丁）——撤回 = 移出日志后整体重放，**天然无重复/无遗漏**，
//!   不维护"已消费"去重状态（消费一次 = 事件序列天然一次性，张力 3 收敛）；
//! - `hard_prune` 只接受 [PruneEvidence]（**封闭枚举**——弱证据在类型上无变体可表达，
//!   §八-R1 类型门禁的第一层；完整审计构造器在 P1 接入协议真值层观测后实现）；
//! - [BeliefSnapshot]：冻结快照（消费方只读；expand 完成后以新 seq 原子发布）。

use super::belief::{BeliefState, Hypothesis};
use super::bucket::BUCKET_COUNT;

/// 确定性证伪证据（封闭枚举——弱证据无变体，构造层即拒绝）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PruneEvidence {
    /// 全技能揭示且无该前置技。
    SkillExhausted { skill: String },
    /// 揭示形态使剧本前置不可能。
    FormMismatch { form: String },
    /// 配置反推矛盾（ADR-112 反推链钉死与剧本前置冲突）。
    ConfigContradiction { detail: String },
}

/// 台账事件（seq 单调递增；重放按序消费一次）。
#[derive(Debug, Clone)]
pub enum BeliefEvent {
    /// 观测批次（动作桶计数，含零频桶——全 10 维）。
    Observation { counts: [u32; BUCKET_COUNT] },
    /// 确定性证伪剪枝。
    Prune { hypothesis_id: u32, evidence: PruneEvidence },
    /// 扩张：新假设实例加入（生成器产物；w0 创建时冻结）。
    Expand { hypotheses: Vec<Hypothesis> },
}

/// 信念台账（单一真相源 = 初值 + 事件序列）。
#[derive(Debug, Clone)]
pub struct BeliefLedger {
    initial: Vec<Hypothesis>,
    rho: f64,
    events: Vec<(u64, BeliefEvent)>,
    next_seq: u64,
}

impl BeliefLedger {
    /// `rho` = 似然平滑系数（<1 强制——ρ=1 即软证据硬剪枝，N-6）。
    pub fn new(initial: Vec<Hypothesis>, rho: f64) -> Self {
        debug_assert!(rho < 1.0, "ρ 必须 <1（ρ=1 违反防 −∞ 硬证伪耦合）");
        Self { initial, rho, events: Vec::new(), next_seq: 1 }
    }

    pub fn push(&mut self, event: BeliefEvent) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        self.events.push((seq, event));
        seq
    }

    /// 撤回：从日志移除该 seq 的事件（后续重放从初值重算——不需要去重状态回滚）。
    pub fn retract(&mut self, seq: u64) -> bool {
        let before = self.events.len();
        self.events.retain(|(s, _)| *s != seq);
        self.events.len() != before
    }

    pub fn len(&self) -> usize {
        self.events.len()
    }

    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    /// 重放：从初值 + 保留事件重算派生状态（确定性；同日志必得同后验）。
    pub fn replay(&self) -> BeliefState {
        let mut state = BeliefState::new(self.initial.clone());
        for (_, ev) in &self.events {
            match ev {
                BeliefEvent::Observation { counts } => {
                    state.update_batch(counts, self.rho, true);
                }
                BeliefEvent::Prune { hypothesis_id, .. } => {
                    let _ = state.prune(*hypothesis_id);
                }
                BeliefEvent::Expand { hypotheses } => {
                    for h in hypotheses {
                        state.add(h.clone());
                    }
                }
            }
        }
        state
    }

    /// 冻结快照（seq = 已应用事件的最大 seq；空日志为 0）。
    pub fn snapshot(&self) -> BeliefSnapshot {
        BeliefSnapshot { seq: self.events.last().map(|(s, _)| *s).unwrap_or(0), state: self.replay() }
    }
}

/// 冻结快照（消费方只读；不持有可变引用）。
#[derive(Debug, Clone)]
pub struct BeliefSnapshot {
    pub seq: u64,
    pub state: BeliefState,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perception::intent::bucket::ActionBucket;
    use crate::perception::intent::primitive::{TemplateKind, TemplateVariant};

    fn counts3(bucket: ActionBucket) -> [u32; BUCKET_COUNT] {
        let mut c = [0u32; BUCKET_COUNT];
        c[bucket.index()] = 3;
        c
    }

    fn initial() -> Vec<Hypothesis> {
        vec![
            Hypothesis::from_template(1, TemplateKind::T1, TemplateVariant::Default, 0.5),
            Hypothesis::from_template(2, TemplateKind::T2, TemplateVariant::A, 0.5),
        ]
    }

    #[test]
    fn replay_is_deterministic() {
        let mut ledger = BeliefLedger::new(initial(), 0.95);
        ledger.push(BeliefEvent::Observation { counts: counts3(ActionBucket::HighDamage) });
        ledger.push(BeliefEvent::Observation { counts: counts3(ActionBucket::Buff) });
        let a = ledger.replay();
        let b = ledger.replay();
        let wa: Vec<f64> = a.alive().map(|h| h.w).collect();
        let wb: Vec<f64> = b.alive().map(|h| h.w).collect();
        assert_eq!(wa, wb, "同日志重放必须逐位一致");
        assert_eq!(ledger.snapshot().seq, 2);
    }

    #[test]
    fn retract_restores_by_replay() {
        let mut ledger = BeliefLedger::new(initial(), 0.95);
        let s1 = ledger.push(BeliefEvent::Observation { counts: counts3(ActionBucket::HighDamage) });
        ledger.push(BeliefEvent::Observation { counts: counts3(ActionBucket::Buff) });
        let after_two: Vec<f64> = ledger.replay().alive().map(|h| h.w).collect();
        assert!(ledger.retract(s1));
        let after_retract: Vec<f64> = ledger.replay().alive().map(|h| h.w).collect();
        assert_ne!(after_two, after_retract, "撤回观测后重放须变化");
        // 撤回到只剩一条观测，与"只推过一次 Buff"等价
        let mut fresh = BeliefLedger::new(initial(), 0.95);
        fresh.push(BeliefEvent::Observation { counts: counts3(ActionBucket::Buff) });
        let fresh_w: Vec<f64> = fresh.replay().alive().map(|h| h.w).collect();
        assert_eq!(after_retract, fresh_w, "撤回=移出后整体重放，与少一条的日志等价");
        assert!(!ledger.retract(999), "不存在的 seq 撤回应返回 false");
    }

    #[test]
    fn prune_removes_and_expand_adds() {
        let mut ledger = BeliefLedger::new(initial(), 0.95);
        ledger.push(BeliefEvent::Prune {
            hypothesis_id: 2,
            evidence: PruneEvidence::SkillExhausted { skill: "过山车".into() },
        });
        let st = ledger.replay();
        assert_eq!(st.alive().count(), 1);
        assert!(st.alive().all(|h| h.id == 1));
        ledger.push(BeliefEvent::Expand {
            hypotheses: vec![Hypothesis::from_template(3, TemplateKind::T4, TemplateVariant::Default, 0.3)],
        });
        assert_eq!(ledger.replay().alive().count(), 2);
    }
}
