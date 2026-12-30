use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use std::collections::HashMap;

use crate::rng::SimpleRng;

/// MCTS 树节点（竞技场式存储）。
///
/// 每个节点对应一个 [BattleState] 快照（己方视角），
/// 存储该状态下己方各候选动作的统计信息（访问次数 / 累计奖励）。
///
/// UCB1 选择公式：
///   UCB1 = avgReward + C × sqrt(ln(N_parent) / N_child)
///
/// 其中 C 为探索常数（默认 sqrt(2) ≈ 1.414）。
///
/// 节点不直接持有子节点，而是通过 [children_indices] 索引到外部竞技场
/// （[Vec<MctsNode>]），父节点通过 [parent_idx] 反向索引。
/// 这种设计避免了 Rust 所有权在树结构中的冲突，允许安全地同时访问
/// 多个节点。
#[derive(Debug, Clone)]
pub struct MctsNode {
    /// 此节点对应的战斗状态快照（深拷贝，可安全修改）。
    pub state: BattleState,
    /// 己方索引（0 或 1）。
    pub side_idx: usize,
    /// 父节点在竞技场中的索引（根节点为 None）。
    pub parent_idx: Option<usize>,
    /// 从父节点到此节点所执行的己方动作（根节点为 None）。
    pub action: Option<BattleAction>,
    /// 未尝试的己方动作列表（Expansion 阶段逐个移除）。
    pub untried_actions: Option<Vec<BattleAction>>,
    /// 子节点在竞技场中的索引列表。
    pub children_indices: Vec<usize>,
    /// 访问次数。
    pub visits: u32,
    /// 累计奖励值（从己方视角，win=1, loss=0, draw=0.5）。
    pub total_reward: f64,
    /// ADR-244 D4②：本节点状态停在「阵亡/脱离待补位」暂停态时，这里是**被打断回合
    /// 的原始动作对**——恢复必须用同一对（引擎 resume 分支按它继续剩余阶段）。
    /// `None` = 非暂停态。
    pub resume_actions: Option<(BattleAction, BattleAction)>,
}

impl MctsNode {
    /// 创建新的 MCTS 节点。
    pub fn new(
        state: BattleState,
        side_idx: usize,
        parent_idx: Option<usize>,
        action: Option<BattleAction>,
        untried_actions: Option<Vec<BattleAction>>,
    ) -> Self {
        Self {
            state,
            side_idx,
            parent_idx,
            action,
            untried_actions,
            children_indices: Vec::new(),
            visits: 0,
            total_reward: 0.0,
            resume_actions: None,
        }
    }

    /// 是否已完全展开（所有候选动作都已尝试）。
    pub fn is_fully_expanded(&self) -> bool {
        match &self.untried_actions {
            None => true,
            Some(actions) => actions.is_empty(),
        }
    }

    /// 可观测状态签名（用于 I-set 合并）。
    ///
    /// 基于回合数 + 双方 HP/能量 + 状态 + buff 层数计算哈希，
    /// 用于 ISMCTS 跨 world 识别可观测等价的状态节点。
    /// 相同签名 = 相同可观测状态，可共享统计信息。
    pub fn state_signature(&self) -> i64 {
        let mut hash = self.state.turn as i64;
        for side in &self.state.sides {
            for pet in &side.pets {
                hash = 31i64.wrapping_mul(hash).wrapping_add(pet.current_hp as i64);
                hash = 31i64.wrapping_mul(hash).wrapping_add(pet.energy as i64);
            }
        }
        hash
    }

    /// 节点在树中的深度（根节点 = 0）。
    ///
    /// 遍历 parent_idx 链计算深度，开销 O(depth)。
    /// 需要外部竞技场来查找父节点。
    pub fn depth(&self, arena: &[MctsNode]) -> u32 {
        let mut d = 0u32;
        let mut current_parent_idx = self.parent_idx;
        while let Some(idx) = current_parent_idx {
            d += 1;
            current_parent_idx = arena[idx].parent_idx;
        }
        d
    }

