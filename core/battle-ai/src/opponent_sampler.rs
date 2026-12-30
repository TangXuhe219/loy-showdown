use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::experience_db::ExperienceDB;
use crate::rng::SimpleRng;

/// 对手动作采样策略接口。
///
/// MCTS 中对手动作的处理方式：不展开对手节点，而是在每次 simulation
/// 时根据某种策略采样对手动作。
pub trait OpponentSampler: std::fmt::Debug {
    /// 采样对手在给定状态下的一个动作。
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction;

    /// 克隆为 Box<dyn OpponentSampler>。
    fn box_clone(&self) -> Box<dyn OpponentSampler>;
}

/// 加权随机选择辅助函数。
///
/// 从 [actions] 中按 [weights] 权重随机选择一个动作。
/// weights 不需要归一化，但必须非负且至少有一个 > 0。
fn weighted_choice(
    actions: &[BattleAction],
    weights: &[f64],
    rng: &mut SimpleRng,
) -> BattleAction {
    let total: f64 = weights.iter().sum();
    if total <= 0.0 {
        let idx = rng.gen_index(actions.len());
        return actions[idx].clone();
    }
    let mut r = rng.next_f64() * total;
    for (i, &w) in weights.iter().enumerate() {
        r -= w;
        if r <= 0.0 {
            return actions[i].clone();
        }
    }
    actions.last().unwrap().clone()
}

/// 随机采样策略：从合法动作中均匀随机选取。
#[derive(Clone, Debug)]
pub struct RandomOpponentSampler;

impl RandomOpponentSampler {
    pub const fn new() -> Self {
        Self
    }
}

impl OpponentSampler for RandomOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, opponent_side_idx);
        if actions.is_empty() {
            // 无合法动作时使用聚能（0 费状态技能）作为 fallback
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        let idx = rng.gen_index(actions.len());
        actions[idx].clone()
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// 预设对手采样器类型（离线评估/教师搜索 CLI 选择的单点，L1-016）。
///
/// 当前支持 `random` / `aggressive` / `conservative`（均为无外部资产依赖的确定性
/// 构造；usage-prior/mixed 需先验数据或 ExperienceDB，待后续按需扩展）。
/// 只影响搜索 rollout 里的对手模拟假设，不改引擎结算/对手真实动作（L1-018）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OpponentSamplerKind {
    #[default]
    Random,
    Aggressive,
    Conservative,
}

impl OpponentSamplerKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "random" => Some(Self::Random),
            "aggressive" => Some(Self::Aggressive),
            "conservative" => Some(Self::Conservative),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Random => "random",
            Self::Aggressive => "aggressive",
            Self::Conservative => "conservative",
        }
    }

    /// 构造采样器（无失败路径；参数类型 = `MctsAgent` 同款属性克制解析器）。
    pub fn build(
        self,
        type_resolver: crate::mcts_agent::TypeEffectivenessResolverFn,
    ) -> Box<dyn OpponentSampler> {
        match self {
            Self::Random => Box::new(RandomOpponentSampler::new()),
            Self::Aggressive => Box::new(AggressiveOpponentSampler::new(type_resolver)),
            Self::Conservative => Box::new(ConservativeOpponentSampler::new(type_resolver)),
        }
    }
}

/// 局内习惯条件对手采样器（ADR-122 P2，2026-10-15 · CORR-BATTLE-018③）。
///
/// 以**局内动态观测**（[crate::enemy_model::EnemyModel] 在线计数快照）条件化对手
/// 动作采样，替代纯随机：
/// - 观测充分（≥3 回合）：按「动作身份计数 + α 均匀伪计数」加权（α=2 防过拟合）；
/// - 观测不足 / 全未见动作：均匀随机（与 [RandomOpponentSampler] 同分布）。
/// 明确**不做习惯库先验**——权重只来自本局观测，随会话丢弃（口径③）。
#[derive(Debug, Clone)]
pub struct HabitOpponentSampler {
    /// 动作身份 → 局内出现次数（[EnemyModel::action_identity] 键，L2-011 单点）。
    identity_counts: std::collections::HashMap<String, u32>,
    /// 观测不足（<3 回合）→ 整体退化均匀随机。
    uniform: bool,
}

