//! ADR-474 D1 决策点修订号跟踪器（同纪元内状态被真值改写的**观测序**次数）。
//!
//! ## 当前实际实现效果
//! - 纯逻辑、无 IO / 无全局状态（F12 / L2-004）：输入是会话连续状态，输出是修订号；
//! - 纪元 = `(state.turn, identity_fingerprint(state))`（与 TS 决策点
//!   `DecisionPointIdentity` 同源口径：回合 + 身份层指纹——谁在场 / 谁活着 / 谁阵亡；
//!   hp / energy / 冷却不进身份层），修订层判定复用
//!   [`crate::deep_advisor::state_fingerprint`]；
//! - `observe(state)` 语义：
//!   1. 首次观察（无纪元）⇒ 建立纪元，`revision = 0`；
//!   2. 纪元坐标（回合或身份层指纹）变化 ⇒ 新纪元，`revision` 归零；
//!   3. 纪元相同、全状态指纹变化 ⇒ 同纪元修订，`revision + 1`（饱和加，不溢出）；
//!   4. 二者皆同 ⇒ `revision` 不变（重复读取幂等）。
//! - **观测口径**：wasm/FFI 在协议真值注入结束处主动 `observe`（主改写路径 ⇒ 修订号由
//!   改写序列决定、不随读取节奏变化）；读取边界（advice / 会话快照导出 / LLM 上下文）
//!   再做一次幂等 `observe`，兜底其它状态写入路径。重复观察同状态幂等；两次观察之间的
//!   多次状态改写合并为一次修订（与 TS 决策点去抖观察同口径）。用于派生
//!   `public_job_decision_seed` 与 `belief_snapshot.identity.revision`（写入
//!   `AdvisorBeliefSetup.revision`）；不是「引擎内部原始写入次数」计数器。
//!
//! ✅ 符合 L1-016（单一判定源）/ L1-018（身份/指纹来自引擎单点）/ L2-004（可单测）

use battle_core::models::battle_state::BattleState;

use crate::deep_advisor::{identity_fingerprint, state_fingerprint};

/// 决策点修订号跟踪器（ADR-474 D1；每个会话一份，新对局重建归零）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DecisionRevisionTracker {
    /// 当前纪元坐标 `(turn, 身份层指纹)`（None = 尚未观察过状态）。
    epoch: Option<(i32, String)>,
    /// 当前纪元内最近一次观察到的全状态指纹（修订层）。
    state_fingerprint: Option<String>,
    /// 同纪元内观察到的修订次数（纪元变化归零）。
    revision: u32,
}

