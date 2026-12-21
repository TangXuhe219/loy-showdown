//! 自对弈训练数据生成器 CLI（ADR-058 P0）。
//!
//! 用法示例：
//! ```text
//! cargo run --release -p self-play -- --games 20000 --threads 8 \
//!     --out tools/ml/training_data/self_play --seed 20260923
//! ```
//!
//! 可复现契约（AD-3）：同 `--seed` + 同 `--threads` + 同输入 ⇒ 产物逐字节一致
//! （每局 RNG = `mix(seed, game_index)`，分片为连续区间）。

use std::io::Write;
use std::path::PathBuf;

use anyhow::{Context, Result};
use battle_ai::rng::SimpleRng;
use clap::Parser;

use self_play::db::{Db, GameData};
use self_play::manifest::{hash_file, ManifestArgs, RunManifest, ShardStats, SourcePairStat};
use self_play::recorder::{FeatureMode, TurnRecorder};
use self_play::runner::{
    build_agent, mix_seed, parse_agent_kind, run_game_guarded, AgentKind, GatePlan,
    SelfPlayAgent, ValueNetBackend, ValueNetGatewayPlan,
};
use self_play::sampler::{
    sourced_from_entry, PriorTeamSource, SourcedSide, TeamSampler, TeamsFileEntry,
};