impl HabitOpponentSampler {
    /// 从局内敌手模型取习惯快照（复制计数，采样过程零锁零借用）。
    pub fn from_model(model: &crate::enemy_model::EnemyModel) -> Self {
        Self {
            identity_counts: model.habit_identity_counts().clone(),
            uniform: model.observed_turns() < 3,
        }
    }

    /// 画像样本门限（局数；低于 ⇒ 退化均匀）。**近似值，待实机标定**（ADR-135 §9 数据债口径）。
    pub const PROFILE_MIN_GAMES: u64 = 5;

    /// **P3：从对手画像构造采样器**（引擎侧零表依赖——喂入方负责把画像映射进
    /// [`crate::enemy_model::EnemyModel::action_identity`] 同款键空间：`skill:{名}` / `switch` / `other`）。
    ///
    /// - `games` = 画像收录局数：**低于 [`Self::PROFILE_MIN_GAMES`] ⇒ 整体退化均匀**
    ///   （样本不足不给假画像——ADR-135 §5-4「样本门限 + α 收缩」口径）；
    /// - 采样权重语义与 [`Self::from_model`] **完全同款**（α 平滑加权，同一实现，L1-016）；
    /// - 画像的**技能档 → 技能键**细分由喂入方完成（`top_skills` 经客户端 id→名映射为
    ///   `skill:{名}`；档级计数只可映射 `switch` / `other`，攻击档不细分——不猜，L1-019）。
    pub fn from_profile(identity_counts: std::collections::HashMap<String, u32>, games: u64) -> Self {
        Self {
            identity_counts,
            uniform: games < Self::PROFILE_MIN_GAMES,
        }
    }

    /// 是否处于「观测 / 样本不足 ⇒ 均匀」态（诊断 / 测试出口）。
    pub fn is_uniform(&self) -> bool {
        self.uniform
    }

    /// 身份计数快照（诊断 / 测试出口）。
    pub fn count_of(&self, key: &str) -> u32 {
        self.identity_counts.get(key).copied().unwrap_or(0)
    }
}

impl OpponentSampler for HabitOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, opponent_side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        if self.uniform {
            let idx = rng.gen_index(actions.len());
            return actions[idx].clone();
        }
        // 权重 = 局内身份计数 + α 均匀伪计数（未见动作也保有机会，不锁死）
        const ALPHA: f64 = 2.0;
        let weights: Vec<f64> = actions
            .iter()
            .map(|a| {
                let id = crate::enemy_model::EnemyModel::action_identity(state, opponent_side_idx, a);
                f64::from(*self.identity_counts.get(&id).unwrap_or(&0)) + ALPHA
            })
            .collect();
        weighted_choice(&actions, &weights, rng)
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// 局内习惯 + 使用率先验兜底（军师搜索对手采样，ADR-534；替代观测不足时的纯均匀随机）：
/// - 局内观测充分（≥3 回合）→ 沿用 [`HabitOpponentSampler`]（本局观测优先，口径③不变）；
/// - 观测不足 → 回退到 [`UsagePriorOpponentSampler`]（当前生效先验表：先验包 / 热更先验表 /
///   内嵌表）；先验表缺失 ⇒ 再退化均匀随机。
#[derive(Debug)]
pub struct HabitWithUsagePriorSampler {
    habit: HabitOpponentSampler,
    fallback: Box<dyn OpponentSampler>,
}

impl Clone for HabitWithUsagePriorSampler {
    fn clone(&self) -> Self {
        Self {
            habit: self.habit.clone(),
            fallback: self.fallback.box_clone(),
        }
    }
}

impl HabitWithUsagePriorSampler {
    /// 以当前生效使用率先验表为兜底构造（先验表缺失 ⇒ 兜底退化均匀随机）。
    pub fn from_model(model: &crate::enemy_model::EnemyModel) -> Self {
        let fallback: Box<dyn OpponentSampler> = match UsagePriorOpponentSampler::cached() {
            Some(s) => Box::new(s),
            None => Box::new(RandomOpponentSampler::new()),
        };
        Self {
            habit: HabitOpponentSampler::from_model(model),
            fallback,
        }
    }
}

