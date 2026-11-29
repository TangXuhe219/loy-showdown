use battle_core::{
    BattleAction, BattleEngine, BattleSide, BattleState, EmptyAbilityHooks,
    LegalActionGenerator, PetBattleState,
};

use crate::ai_agent::AiAgent;
use crate::rng::SimpleRng;

/// 规则型 AI Agent（低级 AI）。
///
/// 不使用 MCTS，完全基于规则决策。设计目的是提供一个可预测、低算力的
/// AI 对手，用于新手玩家匹配和动态难度调整的最低档位。
///
/// 【域边界裁定（2026-10-15 用户拍板，ADR-122 P3-3）】本 Agent 属**对手行为域**
/// （游戏难度设计：最低档「刻意弱 AI」），**不属军师决策域**——ADR-122 口径⑤
/// 「禁 if-else」约束的是建议层（军师），对本对手行为不生效。**优雅不等于统一**：
/// 强行用 MCTS 模拟「菜」需要人为注入噪声或限制算力，那本身就是一种隐式
/// if-else，且强度下限不可控；故本实现**保留规则形态**，显式 `EmptyAbilityHooks`
/// （特性盲）亦为刻意弱化的一部分，禁止为「统一」而改造。
///
/// 决策规则（按优先级）：
/// 1. **克制优先**：查找当前精灵对对方当前精灵属性克制倍率 ≥ 1.5 的攻击技能
/// 2. **换人找克制**：如果当前精灵没有 ≥ 1.5 克制的技能，查找后备精灵中
///    拥有 ≥ 1.5 克制技能的，换到克制最优的那个
/// 3. **止损换人**（2026-08-18 新增）：当前精灵处于严重劣势时换人止损
///    a) **残血止损**：当前精灵 HP < 25% 且有健康后备（HP > 50%）
///    b) **劣势止损**：当前精灵对敌方最佳克制倍率 < 0.5（被严重克制）
///       且后备有精灵克制倍率 > 当前精灵的克制倍率
/// 4. **最高伤害**：如果全队都没有 ≥ 1.5 克制，当前精灵使用期望伤害最高的技能
/// 5. **随机兜底**：没有攻击技能可用时（只有状态/聚能），随机选择合法动作
pub struct RuleBasedAgent {
    /// 属性克制解析器函数。
    pub type_resolver: fn(&str, &[String]) -> f64,
    /// 克制倍率阈值，≥ 此值才视为"克制"。
    pub counter_threshold: f64,
    /// 上一次「换人」发生的回合号（-1 = 无）。
    ///
    /// **为什么需要**（2026-11-10 实机自对弈复现）：换人找克制没有换人代价，
    /// 双方各换一次后互相重新克制 ⇒ 无限换人、双方都不出技能，
    /// 实测 4/40 局空转到 100 回合上限（日志：每回合 `p1 换人` + `p2 换人` +
    /// 「双方均无技能行动」）。规则：**连续两回合换人则本回合禁止再换**，
    /// 强制回到攻击分支。用 `Cell` + `&self` 保持 `search` 签名不变；
    /// 每局首回合（`turn == 1`）自动复位，防止跨局残留。
    last_switch_turn: std::cell::Cell<i32>,
}

impl RuleBasedAgent {
    pub fn new(type_resolver: fn(&str, &[String]) -> f64) -> Self {
        Self {
            type_resolver,
            counter_threshold: 1.5,
            last_switch_turn: std::cell::Cell::new(-1),
        }
    }

    /// 同步搜索最佳动作（规则型决策，不进行前瞻搜索）。
    fn search_sync(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let mut rng = SimpleRng::from_entropy();
        self.search_with_rng(state, side_idx, &mut rng)
    }

    /// 确定性搜索变体：RNG 由调用方注入（自对弈训练数据生成要求整批可复现，
    /// 见 ADR-058 AD-3；生产入口 [AiAgent::search] 行为不变）。
    pub fn search_with_rng(
        &self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, side_idx);

