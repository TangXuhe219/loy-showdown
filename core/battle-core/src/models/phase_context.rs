use std::collections::{HashMap, HashSet};

use super::battle_skill_spec::BattleSkillSpec;
use super::counter_type::CounterType;

/// 阶段作用域上下文。
///
/// 集中管理"仅在某个阶段内有效"的临时字段，阶段结束时清空。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct PhaseContext {
    /// 传动阶段：上次传动后各方的技能位置变化（按 side，技能 ID 集合；
    /// 对齐 Dart `Map<int, Set<String>>`，P1-10 契约）。
    pub last_transmission_changes: [HashSet<String>; 2],
    /// 回合开始特性阶段：预测的最大 incoming 伤害（按 side 分存，[side] =
    /// 该方本回合可能受到的最大伤害；CORR-BATTLE-012 补实，对齐 Dart
    /// `predictedMaxIncomingDamage[i]`，此前为单 Option 骨架）。
    pub predicted_max_incoming_damage: [i32; 2],
    /// 换人阶段：是否在主动换人阶段中。
    pub in_active_switch_phase: bool,
    /// 技能阶段：当前技能先手方索引。
    pub current_skill_first_idx: Option<usize>,
    /// 技能阶段：被打断的技能索引。
    pub interrupted_skill_index: Option<i32>,
    /// 技能阶段：上次应对类型。
    pub last_counter_type: Option<CounterType>,
    /// 技能阶段：应对成功方索引。
    pub counter_success_side: Option<usize>,
    /// 应对时已取得脱离资格，承伤后才执行。绑定原出战位，可在暂停后恢复。
    ///
    /// 不加 `skip_serializing_if`：`PhaseContext` 随 `BattleState` 进军师快照（postcard，
    /// 按位置读字段）——`None` 时省略字段会让后续字段整体错位，解码报
    /// `DeserializeBadOption`。`default` 已保证旧 JSON 输入可缺省。
    #[serde(default)]
    pub committed_exit: Option<(usize, usize)>,
    #[serde(default)]
    pub locks_at_switch: [Option<(usize,i32)>;2],
    /// In faint order: (side, original slot, outstanding magic loss).
    /// （同 `committed_exit`：空 Vec 也必须写出长度，不得按 `skip_serializing_if` 省略。）
    #[serde(default)]
    pub vacancies: Vec<(usize,usize,i32)>,
    #[serde(default)]
    pub chain_target: Option<(usize,usize)> ,
    pub inherited_on_exit: bool,
    pub contact_hits: i32,
    /// 技能阶段：是否为额外迸发执行。
    pub is_extra_burst_execution: bool,
    /// 技能阶段：是否为额外迅捷释放。
    pub is_extra_swift_release: bool,
    /// 技能阶段：是否为额外使用次数释放。
    pub is_extra_use_release: bool,
    /// 技能阶段：当前触发迸发的方索引（供 _resolveSkill 查询迸发威力加成）。
    pub burst_active_side: Option<usize>,
    /// 技能阶段：待执行的额外迸发释放方索引（双联脉冲等）。
    pub pending_extra_burst_attacker: Option<usize>,
    /// 技能阶段：迸发计数（已触发的迸发技能数）。
    ///
    /// 引擎在迸发判定块开头快照（= triggeredBurstSkillNames.length，
    /// 不含本次正在触发的迸发），供雷暴 get_burst_cost_delta /
    /// get_burst_fixed_power_bonus 两次查询读到一致的 N（对齐 Dart
    /// `PhaseContext.burstCount`，阶段3.16-30）。
    pub burst_count: i32,
    /// 技能阶段：当前选择技能的分支。
    pub current_skill_choice: Option<String>,
    #[serde(default)]
    pub active_cost_delta: Option<(usize, i32)>,
    /// 技能阶段：被击败精灵的中毒状态层数（感染病用）。
    ///
    /// 引擎在阵亡结算（6a process_faints）**之前**捕获（对齐 Dart
    /// `PhaseContext.defeatedPetPoisonStacks`）：阵亡结算会换上替补精灵，
    /// 届时通过 currentPet 再也读不到原精灵的中毒状态。未击败时为 None。
    pub defeated_pet_poison_stacks: Option<i32>,
    /// 技能阶段：本回合被应对的技能 spec 快照（key = 应对方 side_idx，value = 被应对技能）。
    /// 应对检测时填充（打断判定前），供"透镜实验"暗分支查询。
    pub countered_skill_specs: HashMap<usize, BattleSkillSpec>,
    /// 技能阶段：本阶段双方实际技能行动快照（暂停-恢复用）。
    ///
    /// 对齐 Dart `PhaseContext.selectedSkillIndicesThisTurn`：技能阶段正常流程中
    /// 确定实际技能行动（含迅捷覆写/应对打断）后快照，暂停-恢复时（turn_resume_step
    /// 6/7/8）从快照重建 skill_actions，避免重新从 actions 推导导致换人后的
    /// 新精灵被错误分配技能。阶段结束时随 [Self::reset_skill] 清空。
    pub selected_skill_indices_this_turn: [Option<usize>; 2],
    #[serde(default)]
    pub action_costs: [Option<(usize, i32)>; 2],
    /// 抑制日志输出（伤害预计算阶段使用）。
    pub suppress_logs: bool,
    #[serde(default)]
    pub prepared_turn: Option<i32>,
    // Scoped to the post-damage callback after a possible replacement.
    #[serde(skip)]
    pub defeated_slot: Option<usize>,
}

impl PhaseContext {
    /// 重置传动阶段字段（每回合 1.8 开始前调用，对齐 Dart resetTransmissionPhase）。
    pub fn reset_transmission(&mut self) {
        for set in &mut self.last_transmission_changes {
            set.clear();
        }
    }

    /// 重置回合开始特性阶段字段。
    pub fn reset_turn_start(&mut self) {
        self.action_costs = [None; 2];
        self.predicted_max_incoming_damage = [0; 2];
    }

    /// 重置换人阶段字段。
    pub fn reset_switch(&mut self) {
        self.in_active_switch_phase = false;
    }

    /// 重置技能阶段字段。
    pub fn reset_skill(&mut self) {
        self.current_skill_first_idx = None;
        self.interrupted_skill_index = None;
        self.last_counter_type = None;
        self.counter_success_side = None;
        self.committed_exit = None;
        self.is_extra_burst_execution = false;
        self.is_extra_swift_release = false;
        self.is_extra_use_release = false;
        self.burst_active_side = None;
        self.pending_extra_burst_attacker = None;
        self.burst_count = 0;
        self.current_skill_choice = None;
        self.active_cost_delta = None;
        self.defeated_pet_poison_stacks = None;
        self.selected_skill_indices_this_turn = [None, None];
        self.countered_skill_specs.clear();
    }
}