impl OpponentSampler for HabitWithUsagePriorSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        if self.habit.is_uniform() {
            self.fallback.sample(state, opponent_side_idx, rng)
        } else {
            self.habit.sample(state, opponent_side_idx, rng)
        }
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// ADR-135 P3：**风格加权动作混合**（「强底盘 + 风格加权、保真优先」的最小实现）。
///
/// 以 `lambda` 概率改用画像采样器（[`HabitOpponentSampler::from_profile`]——含**样本门限**与
/// α=2 平滑，权重逻辑零复制），否则返回底盘动作（搜索最优）。λ = **保真权重**
/// （0 = 纯底盘/强度优先；1 = 纯模仿）。空策略 / λ=0 ⇒ 恒返回底盘（不猜、不 panic）。
pub fn style_mix_action(
    policy: Option<&HabitOpponentSampler>,
    lambda: f64,
    base: BattleAction,
    state: &BattleState,
    side_idx: usize,
    rng: &mut SimpleRng,
) -> BattleAction {
    if let Some(sampler) = policy {
        if lambda > 0.0 && rng.next_f64() < lambda.clamp(0.0, 1.0) {
            return sampler.sample(state, side_idx, rng);
        }
    }
    base
}

/// 激进采样策略：偏好攻击技能。
///
/// 用于 ISMCTS World 1（aggressive 假设）：
/// 模拟一个偏好使用高威力攻击技能的对手。
///
/// 选择规则（按优先级）：
/// 1. 能击杀己方当前精灵的技能 → 必选
/// 2. 攻击技能按 `威力 × 克制倍数` 加权采样
/// 3. 无攻击技能可用时回退到随机
#[derive(Debug)]
pub struct AggressiveOpponentSampler {
    /// 属性克制解析器函数。
    pub type_resolver: fn(&str, &[String]) -> f64,
    /// 回退采样器。
    pub fallback_sampler: Box<dyn OpponentSampler>,
}

impl Clone for AggressiveOpponentSampler {
    fn clone(&self) -> Self {
        Self {
            type_resolver: self.type_resolver,
            fallback_sampler: self.fallback_sampler.box_clone(),
        }
    }
}

impl AggressiveOpponentSampler {
    pub fn new(type_resolver: fn(&str, &[String]) -> f64) -> Self {
        Self {
            type_resolver,
            fallback_sampler: Box::new(RandomOpponentSampler::new()),
        }
    }
}

impl OpponentSampler for AggressiveOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, opponent_side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }

        let opp_pet = state.sides[opponent_side_idx].current_pet();
        let my_side_idx = if opponent_side_idx == 0 { 1 } else { 0 };
        let my_pet = state.sides[my_side_idx].current_pet();

        // 1. 击杀优先：查找能击杀己方当前精灵的技能
        for action in &actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = opp_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.name == "聚能" || skill.is_status() {
                        continue;
                    }
                    // 粗略估算（激进对手不需要精确计算，只需"看起来能杀"）
                    let type_mult = (self.type_resolver)(&skill.r#type, &my_pet.spec.types);
                    let estimated_damage = skill.power as f64 * type_mult;
                    if estimated_damage >= my_pet.current_hp as f64 {
                        return action.clone();
                    }
                }
                _ => {}
            }
        }

        // 2. 攻击技能按威力×克制加权采样
        let mut attack_actions: Vec<BattleAction> = Vec::new();
        let mut weights: Vec<f64> = Vec::new();
        for action in &actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = opp_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.name == "聚能" || skill.is_status() {
                        continue;
                    }
                    let type_mult = (self.type_resolver)(&skill.r#type, &my_pet.spec.types);
                    let weight = skill.power as f64 * type_mult;
                    if weight > 0.0 {
                        attack_actions.push(action.clone());
                        weights.push(weight);
                    }
                }
                _ => {}
            }
        }

        if !attack_actions.is_empty() {
            return weighted_choice(&attack_actions, &weights, rng);
        }

        // 3. 回退到随机
        self.fallback_sampler.sample(state, opponent_side_idx, rng)
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// 保守采样策略：偏好防御和换人。
///
/// 用于 ISMCTS World 2（conservative 假设）：
/// 模拟一个偏好防御、残血换人、避免风险的对手。
///
/// 选择规则（按优先级）：
/// 1. HP < 33% 且有健康后备 → 换人
/// 2. 有防御技能可用 → 50% 概率使用防御技能
/// 3. 有攻击技能 → 按 `威力 × 克制倍数` 的 50% 权重采样（降低攻击倾向）
/// 4. 回退到随机
#[derive(Debug)]
pub struct ConservativeOpponentSampler {
    /// 属性克制解析器函数。
    pub type_resolver: fn(&str, &[String]) -> f64,
    /// HP 低于此比例时考虑换人。
    pub switch_threshold: f64,
    /// 有防御技能时使用防御技能的概率。
    pub defense_probability: f64,
    /// 回退采样器。
    pub fallback_sampler: Box<dyn OpponentSampler>,
}