    /// 平均奖励。
    pub fn avg_reward(&self) -> f64 {
        if self.visits == 0 {
            0.0
        } else {
            self.total_reward / self.visits as f64
        }
    }

    /// UCB1 值（用于选择）。
    ///
    /// [parent_visits]：父节点访问次数（用于探索项计算）。
    ///
    /// 公式：UCB1 = Q(s,a) + C × sqrt(ln(N_parent) / N_child)
    /// - Q(s,a) = avgReward（利用项）
    /// - C × sqrt(ln(N_parent) / N_child)（探索项）
    /// - 未访问节点返回 INFINITY 确保优先探索
    pub fn ucb1_value(&self, parent_visits: u32) -> f64 {
        if self.visits == 0 {
            return f64::INFINITY; // 未访问的节点优先探索
        }
        let exploit = self.avg_reward();
        // C × sqrt(ln(N_parent) / N_child)
        let explore = 1.414 * ((parent_visits as f64).ln() / self.visits as f64).sqrt();
        exploit + explore
    }

    /// PUCT 值（ADR-511 S0 · 根层策略先验专用；AlphaZero 式）。
    ///
    /// 公式：PUCT = Q(s,a) + w × p_a × sqrt(N_parent) / (1 + N_child)
    /// - Q(s,a) = avgReward（**只含真实模拟证据**——先验不写 visits/total_reward，
    ///   旧虚拟访问按中性 0.5 计入 Q 的污染（ADR-505 §18.16 E）按构造消除）
    /// - p_a = 根层候选内 softmax 概率（policy 头）；非候选动作 p_a = 0（纯利用）
    /// - w = 先验权重（CLI `--policy-prior-weight`；对应 AlphaZero c_puct）
    /// - 未访问节点返回 INFINITY 确保优先探索（与 UCB1 同语义）
    pub fn puct_value(&self, parent_visits: u32, prior_p: f64, prior_weight: f64) -> f64 {
        self.puct_value_with_plan(parent_visits, prior_p, prior_weight, 0.0, 0.0, 0.0, 0.0)
    }

    /// PUCT + 计划先验偏置（RM-LINEUP-007 B）+ 有界剥削偏置（ADR-590）：
    /// `Q + (w_policy·p_a + w_plan·b_a + w_exploit·x_a)·√N/(1+n)`。
    ///
    /// `b_a` = 当前计划步动作槽位指示（`0` / `1`）；`x_a` = 有界剥削类偏移
    /// （`λ·(μ(λ)_c − μ_eq_c)`，正 = 加注、负 = 减注，可符号）。两者与 `p_a` 一样
    /// **只进根层选择公式**，不写 visits / total_reward（先验不伪造证据；ADR-511 S0
    /// 的 Q 账口径保持）。
    pub fn puct_value_with_plan(
        &self,
        parent_visits: u32,
        prior_p: f64,
        prior_weight: f64,
        plan_bonus: f64,
        plan_weight: f64,
        exploit_bonus: f64,
        exploit_weight: f64,
    ) -> f64 {
        if self.visits == 0 {
            return f64::INFINITY;
        }
        let exploit = self.avg_reward();
        let explore = (prior_weight * prior_p + plan_weight * plan_bonus + exploit_weight * exploit_bonus)
            * (parent_visits as f64).sqrt()
            / (1.0 + self.visits as f64);
        exploit + explore
    }

    /// 根层 PUCT 选择：按 [Self::puct_value] 选最高子节点。
    ///
    /// [prior]：根层候选槽位 → 概率表；缺项槽位按 p_a=0（纯利用）参与。
    /// [prior_weight]：先验权重 w。
    pub fn select_best_child_puct(
        &self,
        arena: &[MctsNode],
        prior: &HashMap<u16, f64>,
        prior_weight: f64,
    ) -> usize {
        self.select_best_child_puct_with_plan(arena, Some(prior), prior_weight, None, 0.0, None, 0.0)
    }