#[derive(Parser)]
#[command(about = "自对弈训练数据生成器（ADR-058 P0）——Rust 引擎无头对局 → 312 维训练 CSV")]
struct Args {
    /// 生成对局数
    #[arg(long, default_value_t = 100)]
    games: usize,
    /// 基础随机种子（每局种子 = mix(seed, game_index)，整批可复现）
    #[arg(long, default_value_t = 20260923)]
    seed: u32,
    /// 并行线程数（= CSV 分片数；同 threads + 同 seed ⇒ 产物逐字节一致）
    #[arg(long, default_value_t = 1)]
    threads: usize,
    /// 种子库 SQLite 路径
    #[arg(long, default_value = ".dev_data/loy_showdown.sqlite")]
    db: PathBuf,
    /// CSV 输出目录
    #[arg(long, default_value = "tools/ml/training_data/self_play")]
    out: PathBuf,
    /// 输出文件前缀
    #[arg(long, default_value = "self_play")]
    prefix: String,
    /// 队伍精灵数
    #[arg(long, default_value_t = 6)]
    team_size: usize,
    /// 每只精灵技能数
    #[arg(long, default_value_t = 4)]
    skills_per_pet: usize,
    /// 队伍快照 JSON（plaza/user/ranked 池；缺省全部降级随机）
    #[arg(long)]
    teams_file: Option<PathBuf>,
    /// species 预训练 embedding 表 JSON（P2；缺省 = 类型占位特征,即 v4a 口径）
    #[arg(long)]
    embed_species: Option<PathBuf>,
    /// skill 预训练 embedding 表 JSON（P2；缺省 = 类型占位特征）
    #[arg(long)]
    embed_skills: Option<PathBuf>,
    /// 动态先验包 JSON（ADR-141，prior_bundle/v1）：安装后对手采样/军师标注即时生效；
    /// 缺省 = 内嵌 wiki 快照。新赛季先跑 tools/export_prior_bundle.py 生成即可。
    #[arg(long)]
    prior_bundle: Option<PathBuf>,
    /// 对比既有 manifest 的规则/内容指纹，打印 reuse | warm_start | full_retrain 后退出
    /// （ADR-141 AD-1：规则变化必须全量重训，纯内容新增只需 warm-start）
    #[arg(long)]
    compare_manifest: Option<PathBuf>,
    /// 打印当前引擎规则指纹（teacher/cell `engine_rule_hash`，= battle-core+damage-core
    /// 源码 hash）后退出。训练侧用它做「批次指纹 vs 当前源码」等值校验（ADR-184 防混训）。
    #[arg(long)]
    print_engine_rule_hash: bool,
    /// agent0 类型：rule | mcts | mcts_value | nash_rollout | nash_value（对弈闸受审方放 0）
    #[arg(long, default_value = "rule")]
    agent0: String,
    /// agent1 类型：同 agent0（对弈闸基线 = mcts）
    #[arg(long, default_value = "rule")]
    agent1: String,
    /// MCTS 每次决策时间预算（毫秒）
    #[arg(long, default_value_t = 100)]
    mcts_time_ms: u64,
    /// MCTS 随机 rollout 最大回合
    #[arg(long, default_value_t = 20)]
    mcts_rollout_turns: u32,
    /// nash 玩家 rollout 格子每格 rollout 数（ADR-087）
    #[arg(long, default_value_t = 8)]
    nash_rollouts_per_cell: u32,
    /// nash-eval 动作裁剪上限（默认 4 = 探针快口径；正式闸传 64 对齐 teacher 实配，
    /// ADR-175 §七「裁剪参数同源」）
    #[arg(long, default_value_t = 4)]
    nash_max_actions: usize,
    /// nash-eval 真值臂每格 rollout 数（缺省 = 8×短臂 K；正式闸传 256 深真值，与短臂 K 解耦）
    #[arg(long)]
    nash_gt_rollouts: Option<u32>,
    /// 纳什保真度探针（ADR-087 度量①）：采集 N 个真实阵容中局局面，
    /// 双评估器支付矩阵 vs 长rollout真值（=8×K），打印报告并落盘
    /// {out}/nash_eval_report.json 后退出（不进对局批处理）
    #[arg(long)]
    nash_eval: Option<usize>,
    /// 格子估值训练标签采样（ADR-175 P2-B）：N 个中局局面 × 双侧动作对 → MC 回报标签，
    /// {out}/cell_harvest.jsonl + cell_harvest_manifest.json 后退出
    #[arg(long)]
    cell_harvest: Option<usize>,
    /// cell-harvest 每标签 rollout 数 K（标签噪声 ~1/√K）
    #[arg(long, default_value_t = 16)]
    cell_harvest_rollouts: u32,
    /// cell-harvest 动作裁剪上限（默认 64 = teacher 实配口径）
    #[arg(long, default_value_t = 64)]
    cell_harvest_max_actions: usize,
    /// Teacher 标签批跑（ADR-117 P1）：N 局自对弈 → 决策点 teacher 求解标签，
    /// {out}/teacher_labels.jsonl + filtered_samples.jsonl + teacher_batch_manifest.json 后退出
    #[arg(long)]
    teacher_label: Option<usize>,
    /// teacher 标签：决策点采集步长（每 N 个回合完成态采 1 个）
    #[arg(long, default_value_t = 1)]
    teacher_capture_stride: usize,
    /// teacher 标签：短预算每格 rollout 数（D2 日常标签生成）
    #[arg(long, default_value_t = 8)]
    teacher_short_rollouts: u32,
    /// teacher 标签：长预算每格 rollout 数（D2 校准/难例复核；缺省 = 本批不跑 G6）
    #[arg(long)]
    teacher_long_rollouts: Option<u32>,
    /// teacher 标签：G5 seed 重解次数（0 = 关闭）
    #[arg(long, default_value_t = 3)]
    teacher_stability_seeds: usize,
    /// teacher 标签：D1 top-k 对照条数
    #[arg(long, default_value_t = 3)]
    teacher_top_k: usize,
    /// teacher 标签：cell-net ONNX（ADR-175 P2）——格子估值切 CellValuation::ValueNet；
    /// 缺省 = rollout 短预算口径。带此参时禁配 --embed-species/--embed-skills（口径同源红线）
    #[arg(long)]
    teacher_value_net: Option<PathBuf>,
    /// teacher 标签：G4 双臂对照抽样率（‰；ValueNet 口径生效，决策点哈希确定性抽样）
    #[arg(long, default_value_t = 20)]
    teacher_dual_arm_permille: usize,
    /// agent1 的 rollout 回合覆盖（缺省同 --mcts-rollout-turns;混合自举实验用）
    #[arg(long)]
    rollout_turns1: Option<u32>,
    /// 价值网使用方式: leaf=树叶估值 | hybrid=混合 rollout 自举（mcts_value 侧生效）
    #[arg(long, default_value = "leaf")]
    value_mode: String,
    /// 价值网单文件 ONNX（mcts_value 侧必填,ADR-058 P4 对弈闸）
    #[arg(long)]
    value_net: Option<PathBuf>,
    /// ADR-242 方案 A：policy 头单文件 ONNX（trunk+policy_head → 61 槽 logits，
    /// mcts_policy 侧必填）。导出：tools/ml/export_student_policy_onnx.py
    /// --train-manifest <teacher 批>（sidecar 固化掩码配方 teacher_prune）。
    #[arg(long)]
    policy_net: Option<PathBuf>,
    /// 根层先验 PUCT 权重 w（ADR-511 S0：先验概率进根层选择公式
    /// `Q + w·p_a·√N/(1+N)`，不写 visits/reward；对应 AlphaZero c_puct）。
    /// **语义变更**：旧 `--policy-prior-visits`（虚拟访问量 k，ADR-242）已废止。
    #[arg(long, default_value_t = 1.25)]
    policy_prior_weight: f64,
    /// 裁剪器 max_actions：**缺省读 policy sidecar teacher_prune**；显式传参必须
    /// 与 sidecar 相等（掩码即训练分布，静默改参 = 静默换分布，L1-019 / ADR-242 §4.4）。
    #[arg(long)]
    policy_prune_max_actions: Option<usize>,
    /// 裁剪器聚能阈值：缺省读 sidecar；显式传参必须与 sidecar 相等（同上）。
    #[arg(long)]
    policy_prune_gather_threshold: Option<f64>,
    /// ADR-224 跨分片共享批量推理网关：聚合微窗（µs；0 = 纯负载驱动聚合）。
    /// 出现该参即启用（max_batch=256）；缺省 = 逐 agent 独立客户端（既有行为）。
    /// ⚠️ 启用 = 新数值基线（批前向浮点微差），对弈闸/指纹门禁批须重跑。
    #[arg(long)]
    value_net_gateway_us: Option<u64>,
    /// 价值网后端（ADR-224 P1）: tract（缺省,既有行为）| ort-cuda | ort-cpu。
    /// ort 需 ORT_DYLIB_PATH 指向 onnxruntime.dll（GPU 版）+ CUDA/cuDNN DLL 在 PATH。
    /// ⚠️ 非 tract 后端 = 新数值基线（浮点容差内一致但非逐字节），门禁批须重跑。
    #[arg(long, default_value = "tract")]
    value_net_backend: String,
    /// 价值网特征口径（ADR-140 口径守卫）: omniscient | observed
    /// 缺省读模型同目录 model_card.json 的 features_mode；两者冲突即拒绝启动。
    #[arg(long)]
    value_net_mode: Option<String>,
    /// 标签模式: outcome=终局胜负 | expert=教师搜索软标签（搜索蒸馏,ADR-059 V8）
    #[arg(long, default_value = "outcome")]
    label_mode: String,
    /// 特征口径（ADR-140）: omniscient=全知（默认） | observed=观测滤镜（哨兵） |
    /// both=单遍双特征（teacher 专用：features 全知 + features_observed 观测）
    #[arg(long, default_value = "omniscient")]
    features_mode: String,
    /// 教师估值的时间预算(毫秒/次;expert 标签模式生效)
    #[arg(long, default_value_t = 120)]
    teacher_time_ms: u64,
    /// 战斗日志 + 黄金回放件落盘目录（T2′ 审查平台;每局 game_NNNNNN.log/.replay.json）
    #[arg(long)]
    dump_logs: Option<PathBuf>,
    /// 黄金回放:重放单局(回放件路径),日志写到同目录 .replay.log
    #[arg(long)]
    replay: Option<PathBuf>,
    /// 固定我方阵容 JSON（TeamsFileEntry 单条目）——进入压力测试模式（ADR-060 S0）
    #[arg(long)]
    stress_a: Option<PathBuf>,
    /// 压力测试模式：每对手局数
    #[arg(long, default_value_t = 50)]
    games_per_opponent: usize,
    /// 压力测试模式：天敌 Top-N 条数
    #[arg(long, default_value_t = 10)]
    stress_top_n: usize,
    /// 构建校准件队伍文件集（ADR-060 S0 黄金校准件）到该目录后退出
    #[arg(long)]
    build_calibration: Option<PathBuf>,
    /// 运行校准件（cases JSON 路径）→ 方向性闸门 + calibration_report.json
    #[arg(long)]
    calibrate: Option<PathBuf>,
    /// 反制推荐模式（ADR-060 M3）：--stress-a + --teams-file + --offenders 必填
    #[arg(long)]
    suggest: bool,
    /// 对位结算矩阵模式（ADR-068 P1 段一）：--teams-file（池）+ --out 必填；
    /// 池内全部阵容两两 × 全精灵对做引擎全真 1v1 单挑，产出 matchup_report.json + matchup_pairs.csv
    #[arg(long)]
    matchup: bool,
    /// 杀伤图规划模式（ADR-068 P2 段二）：--teams-file（池）+ --out 必填；
    /// 单挑原语宏模拟 + 交替最优响应，产出 killgraph_report.json（剧本 + 预测胜方）
    #[arg(long)]
    kill_graph: bool,
    /// 引擎接地规划模式（ADR-068 P2 段二 v2）：逐出场序真实引擎评估；
    /// best vs slot 配对种子对比，产出 engineplan_report.json（Δ胜率 = 剧本价值）
    #[arg(long)]
    kg_engine: bool,
    /// 剧本先验消融对弈（ADR-068 β④ · P2 +5pp 闸正式判定）：
    /// --teams-file + --kg-report 必填；同种子带/不带动态剧本先验配对对弈
    #[arg(long)]
    kg_ablation: bool,
    /// 消融：引擎规划报告 JSON（playbooks[].{i,j,best_order}）
    #[arg(long)]
    kg_report: Option<PathBuf>,
    /// 消融：每对配对种子数
    #[arg(long, default_value_t = 4)]
    ablation_seeds: usize,
    /// 运行时剧本建议模式（ADR-068 β③ 产品底座）：--teams-file 恰含两条阵容；
    /// 现场贪心规划我方出场序，stdout 输出 LeadSuggestion JSON（军师「建议首发」消费形态）
    #[arg(long)]
    suggest_lead: bool,
    /// 消融：先验虚拟访问量
    #[arg(long, default_value_t = 32)]
    prior_visits: u32,
    /// 消融 v2：先验仅在阵亡强制换人后挂（正确剧本语义；缺省 false = v1 每回合误挂口径）
    #[arg(long, default_value_t = true)]
    prior_on_forced_switch_only: bool,
    /// kg_engine 模式：best/slot 对比评估种子数
    #[arg(long, default_value_t = 10)]
    eval_seeds: usize,
    /// 数据分布修复（ADR-070 S2a/AD-4）：超时局（max_turns）整局不写训练样本
    /// ——超时局 1.83% 曾占 30% 行数（HP 软标签近似式的容量浪费，S1 诊断）
    #[arg(long)]
    exclude_max_turns_games: bool,
    /// 热门威胁清单 JSON（AD-10 §4.4 契约；suggest 模式必填）
    #[arg(long)]
    offenders: Option<PathBuf>,
    /// suggest 模式：引擎验证候选数（Top-K）
    #[arg(long, default_value_t = 5)]
    suggest_top_k: usize,
}