impl Clone for ConservativeOpponentSampler {
    fn clone(&self) -> Self {
        Self {
            type_resolver: self.type_resolver,
            switch_threshold: self.switch_threshold,
            defense_probability: self.defense_probability,
            fallback_sampler: self.fallback_sampler.box_clone(),
        }
    }
}

impl ConservativeOpponentSampler {
    pub fn new(type_resolver: fn(&str, &[String]) -> f64) -> Self {
        Self {
            type_resolver,
            switch_threshold: 0.33,
            defense_probability: 0.5,
            fallback_sampler: Box::new(RandomOpponentSampler::new()),
        }
    }
}

impl OpponentSampler for ConservativeOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, opponent_side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }

        let opp_side = &state.sides[opponent_side_idx];
        let opp_pet = opp_side.current_pet();
        let my_side_idx = if opponent_side_idx == 0 { 1 } else { 0 };
        let my_pet = state.sides[my_side_idx].current_pet();
        let hp_ratio = if opp_pet.max_hp > 0 {
            opp_pet.current_hp as f64 / opp_pet.max_hp as f64
        } else {
            0.0
        };

        // 1. 残血换人
        if hp_ratio < self.switch_threshold {
            let mut best_switch: Option<BattleAction> = None;
            let mut best_hp = 0i32;
            for action in &actions {
                match action {
                    BattleAction::SwitchPet { pet_index, .. } => {
                        if *pet_index >= opp_side.pets.len() {
                            continue;
                        }
                        let target = &opp_side.pets[*pet_index];
                        if target.fainted {
                            continue;
                        }
                        if target.current_hp > best_hp {
                            best_hp = target.current_hp;
                            best_switch = Some(action.clone());
                        }
                    }
                    _ => {}
                }
            }
            if let Some(switch_action) = best_switch {
                return switch_action;
            }
        }

        // 2. 防御技能优先
        let mut defense_actions: Vec<BattleAction> = Vec::new();
        for action in &actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = opp_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.is_defense() {
                        defense_actions.push(action.clone());
                    }
                }
                _ => {}
            }
        }
        if !defense_actions.is_empty() && rng.next_f64() < self.defense_probability {
            let idx = rng.gen_index(defense_actions.len());
            return defense_actions[idx].clone();
        }

        // 3. 攻击技能按威力×克制加权采样（降低权重，体现保守倾向）
        let mut attack_actions: Vec<BattleAction> = Vec::new();
        let mut weights: Vec<f64> = Vec::new();
        for action in &actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = opp_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.name == "聚能" || skill.is_status() || skill.is_defense() {
                        continue;
                    }
                    let type_mult = (self.type_resolver)(&skill.r#type, &my_pet.spec.types);
                    // 保守对手攻击权重降低 50%
                    let weight = skill.power as f64 * type_mult * 0.5;
                    if weight > 0.0 {
                        attack_actions.push(action.clone());
                        weights.push(weight);
                    }
                }
                _ => {}
            }
        }

        if !attack_actions.is_empty() {
            return weighted_choice(&attack_actions, &weights, rng);
        }

        // 4. 回退到随机
        self.fallback_sampler.sample(state, opponent_side_idx, rng)
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// 基于 ExperienceDB 的加权采样策略（对齐 Dart ExperienceDBOpponentSampler）。
///
/// 使用 [crate::experience_db::ExperienceDB] 中收集的对手行为频率加权采样，
/// 替代均匀随机：构建上下文签名 → 枚举对手合法动作 → 频率加权采样；
/// 数据不足（[crate::experience_db::ExperienceDB::sample_action_key] 返回 None）
/// 时回退 [fallback_sampler]。
pub struct ExperienceDbOpponentSampler {
    /// 对手行为数据库（record 在每回合真实动作后更新，采样只读）。
    pub experience_db: ExperienceDB,
    /// 数据不足时的回退采样策略。
    pub fallback_sampler: Box<dyn OpponentSampler>,
}