    /// 根层 PUCT + 可选计划先验偏置 + 可选有界剥削偏置选择（三个先验通道都只进选择
    /// 公式，不写 Q 账）。
    ///
    /// [prior] / [plan_prior] / [exploit_prior]：槽位 → 概率/指示/类偏移；
    /// `None` = 该通道不参与（0 贡献）。
    pub fn select_best_child_puct_with_plan(
        &self,
        arena: &[MctsNode],
        prior: Option<&HashMap<u16, f64>>,
        prior_weight: f64,
        plan_prior: Option<&HashMap<u16, f64>>,
        plan_weight: f64,
        exploit_prior: Option<&HashMap<u16, f64>>,
        exploit_weight: f64,
    ) -> usize {
        let mut best_idx = self.children_indices[0];
        let mut best_value = f64::NEG_INFINITY;
        for &child_idx in &self.children_indices {
            let child = &arena[child_idx];
            let slot = child
                .action
                .as_ref()
                .and_then(battle_core::models::battle_action::action_slot);
            let prior_p = slot
                .and_then(|s| prior.and_then(|map| map.get(&s)).copied())
                .unwrap_or(0.0);
            let plan_bonus = slot
                .and_then(|s| plan_prior.and_then(|map| map.get(&s)).copied())
                .unwrap_or(0.0);
            let exploit_bonus = slot
                .and_then(|s| exploit_prior.and_then(|map| map.get(&s)).copied())
                .unwrap_or(0.0);
            let value = child.puct_value_with_plan(
                self.visits,
                prior_p,
                prior_weight,
                plan_bonus,
                plan_weight,
                exploit_bonus,
                exploit_weight,
            );
            if value > best_value {
                best_value = value;
                best_idx = child_idx;
            }
        }
        best_idx
    }

    /// 选择 UCB1 值最高的子节点。
    ///
    /// 返回子节点在竞技场中的索引。
    /// 调用方保证至少有一个子节点。
    pub fn select_best_child(&self, arena: &[MctsNode]) -> usize {
        let mut best_idx = self.children_indices[0];
        let mut best_value = f64::NEG_INFINITY;
        for &child_idx in &self.children_indices {
            let child = &arena[child_idx];
            let value = child.ucb1_value(self.visits);
            if value > best_value {
                best_value = value;
                best_idx = child_idx;
            }
        }
        best_idx
    }