/// 每局独立确定性种子（splitmix64 终混）。
fn _mix_seed_removed() {
    // 实现已上移 runner::mix_seed（探针与 CLI 共用，DRY）
}

fn main() -> Result<()> {
    let args = Args::parse();
    // ADR-184 防混训：只打印当前引擎规则指纹后退出（不进批处理/不加载种子库）。
    if args.print_engine_rule_hash {
        println!(
            "{}",
            self_play::manifest::engine_source_hash().unwrap_or_else(|| "unreadable".into())
        );
        return Ok(());
    }
    // ADR-141：先验包热更新。失败即中止本次运行（不静默退回 wiki——避免「以为在用
    // 新赛季先验、实际还在用旧快照」）。检查先验包本身请用 export_prior_bundle.py --check。
    if let Some(path) = &args.prior_bundle {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("读取先验包失败: {}", path.display()))?;
        let generation = battle_ai::perception::belief::PriorStore::global()
            .install_json(&raw, format!("file:{}", path.display()))
            .map_err(|e| anyhow::anyhow!("先验包安装失败: {e}"))?;
        eprintln!(
            "[prior] 已安装先验包 generation={generation} ({})",
            path.display()
        );
    }
    // ADR-141：先验队伍模板接入自对弈采样（未安装先验包 = 纯随机口径）
    let prior_team = PriorTeamSource::from_store();
    if prior_team.is_some() {
        eprintln!("[prior] 队伍模板已接入自对弈采样（模板占比 0.6，其余随机探索）");
    }
    // 黄金回放模式（T2′/CORR-BATTLE-010）:重放单局,不进批处理
    if let Some(path) = &args.replay {
        return run_replay(path, &args);
    }
    let threads = args.threads.max(1);
    let games = args.games;

    let db = Db::open(&args.db)?;
    // ADR-141 AD-1：规则/内容指纹拆分。内容新增（新精灵/新配装/描述）只触发
    // warm-start；规则变化（引擎源码/克制表/rules_rev）才要求从零重训。
    let content_hash = db
        .table_hash(&["pet_forms", "pet_form_skills", "skills", "traits"])
        .unwrap_or_else(|_| "unreadable".into());
    let rule_hash = db.rule_hash();
    if let Some(path) = &args.compare_manifest {
        let previous = self_play::manifest::read_fingerprint(path).ok_or_else(|| {
            anyhow::anyhow!("读取 manifest 指纹失败（文件不存在/损坏）: {}", path.display())
        })?;
        let current = self_play::manifest::Fingerprint {
            encoder_version: battle_core::state_encoder::StateEncoder::K_ENCODER_VERSION
                .to_string(),
            total_dim: battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
            rule_hash: rule_hash.clone(),
            content_hash: content_hash.clone(),
        };
        let policy = self_play::manifest::decide_policy(&current, &previous);
        eprintln!(
            "[manifest] previous rule={} content={}",
            previous.rule_hash, previous.content_hash
        );
        eprintln!(
            "[manifest] current  rule={} content={}",
            current.rule_hash, current.content_hash
        );
        println!("{}", policy.as_str());
        return Ok(());
    }
    let data = GameData::load(&db)?;
    if data.candidates.is_empty() {
        anyhow::bail!("种子库无可用候选形态（pet_forms 为空或全部 leader）");
    }
    // 校准件构建模式（ADR-060 S0）：只产出文件集，不进任何对局
    if let Some(dir) = &args.build_calibration {
        self_play::calibration::build_calibration_files(&db, &data, dir)?;
        return Ok(());
    }
    let cache: Vec<SourcedSide> = match &args.teams_file {
        Some(p) => TeamSampler::load_teams_file(p)?,
        None => Vec::new(),
    };
    // 预训练 embedding 表（P2,ADR-058 AD-4）
    let provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>> = {
        let mut p = battle_core::state_encoder::EmbeddingProvider::new();
        let mut loaded = false;
        if let Some(path) = &args.embed_species {
            let raw = std::fs::read_to_string(path)?;
            let n = p.load_species_json(&raw).map_err(|e| anyhow::anyhow!("{e}"))?;
            eprintln!("[self-play] species embedding 载入 {} 条 ← {}", n, path.display());
            loaded = true;
        }
        if let Some(path) = &args.embed_skills {
            let raw = std::fs::read_to_string(path)?;
            let n = p.load_skill_json(&raw).map_err(|e| anyhow::anyhow!("{e}"))?;
            eprintln!("[self-play] skill embedding 载入 {} 条 ← {}", n, path.display());
            loaded = true;
        }
        if loaded {
            Some(std::sync::Arc::new(p))
        } else {
            None
        }
    };
    eprintln!(
        "[self-play] 候选形态 {} · 全局技能池 {} · 快照队伍 {} · 计划 {} 局 / {} 线程",
        data.candidates.len(),
        data.global_skill_pool.len(),
        cache.len(),
        games,
        threads
    );

    std::fs::create_dir_all(&args.out)
        .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
    let db_hash = hash_file(&args.db).unwrap_or_else(|_| "unreadable".into());

    // 对弈闸配置（ADR-058 P4）
    let kind0 = parse_agent_kind(&args.agent0).map_err(anyhow::Error::msg)?;
    let kind1 = parse_agent_kind(&args.agent1).map_err(anyhow::Error::msg)?;
    if (kind0 == AgentKind::MctsValue || kind1 == AgentKind::MctsValue) && args.value_net.is_none()
    {
        anyhow::bail!("mcts_value 侧需要 --value-net 指定单文件 ONNX 模型");
    }
    if (kind0 == AgentKind::NashValue || kind1 == AgentKind::NashValue)
        && args.value_net.is_none()
    {
        anyhow::bail!("nash_value 侧需要 --value-net 指定单文件 ONNX 模型（ADR-087）");
    }
    // ADR-242 方案 A：mcts_policy 侧必填 --policy-net；裁剪配方运行时单源
    // （sidecar teacher_prune 缺省值 + 显式传参等值断言，§4.4）。
    if (kind0 == AgentKind::MctsPolicy || kind1 == AgentKind::MctsPolicy)
        && args.policy_net.is_none()
    {
        anyhow::bail!("mcts_policy 侧需要 --policy-net 指定 policy 头 ONNX（ADR-242）");
    }
    let policy_prior_cfg = resolve_policy_prior_config(&args)?;
    // ADR-140 口径守卫：解析价值网特征口径（显式参数 vs 模型卡声明，错配拒用）。
    let value_net_features_mode = {
        let declared = args.value_net.as_ref().and_then(|p| {
            let sidecar = p.with_file_name("model_card.json");
            std::fs::read_to_string(sidecar).ok().and_then(|s| {
                serde_json::from_str::<serde_json::Value>(&s)
                    .ok()
                    .and_then(|v| {
                        v.get("features_mode")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string())
                    })
            })
        });
        battle_ai::value_network::resolve_features_mode(
            args.value_net_mode.as_deref(),
            declared.as_deref(),
        )
        .map_err(|e| anyhow::anyhow!(e))?
    };
    let plan = GatePlan {
        kind0,
        kind1,
        nash_rollouts_per_cell: args.nash_rollouts_per_cell,
        mcts_time_ms: args.mcts_time_ms,
        mcts_rollout_turns: args.mcts_rollout_turns,
        rollout_turns1: args.rollout_turns1,
        value_mode: match args.value_mode.as_str() {
            "leaf" => battle_ai::mcts_agent::ValueMode::LeafOnly,
            "hybrid" => battle_ai::mcts_agent::ValueMode::HybridRollout,
            other => anyhow::bail!("未知 value-mode: {other}（leaf|hybrid）"),
        },
        value_net: args.value_net.as_ref().map(|p| p.display().to_string()),
        policy_net: args.policy_net.as_ref().map(|p| p.display().to_string()),
        policy_prior_weight: args.policy_prior_weight,
        // 缺省 = sidecar teacher_prune（main 已断言显式传参与其相等）；未启用时
        // 的占位值不进任何执行路径（build_agent 只在 mcts_policy 臂读它们）。
        policy_prune_max_actions: policy_prior_cfg
            .as_ref()
            .map(|c| c.max_actions)
            .unwrap_or(64),
        policy_prune_gather_threshold: policy_prior_cfg
            .as_ref()
            .map(|c| c.gather_threshold)
            .unwrap_or(8.0),
        value_net_gateway: args.value_net_gateway_us.map(|us| ValueNetGatewayPlan {
            max_batch: 256,
            gather_window_us: us,
        }),
        value_net_backend: match args.value_net_backend.as_str() {
            "tract" => ValueNetBackend::Tract,
            "ort-cuda" => ValueNetBackend::OrtCuda,
            "ort-cpu" => ValueNetBackend::OrtCpu,
            other => anyhow::bail!("未知 value-net-backend: {other}（tract|ort-cuda|ort-cpu）"),
        },
        expert_labels: match args.label_mode.as_str() {
            "outcome" => false,
            "expert" => true,
            other => anyhow::bail!("未知 label-mode: {other}（outcome|expert）"),
        },
        teacher_time_ms: args.teacher_time_ms,
        dump_logs: args.dump_logs.as_ref().map(|p| p.display().to_string()),
        value_net_features_mode,
    };

    // 校准运行模式（ADR-060 S0 闸门）：全案例 → 方向性断言 → calibration_report.json
    if let Some(cases_path) = &args.calibrate {
        let db_hash = hash_file(&args.db).unwrap_or_else(|_| "unreadable".into());
        let report = self_play::calibration::run_calibration(
            cases_path,
            &args.db,
            &data,
            &plan,
            provider.clone(),
            args.seed,
            args.games_per_opponent,
            threads,
            &db_hash,
        )?;
        if report.calibration_status != "pass" {
            let failed: Vec<&str> = report
                .cases
                .iter()
                .filter(|c| !c.pass)
                .map(|c| c.case_id.as_str())
                .collect();
            anyhow::bail!(
                "校准未通过：{:?} —— 发布口径降置信（ADR-060 AD-3）；引擎修复独立线收敛后重跑",
                failed
            );
        }
        return Ok(());
    }

    // 纳什保真度探针（ADR-087 度量①）：双评估器矩阵 vs 长rollout真值，出报告退出
    if let Some(positions) = args.nash_eval {
        // teams-file 缺省时降级随机阵容（team_size=6 / skills=4 对齐真实配置面）
        let sampler = TeamSampler {
            cache,
            team_size: 6,
            skills_per_pet: 4,
            prior: prior_team.clone(),
        };
        let out_json = args.out.join("nash_eval_report.json");
        return self_play::nash_eval::run_nash_eval(
            &self_play::nash_eval::NashEvalArgs {
                positions,
                rollouts_per_cell: args.nash_rollouts_per_cell,
                rollout_turns: args.mcts_rollout_turns,
                max_actions: args.nash_max_actions,
                gt_rollouts: args.nash_gt_rollouts,
                seed: args.seed,
                value_net: args.value_net.as_ref().map(|p| p.display().to_string()),
                provider: provider.clone(),
            },
            &data,
            &sampler,
            &data.global_skill_pool,
            &out_json,
        );
    }

    // 格子估值训练标签采样（ADR-175 P2-B）：MC 回报标签批出后退出
    if let Some(states) = args.cell_harvest {
        let sampler = TeamSampler {
            cache,
            team_size: 6,
            skills_per_pet: 4,
            prior: prior_team.clone(),
        };
        return self_play::cell_harvest::run_cell_harvest(
            &self_play::cell_harvest::CellHarvestArgs {
                states,
                rollouts: args.cell_harvest_rollouts,
                max_actions: args.cell_harvest_max_actions,
                gather_threshold: battle_ai::payoff_matrix::PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD,
                rollout_turns: args.mcts_rollout_turns,
                seed: args.seed,
                threads,
                out_dir: args.out.clone(),
                db_path: args.db.clone(),
            },
            &data,
            &sampler,
            &data.global_skill_pool,
        );
    }

    // Teacher 标签批跑（ADR-117 P1）：自对弈 → 决策点求解 → schema v1 标签后退出
    if let Some(games) = args.teacher_label {
        // teams-file 缺省时降级随机阵容（team_size=6 / skills=4 对齐 nash-eval 口径）
        let sampler = TeamSampler {
            cache,
            team_size: 6,
            skills_per_pet: 4,
            prior: prior_team.clone(),
        };
        return self_play::teacher_label::run_teacher_batch(
            &self_play::teacher_label::TeacherBatchArgs {
                games,
                seed: args.seed,
                out_dir: args.out.clone(),
                capture_stride: args.teacher_capture_stride,
                label_sides: vec![0, 1],
                team_size: 6,
                skills_per_pet: 4,
                cfg: self_play::teacher_label::TeacherLabelConfig {
                    budget_short_rollouts: args.teacher_short_rollouts,
                    budget_long_rollouts: args.teacher_long_rollouts,
                    rollout_turns: args.mcts_rollout_turns,
                    stability_seeds: args.teacher_stability_seeds,
                    top_k: args.teacher_top_k,
                    use_cell_value_net: args.teacher_value_net.is_some(),
                    dual_arm_permille: args.teacher_dual_arm_permille,
                    ..Default::default()
                },
                db_path: args.db.clone(),
                // ADR-137 D-A3：特征随样本下发（与 CSV 生成同源 provider 注入）。
                provider: provider.clone(),
                threads: threads,
                // ADR-140：teacher 特征口径（observed = 曝光快照驱动的哨兵口径）。
                // both = 单遍双特征（全知进 features + 观测进 features_observed）
                features_mode: match args.features_mode.as_str() {
                    "observed" => FeatureMode::Observed,
                    "both" => FeatureMode::Both,
                    _ => FeatureMode::Omniscient,
                },
                cell_value_net: args
                    .teacher_value_net
                    .as_ref()
                    .map(|p| p.display().to_string()),
            },
            &data,
            &sampler,
            &data.global_skill_pool,
        );
    }

    // 反制推荐模式（ADR-060 M3 阶段二编排）：基线→受害槽→阶段一→Δ胜率验证
    if args.suggest {
        let offenders_path = args
            .offenders
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("suggest 模式需要 --offenders 提供热门威胁清单"))?;
        let pool_path = args
            .teams_file
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("suggest 模式需要 --teams-file 提供对手池"))?;
        let stress_path = args
            .stress_a
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("suggest 模式需要 --stress-a 提供我方阵容"))?;
        let my_team = load_stress_a(stress_path)?;
        let pool = TeamSampler::load_teams_file(pool_path)?;
        let offenders: self_play::suggest::OffendersFile = serde_json::from_str(
            &std::fs::read_to_string(offenders_path)
                .with_context(|| format!("读取威胁清单失败: {}", offenders_path.display()))?,
        )
        .context("威胁清单 JSON 解析失败")?;
        eprintln!(
            "[suggest] 我方 {} 只 · 池 {} 队 × {} 局 · 威胁 {} 只（source={}）· Top-{} 验证",
            my_team.side.pets.len(),
            pool.len(),
            args.games_per_opponent,
            offenders.offenders.len(),
            offenders.source,
            args.suggest_top_k,
        );
        let inputs = self_play::stress::StressInputs {
            db_path: args.db.clone(),
            stress_a_path: stress_path.to_path_buf(),
            pool_path: pool_path.clone(),
        };
        std::fs::create_dir_all(&args.out)
            .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
        let report_path = args.out.join(format!("{}_suggestion_report.json", args.prefix));
        let report = self_play::suggest::run_suggest(
            &my_team,
            &pool,
            &db,
            &data,
            &offenders,
            &plan,
            provider.clone(),
            args.games_per_opponent,
            args.seed,
            threads,
            args.suggest_top_k,
            &inputs,
            &report_path,
        )?;
        eprintln!(
            "[suggest] 基线胜率 {:.1}% · 受害槽 {:?}({}) → {}",
            report.base.pool_avg_win_rate * 100.0,
            report.base.victim_slot,
            report.base.victim_pet.as_deref().unwrap_or("-"),
            report_path.display()
        );
        for c in &report.candidates {
            eprintln!(
                "[suggest] {:>2.1} {} {} | 克 {:.1}/抗 {:.1}/端 {:.1}/覆 {:.1} | Δ{:+.1}% | 技: {}",
                c.score,
                c.pet_name,
                if c.verified { "✓" } else { " " },
                c.offensive,
                c.defensive,
                c.stat_side,
                c.coverage,
                c.delta_win_rate.unwrap_or(0.0) * 100.0,
                c.skills.join("、")
            );
        }
        return Ok(());
    }

    // 压力测试模式（ADR-060 S0）：固定我方 vs 对手池 → stress_report.json（不产 CSV）
    if let Some(stress_path) = &args.stress_a {
        return run_stress_mode(&args, stress_path, &data, &cache, &plan, provider);
    }

    // 对位结算矩阵模式（ADR-068 P1 段一）：池全两两 × 全精灵对 1v1 单挑（不产训练 CSV）
    if args.matchup {
        return run_matchup_mode(&args, &data, &cache);
    }

    // 杀伤图规划模式（ADR-068 P2 段二）：单挑原语宏模拟 + 交替最优响应
    if args.kill_graph {
        return run_kill_graph_mode(&args, &data, &cache);
    }

    // 引擎接地规划模式（ADR-068 P2 段二 v2）：逐序引擎评估 + best/slot Δ胜率
    if args.kg_engine {
        return run_kg_engine_mode(&args, &data, &cache);
    }

    // 剧本先验消融对弈模式（ADR-068 β④）：带/不带先验同种子配对
    if args.kg_ablation {
        return run_kg_ablation_mode(&args, &data, &cache);
    }

    // 运行时剧本建议模式（ADR-068 β③）：双阵容现场规划
    if args.suggest_lead {
        return run_suggest_lead_mode(&args, &data, &cache);
    }

    // 连续区间分片（确定性布局）
    let mut shards_meta: Vec<(usize, usize, usize)> = Vec::new(); // (shard, from, to)
    for t in 0..threads {
        let from = games * t / threads;
        let to = games * (t + 1) / threads;
        if from < to {
            shards_meta.push((t, from, to));
        }
    }

    let manifest_args = ManifestArgs {
        games,
        seed: args.seed,
        threads,
        team_size: args.team_size,
        skills_per_pet: args.skills_per_pet,
        db: args.db.display().to_string(),
        teams_file: args.teams_file.as_ref().map(|p| p.display().to_string()),
        out: args.out.display().to_string(),
        prefix: args.prefix.clone(),
        embed_species: args.embed_species.as_ref().map(|p| p.display().to_string()),
        embed_skills: args.embed_skills.as_ref().map(|p| p.display().to_string()),
        // ADR-140：特征口径进 manifest（禁混训 + 推理侧口径守卫依据）
        features_mode: args.features_mode.clone(),
        filter_policy: if args.features_mode == "observed" {
            "sentinel".to_string()
        } else {
            "none".to_string()
        },
        agent0: args.agent0.clone(),
        agent1: args.agent1.clone(),
        mcts_time_ms: args.mcts_time_ms,
        value_net: args.value_net.as_ref().map(|p| p.display().to_string()),
        // ADR-184 记录缺口收口（价值头三口径复核靠命令行留痕 → manifest 序列化）
        value_mode: args.value_mode.clone(),
        // ADR-242 §4.4 记录完整性：policy 先验参数全量留痕（None = 未启用）
        policy_net: args.policy_net.as_ref().map(|p| p.display().to_string()),
        policy_prior_weight: policy_prior_cfg.as_ref().map(|_| args.policy_prior_weight),
        policy_prune_max_actions: policy_prior_cfg.as_ref().map(|c| c.max_actions),
        policy_prune_gather_threshold: policy_prior_cfg.as_ref().map(|c| c.gather_threshold),
        label_mode: args.label_mode.clone(),
        teacher_time_ms: args.teacher_time_ms,
        exclude_max_turns_games: args.exclude_max_turns_games,
    };
    // embedding 表 + 价值网内容哈希（模型过期机器可判,ADR-058 AD-3 三元组扩展）
    let mut embedding_hashes = std::collections::BTreeMap::new();
    for (label, path) in [
        ("species_embedding", &args.embed_species),
        ("skill_embedding", &args.embed_skills),
        ("value_net", &args.value_net),
    ] {
        if let Some(p) = path {
            if let Ok(h) = hash_file(p) {
                embedding_hashes.insert(label.to_string(), h);
            }
        }
    }

    let features_mode = match args.features_mode.as_str() {
        "omniscient" => FeatureMode::Omniscient,
        "observed" => FeatureMode::Observed,
        other => {
            eprintln!("[self-play] 未知 --features-mode: {other}（omniscient|observed）");
            std::process::exit(2);
        }
    };
    let mut shard_stats: Vec<ShardStats> = std::thread::scope(|scope| {
        let data = &data;
        let provider = &provider;
        let plan = &plan;
        let exclude_max_turns_games = args.exclude_max_turns_games;
        let handles: Vec<_> = shards_meta
            .iter()
            .map(|&(shard, from, to)| {
                let file_name = if threads == 1 {
                    format!("{}.csv", args.prefix)
                } else {
                    format!("{}_shard{:03}.csv", args.prefix, shard)
                };
                let out_path = args.out.join(&file_name);
                let sampler = TeamSampler {
                    cache: cache.clone(),
                    team_size: args.team_size,
                    skills_per_pet: args.skills_per_pet,
                    prior: prior_team.clone(),
                };
                scope.spawn(move || {
                    run_shard(
                        shard,
                        from,
                        to,
                        args.seed,
                        data,
                        &sampler,
                        &out_path,
                        &file_name,
                        provider.clone(),
                        plan,
                        exclude_max_turns_games,
                        features_mode,
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("分片线程 panic"))
            .collect()
    });
    shard_stats.sort_by_key(|s| s.shard);

    let manifest = RunManifest::build(
        manifest_args,
        db_hash,
        rule_hash,
        content_hash,
        battle_core::state_encoder::StateEncoder::K_ENCODER_VERSION,
        battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
        shard_stats,
        embedding_hashes,
    );
    let manifest_path = args.out.join(format!("{}_manifest.json", args.prefix));
    let json = serde_json::to_string_pretty(&manifest)?;
    std::fs::write(&manifest_path, json)
        .with_context(|| format!("写 manifest 失败: {}", manifest_path.display()))?;

    eprintln!(
        "[self-play] 完成：{} 局 ok / {} 异常 · {} 行 · 均 {:.1} 回合 → {}",
        manifest.totals.games_ok,
        manifest.totals.engine_errors,
        manifest.totals.rows,
        manifest.avg_turns,
        manifest_path.display()
    );
    Ok(())
}

/// 压力测试模式入口（ADR-060 S0/M1/M2）：固定我方 vs `--teams-file` 对手池。
fn run_stress_mode(
    args: &Args,
    stress_path: &std::path::Path,
    data: &GameData,
    pool: &[SourcedSide],
    plan: &GatePlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
) -> Result<()> {
    let pool_path = args
        .teams_file
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("压力测试模式需要 --teams-file 提供对手池"))?;
    let my_team = load_stress_a(stress_path)?;
    eprintln!(
        "[stress] 我方 {} 只 · 对手池 {} 队 × {} 局 · agent {}/{}",
        my_team.side.pets.len(),
        pool.len(),
        args.games_per_opponent,
        plan.kind0.label(),
        plan.kind1.label(),
    );

    let cfg = self_play::stress::StressConfig {
        games_per_opponent: args.games_per_opponent,
        seed: args.seed,
        threads: args.threads,
        top_n: args.stress_top_n,
        dump_logs: plan.dump_logs.clone(),
    };
    let inputs = self_play::stress::StressInputs {
        db_path: args.db.clone(),
        stress_a_path: stress_path.to_path_buf(),
        pool_path: pool_path.clone(),
    };
    let report =
        self_play::stress::run_stress(&my_team, pool, data, plan, provider, &cfg, &inputs);

    std::fs::create_dir_all(&args.out)
        .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
    let report_path = args.out.join(format!("{}_stress_report.json", args.prefix));
    std::fs::write(&report_path, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写压力测试报告失败: {}", report_path.display()))?;

    eprintln!(
        "[stress] 完成：{} 队 · 均胜率 {:.1}% · 引擎异常 {} → {}",
        report.meta.pool_size,
        report.summary.avg_win_rate * 100.0,
        report.summary.engine_errors,
        report_path.display()
    );
    for n in &report.summary.nemesis_top {
        eprintln!(
            "[stress] 天敌 #{:03} {} | 胜率 {:.1}% | {}",
            n.opponent_index,
            n.label,
            n.win_rate * 100.0,
            n.top_loss_reason.as_deref().unwrap_or("无败因归因"),
        );
    }
    Ok(())
}

/// 对位结算矩阵模式（ADR-068 P1 段一）：池全两两 × 全精灵对引擎全真 1v1 单挑。
fn run_matchup_mode(
    args: &Args,
    data: &self_play::db::GameData,
    pool: &[SourcedSide],
) -> Result<()> {
    let pool_path = args
        .teams_file
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("matchup 模式需要 --teams-file 提供阵容池"))?;
    if pool.len() < 2 {
        anyhow::bail!("matchup 模式需要池内 ≥2 队（实际 {}）", pool.len());
    }
    let cfg = self_play::matchup::MatchupConfig {
        seed: args.seed,
        threads: args.threads.max(1),
    };
    let inputs = self_play::matchup::MatchupInputs {
        db_path: args.db.clone(),
        pool_path: pool_path.clone(),
    };
    eprintln!(
        "[matchup] 池 {} 队 × 每队 {} 只 · {} 个阵容对 · seed {} / {} 线程",
        pool.len(),
        pool[0].side.pets.len(),
        pool.len() * (pool.len() - 1) / 2,
        args.seed,
        args.threads.max(1),
    );
    let (report, rows) = self_play::matchup::run_matchup(pool, data, &cfg, &inputs);

    std::fs::create_dir_all(&args.out)
        .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
    let report_path = args.out.join(format!("{}_matchup_report.json", args.prefix));
    std::fs::write(&report_path, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写对位报告失败: {}", report_path.display()))?;
    let csv_path = args.out.join(format!("{}_pairs.csv", args.prefix));
    let mut csv = String::from(self_play::matchup::DUEL_CSV_HEADER);
    csv.push('\n');
    for r in &rows {
        csv.push_str(&self_play::matchup::duel_row_csv(r));
        csv.push('\n');
    }
    std::fs::write(&csv_path, csv)
        .with_context(|| format!("写对位明细失败: {}", csv_path.display()))?;

    eprintln!(
        "[matchup] 完成：{} 阵容对 × {} 单挑 · 超时 {} · 引擎异常 {} · 口径 {}/{} → {}",
        report.summary.team_pair_count,
        report.summary.duels_total,
        report.summary.timeouts,
        report.summary.engine_errors,
        report.meta.training_tier,
        report.meta.approximation_flags.join(","),
        report_path.display()
    );
    // Top/Bottom 对位概览（净胜差绝对值最大的 5 组，供人审切入点）
    let mut ranked: Vec<&self_play::matchup::TeamPairSummary> = report.team_pairs.iter().collect();
    ranked.sort_by(|a, b| b.margin.abs().cmp(&a.margin.abs()).then(a.i.cmp(&b.i)));
    for p in ranked.iter().take(5) {
        eprintln!(
            "[matchup] #{}{} {} vs #{}{} → {}:{}（超时 {}）",
            p.i, p.label_i, "", p.j, p.label_j, p.wins_i, p.wins_j, p.timeouts,
        );
    }
    Ok(())
}

/// 杀伤图规划模式（ADR-068 P2 段二）：逐阵容对输出剧本与预测胜方。
fn run_kill_graph_mode(
    args: &Args,
    data: &self_play::db::GameData,
    pool: &[SourcedSide],
) -> Result<()> {
    args.teams_file
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("kill-graph 模式需要 --teams-file 提供阵容池"))?;
    if pool.len() < 2 {
        anyhow::bail!("kill-graph 模式需要池内 ≥2 队（实际 {}）", pool.len());
    }
    let cfg = self_play::kill_graph::KillGraphConfig {
        seed: args.seed,
        threads: args.threads.max(1),
        sim_turn_cap: 200,
    };
    eprintln!(
        "[killgraph] 池 {} 队 · {} 个阵容对 · seed {} / {} 线程",
        pool.len(),
        pool.len() * (pool.len() - 1) / 2,
        args.seed,
        args.threads.max(1),
    );
    let report = self_play::kill_graph::run_kill_graph(pool, &data.global_skill_pool, &cfg);

    std::fs::create_dir_all(&args.out)
        .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
    let report_path = args.out.join(format!("{}_killgraph_report.json", args.prefix));
    std::fs::write(&report_path, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写杀伤图报告失败: {}", report_path.display()))?;

    eprintln!(
        "[killgraph] 完成：{} 阵容对 · 预测 i 胜 {} / j 胜 {} · 我方全排列压制 {} 对 → {}",
        report.summary.pair_count,
        report.summary.predicted_i_wins,
        report.summary.predicted_j_wins,
        report.summary.i_dominant_count,
        report_path.display()
    );
    Ok(())
}

/// 引擎接地规划模式（ADR-068 P2 段二 v2）：逐出场序真实引擎评估。
fn run_kg_engine_mode(
    args: &Args,
    data: &self_play::db::GameData,
    pool: &[SourcedSide],
) -> Result<()> {
    args.teams_file
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("kg-engine 模式需要 --teams-file 提供阵容池"))?;
    if pool.len() < 2 {
        anyhow::bail!("kg-engine 模式需要池内 ≥2 队（实际 {}）", pool.len());
    }
    let cfg = self_play::kill_graph::EnginePlanConfig {
        seed: args.seed,
        threads: args.threads.max(1),
        eval_seeds: args.eval_seeds,
    };
    let pairs = pool.len() * (pool.len() - 1) / 2;
    eprintln!(
        "[kgengine] 池 {} 队 · {} 对 × 贪心扫描(3 种子/候选+邻域精修) + {}×2 评估局 · seed {} / {} 线程",
        pool.len(),
        pairs,
        args.eval_seeds,
        args.seed,
        args.threads.max(1),
    );
    let report = self_play::kill_graph::run_kill_graph_engine(pool, &data.global_skill_pool, &cfg);

    std::fs::create_dir_all(&args.out)
        .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
    let report_path = args.out.join(format!("{}_engineplan_report.json", args.prefix));
    std::fs::write(&report_path, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写引擎规划报告失败: {}", report_path.display()))?;

    eprintln!(
        "[kgengine] 完成：{} 对 · mean Δ = {:+.4}（best 好于 slot {} / 持平 {} / 更差 {}）→ {}",
        report.summary.pair_count,
        report.summary.mean_delta,
        report.summary.best_better,
        report.summary.best_equal,
        report.summary.best_worse,
        report_path.display()
    );
    Ok(())
}

/// 剧本先验消融对弈模式（ADR-068 β④ · P2 +5pp 闸正式判定）。
fn run_kg_ablation_mode(
    args: &Args,
    data: &self_play::db::GameData,
    pool: &[SourcedSide],
) -> Result<()> {
    let report_path = args
        .kg_report
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("kg-ablation 模式需要 --kg-report 提供引擎规划报告"))?;
    if pool.len() < 2 {
        anyhow::bail!("kg-ablation 模式需要池内 ≥2 队（实际 {}）", pool.len());
    }
    let raw = std::fs::read_to_string(report_path)
        .with_context(|| format!("读取规划报告失败: {}", report_path.display()))?;
    let plan_input: self_play::kill_graph::EnginePlanInput =
        serde_json::from_str(&raw).context("规划报告 JSON 解析失败")?;
    let cfg = self_play::kill_graph::AblationConfig {
        seed: args.seed,
        threads: args.threads.max(1),
        seeds_per_pair: args.ablation_seeds,
        prior_visits: args.prior_visits,
        mcts_ms: args.mcts_time_ms,
        prior_on_forced_switch_only: args.prior_on_forced_switch_only,
    };
    eprintln!(
        "[kgablation] {} 阵容对 × {} 配对种子 × 2 局（带/不带先验） · 先验 {} 虚拟访问 · {}ms/侧",
        plan_input.playbooks.len(),
        args.ablation_seeds,
        args.prior_visits,
        args.mcts_time_ms,
    );
    let report = self_play::kill_graph::run_kg_ablation(pool, &data.global_skill_pool, &plan_input, &cfg);

    std::fs::create_dir_all(&args.out)
        .with_context(|| format!("创建输出目录失败: {}", args.out.display()))?;
    let out_path = args.out.join(format!("{}_ablation_report.json", args.prefix));
    std::fs::write(&out_path, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写消融报告失败: {}", out_path.display()))?;

    let s = &report.summary;
    eprintln!(
        "[kgablation] 完成：{} 局 · 带先验 {:.1}% vs 对照 {:.1}% · mean Δ={:+.4} · Δ>+5pp {} 对 / Δ<0 {} 对 → {}",
        s.games_total,
        s.win_rate_with_prior * 100.0,
        s.win_rate_baseline * 100.0,
        s.mean_delta,
        s.pairs_delta_gt_5pp,
        s.pairs_delta_lt_0,
        out_path.display()
    );
    Ok(())
}

/// 运行时剧本建议模式（ADR-068 β③）：任意双阵容现场规划（stdout JSON）。
fn run_suggest_lead_mode(
    args: &Args,
    data: &self_play::db::GameData,
    pool: &[SourcedSide],
) -> Result<()> {
    if pool.len() != 2 {
        anyhow::bail!(
            "suggest-lead 模式需要 --teams-file 恰含两条阵容（实际 {}）",
            pool.len()
        );
    }
    let cfg = self_play::kill_graph::EnginePlanConfig {
        seed: args.seed,
        threads: 1, // 单对规划单线程（运行时语义）
        eval_seeds: args.eval_seeds.max(1),
    };
    let suggestion = self_play::kill_graph::suggest_lead(&pool[0], &pool[1], &data.global_skill_pool, &cfg);
    let json = serde_json::to_string_pretty(&suggestion)?;
    println!("{json}");
    eprintln!(
        "[suggest-lead] 建议首发槽 {} · best {:.0}% vs slot {:.0}% · Δ={:+.4} · 耗时 {}ms",
        suggestion.lead_slot,
        suggestion.best_win_rate * 100.0,
        suggestion.slot_win_rate * 100.0,
        suggestion.delta,
        suggestion.elapsed_ms,
    );
    Ok(())
}

/// 读取固定我方阵容（单条目 TeamsFileEntry JSON；兼容单元素数组形态）。
fn load_stress_a(path: &std::path::Path) -> Result<SourcedSide> {
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("读取我方阵容失败: {}", path.display()))?;
    let entry = if let Ok(mut v) = serde_json::from_str::<Vec<TeamsFileEntry>>(&raw) {
        if v.len() != 1 {
            anyhow::bail!("--stress-a 文件须为单条目（实际 {} 条）", v.len());
        }
        v.remove(0)
    } else {
        serde_json::from_str(&raw).context("我方阵容 JSON 解析失败")?
    };
    sourced_from_entry(entry)
}

/// 单分片：连续游戏区间串行跑，逐局流式写 CSV。
#[allow(clippy::too_many_arguments)]
fn run_shard(
    shard: usize,
    from: usize,
    to: usize,
    base_seed: u32,
    data: &GameData,
    sampler: &TeamSampler,
    out_path: &std::path::Path,
    file_name: &str,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
    plan: &GatePlan,
    exclude_max_turns_games: bool,
    features_mode: FeatureMode,
) -> ShardStats {
    // 本线程的 agent（MctsAgent 含非 Send 的 Box<dyn OpponentSampler>,线程内构造）
    let mut agent0 = build_agent(
        plan.kind0,
        plan,
        plan.mcts_rollout_turns,
        provider.clone(),
    );
    let mut agent1 = build_agent(
        plan.kind1,
        plan,
        plan.rollout_turns1.unwrap_or(plan.mcts_rollout_turns),
        provider.clone(),
    );
    // 教师估值 agent（搜索蒸馏软标签,ADR-059 V8）:纯 MCTS + 教师预算
    let mut teacher = if plan.expert_labels {
        Some(SelfPlayAgent::mcts(
            self_play::runner::default_type_resolver,
            plan.teacher_time_ms,
            20,
            None,
            battle_ai::mcts_agent::ValueMode::LeafOnly,
            None,
        ))
    } else {
        None
    };
    let mut stats = ShardStats {
        shard,
        file: file_name.to_string(),
        games_from: from,
        games_to: to,
        ..Default::default()
    };
    let file = match std::fs::File::create(out_path) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("[self-play] 分片 {} 创建失败: {}", shard, e);
            return stats;
        }
    };
    let mut w = std::io::BufWriter::new(file);
    let _ = writeln!(w, "{}", TurnRecorder::csv_header());

    for g in from..to {
        let mut rng = SimpleRng::from_seed(mix_seed(base_seed, g as u64));
        let mut rec = match &provider {
            Some(p) => TurnRecorder::with_provider(p.clone()),
            None => TurnRecorder::new(),
        }
        .with_mode(features_mode);        let t0 = match sampler.sample(data, &mut rng) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[self-play] 局 {} 采样失败: {:#}", g, e);
                stats.engine_errors += 1;
                stats
                    .end_reasons
                    .entry("engine_error".into())
                    .and_modify(|c| *c += 1)
                    .or_insert(1);
                continue;
            }
        };
        let t1 = match sampler.sample(data, &mut rng) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[self-play] 局 {} 采样失败: {:#}", g, e);
                stats.engine_errors += 1;
                continue;
            }
        };
        // 对局 RNG 与采样 RNG 分离（黄金回放只需 base_seed+game_index 即可逐字节复现）
        // 对弈闸 MCTS 侧逐局派生独立可复现种子（审计 P1-确定性：此前 MCTS 内部
        // 墙钟熵源 ⇒ 同 base_seed 两批对局结局不可复现）
        agent0.set_seed(self_play::runner::mix_seed(base_seed, g as u64) as u64);
        agent1.set_seed(self_play::runner::mix_seed(base_seed ^ 0xA5A5_5A5A, g as u64) as u64);
        let mut game_rng = SimpleRng::from_seed(self_play::runner::game_seed(base_seed, g as u64));
        let outcome = run_game_guarded(
            g,
            &t0,
            &t1,
            &data.global_skill_pool,
            &mut game_rng,
            &mut rec,
            &mut agent0,
            &mut agent1,
            teacher.as_mut(),
        );
        // T2′ 审查平台:战斗日志 + 黄金回放件落盘（CORR-BATTLE-010）
        if let Some(dir) = &plan.dump_logs {
            let d = std::path::Path::new(dir);
            let _ = std::fs::create_dir_all(d);
            let _ = std::fs::write(
                d.join(format!("game_{:06}.log", g)),
                outcome.log.join("\n"),
            );
            let replay = serde_json::json!({
                "base_seed": base_seed,
                "game_index": g,
                "team0": {
                    "source": t0.source.to_string(),
                    "pets": t0.side.pets,
                    "resonance_magic": t0.side.resonance_magic,
                    "label": t0.label,
                    "targets": t0.targets,
                },
                "team1": {
                    "source": t1.source.to_string(),
                    "pets": t1.side.pets,
                    "resonance_magic": t1.side.resonance_magic,
                    "label": t1.label,
                    "targets": t1.targets,
                },
            });
            let _ = std::fs::write(
                d.join(format!("game_{:06}.replay.json", g)),
                serde_json::to_string_pretty(&replay).unwrap_or_default(),
            );
        }

        // 流式落盘（本局行立即写出，内存恒定）
        // S2a 分布修复（ADR-070 AD-4）：--exclude-max-turns-games 时超时局整局
        // 不写样本（1.83% 局曾占 30% 行数——HP 软标签近似式的容量浪费，S1 诊断）
        let skip_rows = exclude_max_turns_games && outcome.end_reason == "max_turns";
        if !skip_rows {
            for row in &outcome.rows {
                let _ = writeln!(w, "{}", row);
            }
            stats.rows += outcome.rows.len();
        }
        *stats
            .end_reasons
            .entry(outcome.end_reason.clone())
            .and_modify(|c| *c += 1)
            .or_insert(1);

        if outcome.end_reason == "engine_error" {
            stats.engine_errors += 1;
            if let Some(d) = &outcome.error_message {
                if !stats.error_details.contains(d) {
                    stats.error_details.push(d.clone());
                }
            }
        } else {
            stats.games_ok += 1;
            stats.turns_sum += outcome.total_turns as i64;
            if outcome.winner_idx == 0 {
                stats.wins0 += 1;
            } else {
                stats.wins1 += 1;
            }
            let key = format!("{}_{}", t0.source, t1.source);
            let e = stats.source_pair.entry(key).or_insert(SourcePairStat::default());
            e.games += 1;
            if outcome.winner_idx == 0 {
                e.wins0 += 1;
            }
        }

        if (g - from + 1) % 500 == 0 {
            eprintln!("[self-play] 分片 {} 进度 {}/{}", shard, g - from + 1, to - from);
        }
    }
    let _ = w.flush();
    stats
}

