//! 军师搜索作业（ADR-460 D3）：绑定一个决策点的 anytime 搜索进程。
//!
//! 当前实际实现效果：
//! - **输入不可变**：根局面深拷贝进树、对手采样器持敌方倾向快照、机体配置在 `MctsAgent`
//!   里；作业不引用会话、不回写任何状态。
//! - **两棵可续跑树**：我方建议搜索与敌方预测搜索，按固定迭代配比
//!   [`MY_ENEMY_ITERATION_RATIO`] 在同一作业内轮转（每 5 次迭代：我方 4 次、敌方 1 次）。
//! - **`step(max_iters)`**：跑至多 N 次迭代后返回实际迭代数。**循环内没有墙钟**，也没有
//!   时间 / 迭代预算——跑多久由宿主决定。需要墙钟的宿主（同步导出）用
//!   [`AdvisorSearchJob::run_side_until`]，钟只在宿主侧循环里看。
//! - **`progress()`** 是轻量快照（根层统计 + 计数）；五区块由 `BattleAdvisor::assemble`
//!   从快照装配，装配与搜索分离。
//! - **停止令牌**：[`AdvisorSearchJob::stop`] 置位后 `step` / `run_side_until` 直接返回，计数
//!   不再增加；已搜到的根层统计仍可读、可装配。
//! - **内存安全阀（不是预算）**：任一棵树的节点数达到 `tree_node_cap` 时保留根层统计、
//!   丢弃子树后继续搜索，根层访问数与累计回报不减。
//! - **确定性**：两棵树按决策点种子派生独立随机流；同种子下分步搜索与一次性搜索的根层
//!   统计逐值相等，不同宿主之间可对账。

use serde::Serialize;
use web_time::{Duration, Instant};

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::mcts_agent::{ActionStats, MctsAgent, SearchTree};
use crate::rng::SimpleRng;

/// 我方 : 敌方 的迭代配比。初值沿用旧时间预算的比例（敌方预算 = 我方的 1/4）。
/// **[TODO]** 零预算上线后按实机标定（ADR-460 D2.6）。
pub const MY_ENEMY_ITERATION_RATIO: (u32, u32) = (4, 1);

/// 单棵搜索树的节点数上限——**内存安全阀，不是预算**：达上限只丢弃子树，搜索不中断。
///
/// 每个节点持有一份状态深拷贝，没有这道阀会先耗尽内存。初值保守取 8000；
/// **[TODO]** 按 P2-0 spike 实测的单节点内存与目标进程内存峰值标定（ADR-460 D2.4）。
pub const TREE_NODE_CAP_DEFAULT: usize = 8_000;

/// 决策点种子的派生标签（我方 / 敌方各一条独立随机流）。
const SEED_TAG_MY: u64 = 0x4D59_0000_0000_0001; // "MY"
const SEED_TAG_ENEMY: u64 = 0x454E_0000_0000_0002; // "EN"

/// 决策点种子 → 某一侧树的 32 位 RNG 种子。
///
/// `SimpleRng::from_seed` 会把最低位强制置 1（xorshift 零种子锁死）⇒ **只差最低一位的
/// 两个种子会变成同一条随机流**（实测：决策点种子 460 与 461 派生后只差最低位，搜索结果
/// 逐值相同）。这里把最低位折叠进第 16 位，保住这一位的信息，使相邻决策点不共享随机流。
fn derive_seed(seed: u64, tag: u64) -> u32 {
    let mix = seed ^ tag.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let mixed = mix ^ (mix >> 32);
    let mut s = mixed as u32;
    s ^= (s & 1) << 16;
    s
}

/// 作业进度快照（轻量：根层统计 + 计数；装配与审计都从它取）。
#[derive(Debug, Clone)]
pub struct AdvisorProgress {
    /// 我方根层各动作统计（按子节点加入顺序）。
    pub my_stats: Vec<(BattleAction, ActionStats)>,
    /// 我方局面基线（根节点回传均值；根未访问为 None）。
    pub my_baseline: Option<f64>,
    /// 我方树的模拟次数（含根层铺满）。
    pub my_simulations: u32,
    /// 我方树根节点访问数（= 已回传的模拟次数）。
    pub my_root_visits: u32,
    /// 敌方根层各动作统计；空 = 敌方无合法动作，或该侧尚未开始迭代（敌方根层延迟铺满）。
    pub enemy_stats: Vec<(BattleAction, ActionStats)>,
    /// 敌方树的模拟次数。
    pub enemy_simulations: u32,
    /// 停止令牌是否已置位。
    pub stopped: bool,
    /// 两棵树的内存安全阀重建次数之和。
    pub rebuilds: u32,
}