        if actions.is_empty() {
            return None;
        }
        if actions.len() == 1 {
            return Some(actions[0].clone());
        }

        // 每局首回合复位（自对弈复用同一 agent 实例跨局时不留残留）。
        if state.turn <= 1 {
            self.last_switch_turn.set(-1);
        }
        // 连续两回合换人 ⇒ 本回合禁止换人（否则会与对手形成换人互克死锁）。
        let switch_allowed = self.last_switch_turn.get() != state.turn - 1;

        let opp_side_idx = if side_idx == 0 { 1 } else { 0 };
        let my_side = &state.sides[side_idx];
        let my_pet = &my_side.pets[my_side.current_idx];
        let opp_pet = &state.sides[opp_side_idx].pets[state.sides[opp_side_idx].current_idx];

        // ── 1. 克制优先：查找当前精灵 ≥ 1.5 克制的攻击技能 ──
        if let Some(counter) = self.find_counter_skill(&actions, my_pet, opp_pet, side_idx, opp_side_idx) {
            return Some(counter);
        }

        // ── 2. 换人找克制：后备中有 ≥ 1.5 克制的精灵 ──
        // 连续换人时跳过（防换人互克死锁）；止损换人不受此限（低血逃生是合理的）。
        if switch_allowed {
            if let Some(switch) = self.find_counter_switch(&actions, my_side, opp_pet) {
                self.last_switch_turn.set(state.turn);
                return Some(switch);
            }
        }

        // ── 3. 止损换人（2026-08-18 新增）──
        if let Some(stop_loss) = self.find_stop_loss_switch(&actions, my_side, my_pet, opp_pet) {
            self.last_switch_turn.set(state.turn);
            return Some(stop_loss);
        }

        // ── 4. 最高伤害：当前精灵使用期望伤害最高的技能 ──
        if let Some(best_damage) = self.find_best_damage_action(
            &actions, my_pet, opp_pet, state, side_idx, opp_side_idx,
        ) {
            return Some(best_damage);
        }

