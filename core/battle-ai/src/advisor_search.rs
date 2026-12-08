//! 军师搜索作业（ADR-460 D3）：绑定一个决策点的 anytime 搜索进程。
//!
//! 当前实际实现效果：
//! - **输入不可变**：根局面深拷贝进树、对手采样器持敌方倾向快照、机体配置在 `MctsAgent`
//!   里；作业不引用会话、不回写任何状态。
//! - **两棵可续跑树**：我方建议搜索与敌方预测搜索，按固定迭代配比
//!   [`MY_ENEMY_ITERATION_RATIO`] 在同一作业内轮转（每 5 次迭代：我方 4 次、敌方 1 次）。
//! - **打开不搜索**：[`AdvisorSearchJob::open`] 只打开两棵树（不消耗随机数、不铺根层）。
//!   根层在该侧第一次推进时一次铺满——无钟路径（`step`）与墙钟路径
//!   （[`AdvisorSearchJob::run_side_until`]）相同；根层只有 1 个合法动作的一侧也一样
//!   加深，不短路。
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
use web_time::Instant;

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::mcts_agent::{ActionStats, MctsAgent, SearchTree};
use crate::rng::SimpleRng;

/// 我方 : 敌方 的迭代配比。初值沿用旧时间预算的比例（敌方预算 = 我方的 1/4）。
/// P2-0 标定（2026-12-08，`core/wasm/bench_advisor_job.mjs`，6v6×4 技真实快照）：4:1 下
/// 我方树生长速度约为敌方 4 倍，页复用段稳态步时 ~120-140ms/200 迭代（≈1300 模拟/秒），
/// 配比本身对吞吐不敏感，维持 4:1。
pub const MY_ENEMY_ITERATION_RATIO: (u32, u32) = (4, 1);

/// 单棵搜索树的节点数上限——**内存安全阀，不是预算**：达上限只丢弃子树，搜索不中断，
/// 根层统计（访问数与累计回报）跨重建永久累积，样本总量不设限。
///
/// 每个节点持有一份状态深拷贝。P2-0 标定（2026-12-08，`core/wasm/bench_advisor_job.mjs`，
/// 6v6×4 技真实快照 + 两岗价值网）：**单节点 ≈ 90-100KB**（wasm 线性内存按节点数线性增长，
/// 阀触发后分配器不还页，稳态内存 ≈ 高水位）。据此按「两棵树合计 ≈ 285MB 封顶」取
/// 1500/树：8000/树实测会冲到 ~850MB-1GB，不可接受；1500 下页复用段步时仍为
/// ~120-140ms/200 迭代，重建每 ~1900 迭代（≈1.5-2.5 秒）一次，展示口径（根层统计）不受影响。
pub const TREE_NODE_CAP_DEFAULT: usize = 1_500;

/// 决策点种子的派生标签（我方 / 敌方各一条独立随机流）。
const SEED_TAG_MY: u64 = 0x4D59_0000_0000_0001; // "MY"
const SEED_TAG_ENEMY: u64 = 0x454E_0000_0000_0002; // "EN"

/// 决策点种子 → 某一侧树的 32 位 RNG 种子：高 32 位折进低 32 位后取低 32 位。
///
/// [`SimpleRng::from_seed`] 逐位保留种子（2026-12-07 起），所以只差一位的两个决策点种子
/// 得到两条不同的随机流。在此之前 `from_seed` 丢弃最低位，这里要把最低位折叠进第 16 位
/// 来规避（实测决策点种子 460 与 461 曾因此搜索结果逐值相同）。
fn derive_seed(seed: u64, tag: u64) -> u32 {
    let mix = seed ^ tag.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    (mix ^ (mix >> 32)) as u32
}