/// 进度里单个根层动作的可序列化视图。
#[derive(Debug, Clone, Serialize)]
pub struct ProgressActionOut {
    pub action_id: String,
    pub visits: u32,
    /// 平均回报 Q（原始值；样本不足时不可当作胜率展示）。
    pub win_rate: f64,
}

/// 作业进度的可序列化视图（宿主传输用）：只含计数与根层统计，**不含战斗状态**。
#[derive(Debug, Clone, Serialize)]
pub struct AdvisorProgressOut {
    /// 已完成的迭代次数（不含根层铺满）。
    pub iterations: u64,
    pub my_simulations: u32,
    pub my_root_visits: u32,
    pub my_baseline: Option<f64>,
    pub enemy_simulations: u32,
    pub stopped: bool,
    pub rebuilds: u32,
    /// 我方根层各动作（按子节点加入顺序）。
    pub my_actions: Vec<ProgressActionOut>,
}

/// 作业里的一侧搜索（我方建议 / 敌方预测）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdvisorSide {
    My,
    Enemy,
}

/// 单侧搜索：机体（怎么模拟）+ 树（搜到哪了）。树为 None = 该侧无合法动作。
struct SideSearch {
    agent: MctsAgent,
    tree: Option<SearchTree>,
}

/// 绑定一个决策点的军师搜索作业。
pub struct AdvisorSearchJob {
    my: SideSearch,
    enemy: SideSearch,
    /// 全局迭代轮次（决定下一次轮到哪一侧）。
    tick: u64,
    stopped: bool,
    tree_node_cap: usize,
    /// 已完成的迭代次数（不含根层铺满）。
    iterations: u64,
}

impl AdvisorSearchJob {
    /// 打开决策点搜索：两棵树按 `seed` 派生独立随机流。
    ///
    /// **我方根层立即铺满**（每个合法动作至少 1 次模拟——打开后的第一个进度快照就有可比较的
    /// 动作表）。**敌方根层延迟到该侧第一次迭代前**再铺：敌方预测不是首个快照的内容，
    /// 而同步导出（[`BattleAdvisor::analyze`]）先跑我方窗口、后跑敌方窗口，延迟铺满才能
    /// 让两段的预算划分与重构前一致（敌方铺根层不占我方窗口）。
    ///
    /// `my_agent` / `enemy_agent` 是两台搜索机体（各自持对手采样器与 rollout 策略）。
    pub fn open(
        my_agent: MctsAgent,
        enemy_agent: MctsAgent,
        state: &BattleState,
        my_side: usize,
        enemy_side: usize,
        seed: u64,
    ) -> Self {
        let mut my = SideSearch {
            tree: my_agent.open_tree(state, my_side, SimpleRng::from_seed(derive_seed(seed, SEED_TAG_MY))),
            agent: my_agent,
        };
        let enemy = SideSearch {
            tree: enemy_agent.open_tree(
                state,
                enemy_side,
                SimpleRng::from_seed(derive_seed(seed, SEED_TAG_ENEMY)),
            ),
            agent: enemy_agent,
        };
        if let Some(tree) = my.tree.as_mut() {
            my.agent.expand_root_layer_tree(tree, |_| false);
        }
        Self {
            my,
            enemy,
            tick: 0,
            stopped: false,
            tree_node_cap: TREE_NODE_CAP_DEFAULT,
            iterations: 0,
        }
    }

    /// 覆盖内存安全阀（测试用小值触发重建；生产用 [`TREE_NODE_CAP_DEFAULT`]）。
    pub fn with_tree_node_cap(mut self, cap: usize) -> Self {
        self.tree_node_cap = cap.max(1);
        self
    }

    pub fn tree_node_cap(&self) -> usize {
        self.tree_node_cap
    }

    /// 已完成的迭代次数（不含根层铺满）。
    pub fn iterations(&self) -> u64 {
        self.iterations
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped
    }

    /// 停止令牌：置位后 `step` / `run_until` 直接返回，计数不再增加。
    /// 已搜到的根层统计仍可读、可装配。
    pub fn stop(&mut self) {
        self.stopped = true;
    }