        // ── 5. 随机兜底 ──
        let idx = rng.gen_index(actions.len());
        Some(actions[idx].clone())
    }

    /// 查找当前精灵对对方当前精灵属性克制倍率 ≥ counterThreshold 的攻击技能。
    fn find_counter_skill(
        &self,
        actions: &[BattleAction],
        my_pet: &PetBattleState,
        opp_pet: &PetBattleState,
        my_side_idx: usize,
        opp_side_idx: usize,
    ) -> Option<BattleAction> {
        let mut best_action: Option<BattleAction> = None;
        let mut best_damage = 0i32;

        for action in actions {
            let BattleAction::UseSkill { skill_index, .. } = action else { continue };
            let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() { continue; }

            let skill = &__runtime[*skill_index];
            if skill.name == "聚能" || skill.is_status() || skill.power <= 0 { continue; }

            // 检查克制倍率
            let type_mult = (self.type_resolver)(&skill.r#type, &opp_pet.spec.types);
            if type_mult < self.counter_threshold { continue; }

            // 完整伤害计算
            let engine = BattleEngine::new(
                Some(Box::new(EmptyAbilityHooks)),
                None,
                self.type_resolver,
            );
            let damage = engine.calculate_skill_damage(
                my_pet, opp_pet, skill,
                my_side_idx, opp_side_idx,
                &|_, _| 0.0, // 条件被动加成：规则启发式无 state，忽略
                0.0, 0.0, None, 1.0, 0, 1.0,
                // ADR-334：规则启发式热路径不采集推演。
                None,
            );
            if damage > best_damage {
                best_damage = damage;
                best_action = Some(action.clone());
            }
        }
        best_action
    }

    /// 查找后备精灵中拥有 ≥ counterThreshold 克制技能的，换到克制最优的那个。
    fn find_counter_switch(
        &self,
        actions: &[BattleAction],
        my_side: &BattleSide,
        opp_pet: &PetBattleState,
    ) -> Option<BattleAction> {
        let mut best_switch: Option<BattleAction> = None;
        let mut best_mult = self.counter_threshold;

        for action in actions {
            let BattleAction::SwitchPet { pet_index, .. } = action else { continue };
            if *pet_index >= my_side.pets.len() { continue; }

            let target = &my_side.pets[*pet_index];
            if target.fainted { continue; }

            let mult = best_attack_multiplier(target, opp_pet, self.type_resolver);
            if mult > best_mult {
                best_mult = mult;
                best_switch = Some(action.clone());
            }
        }
        best_switch
    }

    /// 止损换人（2026-08-18 新增）。
    ///
    /// 当前精灵处于严重劣势时换人止损，即使后备没有 ≥ 1.5 克制技能。
    /// 触发条件（任一满足即可）：
    /// a) **残血止损**：当前精灵 HP < 25% 且有健康后备（HP > 50%）
    /// b) **劣势止损**：当前精灵对敌方最佳克制倍率 < 0.5（被严重克制）
    ///    且后备有精灵克制倍率 > 当前精灵的克制倍率
    fn find_stop_loss_switch(
        &self,
        actions: &[BattleAction],
        my_side: &BattleSide,
        my_pet: &PetBattleState,
        opp_pet: &PetBattleState,
    ) -> Option<BattleAction> {
        // 检查是否有健康后备
        let has_healthy_backup = my_side.pets.iter().any(|p| {
            if p.fainted || p.spec.id == my_pet.spec.id { return false; }
            let hp_ratio = if p.max_hp > 0 { p.current_hp as f64 / p.max_hp as f64 } else { 0.0 };
            hp_ratio > 0.5
        });
        if !has_healthy_backup { return None; }

        // 当前精灵对敌方的最佳克制倍率
        let my_best_mult = best_attack_multiplier(my_pet, opp_pet, self.type_resolver);

        // 检查触发条件
        let hp_ratio = if my_pet.max_hp > 0 { my_pet.current_hp as f64 / my_pet.max_hp as f64 } else { 1.0 };
        let is_low_hp = hp_ratio < 0.25;
        let is_severe_disadvantage = my_best_mult < 0.5;

        if !is_low_hp && !is_severe_disadvantage { return None; }

        // 查找后备中克制倍率最高的精灵
        let mut best_switch: Option<BattleAction> = None;
        let mut best_mult = my_best_mult; // 至少要比当前精灵好

        for action in actions {
            let BattleAction::SwitchPet { pet_index, .. } = action else { continue };
            if *pet_index >= my_side.pets.len() { continue; }

            let target = &my_side.pets[*pet_index];
            if target.fainted { continue; }

            let mult = best_attack_multiplier(target, opp_pet, self.type_resolver);
            // 劣势止损要求后备克制倍率 > 当前精灵
            if is_severe_disadvantage && mult <= my_best_mult { continue; }
            if mult > best_mult {
                best_mult = mult;
                best_switch = Some(action.clone());
            }
        }

        best_switch
    }

    /// 找到期望伤害最高的攻击技能（无克制要求）。
    fn find_best_damage_action(
        &self,
        actions: &[BattleAction],
        my_pet: &PetBattleState,
        opp_pet: &PetBattleState,
        _state: &BattleState,
        my_side_idx: usize,
        opp_side_idx: usize,
    ) -> Option<BattleAction> {
        let mut best_action: Option<BattleAction> = None;
        let mut best_damage = 0i32;

        for action in actions {
            let BattleAction::UseSkill { skill_index, .. } = action else { continue };
            let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() { continue; }

            let skill = &__runtime[*skill_index];
            if skill.name == "聚能" || skill.is_status() || skill.power <= 0 { continue; }

            let engine = BattleEngine::new(
                Some(Box::new(EmptyAbilityHooks)),
                None,
                self.type_resolver,
            );
            let damage = engine.calculate_skill_damage(
                my_pet, opp_pet, skill,
                my_side_idx, opp_side_idx,
                &|_, _| 0.0, // 条件被动加成：规则启发式无 state，忽略
                0.0, 0.0, None, 1.0, 0, 1.0,
                // ADR-334：规则启发式热路径不采集推演。
                None,
            );
            if damage > best_damage {
                best_damage = damage;
                best_action = Some(action.clone());
            }
        }
        best_action
    }
}