impl DecisionRevisionTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// 观察一份会话状态并返回当前修订号（语义见模块注释；重复观察同状态幂等）。
    pub fn observe(&mut self, state: &BattleState) -> u32 {
        let epoch = (state.turn, identity_fingerprint(state));
        let fingerprint = state_fingerprint(state);
        match self.epoch.as_ref() {
            Some(prev) if *prev == epoch => {
                if self.state_fingerprint.as_deref() != Some(fingerprint.as_str()) {
                    self.state_fingerprint = Some(fingerprint);
                    self.revision = self.revision.saturating_add(1);
                }
            }
            _ => {
                self.epoch = Some(epoch);
                self.state_fingerprint = Some(fingerprint);
                self.revision = 0;
            }
        }
        self.revision
    }

    /// 最近一次观察到的修订号（未观察过 = 0）。
    pub fn revision(&self) -> u32 {
        self.revision
    }

    /// 当前纪元回合号（未观察过 = None）。
    pub fn epoch_turn(&self) -> Option<i32> {
        self.epoch.as_ref().map(|(turn, _)| *turn)
    }

    /// 当前纪元身份层指纹（未观察过 = None）。
    pub fn epoch_identity(&self) -> Option<&str> {
        self.epoch.as_ref().map(|(_, fp)| fp.as_str())
    }

    /// 当前纪元内最近一次观察到的全状态指纹（未观察过 = None）。
    pub fn state_fingerprint(&self) -> Option<&str> {
        self.state_fingerprint.as_deref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill(name: &str, cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            energy_cost: cost,
            ..Default::default()
        }
    }

    fn pet(name: &str, skills: Vec<BattleSkillSpec>) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                name: name.to_string(),
                stats: PetStatsSpec::default(),
                skills,
                ..Default::default()
            },
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            ..Default::default()
        }
    }

    fn state() -> BattleState {
        let mut s = BattleState::default();
        s.sides = vec![
            BattleSide {
                pets: vec![
                    pet("甲", vec![skill("火苗", 2), skill("大招", 6)]),
                    pet("乙", vec![skill("水枪", 2)]),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![pet("敌", vec![skill("撞击", 1)])],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ];
        s
    }

    #[test]
    fn same_epoch_state_changes_increment_revision_idempotently() {
        let mut tracker = DecisionRevisionTracker::new();
        let mut s = state();
        assert_eq!(tracker.observe(&s), 0, "首次观察建立纪元，修订号 0");
        assert_eq!(tracker.revision(), 0);
        assert!(tracker.epoch_identity().is_some());
        assert_eq!(tracker.observe(&s), 0, "同状态重复观察幂等");

        // 修订层（hp / energy / 冷却）变化 ⇒ 同纪元修订 +1。
        s.sides[0].pets[0].current_hp -= 7;
        assert_eq!(tracker.observe(&s), 1, "同纪元 hp 改写 = 修订 1");
        assert_eq!(tracker.observe(&s), 1, "同状态重复观察不得重复计数");

        s.sides[0].pets[0].energy -= 2;
        assert_eq!(tracker.observe(&s), 2, "第二次同纪元改写 = 修订 2");
        s.sides[0].pets[0]
            .skill_cooldowns
            .insert("大招".to_string(), 2);
        assert_eq!(tracker.observe(&s), 3, "冷却改写也属修订层");
    }

    #[test]
    fn epoch_change_by_identity_or_turn_resets_revision() {
        let mut tracker = DecisionRevisionTracker::new();
        let mut s = state();
        assert_eq!(tracker.observe(&s), 0);
        s.sides[0].pets[0].current_hp -= 1;
        assert_eq!(tracker.observe(&s), 1);
        let old_epoch = tracker.epoch_identity().map(str::to_string);

        // 身份层变化：换出战位 ⇒ 新纪元，修订号归零。
        s.sides[0].current_idx = 1;
        assert_eq!(tracker.observe(&s), 0, "新纪元修订号归零");
        assert_ne!(
            tracker.epoch_identity().map(str::to_string),
            old_epoch,
            "身份层变化必须切换纪元"
        );
        // 新纪元内再修订 ⇒ 1（不继承旧纪元计数）。
        s.sides[0].pets[1].current_hp -= 5;
        assert_eq!(tracker.observe(&s), 1);

        // 回合推进同样切换纪元（ADR-474 D1 纪元含协议回合；与 TS 决策点 identity 同口径）。
        let turn_before = s.turn;
        s.turn += 1;
        assert_eq!(tracker.observe(&s), 0, "回合推进 ⇒ 新纪元修订号归零");
        assert_eq!(tracker.epoch_turn(), Some(turn_before + 1));
        s.sides[0].pets[1].current_hp -= 1;
        assert_eq!(tracker.observe(&s), 1, "新回合内修订重新从 1 计");

        // 阵亡 / 命格扣减同样属身份层（同一回合内）。
        let before_epoch = tracker.epoch_identity().map(str::to_string);
        s.sides[1].lives -= 1;
        assert_eq!(tracker.observe(&s), 0);
        assert_ne!(tracker.epoch_identity().map(str::to_string), before_epoch);
    }

    #[test]
    fn separate_sessions_have_independent_trackers() {
        let mut a = DecisionRevisionTracker::new();
        let mut b = DecisionRevisionTracker::new();
        let mut s = state();
        assert_eq!(a.observe(&s), 0);
        s.sides[0].pets[0].current_hp -= 3;
        assert_eq!(a.observe(&s), 1);
        assert_eq!(b.observe(&s), 0, "另一会话首次观察从 0 开始");
        assert_eq!(b.revision(), 0);
    }
}