    fn side_at(tick: u64) -> AdvisorSide {
        let (my_n, enemy_n) = MY_ENEMY_ITERATION_RATIO;
        let period = u64::from(my_n) + u64::from(enemy_n);
        if period == 0 || tick % period < u64::from(my_n) {
            AdvisorSide::My
        } else {
            AdvisorSide::Enemy
        }
    }

    fn side_mut(&mut self, side: AdvisorSide) -> &mut SideSearch {
        match side {
            AdvisorSide::My => &mut self.my,
            AdvisorSide::Enemy => &mut self.enemy,
        }
    }

    /// 推进一侧一次迭代（根层未铺满先铺满；再过内存安全阀）。该侧无树 ⇒ 返回 false。
    fn iterate(&mut self, side: AdvisorSide) -> bool {
        let cap = self.tree_node_cap;
        let s = self.side_mut(side);
        let Some(tree) = s.tree.as_mut() else {
            return false;
        };
        // 敌方根层延迟铺满（见 [`Self::open`]）；我方根层打开时已铺满，这里是空操作。
        if !tree.is_root_fully_expanded() {
            s.agent.expand_root_layer_tree(tree, |_| false);
        }
        if tree.node_count() >= cap {
            s.agent.rebuild_tree_keep_root_stats(tree);
        }
        s.agent.iterate_tree(tree);
        true
    }

    fn count_iteration(&mut self) {
        self.tick += 1;
        self.iterations += 1;
    }

    /// 跑至多 `max_iters` 次迭代，返回实际迭代数。
    ///
    /// 循环内无墙钟、无预算。轮到无树的一侧时改推另一侧；两侧都无树或已停止 ⇒ 返回。
    pub fn step(&mut self, max_iters: u32) -> u32 {
        let mut ran = 0u32;
        while ran < max_iters && !self.stopped {
            let side = Self::side_at(self.tick);
            let other = match side {
                AdvisorSide::My => AdvisorSide::Enemy,
                AdvisorSide::Enemy => AdvisorSide::My,
            };
            let side_open = self.side_mut(side).tree.is_some();
            let other_open = self.side_mut(other).tree.is_some();
            if !side_open && !other_open {
                break;
            }
            let chosen = if side_open { side } else { other };
            self.iterate(chosen);
            self.count_iteration();
            ran += 1;
        }
        ran
    }

    /// 只推进一侧到截止时刻（同步导出用：先跑我方窗口、再跑敌方窗口，两段各自满速，
    /// 与重构前的预算划分一致）。返回本次完成的迭代数。
    ///
    /// 钟只在这个循环里看；作业与树本身不知道时间。**至少推进一次**——哪怕截止时刻已过，
    /// 该侧也要铺出根层并完成一次模拟（与旧一次性搜索「至少一次模拟」的口径一致）。
    /// 已停止或该侧无树 ⇒ 0。
    pub fn run_side_until(&mut self, side: AdvisorSide, deadline: Instant) -> u64 {
        let mut ran = 0u64;
        while !self.stopped {
            if ran > 0 && Instant::now() >= deadline {
                break;
            }
            if !self.iterate(side) {
                break;
            }
            self.count_iteration();
            ran += 1;
        }
        ran
    }

    /// 当前进度快照（轻量：只读根层统计与计数，不消耗随机数）。
    pub fn progress(&self) -> AdvisorProgress {
        let stats_of = |s: &SideSearch| {
            s.tree
                .as_ref()
                .map(|t| s.agent.tree_root_stats(t))
                .unwrap_or_default()
        };
        let sims_of = |s: &SideSearch| s.tree.as_ref().map_or(0, |t| t.simulations());
        AdvisorProgress {
            my_stats: stats_of(&self.my),
            my_baseline: self
                .my
                .tree
                .as_ref()
                .and_then(|t| self.my.agent.tree_root_baseline(t)),
            my_simulations: sims_of(&self.my),
            my_root_visits: self.my.tree.as_ref().map_or(0, |t| t.root_visits()),
            enemy_stats: stats_of(&self.enemy),
            enemy_simulations: sims_of(&self.enemy),
            stopped: self.stopped,
            rebuilds: self.my.tree.as_ref().map_or(0, |t| t.rebuilds())
                + self.enemy.tree.as_ref().map_or(0, |t| t.rebuilds()),
        }
    }

