use std::collections::HashMap;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use crate::ai_agent::AiAgent;
use crate::mcts_agent::{MctsAgent, TypeEffectivenessResolverFn};
use crate::opponent_sampler::OpponentSampler;
use crate::rollout_policy::RolloutPolicy;
/// Possible World 定义。
///
/// 描述一组对手隐藏变量的可能赋值。在 ISMCTS 中，每个 world 对应一。
/// 对手策略假设，通过 [opponent_sampler] 体现。
/// - World 0（random）：[RandomOpponentSampler]，假设对手随机行。
/// - World 1（aggressive）：[AggressiveOpponentSampler]，假设对手偏好攻。
/// - World 2（conservative）：[ConservativeOpponentSampler]，假设对手偏好防。
#[derive(Debug)]
pub struct PossibleWorld {
    /// World 标识。
    pub id: usize,
    /// 权重（PoG 融合时的权重，所。world 权重和应。1.0）。
    pub weight: f64,
    /// 人类可读描述（调试用）。
    pub description: String,
    /// 。world 专用的对手采样策略。    ///
    /// 。None 时回退。[IsmctsAgent] 级别的采样器。
    pub opponent_sampler: Option<Box<dyn OpponentSampler>>,
}
impl Clone for PossibleWorld {
    fn clone(&self) -> Self {
        Self {
            id: self.id,
            weight: self.weight,
            description: self.description.clone(),
            opponent_sampler: self.opponent_sampler.as_ref().map(|s| s.box_clone()),
        }
    }
}
/// 默认。possible world 集合。
pub struct DefaultWorlds;
impl DefaultWorlds {
    /// 标准三 world 配置（**异质对手假设**，2026-09-25 批2c 补实）。
    ///
    /// 此前三个 world 的 `opponent_sampler` 全为 `None` ⇒ 共用 agent 级采样器，
    /// 0.4/0.3/0.3 权重加在三次统计等价的随机重启上（PoG 融合退化为重复采样）。
    /// 现按 [PossibleWorld] 文档的本意挂载异质采样器：
    /// - World 0（0.4）random：随机对手（`RandomOpponentSampler`）
    /// - World 1（0.3）aggressive：激进对手（必杀优先 + 威力×克制加权）
    /// - World 2（0.3）conservative：保守对手（残血换人 + 防御偏好）
    ///
    /// [type_resolver]：传给 Aggressive/Conservative 的克制解析器（伤害估算用）。
    pub fn standard(type_resolver: TypeEffectivenessResolverFn) -> Vec<PossibleWorld> {
        vec![
            PossibleWorld {
                id: 0,
                weight: 0.4,
                description: "random".to_string(),
                opponent_sampler: Some(Box::new(crate::opponent_sampler::RandomOpponentSampler)),
            },
            PossibleWorld {
                id: 1,
                weight: 0.3,
                description: "aggressive".to_string(),
                opponent_sampler: Some(Box::new(
                    crate::opponent_sampler::AggressiveOpponentSampler::new(type_resolver),
                )),
            },
            PossibleWorld {
                id: 2,
                weight: 0.3,
                description: "conservative".to_string(),
                opponent_sampler: Some(Box::new(
                    crate::opponent_sampler::ConservativeOpponentSampler::new(type_resolver),
                )),
            },
        ]
    }
    /// 。world（等价于标准 MCTS，无采样器）。
    pub fn single() -> Vec<PossibleWorld> {
        vec![PossibleWorld {
            id: 0,
            weight: 1.0,
            description: "single".to_string(),
            opponent_sampler: None,
        }]
    }
}
/// ISMCTS Agent。
///
/// 。K 。possible world 上分别运。MCTS。
/// 然后。PoG (Pool of Guesses) 融合。world 的决策。
pub struct IsmctsAgent {
    /// Possible world 集合。
    pub worlds: Vec<PossibleWorld>,
    /// 对手采样策略（回退）。
    pub opponent_sampler: Box<dyn OpponentSampler>,
    /// Rollout 策略。
    pub rollout_policy: Option<Box<dyn RolloutPolicy>>,
    /// 总搜索时间上限（毫秒，所。world 共享）。
    pub time_limit_ms: u64,
    /// Rollout 最大回合数。
    pub max_rollout_turns: u32,
    /// 属性克制解析器（传递给 MctsAgent）。
    pub type_resolver: TypeEffectivenessResolverFn,
    /// UCB1 探索常数。
    pub exploration_constant: f64,
    /// 是否启用 I-set 合并（默。false）。
    pub use_iset_merge: bool,
    /// 搜索统计（内 mut：AiAgent 契约要求 `&self`，统计更新不改变决策语义）。
    pub last_simulation_count: std::cell::Cell<u32>,
    /// 每个 world 的搜索统计（内 mut）。
    pub last_world_simulation_counts: std::cell::RefCell<HashMap<usize, u32>>,
    /// 出场序剧本先验（ADR-068 P2/AD-4，透传给各 world 的 MctsAgent）：
    /// `pet_index → 虚拟访问数`；None = 无先验（历史行为一致）。
    pub root_switch_prior: Option<HashMap<usize, u32>>,
}
impl IsmctsAgent {
    pub fn new(
        worlds: Vec<PossibleWorld>,
        opponent_sampler: Box<dyn OpponentSampler>,
        rollout_policy: Option<Box<dyn RolloutPolicy>>,
        time_limit_ms: u64,
        max_rollout_turns: u32,
        type_resolver: TypeEffectivenessResolverFn,
    ) -> Self {
        Self {
            worlds,
            opponent_sampler,
            rollout_policy,
            time_limit_ms,
            max_rollout_turns,
            type_resolver,
            exploration_constant: 1.414,
            use_iset_merge: false,
            last_simulation_count: std::cell::Cell::new(0),
            last_world_simulation_counts: std::cell::RefCell::new(HashMap::new()),
            root_switch_prior: None,
        }
    }