impl Clone for ExperienceDbOpponentSampler {
    fn clone(&self) -> Self {
        Self {
            experience_db: self.experience_db.clone(),
            fallback_sampler: self.fallback_sampler.box_clone(),
        }
    }
}

impl std::fmt::Debug for ExperienceDbOpponentSampler {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "ExperienceDbOpponentSampler(records={})", self.experience_db.total_records())
    }
}

impl ExperienceDbOpponentSampler {
    pub fn new(experience_db: ExperienceDB) -> Self {
        Self {
            experience_db,
            fallback_sampler: Box::new(RandomOpponentSampler::new()),
        }
    }
}

impl OpponentSampler for ExperienceDbOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, opponent_side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        let context_key = ExperienceDB::build_context_key(state, opponent_side_idx);
        let legal_keys = ExperienceDB::legal_action_keys(state, opponent_side_idx, &actions);
        // 频率加权采样；None（数据不足）→ 回退
        if let Some(sampled) = self
            .experience_db
            .sample_action_key(&context_key, &legal_keys, rng)
        {
            if let Some(idx) = legal_keys.iter().position(|k| k == &sampled) {
                return actions[idx].clone();
            }
        }
        self.fallback_sampler.sample(state, opponent_side_idx, rng)
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// 混合采样策略：以概率 p 使用 ExperienceDB，以 1-p 使用 fallback（对齐 Dart MixedOpponentSampler）。
///
/// 用于 MCTS rollout 中增加探索性：即使有对手模型也不完全依赖，避免过拟合。
/// - Standard 档 model_probability = 0.7
/// - Elite 档 model_probability = 0.85
#[derive(Debug)]
pub struct MixedOpponentSampler {
    /// 基于 ExperienceDB 的采样器。
    pub experience_sampler: ExperienceDbOpponentSampler,
    /// 使用 ExperienceDB 的概率（0~1）。
    pub model_probability: f64,
    /// 数据不足 / 未命中时的回退采样策略。
    pub fallback_sampler: Box<dyn OpponentSampler>,
}

impl Clone for MixedOpponentSampler {
    fn clone(&self) -> Self {
        Self {
            experience_sampler: self.experience_sampler.clone(),
            model_probability: self.model_probability,
            fallback_sampler: self.fallback_sampler.box_clone(),
        }
    }
}

impl MixedOpponentSampler {
    pub fn new(experience_db: ExperienceDB, model_probability: f64) -> Self {
        Self {
            experience_sampler: ExperienceDbOpponentSampler::new(experience_db),
            model_probability,
            fallback_sampler: Box::new(RandomOpponentSampler::new()),
        }
    }

    /// 指定数据不足 / 未命中时的回退采样器（使用率先验转正，2026-10-14 用户拍板：
    /// 实战行为数据不足时用使用率先验兜底，而非均匀随机）。
    pub fn with_fallback(
        experience_db: ExperienceDB,
        model_probability: f64,
        fallback_sampler: Box<dyn OpponentSampler>,
    ) -> Self {
        Self {
            experience_sampler: ExperienceDbOpponentSampler::new(experience_db),
            model_probability,
            fallback_sampler,
        }
    }
}

impl OpponentSampler for MixedOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        if rng.next_f64() < self.model_probability {
            return self
                .experience_sampler
                .sample(state, opponent_side_idx, rng);
        }
        self.fallback_sampler.sample(state, opponent_side_idx, rng)
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

/// 使用率先验对手采样器（ADR-093 五批，2026-10-10）。
///
/// 对手动作按 **P(skill | 精灵) 使用率** 加权——「对手更可能打他实际会带的技能」。
/// 先验 = 第三方参考聚合使用率（DBT-DATA-024 近似登记），仅作对手
/// **行为模型**参与我方搜索 rollout，不改引擎结算、不改对手真实动作。
/// 口径细节：
/// - 技能动作权重 = 使用率（未收录技能给地板权重 [SKILL_FLOOR]，不归零防误判绝迹）；
/// - 非技能动作（换人等）中性权重 [NEUTRAL_ACTION]；
/// - 该精灵无先验数据 ⇒ 各动作地板权重 = 近似均匀（退化为随机档语义）。
#[derive(Clone, Debug)]
pub struct UsagePriorOpponentSampler {
    pub priors: std::sync::Arc<crate::perception::belief::BuildPriorDB>,
}