/// 黄金回放（T2′/CORR-BATTLE-010）:重放 `--dump-logs` 产出的单局回放件。
///
/// 对局 RNG 由 (base_seed, game_index) 唯一决定(与组队采样解耦),rule 对手全程
/// 确定性 ⇒ 重放逐字节复现;日志写到回放件同目录 `*.replay.log` 供对答案。
fn run_replay(path: &std::path::Path, args: &Args) -> Result<()> {
    #[derive(serde::Deserialize)]
    struct ReplayFile {
        base_seed: u32,
        game_index: usize,
        team0: self_play::sampler::TeamsFileEntry,
        team1: self_play::sampler::TeamsFileEntry,
    }
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("读取回放件失败: {}", path.display()))?;
    let rf: ReplayFile = serde_json::from_str(&raw).context("回放件 JSON 解析失败")?;
    let t0 = sourced_from_entry(rf.team0)?;
    let t1 = sourced_from_entry(rf.team1)?;
    let db = Db::open(&args.db)?;
    let data = GameData::load(&db)?;
    let mut rng = SimpleRng::from_seed(self_play::runner::game_seed(
        rf.base_seed,
        rf.game_index as u64,
    ));
    let mut rec = TurnRecorder::new();
    let mut a0 = SelfPlayAgent::rule(self_play::runner::default_type_resolver);
    let mut a1 = SelfPlayAgent::rule(self_play::runner::default_type_resolver);
    let out = run_game_guarded(
        rf.game_index,
        &t0,
        &t1,
        &data.global_skill_pool,
        &mut rng,
        &mut rec,
        &mut a0,
        &mut a1,
        None,
    );
    let log_path = path.with_extension("replay.log");
    std::fs::write(&log_path, out.log.join("\n"))
        .with_context(|| format!("写回放日志失败: {}", log_path.display()))?;
    eprintln!(
        "[replay] game {} | winner {} | {} | {} 回合 | 日志 → {}",
        rf.game_index,
        out.winner_idx,
        out.end_reason,
        out.total_turns,
        log_path.display()
    );
    Ok(())
}