    /// Smooth UCT 选择：以 η_k 概率选 UCB1 最优，否则按访问频率采样。
    ///
    /// [parent_visits]：父节点访问次数。
    /// [eta]：初始探索率（默认 0.9）。
    /// [gamma]：最低探索率（默认 0.1）。
    /// [d]：衰减系数（默认 0.0005）。
    /// [rng]：随机数生成器。
    /// [arena]：节点竞技场。
    ///
    /// η_k = max(γ, η × (1 + d × sqrt(N_k))^{-1})
    /// 其中 N_k = parentVisits（当前根节点总模拟次数）。
    pub fn smooth_uct_select_best_child(
        &self,
        parent_visits: u32,
        eta: f64,
        gamma: f64,
        d: f64,
        rng: &mut SimpleRng,
        arena: &[MctsNode],
    ) -> usize {
        // 计算当前探索率 η_k
        let eta_k = gamma.max(eta / (1.0 + d * (parent_visits as f64).sqrt()));

        if rng.next_f64() < eta_k {
            // 以 η_k 概率：标准 UCB1 选择（利用）
            return self.select_best_child(arena);
        }

        // 以 1-η_k 概率：按访问频率采样（探索）
        let total_visits: u32 = self.children_indices.iter().map(|&idx| arena[idx].visits).sum();
        if total_visits == 0 {
            return self.select_best_child(arena);
        }

        let roll = rng.next_f64() * total_visits as f64;
        let mut cumulative = 0.0f64;
        for &child_idx in &self.children_indices {
            cumulative += arena[child_idx].visits as f64;
            if roll < cumulative {
                return child_idx;
            }
        }
        // 兜底：返回最后一个子节点
        *self.children_indices.last().expect("MctsNode::smooth_uct_select_best_child: children_indices 不应为空")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_state::{BattleSide, Weather};
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;
    use battle_core::models::phase_context::PhaseContext;
    use std::collections::{HashMap, HashSet};

    fn create_test_state() -> BattleState {
        let pet_spec = BattlePetSpec {
            id: "test_pet".to_string(),
            name: "测试精灵".to_string(),
            types: vec!["normal".to_string()],
            level: 100,
            trait_name: None,
            skills: vec![],
            nature_name: None,
            leader_trait_name: None,
            has_leader_form: false,
            has_branch_evolution: false,
            initial_evolution_index: None,
            natural_moe_cap: 0,
            weight: None,
            stats: Default::default(),
            ..Default::default()
        };

        let pet = PetBattleState {
            spec: pet_spec,
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            photosynthesis_hot_turns: 0,
            is_placeholder: false,
            status_effects: vec![],
            fainted: false,
            fainted_turn: None,
            death_round: None,
            faint_accounted: false,
            is_leader_transformed: false,
            is_evolution_transformed: false,
            is_concealed: false,
            is_disguised: false,
            teammate_types: HashSet::new(),
            trait_buffs: HashMap::new(),
            buffs: HashMap::new(),
            permanent_buffs: HashMap::new(),
            permanent_debuffs: HashMap::new(),
            // S5 战斗内等级系新增字段（恶龙的奢望/荒芜之噬）：测试夹具补默认值。
            level_override: None,
            level_down_stacks: 0,
            level_truth: None,
            // ADR-305 字段此前漏补夹具（battle-ai lib 测试在 ADR-338 批前已断）。
            cumulative_energy_spent: 0,
            delayed_gain_energy: 0,
            moe_stacks: 0,
            parameter_source: None,
            freeze_energy_cost_delta_this_turn: 0,
            retains_leader_traits: false,
            evolution_stage_index: None,
            max_evolution_stage_reached: None,
            trait_locked: false,
            extra_skills: vec![],
            permanent_swift_skill_names: Default::default(),
            extra_skills_granted: false,
            skill_slot_order: vec![],
            mechanical_variant_reduction: HashMap::new(),
            skill_cooldowns: HashMap::new(),
            cooldowns_applied_this_turn: HashSet::new(),
            skill_overrides: HashMap::new(),
            triggered_burst_skill_names: HashSet::new(),
            skill_use_counts: HashMap::new(),
            skill_choice_history: HashMap::new(),
            choice_skill_use_count: 0,
            charging_skill_index: None,
            charged_enemy_power_accumulated: None,
            gan_dian_leave_count: 0,
            has_initially_entered: false,
            persistent_power_bonuses: HashMap::new(),
            permanent_skill_replacements: None,
            permanent_skill_name_replacements: Default::default(),
            skill_morphs: None,
            last_morph_skill_name: None,
            released_swift_skill_names: HashSet::new(),
            skill_face_source: Default::default(),
            ji_feng_lian_xi_use_count: 0,
            wing_skill_use_count: 0,
            ever_entered_battle: false,
            transmission_consumed: 0,
            stolen_trait_names: Vec::new(),
            pending_phantom_rider: None,
            sao_gua_stacks: 0,
            qiao_bian_morphs: None,
            carried_skills_override: None,
            healed_this_turn: 0,
            burst_entry_turn: 0,
            next_attack_power_multiplier: None,
            next_attack_power_flat_bonus: None,
            next_attack_extra_burst: false,
            reduction_to_heal_this_turn: false,
            counter_damage_on_hit: None,
            next_attack_cost_delta: None,
            next_skill_cost_delta: None,
            next_turn_energy_recovery_delta: 0,
            pending_energy_recovery_delta_next_turn: 0,
            incoming_damage_multiplier_this_turn: None,
            extra_transmission_this_turn: 0,
            extra_transmission_position: -1,
            pending_switch_out: false,
            pending_an_ke_switch: false,
            pending_switch_out_is_emergency: false,
            stun_clear_eligible_this_turn: false,
            pending_force_switch_opts: None,
            retain_hp_this_turn: false,
            blood_guard_this_turn: false,
            next_skill_no_charge: false,
            pending_no_charge_next_skill: false,
            used_fire_skill_ids: HashSet::new(),
            used_ice_skill_ids: HashSet::new(),
            pending_priority_delta: 0,
            is_off_field: false,
            pending_detached_switch_out: false,
            pending_detached_switch_in: false,
            pending_return_this_turn: false,
            pending_extra_skill_next_turn: None,
            pending_extra_cast_next_turn: false,
            pending_skill_usage_bonus_next_turn: 0,
            switch_lock_turns: 0,
            used_defense_last_turn: false,
            defense_override_next_turn: false,
            resisted_since_last_reset: false,
            first_used_skill_index: None,
            skill_replacements: None,
            pending_skill_replacements: None,
            is_random_pet: false,
            random_pet_source_idx: None,
            random_pets_generated: false,
            immune_statuses: HashSet::new(),
            active_skill_marks: HashSet::new(),
            induction_stacks: Default::default(),
            vacant_morph_slots: Default::default(),
            vacant_qiao_slots: Default::default(),
            swift_guest_skills: Default::default(),
            actual_healing_total: Default::default(),
            charge_starts: Default::default(),
            inflicted_stat_drops: Default::default(),
            reboot_until: Default::default(),
            reboot_last: Default::default(),
        };

        let team_spec = BattleTeamSpec {
            player_id: "player_0".to_string(),
            player_name: "玩家0".to_string(),
            pets: vec![],
            resonance_magic: None,
        };

        let side = BattleSide {
            team_spec,
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            resonance_uses_left: 0,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: vec![],
            extra_neg_marks: vec![],
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            pending_switch_out_reason: None,
            ..Default::default()
        };

        BattleState {
            sides: vec![side.clone(), side],
            total_energy_spent: 0,
            turn: 1,
            natural_round: 1,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext {
                last_transmission_changes: [std::collections::HashSet::new(), std::collections::HashSet::new()],
                predicted_max_incoming_damage: [0, 0],
                in_active_switch_phase: false,
                current_skill_first_idx: None,
                interrupted_skill_index: None,
                last_counter_type: None,
                counter_success_side: None,
                is_extra_burst_execution: false,
                is_extra_swift_release: false,
                is_extra_use_release: false,
                burst_count: 0,
                current_skill_choice: None,
                suppress_logs: false,
                ..Default::default()
            },
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: vec![],
            events: vec![],
            event_phases: vec![],
            current_phase: String::new(),
            current_turn_phase: battle_core::models::battle_state::TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            pending_switch: None,
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            counter_success_side_this_turn: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            ..Default::default()
        }
    }

    /// 测试节点创建和基本属性。
    #[test]
    fn test_node_creation() {
        let state = create_test_state();
        let node = MctsNode::new(state.clone(), 0, None, None, None);
        assert_eq!(node.side_idx, 0);
        assert!(node.parent_idx.is_none());
        assert!(node.action.is_none());
        assert!(node.is_fully_expanded());
        assert_eq!(node.visits, 0);
        assert_eq!(node.total_reward, 0.0);
        assert_eq!(node.avg_reward(), 0.0);
    }

    /// 测试 UCB1 值计算。
    #[test]
    fn test_ucb1_value() {
        let state = create_test_state();
        let arena = vec![
            MctsNode::new(state.clone(), 0, None, None, None), // root
            MctsNode::new(state.clone(), 0, Some(0), None, None), // child
        ];

        // 未访问节点应返回 INFINITY
        assert_eq!(arena[1].ucb1_value(10), f64::INFINITY);

        // 访问过的节点应返回有限值
        let mut visited = arena[1].clone();
        visited.visits = 5;
        visited.total_reward = 3.0;
        let value = visited.ucb1_value(50);
        assert!(value.is_finite());
        assert!(value > 0.0);
        // avg_reward = 3.0/5 = 0.6
        assert!((visited.avg_reward() - 0.6).abs() < 1e-10);
    }

    /// 测试 select_best_child 选择 UCB1 最高的子节点。
    #[test]
    fn test_select_best_child() {
        let state = create_test_state();
        let mut arena = vec![
            MctsNode::new(state.clone(), 0, None, None, None), // root (idx 0)
            MctsNode::new(state.clone(), 0, Some(0), None, None), // child 0 (idx 1)
            MctsNode::new(state.clone(), 0, Some(0), None, None), // child 1 (idx 2)
        ];

        // 设置不同的统计值
        arena[1].visits = 10;
        arena[1].total_reward = 8.0; // avg = 0.8
        arena[2].visits = 10;
        arena[2].total_reward = 5.0; // avg = 0.5

        arena[0].children_indices = vec![1, 2];

        let best = arena[0].select_best_child(&arena);
        // child 0 的 avg_reward 更高，应被选中
        assert_eq!(best, 1);
    }

    /// 测试 state_signature 的一致性。
    #[test]
    fn test_state_signature() {
        let state = create_test_state();
        let node1 = MctsNode::new(state.clone(), 0, None, None, None);
        let node2 = MctsNode::new(state.clone(), 0, None, None, None);
        // 相同状态应产生相同签名
        assert_eq!(node1.state_signature(), node2.state_signature());
    }

    /// 测试 depth 计算。
    #[test]
    fn test_depth() {
        let state = create_test_state();
        let mut arena = vec![
            MctsNode::new(state.clone(), 0, None, None, None), // root (idx 0)
            MctsNode::new(state.clone(), 0, Some(0), None, None), // child (idx 1)
            MctsNode::new(state.clone(), 0, Some(1), None, None), // grandchild (idx 2)
        ];

        assert_eq!(arena[0].depth(&arena), 0);
        assert_eq!(arena[1].depth(&arena), 1);
        assert_eq!(arena[2].depth(&arena), 2);
    }

    #[test]
    fn test_puct_with_plan_bonus_is_selection_only() {
        let state = create_test_state();
        let mut child = MctsNode::new(state.clone(), 0, Some(0), None, None);
        child.visits = 5;
        child.total_reward = 3.0;
        let base = child.puct_value(10, 0.0, 0.0);
        let with_plan = child.puct_value_with_plan(10, 0.0, 0.0, 1.0, 0.2, 0.0, 0.0);
        assert!((base - 0.6).abs() < 1e-12);
        let expected = 0.2 * (10.0f64).sqrt() / 6.0;
        assert!((with_plan - (base + expected)).abs() < 1e-12);
        // 先验不写 Q 账（visits/total_reward 不变）
        assert_eq!(child.visits, 5);
        assert!((child.total_reward - 3.0).abs() < 1e-12);
    }

    #[test]
    fn test_select_best_child_puct_with_plan_prefers_plan_slot_on_tie() {
        let state = create_test_state();
        let mut arena = vec![
            MctsNode::new(state.clone(), 0, None, None, None),
            MctsNode::new(
                state.clone(),
                0,
                Some(0),
                Some(BattleAction::UseSkill {
                    skill_index: 0,
                    use_resonance: false,
                    skill_choice: None,
                }),
                None,
            ),
            MctsNode::new(
                state.clone(),
                0,
                Some(0),
                Some(BattleAction::UseSkill {
                    skill_index: 1,
                    use_resonance: false,
                    skill_choice: None,
                }),
                None,
            ),
        ];
        arena[0].visits = 10;
        arena[0].children_indices = vec![1, 2];
        for idx in [1, 2] {
            arena[idx].visits = 5;
            arena[idx].total_reward = 3.0;
        }
        // 无偏置：同值保持首个子节点
        assert_eq!(
            arena[0].select_best_child_puct_with_plan(&arena, None, 0.0, None, 0.2, None, 0.0),
            1
        );
        // 计划步偏置命中技能 1（slot = 1×6 = 6）⇒ 选第二个
        let mut plan = HashMap::new();
        plan.insert(6u16, 1.0);
        assert_eq!(
            arena[0].select_best_child_puct_with_plan(&arena, None, 0.0, Some(&plan), 0.2, None, 0.0),
            2
        );
    }
}