/// 未收录技能地板权重（0.02：可见但极少采样）。
const SKILL_FLOOR: f64 = 0.02;
/// 非技能动作中性权重（0.1：换人等保持可观测性，不压死也不喧宾）。
const NEUTRAL_ACTION: f64 = 0.1;

impl UsagePriorOpponentSampler {
    /// 从内嵌使用率先验表构建（数据缺失返回 None，调用方回退随机采样档）。
    pub fn new() -> Option<Self> {
        Some(Self {
            priors: std::sync::Arc::new(
                crate::perception::belief::BuildPriorDB::from_embedded()?,
            ),
        })
    }

    /// 直接用已生效的先验表构建（热更新包物化后传入）。
    pub fn from_db(
        priors: std::sync::Arc<crate::perception::belief::BuildPriorDB>,
    ) -> Self {
        Self { priors }
    }

    /// 当前生效先验（ADR-141 / ADR-534）：优先热更新包/先验表，未安装时回退内嵌表。
    ///
    /// 每次调用读一次仓库快照（RwLock 读 + Arc 克隆），因此运行中
    /// `PriorStore::install_*` 换包后，下一回合即生效，无需重启进程或重建 agent。
    pub fn cached() -> Option<Self> {
        crate::perception::belief::BuildPriorDB::current().map(Self::from_db)
    }
}

impl OpponentSampler for UsagePriorOpponentSampler {
    fn sample(
        &self,
        state: &BattleState,
        opponent_side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, opponent_side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        let opp_pet = state.sides[opponent_side_idx].current_pet();
        let species = &opp_pet.spec.name;
        let weights: Vec<f64> = actions
            .iter()
            .map(|a| match a {
                BattleAction::UseSkill { skill_index, .. } => opp_pet
                    .runtime_skills()
                    .get(*skill_index)
                    .map(|s| {
                        self.priors
                            .skill_share_for(species, &s.name)
                            .unwrap_or(SKILL_FLOOR)
                    })
                    .unwrap_or(SKILL_FLOOR),
                _ => NEUTRAL_ACTION,
            })
            .collect();
        weighted_choice(&actions, &weights, rng)
    }