impl AiAgent for RuleBasedAgent {
    fn search(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        self.search_sync(state, side_idx)
    }
}

/// 计算精灵对目标的最佳攻击克制倍率。
///
/// 遍历精灵的所有技能，返回最高的属性克制倍率。
/// 用于判断对位优劣。
fn best_attack_multiplier(
    attacker: &PetBattleState,
    defender: &PetBattleState,
    type_resolver: fn(&str, &[String]) -> f64,
) -> f64 {
    let mut best = 0.0;
    for skill in attacker.runtime_skills().iter() {
        if skill.name == "聚能" || skill.is_status() || skill.power <= 0 { continue; }
        let mult = type_resolver(&skill.r#type, &defender.spec.types);
        if mult > best { best = mult; }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;

    /// 模拟属性克制解析器：火克草(2.0)、水克火(2.0)、草克水(2.0)、
    /// 火被水克(0.5)、草被火克(0.5)、水被草克(0.5)、其余 1.0。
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

    /// 构建一只精灵的 PetBattleState。
    fn make_pet(
        uid: &str,
        name: &str,
        types: &[&str],
        skills: &[(&str, &str, i32, bool)], // (name, type, power, is_status)
        hp: i32,
        max_hp: i32,
        energy: i32,
        fainted: bool,
    ) -> PetBattleState {
        let type_list: Vec<String> = types.iter().map(|s| s.to_string()).collect();
        let skill_list: Vec<BattleSkillSpec> = skills
            .iter()
            .map(|(name, r#type, power, is_status)| BattleSkillSpec {
                name: name.to_string(),
                r#type: r#type.to_string(),
                power: *power,
                // is_status 已并入 category（"status" / 攻击技能按 physical 处理）
                category: if *is_status { "status".to_string() } else { "physical".to_string() },
                ..Default::default()
            })
            .collect();

        PetBattleState {
            spec: BattlePetSpec {
                // 旧字段名 uid → id（2026-08-25 随 battle-core 结构调整对齐）
                id: uid.to_string(),
                name: name.to_string(),
                types: type_list,
                skills: skill_list,
                ..Default::default()
            },
            current_hp: hp,
            max_hp,
            energy,
            fainted,
            ..Default::default()
        }
    }

    /// 构建一个简单的 BattleState（双方各 3 只精灵，当前索引 0）。
    fn make_state(
        my_pets: Vec<PetBattleState>,
        opp_pets: Vec<PetBattleState>,
    ) -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: my_pets,
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: opp_pets,
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    // ── 测试用例 ──

    /// 场景 A：残血止损 — 当前精灵 HP < 25%，有健康后备 → 应换人。
    #[test]
    fn test_stop_loss_low_hp() {
        let agent = RuleBasedAgent::new(mock_type_resolver);

        // 我方：当前精灵 HP 20%（残血），后备 HP 80%（健康）
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 20, 100, 6, false),
            make_pet("p2", "水灵", &["water"], &[("水枪", "water", 40, false)], 80, 100, 6, false),
            make_pet("p3", "草芽", &["grass"], &[("藤鞭", "grass", 40, false)], 80, 100, 6, false),
        ];
        // 对方：水系（火打水 0.5 不触发"克制优先"；草系后备对水 2.0 → 规则2 换人找克制，同样应换人）
        // 注：原用例敌方为草系，但 mock 火打草=2.0 会先命中"克制优先"（规则1）抢先出招，
        //     无法走到"残血止损/换人"路径（2026-08-25 修正，对齐规则优先级文档）。
        let opp_pets = vec![
            make_pet("e1", "水灵", &["water"], &[("水枪", "water", 40, false)], 100, 100, 6, false),
        ];

        let state = make_state(my_pets, opp_pets);
        let action = agent.search_sync(&state, 0);

        assert!(action.is_some(), "残血止损应返回换人动作");
        match action.unwrap() {
            BattleAction::SwitchPet { .. } => {} // ✅ 正确：换人止损
            other => panic!("残血止损应换人，但得到: {:?}", other),
        }
    }

    /// 场景 B：劣势止损 — 当前精灵被严重克制（最佳倍率 < 0.5），后备有更好的。
    #[test]
    fn test_stop_loss_severe_disadvantage() {
        let agent = RuleBasedAgent::new(mock_type_resolver);

        // 我方：当前精灵火系（对草系 2.0，但对方是水系 → 火被水克 0.5）
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 100, 100, 6, false),
            // 后备草系（对水系 2.0）> 火系（对水系 0.5）
            make_pet("p2", "草芽", &["grass"], &[("藤鞭", "grass", 40, false)], 80, 100, 6, false),
        ];
        // 对方：水系
        let opp_pets = vec![
            make_pet("e1", "水灵", &["water"], &[("水枪", "water", 40, false)], 100, 100, 6, false),
        ];

        let state = make_state(my_pets, opp_pets);
        let action = agent.search_sync(&state, 0);

        assert!(action.is_some(), "劣势止损应返回换人动作");
        match action.unwrap() {
            BattleAction::SwitchPet { pet_index, .. } => {
                assert_eq!(pet_index, 1, "应换到草芽（索引 1）");
            }
            other => panic!("劣势止损应换人，但得到: {:?}", other),
        }
    }

    /// 回归（2026-11-10 自对弈实测）：换人互克死锁。
    ///
    /// 现场：双方每回合各换一次、从不放技能，4/40 局空转到 100 回合上限
    /// （引擎日志 `p1 换人` + `p2 换人` + 「双方均无技能行动」×100）。
    /// 规则：连续两回合换人 ⇒ 本回合禁止再换（换人找克制没有代价，必须人为设限）。
    #[test]
    fn test_consecutive_counter_switch_is_blocked() {
        let agent = RuleBasedAgent::new(mock_type_resolver);
        // 我方火系（被水系克） + 草系后备（克水系）
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 100, 100, 6, false),
            make_pet("p2", "草芽", &["grass"], &[("藤鞭", "grass", 40, false)], 80, 100, 6, false),
        ];
        let opp_pets = vec![
            make_pet("e1", "水灵", &["water"], &[("水枪", "water", 40, false)], 100, 100, 6, false),
        ];

        let mut state = make_state(my_pets, opp_pets);
        state.turn = 5;
        let first = agent.search_sync(&state, 0).expect("应有动作");
        assert!(
            matches!(first, BattleAction::SwitchPet { pet_index, .. } if pet_index == 1),
            "第 5 回合应换到草系后备，实际: {first:?}"
        );

        // 紧接下一回合：同一局面若再换人就会与对手互克成死锁 ⇒ 必须改攻击。
        state.turn = 6;
        let second = agent.search_sync(&state, 0).expect("应有动作");
        assert!(
            !matches!(second, BattleAction::SwitchPet { .. }),
            "连续两回合不应再换人（死锁保护），实际: {second:?}"
        );

        // 第三回合：限制解除，允许再次换人（不是永久禁用）。
        state.turn = 7;
        let third = agent.search_sync(&state, 0).expect("应有动作");
        assert!(
            matches!(third, BattleAction::SwitchPet { .. }),
            "隔一回合后应恢复换人能力，实际: {third:?}"
        );
    }

    /// 场景 C：不触发 — 当前精灵健康且优势，应使用克制技能而非换人。
    #[test]
    fn test_no_stop_loss_when_advantage() {
        let agent = RuleBasedAgent::new(mock_type_resolver);

        // 我方火系（对草系 2.0），HP 健康
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 100, 100, 6, false),
            make_pet("p2", "水灵", &["water"], &[("水枪", "water", 40, false)], 80, 100, 6, false),
        ];
        // 对方草系（被火克 2.0）
        let opp_pets = vec![
            make_pet("e1", "草菇", &["grass"], &[("藤鞭", "grass", 40, false)], 100, 100, 6, false),
        ];

        let state = make_state(my_pets, opp_pets);
        let action = agent.search_sync(&state, 0);

        assert!(action.is_some());
        match action.unwrap() {
            BattleAction::UseSkill { .. } => {} // ✅ 正确：使用克制技能
            other => panic!("优势时应使用技能而非换人，但得到: {:?}", other),
        }
    }

    /// 场景 D：残血但无健康后备 → 不应换人（继续战斗）。
    #[test]
    fn test_no_stop_loss_when_no_healthy_backup() {
        let agent = RuleBasedAgent::new(mock_type_resolver);

        // 我方：当前精灵 HP 20%（残血），后备 HP 30%（也不健康）
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 20, 100, 6, false),
            make_pet("p2", "水灵", &["water"], &[("水枪", "water", 40, false)], 30, 100, 6, false),
        ];
        let opp_pets = vec![
            make_pet("e1", "草菇", &["grass"], &[("藤鞭", "grass", 40, false)], 100, 100, 6, false),
        ];

        let state = make_state(my_pets, opp_pets);
        let action = agent.search_sync(&state, 0);

        assert!(action.is_some());
        match action.unwrap() {
            BattleAction::UseSkill { .. } => {} // ✅ 正确：无健康后备，继续战斗
            BattleAction::SwitchPet { .. } => panic!("无健康后备时不应换人"),
            _ => {} // 其他合法动作也可接受
        }
    }

    /// 场景 E：劣势但后备克制倍率 ≤ 当前 → 不应换人。
    #[test]
    fn test_no_stop_loss_when_backup_worse() {
        let agent = RuleBasedAgent::new(mock_type_resolver);

        // 我方：当前火系（对水系 0.5），后备也是火系（对水系也是 0.5）
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 100, 100, 6, false),
            make_pet("p2", "火羽", &["fire"], &[("火花", "fire", 40, false)], 80, 100, 6, false),
        ];
        let opp_pets = vec![
            make_pet("e1", "水灵", &["water"], &[("水枪", "water", 40, false)], 100, 100, 6, false),
        ];

        let state = make_state(my_pets, opp_pets);
        let action = agent.search_sync(&state, 0);

        assert!(action.is_some());
        match action.unwrap() {
            BattleAction::UseSkill { .. } => {} // ✅ 正确：后备不更好，继续战斗
            BattleAction::SwitchPet { .. } => panic!("后备不更好时不应换人"),
            _ => {}
        }
    }

    /// 场景 F：残血止损 + 后备有健康 → 换到克制最优的后备。
    #[test]
    fn test_stop_loss_switch_to_best_backup() {
        let agent = RuleBasedAgent::new(mock_type_resolver);

        // 我方：当前 HP 15%（残血），后备有水系（对火系 2.0）和草系（对火系 0.5）
        let my_pets = vec![
            make_pet("p1", "火苗龙", &["fire"], &[("火花", "fire", 40, false)], 15, 100, 6, false),
            make_pet("p2", "水灵", &["water"], &[("水枪", "water", 40, false)], 80, 100, 6, false),
            make_pet("p3", "草芽", &["grass"], &[("藤鞭", "grass", 40, false)], 80, 100, 6, false),
        ];
        // 对方火系
        let opp_pets = vec![
            make_pet("e1", "火羽", &["fire"], &[("火花", "fire", 40, false)], 100, 100, 6, false),
        ];

        let state = make_state(my_pets, opp_pets);
        let action = agent.search_sync(&state, 0);

        assert!(action.is_some());
        match action.unwrap() {
            BattleAction::SwitchPet { pet_index, .. } => {
                assert_eq!(pet_index, 1, "应换到克制最优的水灵（索引 1，水系对火系 2.0）");
            }
            other => panic!("应换到水灵，但得到: {:?}", other),
        }
    }
}