/// policy 先验运行时配置（ADR-242 §4.4 运行时单源）。
///
/// 缺省 = policy sidecar `teacher_prune`（导出侧从 teacher 批 manifest 固化）；
/// 显式 `--policy-prune-*` 传参必须与 sidecar **相等**，不等即拒绝——掩码即
/// 训练分布语义，运行时静默改参 = 静默换分布（L1-019）。要改配方的路径只有
/// 一条：改 teacher 批 → 重导出 sidecar（对照实验也不例外，留痕在导出侧）。
struct PolicyPriorCliConfig {
    max_actions: usize,
    gather_threshold: f64,
}

fn resolve_policy_prior_config(args: &Args) -> Result<Option<PolicyPriorCliConfig>> {
    use anyhow::Context;
    let Some(net) = &args.policy_net else {
        return Ok(None);
    };
    let sidecar = net.with_extension("model_card.json");
    let text = std::fs::read_to_string(&sidecar).with_context(|| {
        format!(
            "读取 policy sidecar 失败: {}（应由 export_student_policy_onnx.py 产出，含 teacher_prune）",
            sidecar.display()
        )
    })?;
    let card: serde_json::Value =
        serde_json::from_str(&text).with_context(|| format!("policy sidecar 解析失败: {}", sidecar.display()))?;
    let prune = card.get("teacher_prune").ok_or_else(|| {
        anyhow::anyhow!("policy sidecar 缺 teacher_prune（掩码配方单源，请带 --train-manifest 重导出）")
    })?;
    let card_max = prune
        .get("max_actions")
        .and_then(|v| v.as_u64())
        .context("teacher_prune.max_actions 缺失/类型错")? as usize;
    let card_gather = prune
        .get("gather_threshold")
        .and_then(|v| v.as_f64())
        .context("teacher_prune.gather_threshold 缺失/类型错")?;
    if let Some(explicit) = args.policy_prune_max_actions {
        if explicit != card_max {
            anyhow::bail!(
                "--policy-prune-max-actions {explicit} ≠ sidecar teacher_prune.max_actions {card_max}（掩码即训练分布；改配方须换 teacher 批 + 重导出 sidecar，L1-019 / ADR-242 §4.4）"
            );
        }
    }
    if let Some(explicit) = args.policy_prune_gather_threshold {
        if (explicit - card_gather).abs() > f64::EPSILON {
            anyhow::bail!(
                "--policy-prune-gather-threshold {explicit} ≠ sidecar {card_gather}（掩码即训练分布；改配方须换 teacher 批 + 重导出 sidecar，L1-019 / ADR-242 §4.4）"
            );
        }
    }
    Ok(Some(PolicyPriorCliConfig {
        max_actions: card_max,
        gather_threshold: card_gather,
    }))
}