    /// 进度的可序列化视图（宿主经 FFI / wasm 边界传输用）。
    pub fn progress_out(&self) -> AdvisorProgressOut {
        let p = self.progress();
        AdvisorProgressOut {
            iterations: self.iterations,
            my_simulations: p.my_simulations,
            my_root_visits: p.my_root_visits,
            my_baseline: p.my_baseline,
            enemy_simulations: p.enemy_simulations,
            stopped: p.stopped,
            rebuilds: p.rebuilds,
            my_actions: p
                .my_stats
                .iter()
                .map(|(a, s)| ProgressActionOut {
                    action_id: crate::deep_advisor::action_id_for(a),
                    visits: s.visits,
                    win_rate: if s.visits > 0 {
                        s.total_reward / f64::from(s.visits)
                    } else {
                        0.0
                    },
                })
                .collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;
    use crate::opponent_sampler::RandomOpponentSampler;

    /// 多动作夹具：双方各 3 只精灵、首只带 3 个技能 ⇒ 我方 3 技 + 2 换人，敌方同理。
    fn job_state() -> BattleState {
        let skill = |name: &str, power: i32| BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        };
        let pet = |name: &str, skills: Vec<BattleSkillSpec>| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                current_hp: 100,
                max_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            }
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        pet("我方A", vec![skill("撞击", 40), skill("猛击", 50), skill("重压", 60)]),
                        pet("我方B", vec![skill("撞击", 40)]),
                        pet("我方C", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![
                        pet("敌方A", vec![skill("水枪", 40), skill("水炮", 50)]),
                        pet("敌方B", vec![skill("撞击", 40)]),
                        pet("敌方C", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    fn machine() -> MctsAgent {
        MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            0,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics()
    }

    fn open_job(state: &BattleState, seed: u64) -> AdvisorSearchJob {
        AdvisorSearchJob::open(machine(), machine(), state, 0, 1, seed)
    }

    /// 两棵树的根层大小。敌方根层延迟铺满——要先跑满一个配比周期才会出现。
    fn root_layer_sizes(state: &BattleState) -> (usize, usize) {
        let mut probe = open_job(state, 11);
        probe.step(MY_ENEMY_ITERATION_RATIO.0 + MY_ENEMY_ITERATION_RATIO.1);
        let p = probe.progress();
        (p.my_stats.len(), p.enemy_stats.len())
    }

    fn same_stats(
        a: &[(BattleAction, ActionStats)],
        b: &[(BattleAction, ActionStats)],
    ) -> bool {
        a.len() == b.len()
            && a.iter().zip(b.iter()).all(|((aa, sa), (ab, sb))| {
                aa == ab && sa.visits == sb.visits && sa.total_reward.to_bits() == sb.total_reward.to_bits()
            })
    }

    /// ADR-460 P1 验收：同种子分 10 次 `step(100)` 与一次 `step(1000)`，根层统计逐值相等。
    #[test]
    fn step_split_equals_single_run() {
        let state = job_state();
        let mut once = open_job(&state, 460);
        assert_eq!(once.step(1000), 1000);
        let mut split = open_job(&state, 460);
        for _ in 0..10 {
            assert_eq!(split.step(100), 100);
        }
        let a = once.progress();
        let b = split.progress();
        assert!(same_stats(&a.my_stats, &b.my_stats), "我方根层统计必须逐值相等");
        assert!(same_stats(&a.enemy_stats, &b.enemy_stats), "敌方根层统计必须逐值相等");
        assert_eq!(a.my_baseline.map(f64::to_bits), b.my_baseline.map(f64::to_bits));
        assert_eq!(a.my_simulations, b.my_simulations);
        assert_eq!(a.enemy_simulations, b.enemy_simulations);
        assert_eq!(once.iterations(), split.iterations());

        // 不同种子 ⇒ 不同轨迹（夹具确有随机性）。特意取相邻种子 460 / 461：`from_seed`
        // 丢弃最低位，派生函数必须把这一位折叠进去，否则相邻决策点共享同一条随机流。
        let mut other = open_job(&state, 461);
        other.step(1000);
        let c = other.progress();
        assert!(
            c.my_stats.iter().zip(a.my_stats.iter()).any(|((_, x), (_, y))| x.visits != y.visits),
            "不同种子（含相邻种子）应产生不同的访问分布"
        );
    }

    /// 派生种子：只差最低位的两个决策点种子不得映射到同一个 RNG 种子；同侧同种子稳定；
    /// 我方 / 敌方两条随机流互不相同。
    #[test]
    fn derived_seeds_do_not_collide_on_low_bit() {
        for base in [0u64, 1, 460, 461, u64::MAX - 1] {
            let s0 = derive_seed(base, SEED_TAG_MY);
            let s1 = derive_seed(base ^ 1, SEED_TAG_MY);
            assert_ne!(s0 | 1, s1 | 1, "决策点种子 {base} 与 {} 的随机流不得相同", base ^ 1);
            assert_eq!(derive_seed(base, SEED_TAG_MY), s0, "派生必须稳定");
        }
        assert_ne!(
            derive_seed(460, SEED_TAG_MY),
            derive_seed(460, SEED_TAG_ENEMY),
            "我方 / 敌方随机流必须独立"
        );
    }

    /// ADR-460 P1 验收：停止令牌置位后 `step` 不再增加计数；已搜到的统计仍可读。
    #[test]
    fn stop_token_freezes_counters() {
        let state = job_state();
        let mut job = open_job(&state, 7);
        assert_eq!(job.step(50), 50);
        let before = job.progress();
        job.stop();
        assert!(job.is_stopped());
        assert_eq!(job.step(50), 0);
        assert_eq!(job.iterations(), 50);
        let after = job.progress();
        assert!(after.stopped);
        assert!(same_stats(&before.my_stats, &after.my_stats));
        assert_eq!(after.my_simulations, before.my_simulations);
        assert_eq!(after.enemy_simulations, before.enemy_simulations);
    }

    /// ADR-460 P1 验收：树重建后根层访问数与累计回报不减，之后的 `step` 正常。
    #[test]
    fn tree_valve_keeps_root_stats_and_search_continues() {
        let state = job_state();
        let mut job = open_job(&state, 460);
        let laid = job.progress();
        assert!(laid.my_stats.len() >= 3, "根层已铺满：每个合法动作至少 1 次模拟");
        assert!(laid.my_stats.iter().all(|(_, s)| s.visits >= 1));
        // 阀值设得只比「根 + 根层子节点」略大，迫使反复重建。
        let (my_root, enemy_root) = root_layer_sizes(&state);
        job = job.with_tree_node_cap(my_root + enemy_root + 12);

        let mut last_visits = laid.my_root_visits;
        let mut last_reward = laid
            .my_stats
            .iter()
            .map(|(_, s)| s.total_reward)
            .sum::<f64>();
        for _ in 0..20 {
            job.step(20);
            let p = job.progress();
            assert!(p.my_root_visits >= last_visits, "根层访问数不得减少");
            let reward = p.my_stats.iter().map(|(_, s)| s.total_reward).sum::<f64>();
            assert!(reward >= last_reward, "根层累计回报不得减少");
            last_visits = p.my_root_visits;
            last_reward = reward;
        }
        let p = job.progress();
        assert!(p.rebuilds > 0, "应触发过内存安全阀");
        assert_eq!(p.my_root_visits, p.my_simulations, "每次模拟都回传到根");
        // 重建后根层仍是「全部合法动作、各带统计」。
        assert_eq!(p.my_stats.len(), laid.my_stats.len());
        assert!(p.my_stats.iter().all(|(_, s)| s.visits >= 1));
    }

    /// 迭代按配比在我方 / 敌方之间轮转（4 : 1）。第一个周期里敌方的首次迭代要先铺满
    /// 敌方根层，所以配比在第二个周期上断言。
    #[test]
    fn iterations_rotate_by_ratio() {
        let state = job_state();
        let mut job = open_job(&state, 1);
        let period = MY_ENEMY_ITERATION_RATIO.0 + MY_ENEMY_ITERATION_RATIO.1;
        job.step(period);
        let first = job.progress();
        assert!(
            !first.enemy_stats.is_empty() && first.enemy_stats.iter().all(|(_, s)| s.visits >= 1),
            "敌方根层在该侧首次迭代前铺满"
        );
        job.step(period);
        let second = job.progress();
        assert_eq!(
            second.my_simulations - first.my_simulations,
            MY_ENEMY_ITERATION_RATIO.0,
            "一个周期内我方拿到的迭代数"
        );
        assert_eq!(
            second.enemy_simulations - first.enemy_simulations,
            MY_ENEMY_ITERATION_RATIO.1,
            "一个周期内敌方拿到的迭代数"
        );
    }

    /// 敌方无合法动作（被标记跳过的一侧）⇒ 敌方无树，迭代全部给我方，不空转。
    #[test]
    fn enemy_without_legal_actions_falls_back_to_my_side() {
        let mut state = job_state();
        state.sides[1].skip_to_end = true;
        let mut job = open_job(&state, 3);
        let laid = job.progress();
        assert!(laid.enemy_stats.is_empty());
        assert_eq!(job.step(10), 10);
        let p = job.progress();
        assert_eq!(p.my_simulations, laid.my_simulations + 10);
        assert_eq!(p.enemy_simulations, 0);
    }

    /// 同步导出的预算划分（与重构前一致）：`run_side_until` 只推进指定的一侧。我方窗口内
    /// 敌方树一次模拟都不消耗——连根层都还没铺；敌方窗口一开始，根层铺满且每个动作至少
    /// 1 次访问。
    #[test]
    fn run_side_until_advances_only_its_side_and_lays_enemy_root_lazily() {
        let state = job_state();
        let mut job = open_job(&state, 5);
        let until = Instant::now() + Duration::from_millis(30);
        assert!(job.run_side_until(AdvisorSide::My, until) > 0);
        let p = job.progress();
        assert!(p.my_simulations > 0);
        assert_eq!(p.enemy_simulations, 0, "我方窗口内敌方树不得消耗模拟");
        assert!(p.enemy_stats.is_empty(), "敌方根层延迟到敌方窗口才铺");

        assert!(job.run_side_until(AdvisorSide::Enemy, until) > 0);
        let p = job.progress();
        assert!(!p.enemy_stats.is_empty());
        assert!(p.enemy_stats.iter().all(|(_, s)| s.visits >= 1), "敌方根层已铺满");
        assert!(p.enemy_simulations > 0);
    }

    /// 分步不变性与切分方式无关：步长不是配比周期（5）的整数倍、且途中反复触发内存安全阀时，
    /// 「一次 1000 次」与「按 3 / 7 / 1 / 2 循环切分共 1000 次」的进度快照仍逐值相等
    /// （轮转计数跨 `step` 保存，安全阀在每次迭代前检查而不是在步边界检查）。
    #[test]
    fn step_split_invariance_holds_for_arbitrary_step_sizes_and_rebuilds() {
        let state = job_state();
        let (my_root, enemy_root) = root_layer_sizes(&state);
        let cap = my_root + enemy_root + 12;

        let mut once = open_job(&state, 11).with_tree_node_cap(cap);
        assert_eq!(once.step(1000), 1000);

        let mut split = open_job(&state, 11).with_tree_node_cap(cap);
        let pattern = [3u32, 7, 1, 2];
        let (mut total, mut i) = (0u32, 0usize);
        while total < 1000 {
            let want = pattern[i % pattern.len()].min(1000 - total);
            assert_eq!(split.step(want), want);
            total += want;
            i += 1;
        }

        let a = once.progress();
        let b = split.progress();
        assert!(same_stats(&a.my_stats, &b.my_stats), "我方根层统计必须与切分方式无关");
        assert!(same_stats(&a.enemy_stats, &b.enemy_stats), "敌方根层统计必须与切分方式无关");
        assert_eq!(a.my_baseline.map(f64::to_bits), b.my_baseline.map(f64::to_bits));
        assert_eq!(
            (a.my_simulations, a.enemy_simulations, a.rebuilds),
            (b.my_simulations, b.enemy_simulations, b.rebuilds),
            "模拟数与重建次数必须与切分方式无关"
        );
        assert!(a.rebuilds > 0, "阀值应小到途中反复重建，否则本用例没覆盖到重建路径");
    }

    /// 墙钟到期不是停止令牌：`run_side_until` 返回后作业仍未停止，`step` 可以继续推进
    /// （「搜索已结束」由调用方在装配时显式声明，作业自身不知道时间）。截止时刻已过时
    /// 仍至少推进一次；已停止 / 该侧无树 ⇒ 0。
    #[test]
    fn run_side_until_expiry_does_not_set_stop_token() {
        let state = job_state();
        let mut job = open_job(&state, 9);
        let past = Instant::now();
        assert_eq!(job.run_side_until(AdvisorSide::My, past), 1, "截止时刻已过也至少推进一次");
        assert!(!job.is_stopped());
        assert!(!job.progress().stopped);
        assert_eq!(job.step(10), 10, "墙钟到期后仍可继续搜索");
        assert!(!job.is_stopped());

        let until = Instant::now() + Duration::from_millis(10);
        job.stop();
        assert_eq!(job.run_side_until(AdvisorSide::My, until), 0, "停止令牌置位后不再推进");

        let mut state = job_state();
        state.sides[1].skip_to_end = true;
        let mut job = open_job(&state, 9);
        assert_eq!(job.run_side_until(AdvisorSide::Enemy, until), 0, "无树的一侧返回 0");
    }
}