/// 作业进度快照（轻量：根层统计 + 计数；装配与审计都从它取）。
#[derive(Debug, Clone)]
pub struct AdvisorProgress {
    /// 我方根层各动作统计（按子节点加入顺序）；空 = 我方无合法动作，或尚未开始模拟
    /// （打开不铺根层）。
    pub my_stats: Vec<(BattleAction, ActionStats)>,
    /// 我方局面基线（根节点回传均值；根未访问为 None）。
    pub my_baseline: Option<f64>,
    /// 我方树的模拟次数（含根层铺满）。
    pub my_simulations: u32,
    /// 我方树根节点访问数（= 已回传的模拟次数）。
    pub my_root_visits: u32,
    /// 敌方根层各动作统计；空 = 敌方无合法动作，或该侧尚未开始模拟（打开不铺根层）。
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
    /// 两棵树当前的节点数（含根）。P2-0 标定内存安全阀（`tree_node_cap`）的读数来源：
    /// 宿主按「节点数 ↔ wasm 线性内存字节数」采样算出单节点成本；也是「保留根层、丢子树」
    /// 重建（rebuilds）发生时节点数回落的可观察证据。
    pub my_node_count: usize,
    pub enemy_node_count: usize,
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
    /// **只打开、不搜索**：不消耗随机数、不铺根层，所以打开后的第一个进度快照是空的。
    /// 根层在该侧第一次推进时一次铺满（无钟路径 [`Self::step`] 与墙钟路径
    /// [`Self::run_side_until`] 相同；根层只有 1 个合法动作的一侧也一样加深，不短路）。
    ///
    /// 要可比的动作表，先 `step`（或跑墙钟窗口）再读 [`Self::progress`]。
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
        let my = SideSearch {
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

    /// 停止令牌：置位后 `step` / `run_side_until` 直接返回，计数不再增加。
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

    /// 无钟路径的一次迭代（[`Self::step`] 用）：根层未铺满先一次铺满；再过内存安全阀；
    /// 最后加深一次。该侧无树 ⇒ 返回 false。
    fn iterate(&mut self, side: AdvisorSide) -> bool {
        let cap = self.tree_node_cap;
        let s = self.side_mut(side);
        let Some(tree) = s.tree.as_mut() else {
            return false;
        };
        // 打开时不铺根层（见 [`Self::open`]）：这里补铺，整层一次铺完。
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

    /// 墙钟路径：只推进 `side` 到 `deadline`，返回本次完成的模拟数（含根层铺满）。
    ///
    /// 同步导出用（先跑我方窗口、再跑敌方窗口，两段各自满速）。钟只在这个循环里看；
    /// 作业与树本身不知道时间。当前实际实现效果：
    /// - 该侧无合法动作，或已停止 ⇒ 0；
    /// - **先把根层一次铺满**（每个合法动作至少 1 次真实模拟），随后到期前逐次加深。
    ///   铺满**不看钟**：动作价值表必须全量（2026-10-15 回归防线 + 2026-11-06「先铺满再
    ///   加深」），按钟收手会铺出只含部分动作的表——推荐只能在这部分动作里挑。代价是慢
    ///   局面下该侧超出窗口，超出量 ≤ 根层动作数 × 单次模拟耗时。
    /// - **根层只有 1 个合法动作的一侧同样加深到到期**，全部模拟落在这一个动作上。
    ///   这类决策点要显示的是真实胜率（用户 2026-12-07 裁定），不是「唯一可用动作」一类
    ///   文案；胜率能不能显示由呈现语义按访问数判定
    ///   （[`crate::advisor_presentation::display_win_rate`]），这里不特殊处理。
    pub fn run_side_until(&mut self, side: AdvisorSide, deadline: Instant) -> u64 {
        if self.stopped {
            return 0;
        }
        let mut ran = {
            let s = self.side_mut(side);
            let Some(tree) = s.tree.as_mut() else {
                return 0;
            };
            let before = tree.simulations();
            if !tree.is_root_fully_expanded() {
                s.agent.expand_root_layer_tree(tree, |_| false);
            }
            u64::from(tree.simulations() - before)
        };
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
            my_node_count: self.my.tree.as_ref().map_or(0, |t| t.node_count()),
            enemy_node_count: self.enemy.tree.as_ref().map_or(0, |t| t.node_count()),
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
    use web_time::Duration;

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

    /// 两棵树的根层大小。打开不铺根层——要先跑满一个配比周期（两侧各完成首次迭代）
    /// 才会出现。
    fn root_layer_sizes(state: &BattleState) -> (usize, usize) {
        let mut probe = open_job(state, 11);
        probe.step(MY_ENEMY_ITERATION_RATIO.0 + MY_ENEMY_ITERATION_RATIO.1);
        let p = probe.progress();
        (p.my_stats.len(), p.enemy_stats.len())
    }

    /// 单动作夹具：双方各只有 1 只精灵、首只只带 1 个技能 ⇒ 两侧都只有 1 个合法动作。
    fn single_action_state() -> BattleState {
        let mut state = job_state();
        state.sides[0].pets.truncate(1);
        state.sides[0].pets[0].spec.skills.truncate(1);
        state.sides[1].pets.truncate(1);
        state.sides[1].pets[0].spec.skills.truncate(1);
        state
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
        // 逐位保留种子，只差一位的决策点也不共享随机流。
        let mut other = open_job(&state, 461);
        other.step(1000);
        let c = other.progress();
        assert!(
            c.my_stats.iter().zip(a.my_stats.iter()).any(|((_, x), (_, y))| x.visits != y.visits),
            "不同种子（含相邻种子）应产生不同的访问分布"
        );
        assert!(
            c.enemy_stats.iter().zip(a.enemy_stats.iter()).any(|((_, x), (_, y))| x.visits != y.visits),
            "敌方树的随机流同样随决策点种子变化"
        );
    }

    /// 派生种子：只差最低位的两个决策点种子不得落到同一个 RNG 状态；同侧同种子稳定；
    /// 我方 / 敌方两条随机流互不相同。
    #[test]
    fn derived_seeds_do_not_collide_on_low_bit() {
        for base in [0u64, 1, 460, 461, u64::MAX - 1] {
            let s0 = derive_seed(base, SEED_TAG_MY);
            let s1 = derive_seed(base ^ 1, SEED_TAG_MY);
            assert_ne!(s0, s1, "决策点种子 {base} 与 {} 的派生种子必须不同", base ^ 1);
            assert_ne!(
                SimpleRng::from_seed(s0),
                SimpleRng::from_seed(s1),
                "决策点种子 {base} 与 {} 的随机流不得相同",
                base ^ 1
            );
            assert_eq!(derive_seed(base, SEED_TAG_MY), s0, "派生必须稳定");
        }
        assert_ne!(
            SimpleRng::from_seed(derive_seed(460, SEED_TAG_MY)),
            SimpleRng::from_seed(derive_seed(460, SEED_TAG_ENEMY)),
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
        // 首次迭代：一次铺满我方根层，再加深 1 次。
        job.step(1);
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

    /// 进度快照（`progress_out`）带两棵树的节点数：阀前随搜索单调增长；阀后保持在
    /// 「根 + 根层 + 一次模拟的加深」量级内，同时根层访问数继续涨——P2-0 标定按
    /// 「节点数 ↔ wasm 线性内存字节数」采样，靠的就是这两个读数。
    #[test]
    fn progress_out_reports_node_counts_and_valve_bounds_them() {
        let state = job_state();
        let mut job = open_job(&state, 460);
        job.step(1);
        let laid = job.progress_out();
        // step(1) = 铺满根层后再加深 1 个节点（见 open 的文档），所以是 ≥ 而不是 ==。
        assert!(laid.my_node_count >= 1 + laid.my_actions.len(), "铺满根层后 ≥ 根 + 根层子节点");
        assert!(laid.enemy_node_count >= 1, "敌方树同样有根");

        let mut last = laid.my_node_count + laid.enemy_node_count;
        for _ in 0..3 {
            job.step(10);
            let p = job.progress_out();
            assert!(p.my_node_count + p.enemy_node_count > last, "阀前节点数单调增长");
            last = p.my_node_count + p.enemy_node_count;
        }

        let (my_root, enemy_root) = root_layer_sizes(&state);
        let cap = my_root + enemy_root + 4;
        job = job.with_tree_node_cap(cap);
        let visits_before = job.progress_out().my_root_visits;
        for _ in 0..10 {
            job.step(20);
        }
        let p = job.progress_out();
        assert!(p.rebuilds > 0, "应触发过内存安全阀");
        // 每棵树独立受同一个 cap 约束；一次模拟最多加深若干节点，故放宽到 cap + 64。
        assert!(p.my_node_count <= cap + 64, "我方树节点数被阀压住（{} > {cap}+64）", p.my_node_count);
        assert!(p.enemy_node_count <= cap + 64, "敌方树节点数被阀压住（{} > {cap}+64）", p.enemy_node_count);
        assert!(p.my_root_visits >= visits_before, "阀后根层访问数仍持续累积");
    }

    /// 内存安全阀对「根层只有 1 个合法动作」同样成立：节点到上限被反复重建后，那 1 个动作
    /// 的访问数与累计回报不减、每次模拟仍回传到根，搜索不中断。
    #[test]
    fn tree_valve_keeps_single_action_root_stats() {
        let state = single_action_state();
        let (my_root, enemy_root) = root_layer_sizes(&state);
        assert_eq!((my_root, enemy_root), (1, 1), "夹具两侧各只有 1 个合法动作");
        // 1v1、各 1 个技能的对局很短，单动作夹具的树本来就长不深：阀值压到「根 + 根层子节点
        // 再多 1 个」，逼它每次加深前都重建。
        let mut job = open_job(&state, 9).with_tree_node_cap(my_root + enemy_root + 1);

        let mut last_visits = 0;
        let mut last_reward = 0.0f64;
        for _ in 0..20 {
            job.step(20);
            let p = job.progress();
            assert_eq!(p.my_stats.len(), 1);
            let (_, s) = &p.my_stats[0];
            assert!(s.visits >= last_visits, "访问数不得减少");
            assert!(s.total_reward + 1e-9 >= last_reward, "累计回报不得减少");
            assert_eq!(p.my_root_visits, s.visits, "每次模拟都回传到根");
            last_visits = s.visits;
            last_reward = s.total_reward;
        }
        let p = job.progress();
        assert!(p.rebuilds > 0, "阀值应小到途中反复重建，否则本用例没覆盖到重建路径");
        assert!(p.my_root_visits > 1, "重建后搜索继续");
    }

    /// 迭代按配比在我方 / 敌方之间轮转（4 : 1）。两侧的首次迭代各要先铺满自己的根层，
    /// 所以配比在第二个周期上断言。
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
    /// 我方根层在首次迭代里一次铺满：模拟数 = 根层动作数 + 迭代数。
    #[test]
    fn enemy_without_legal_actions_falls_back_to_my_side() {
        let mut state = job_state();
        state.sides[1].skip_to_end = true;
        let (my_root, _) = root_layer_sizes(&state);
        let mut job = open_job(&state, 3);
        assert!(job.progress().enemy_stats.is_empty());
        assert_eq!(job.step(10), 10);
        let p = job.progress();
        assert_eq!(p.my_simulations, my_root as u32 + 10, "首次迭代铺满我方根层，其后每次迭代 1 次模拟");
        assert_eq!(p.enemy_simulations, 0);
    }

    /// 打开不搜索：`open` 之后两棵树都没有模拟（不消耗随机数、不铺根层）——打开是 O(合法
    /// 动作数) 的操作，首个快照为空；根层留给该侧第一次推进。
    #[test]
    fn open_does_not_search() {
        let state = job_state();
        let job = open_job(&state, 460);
        let p = job.progress();
        assert!(p.my_stats.is_empty() && p.enemy_stats.is_empty(), "打开不铺根层");
        assert_eq!((p.my_simulations, p.enemy_simulations), (0, 0));
        assert!(p.my_baseline.is_none());
        assert_eq!(job.iterations(), 0);
    }

    /// 只有一个合法动作的一侧照常搜索（用户 2026-12-07 裁定：这类决策点显示真实胜率，不出
    /// 「唯一可用动作」文案）：`run_side_until` 铺完那 1 个动作后继续加深到到期，全部模拟落在
    /// 这一个动作上。截止时刻已过时与多动作局面相同——只铺不加深，恰好 1 次真实模拟
    /// （重构前这里直接返回占位值 `(visits=1, Q=1.0)`；现在基线有值而不是 None）。
    #[test]
    fn single_legal_action_side_keeps_searching_until_deadline() {
        let state = single_action_state();
        for side in [AdvisorSide::My, AdvisorSide::Enemy] {
            // 截止已过：只铺那 1 个动作，不加深。
            let mut job = open_job(&state, 460);
            assert_eq!(job.run_side_until(side, Instant::now()), 1, "{side:?} 截止已过：只铺不加深");
            let p = job.progress();
            let (stats, sims) = match side {
                AdvisorSide::My => (&p.my_stats, p.my_simulations),
                AdvisorSide::Enemy => (&p.enemy_stats, p.enemy_simulations),
            };
            assert_eq!(stats.len(), 1);
            assert_eq!(stats[0].1.visits, 1);
            assert_eq!(sims, 1);
            if side == AdvisorSide::My {
                assert!(p.my_baseline.is_some(), "真实模拟 ⇒ 基线有值（旧占位路径的基线是 None）");
            }

            // 窗口内：铺 1 次 + 继续加深，模拟数随窗口增长，且全部落在唯一的动作上。
            // 只断言下界（≥ 2 次模拟 = 至少加深过一次），不断言「跑满窗口」——重载下单次
            // 模拟变慢时窗口内能完成的模拟数本来就会变少。
            let mut job = open_job(&state, 460);
            let ran = job.run_side_until(side, Instant::now() + Duration::from_millis(1000));
            assert!(ran >= 2, "{side:?} 只有一个合法动作也应继续加深，实际模拟数 {ran}");
            let p = job.progress();
            let (stats, sims) = match side {
                AdvisorSide::My => (&p.my_stats, p.my_simulations),
                AdvisorSide::Enemy => (&p.enemy_stats, p.enemy_simulations),
            };
            assert_eq!(stats.len(), 1, "合法动作仍然只有 1 个");
            assert_eq!(stats[0].1.visits, sims, "全部模拟落在唯一的动作上");
            assert_eq!(u64::from(sims), ran);
        }
    }

    /// 同步导出的预算划分（与重构前一致）：`run_side_until` 只推进指定的一侧。我方窗口内
    /// 敌方树一次模拟都不消耗——连根层都还没铺；敌方窗口一开始就铺敌方根层。
    #[test]
    fn run_side_until_advances_only_its_side_and_lays_enemy_root_lazily() {
        let state = job_state();
        let mut job = open_job(&state, 5);
        let until = Instant::now() + Duration::from_millis(30);
        assert!(job.run_side_until(AdvisorSide::My, until) > 0);
        let p = job.progress();
        assert!(p.my_simulations > 0);
        assert_eq!(p.enemy_simulations, 0, "我方窗口内敌方树不得消耗模拟");
        assert!(p.enemy_stats.is_empty(), "敌方根层到敌方窗口才铺");
        let my_sims = p.my_simulations;

        let until = Instant::now() + Duration::from_millis(30);
        assert!(job.run_side_until(AdvisorSide::Enemy, until) > 0);
        let p = job.progress();
        assert!(!p.enemy_stats.is_empty());
        assert!(p.enemy_stats.iter().all(|(_, s)| s.visits >= 1), "已铺的敌方根层动作各至少 1 次访问");
        assert!(p.enemy_simulations > 0);
        assert_eq!(p.my_simulations, my_sims, "敌方窗口内我方树不得消耗模拟");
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
    /// （「搜索已结束」由调用方在装配时显式声明，作业自身不知道时间）。
    ///
    /// 铺根层不看钟（动作价值表必须全量）：截止时刻已过时仍然把根层铺满，只是不再加深。
    /// 已停止 / 该侧无树 ⇒ 0。
    #[test]
    fn run_side_until_expiry_does_not_set_stop_token() {
        let state = job_state();
        let (my_root, _) = root_layer_sizes(&state);
        assert!(my_root >= 2, "夹具我方根层须为多动作，否则本用例测不到「铺满不加深」");
        let mut job = open_job(&state, 9);
        let past = Instant::now();
        assert_eq!(
            job.run_side_until(AdvisorSide::My, past),
            my_root as u64,
            "截止时刻已过：根层仍铺满，且只铺不加深"
        );
        let p = job.progress();
        assert_eq!(p.my_stats.len(), my_root, "动作价值表必须全量");
        assert!(p.my_stats.iter().all(|(_, s)| s.visits == 1), "每个动作恰好 1 次模拟（未加深）");
        assert_eq!(p.my_simulations, my_root as u32);
        assert_eq!(p.enemy_simulations, 0, "只推进指定的一侧");
        assert!(!job.is_stopped());
        assert!(!p.stopped);
        // 之后无钟路径继续加深。
        let (my_n, enemy_n) = MY_ENEMY_ITERATION_RATIO;
        let steps = 2 * (my_n + enemy_n);
        assert_eq!(job.step(steps), steps, "墙钟到期后仍可继续搜索");
        let p = job.progress();
        assert_eq!(p.my_stats.len(), my_root);
        assert_eq!(p.my_simulations, my_root as u32 + 2 * my_n, "两个周期内我方拿到的迭代数");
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