    /// 挂载出场序剧本先验（ADR-068 P2/AD-4，透传各 world 的 MctsAgent）。
    pub fn with_root_switch_prior(
        mut self,
        prior: HashMap<usize, u32>,
    ) -> Self {
        self.root_switch_prior = Some(prior);
        self
    }
    /// 搜索当前状态下的最佳己方动作。    ///
    /// 在每。world 上运。MCTS，然后用 PoG 融合。
    pub fn search(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        if self.worlds.is_empty() {
            return None;
        }
        // 。world：直接用 MctsAgent
        if self.worlds.len() == 1 {
            let world = self.worlds[0].clone();
            return self.run_single_world(state, side_idx, &world);
        }
        // 。world：每。world 分配 timeLimit / K 的时。
        let per_world_ms = self.time_limit_ms / self.worlds.len() as u64;
        // 每个 world 运行 MCTS，收集动。。加权 Q 。
        let mut action_scores: HashMap<BattleAction, f64> = HashMap::new();
        let mut action_visits: HashMap<BattleAction, u32> = HashMap::new();
        self.last_simulation_count.set(0);
        self.last_world_simulation_counts.borrow_mut().clear();
        for world in &self.worlds {
            let sampler = world
                .opponent_sampler
                .as_ref()
                .map(|s| s.as_ref())
                .unwrap_or(self.opponent_sampler.as_ref());
            let mut agent = MctsAgent::new(
                sampler.box_clone(),
                self.rollout_policy.as_ref().map(|p| p.box_clone()),
                per_world_ms,
                self.max_rollout_turns,
                self.type_resolver,
            );
            agent.root_switch_prior = self.root_switch_prior.clone();
            let root_stats = agent.search_with_stats(state, side_idx);
            self.last_simulation_count
                .set(self.last_simulation_count.get() + agent.last_simulation_count.get());
            self.last_world_simulation_counts
                .borrow_mut()
                .insert(world.id, agent.last_simulation_count.get());
            if let Some(stats) = root_stats {
                // PoG 融合：Q_final(a) = Σ_k w_k * Q_k(a)
                for (action, stat) in stats {
                    let q = if stat.visits > 0 {
                        stat.total_reward / stat.visits as f64
                    } else {
                        0.0
                    };
                    let weighted_q = world.weight * q;
                    *action_scores.entry(action.clone()).or_insert(0.0) += weighted_q;
                    *action_visits.entry(action.clone()).or_insert(0) += stat.visits;
                }
            }
        }
        if action_scores.is_empty() {
            return None;
        }
        // 选择 PoG 融合。Q 值最高的动作
        let best_action = action_scores
            .into_iter()
            .max_by(|(_, a), (_, b)| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(action, _)| action);
        best_action
    }
    /// 。world 搜索（直接委。MctsAgent）。
    fn run_single_world(
        &self,
        state: &BattleState,
        side_idx: usize,
        world: &PossibleWorld,
    ) -> Option<BattleAction> {
        let sampler = world
            .opponent_sampler
            .as_ref()
            .map(|s| s.as_ref())
            .unwrap_or(self.opponent_sampler.as_ref());
        let agent = {
            let mut a = MctsAgent::new(
                sampler.box_clone(),
                self.rollout_policy.as_ref().map(|p| p.box_clone()),
                self.time_limit_ms,
                self.max_rollout_turns,
                self.type_resolver,
            );
            a.root_switch_prior = self.root_switch_prior.clone();
            a
        };
        let result = agent.search(state, side_idx);
        self.last_simulation_count.set(agent.last_simulation_count.get());
        self.last_world_simulation_counts
            .borrow_mut()
            .insert(world.id, agent.last_simulation_count.get());
        result
    }
}
impl AiAgent for IsmctsAgent {
    /// 真委托到 [`IsmctsAgent::search`]（2026-09-25 批2c：此前是恒返 `None` 的
    /// 陷阱桩——经 `AiAgent` 泛型调用的调用方会静默拿到"无动作"）。
    fn search(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        IsmctsAgent::search(self, state, side_idx)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::opponent_sampler::RandomOpponentSampler;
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
    fn mock_type_resolver(attack_type: &str, defender_types: &[String]) -> f64 {
        for t in defender_types {
            match (attack_type, t.as_str()) {
                ("fire", "grass") => return 2.0,
                ("water", "fire") => return 2.0,
                ("grass", "water") => return 2.0,
                ("fire", "water") => return 0.5,
                ("grass", "fire") => return 0.5,
                ("water", "grass") => return 0.5,
                _ => {}
            }
        }
        1.0
    }
    /// 测试 IsmctsAgent 创建。
    #[test]
    fn test_ismcts_creation() {
        let worlds = DefaultWorlds::single();
        let sampler = Box::new(RandomOpponentSampler::new());
        let mut agent = IsmctsAgent::new(worlds, sampler, None, 100, 20, mock_type_resolver);
        assert_eq!(agent.time_limit_ms, 100);
        assert_eq!(agent.max_rollout_turns, 20);
        assert_eq!(agent.last_simulation_count.get(), 0);
    }
    /// 测试：worlds 为空返回 None。
    #[test]
    fn test_empty_worlds() {
        let sampler = Box::new(RandomOpponentSampler::new());
        let mut agent = IsmctsAgent::new(vec![], sampler, None, 100, 20, mock_type_resolver);
        let result = agent.search(&create_test_state(), 0);
        assert!(result.is_none());
    }
    /// 测试：单 world 搜索（等价于标准 MCTS）。
    #[test]
    fn test_single_world_search() {
        let state = create_test_state();
        let worlds = DefaultWorlds::single();
        let sampler = Box::new(RandomOpponentSampler::new());
        let mut agent = IsmctsAgent::new(worlds, sampler, None, 100, 20, mock_type_resolver);
        let result = agent.search(&state, 0);
        // 测试状态没有技能，合法动作为空，应返回 None
        assert!(result.is_none());
    }
    /// 测试：多 world PoG 融合路径可执行。
    #[test]
    fn test_multi_world_pog() {
        let state = create_test_state();
        let worlds = DefaultWorlds::standard(mock_type_resolver);
        let sampler = Box::new(RandomOpponentSampler::new());
        let mut agent = IsmctsAgent::new(worlds, sampler, None, 100, 20, mock_type_resolver);
        let result = agent.search(&state, 0);
        // 测试状态没有技能，合法动作为空，应返回 None
        assert!(result.is_none());
    }

    /// 异质世界（批2c）：三 world 各挂不同采样器（此前全 None ⇒ PoG 融合退化）。
    #[test]
    fn test_standard_worlds_are_heterogeneous() {
        let worlds = DefaultWorlds::standard(mock_type_resolver);
        assert_eq!(worlds.len(), 3);
        // 权重契约（0.4/0.3/0.3 和为 1）
        let sum: f64 = worlds.iter().map(|w| w.weight).sum();
        assert!((sum - 1.0).abs() < 1e-9, "world 权重和应为 1（实际 {sum}）");
        // 每 world 均有专用采样器（非回退）
        for w in &worlds {
            assert!(
                w.opponent_sampler.is_some(),
                "world {}（{}）应挂专用采样器",
                w.id,
                w.description
            );
        }
        // 单 world 配置保持无专用采样器（等价标准 MCTS）
        let single = DefaultWorlds::single();
        assert!(single[0].opponent_sampler.is_none());
    }

    /// AiAgent 契约（批2c）：trait 入口**真委托**——有合法动作时不再返回 None。
    #[test]
    fn test_aiagent_delegates_instead_of_none_trap() {
        use crate::ai_agent::AiAgent as _;
        // 构造有技能的 side0（单技能 ⇒ 合法动作非空 ⇒ search 必返 Some）
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.skills = vec![
            battle_core::models::battle_skill_spec::BattleSkillSpec {
                id: "s0".to_string(),
                name: "撞击".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 2,
                ..Default::default()
            },
        ];
        let worlds = DefaultWorlds::single();
        let sampler = Box::new(RandomOpponentSampler::new());
        let agent = IsmctsAgent::new(worlds, sampler, None, 100, 20, mock_type_resolver);

        let via_trait = AiAgent::search(&agent, &state, 0);
        assert!(
            via_trait.is_some(),
            "trait 入口应返回实际动作（此前陷阱桩恒返 None）"
        );
        let via_inherent = IsmctsAgent::search(&agent, &state, 0);
        assert_eq!(via_trait, via_inherent, "trait 入口应与固有入口同结果");
    }
}