    fn box_clone(&self) -> Box<dyn OpponentSampler> {
        Box::new(self.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_state::{BattleSide, Weather};
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;
    use battle_core::models::phase_context::PhaseContext;
    use std::collections::{HashMap, HashSet};

    /// P3：画像构造器——样本门限（低于 `PROFILE_MIN_GAMES` ⇒ 均匀态）与计数同键装载。
    #[test]
    fn profile_sampler_gates_on_sample_floor() {        let mut counts = HashMap::new();
        counts.insert("skill:错乱".to_string(), 9u32);
        counts.insert("switch".to_string(), 3u32);
        let rich = HabitOpponentSampler::from_profile(
            counts.clone(),
            HabitOpponentSampler::PROFILE_MIN_GAMES,
        );
        assert!(!rich.is_uniform(), "达门限 ⇒ 用画像权重");
        assert_eq!(rich.count_of("skill:错乱"), 9);
        assert_eq!(rich.count_of("switch"), 3);
        assert_eq!(rich.count_of("other"), 0, "未见键 = 0（不猜）");
        let thin = HabitOpponentSampler::from_profile(counts, 1);
        assert!(thin.is_uniform(), "样本不足 ⇒ 退化均匀（不给假画像）");
    }

    /// P3：风格混合——无策略 / λ=0 ⇒ 恒底盘；λ=1 ⇒ 结果为**合法动作**（复用采样器权重）。
    #[test]
    fn style_mix_respects_lambda_and_falls_back() {
        let state = create_test_state();
        let mut rng = SimpleRng::from_seed(7);
        let legal = LegalActionGenerator.generate_actions(&state, 1);
        let base = legal[0].clone();
        assert_eq!(
            style_mix_action(None, 1.0, base.clone(), &state, 1, &mut rng),
            base,
            "无策略 ⇒ 恒底盘"
        );
        let empty = HabitOpponentSampler::from_profile(HashMap::new(), 99);
        assert_eq!(
            style_mix_action(Some(&empty), 0.0, base.clone(), &state, 1, &mut rng),
            base,
            "λ=0 ⇒ 恒底盘（强度优先）"
        );
        let mut counts = HashMap::new();
        counts.insert("skill:X".to_string(), 100u32);
        let sampler = HabitOpponentSampler::from_profile(counts, 99);
        let got = style_mix_action(Some(&sampler), 1.0, base, &state, 1, &mut rng);
        assert!(
            legal.contains(&got),
            "风格采样必须落在合法动作集内（与底盘同候选口径）: {got:?}"
        );
    }

    /// ADR-122 P2：习惯条件采样器——局内观测到的身份显著抬高采样权重；
    /// 观测不足（<3 回合）退化均匀随机（口径③：只准局内观测，无先验库）。
    #[test]
    fn habit_sampler_prefers_observed_identity() {
        let state = create_test_state();
        let mut model = crate::enemy_model::EnemyModel::new();
        let act = BattleAction::UseSkill {
            skill_index: 1,
            use_resonance: false,
            skill_choice: None,
        };
        for _ in 0..10 {
            model.observe_with_habit(act.clone(), String::new(), &state, 1);
        }
        let sampler = HabitOpponentSampler::from_model(&model);
        let mut rng = SimpleRng::from_seed(42);
        let mut hit = 0usize;
        for _ in 0..200 {
            let a = sampler.sample(&state, 1, &mut rng);
            if crate::enemy_model::EnemyModel::action_identity(&state, 1, &a) == "skill:撞击" {
                hit += 1;
            }
        }
        assert!(
            hit >= 120,
            "10 次观测应显著抬升「撞击」采样占比（α=2 平滑），实际 {hit}/200"
        );

        // 观测不足 → 均匀回退（多身份都应出现）
        let fresh = HabitOpponentSampler::from_model(&crate::enemy_model::EnemyModel::new());
        let mut rng2 = SimpleRng::from_seed(7);
        let mut kinds = HashSet::new();
        for _ in 0..100 {
            let a = fresh.sample(&state, 1, &mut rng2);
            kinds.insert(crate::enemy_model::EnemyModel::action_identity(&state, 1, &a));
        }
        assert!(kinds.len() >= 2, "均匀回退应覆盖多个身份，实际 {kinds:?}");
    }

    fn create_test_state() -> BattleState {
        let pet_spec = BattlePetSpec {
            id: "test_pet".to_string(),
            name: "测试精灵".to_string(),
            types: vec!["normal".to_string()],
            level: 100,
            trait_name: None,
            skills: vec![
                BattleSkillSpec {
                    id: "skill_0".to_string(),
                    name: "聚能".to_string(),
                    power: 0,
                    r#type: "normal".to_string(),
                    category: "status".to_string(),
                    priority: 0,
                    energy_cost: 0,
                    counter_power_preapplied: false,
                    max_hits: None,
                    has_additional_effects: false,
                    transmission: 0,
                    has_burst: false,
                    counter_type: "none".to_string(),
                    is_combo: false,
                    is_interrupt: false,
                    is_charge_skill: false,
                    is_swift: false,
                    is_common: false,
                    qiao_bian_scope: None,
                    self_cooldown: 0,
                    dynamic_neighbors: Default::default(),
                    legendary_exclusive: Default::default(),
                },
                BattleSkillSpec {
                    id: "skill_1".to_string(),
                    name: "撞击".to_string(),
                    power: 40,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    priority: 0,
                    energy_cost: 2,
                    counter_power_preapplied: false,
                    max_hits: None,
                    has_additional_effects: false,
                    transmission: 0,
                    has_burst: false,
                    counter_type: "none".to_string(),
                    is_combo: false,
                    is_interrupt: false,
                    is_charge_skill: false,
                    is_swift: false,
                    is_common: false,
                    qiao_bian_scope: None,
                    self_cooldown: 0,
                    dynamic_neighbors: Default::default(),
                    legendary_exclusive: Default::default(),
                },
            ],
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

    /// 测试 RandomOpponentSampler 返回合法动作。
    #[test]
    fn test_random_sampler() {
        let state = create_test_state();
        let mut rng = SimpleRng::new();
        let sampler = RandomOpponentSampler::new();
        let action = sampler.sample(&state, 0, &mut rng);
        match action {
            BattleAction::UseSkill { .. } => {} // OK
            _ => panic!("RandomOpponentSampler 应返回 UseSkill"),
        }
    }

    /// 测试 AggressiveOpponentSampler 创建。
    #[test]
    fn test_aggressive_sampler_creation() {
        let sampler = AggressiveOpponentSampler::new(|_atk, _def| 1.0);
        let debug_str = format!("{:?}", sampler);
        assert!(debug_str.starts_with("AggressiveOpponentSampler"));
    }

    /// 测试 ConservativeOpponentSampler 创建。
    #[test]
    fn test_conservative_sampler_creation() {
        let sampler = ConservativeOpponentSampler::new(|_atk, _def| 1.0);
        assert!((sampler.switch_threshold - 0.33).abs() < 1e-10);
        assert!((sampler.defense_probability - 0.5).abs() < 1e-10);
    }

    /// 测试 weighted_choice 辅助函数。
    #[test]
    fn test_weighted_choice() {
        let actions = vec![
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 1,
                use_resonance: false,
                skill_choice: None,
            },
        ];
        let weights = vec![1.0, 0.0];
        let mut rng = SimpleRng::new();
        // 权重 1.0 vs 0.0，应始终选第一个
        let chosen = weighted_choice(&actions, &weights, &mut rng);
        match chosen {
            BattleAction::UseSkill { skill_index, .. } => assert_eq!(skill_index, 0),
            _ => panic!("应返回 UseSkill(0)"),
        }
    }

    /// ADR-505 §17：预设对手采样器类型解析/构建（random/aggressive/conservative）。
    #[test]
    fn test_opponent_sampler_kind_parse_and_build() {
        assert_eq!(OpponentSamplerKind::parse("random"), Some(OpponentSamplerKind::Random));
        assert_eq!(
            OpponentSamplerKind::parse(" Aggressive "),
            Some(OpponentSamplerKind::Aggressive)
        );
        assert_eq!(
            OpponentSamplerKind::parse("conservative"),
            Some(OpponentSamplerKind::Conservative)
        );
        assert_eq!(OpponentSamplerKind::parse("bogus"), None);
        assert_eq!(OpponentSamplerKind::default(), OpponentSamplerKind::Random);
        fn flat_resolver(_a: &str, _t: &[String]) -> f64 {
            1.0
        }
        let state = create_test_state();
        let mut rng = SimpleRng::from_seed(7);
        for kind in [
            OpponentSamplerKind::Random,
            OpponentSamplerKind::Aggressive,
            OpponentSamplerKind::Conservative,
        ] {
            let sampler = kind.build(flat_resolver);
            let _ = sampler.sample(&state, 0, &mut rng);
            assert_eq!(kind.as_str(), kind.as_str());
        }
    }

    /// 使用率先验转正（2026-10-14）：进程级缓存与直接构建等价（内嵌表存在性一致）。
    #[test]
    fn test_usage_prior_cached_matches_new() {
        assert_eq!(
            UsagePriorOpponentSampler::cached().is_some(),
            UsagePriorOpponentSampler::new().is_some(),
        );
    }

    /// Mixed::with_fallback：model_probability=0 时恒走注入的回退采样器（不 panic、返回合法动作）。
    #[test]
    fn test_mixed_with_fallback_always_falls_back() {
        let state = create_test_state();
        let mut rng = SimpleRng::new();
        let fallback: Box<dyn OpponentSampler> = match UsagePriorOpponentSampler::new() {
            Some(s) => Box::new(s),
            // 内嵌表缺失时退化为随机档，测试仍应走通回退链
            None => Box::new(RandomOpponentSampler::new()),
        };
        let mixed = MixedOpponentSampler::with_fallback(
            crate::experience_db::ExperienceDB::new(),
            0.0,
            fallback,
        );
        for _ in 0..16 {
            match mixed.sample(&state, 0, &mut rng) {
                BattleAction::UseSkill { .. } => {}
                _ => panic!("应返回 UseSkill"),
            }
        }
    }
}
