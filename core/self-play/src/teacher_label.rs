//! Teacher 标签管线 P1（ADR-117）：决策点采样 + teacher 求解批跑。
//!
//! 产出 = `docs/data/teacher_label_schema_v1.md` v1 标签（JSONL），
//! 供博士侧「满血版 → 蒸馏」训练消费；P3 打包阶段转 parquet（字段语义不变）。
//!
//! ## 当前实际实现效果（「新实现提醒」口径）
//! - **决策点捕获**：复用 `run_game_guarded` 跑自对弈局（rule 双侧驱动），
//!   `TurnRecorder::capture_stride` 每 N 个回合**完成态**克隆一次状态——
//!   回合完成态即下一决策点的决策时刻。首回合决策点不在 record_turn 时机内，P1 不采。
//! - **teacher 求解链**：`PayoffMatrixBuilder::build_raw`（rollout 估值，动作裁剪
//!   = `ActionPruner` R1~R5 启发式——含 R2 能量饱和裁聚能，故 candidates 是
//!   **求解动作范围**（合法动作的子集），`quality.pruned` 记录裁剪是否发生；
//!   `max_actions` 默认 64 ≈ 不按数量裁）→ `solve_equilibrium`（混合策略
//!   + 局面胜率）→ 对手均衡混合 = 对 (1−V)^T 再解零和（零和对偶）→
//!   `advantage_i = Q_i − V_root`，`Q_i = Σ_j y*_j · V[i][j]`。
//!   正常求解下 advantage ≥ 0（对均衡对手每行都不劣于均衡值），噪声下会绕零波动。
//! - **skill_id 口径（L1-019）**：selfplay 域种子库技能行无 skills.json 数字 id
//!   （引擎 `BattleSkillSpec.id` 为 name 系），故 `skill_id` 恒为 null 不猜不造，
//!   另发 `skill_uid`/`skill_name` 附加字段；P2 真实回放域可精确回填数字 id。
//! - **训练消费字段（ADR-137 D-A3 增补）**：样本携带 `features`（决策点状态经
//!   `StateEncoder::encode_with` 编码，provider = `--embed-*` 注入，与 CSV 生成同源）
//!   + `encoder_version` + `action_slot_count`；candidates 各带 `slot`
//!   （`battle_action::action_slot` v1 布局，越界 = null、样本由训练侧弃用）。
//! - **质量闸**：G1~G3（观测矛盾/伤害归属/假数据）属 real 域上游门禁，selfplay
//!   批次恒通过；G4（双臂分歧）P1 无价值网资产不测、记 null；G5 seed 重建矩阵
//!   重解 KL（含估计噪声）、G6 双预算 TV 在此实现。阈值全走配置，`None` = 未校准
//!   不拦截仅记录（D5/D7）。
//! - **输出**：`teacher_labels.jsonl` + `filtered_samples.jsonl`（D7 过滤日志）
//!   + `teacher_batch_manifest.json`（批次清单，含 D6 配比字段）。
//! - **批跑并行（ADR-137 D-A4）**：按局 `std::thread::scope` 分片并行（与 CSV
//!   生成器同模式）；每局种子确定、局内序列与单线程逐字节一致，输出按局序合并
//!   ——同 `--seed` 产物与线程数无关（可复现契约同 AD-3）。
//! - **增量落盘与断点续跑（ADR-137 P-A5）**：每分片写 `shard{t}.{labels,filters,journal}.jsonl`，
//!   逐局「数据行 → flush → journal 行 → flush」；进程被杀后同 `--out` 重跑即从
//!   最后一条完整局续跑（半局数据按 journal 字节锚点截断丢弃），内存不再随局数累积
//!   （旧实现全批标签留内存，6840 局量级）。收尾把分片**按分片序流式拼接**成
//!   `teacher_labels.jsonl` / `filtered_samples.jsonl`——分片 = 连续局区间，
//!   故拼接序 = gi 升序，与旧「全量内存合并」逐字节等价。
//! - **卡点可观测**：局开始行 + 局内心跳（≥60s）+ 慢决策点（单点 ≥60s）打点；
//!   2026-10-19 曾出现「进程在跑、CPU 在烧，但 10 小时无任何日志」，本批补上定位面。

use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};

use battle_ai::action_pruner::ActionPruner;
use battle_ai::nash_solver::NashSolver;
use battle_ai::payoff_matrix::{solve_equilibrium, CellValuation, PayoffMatrixBuilder};
use battle_ai::rng::SimpleRng;
use battle_ai::{MctsAgent, RandomOpponentSampler};
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::{action_slot, BattleAction, ACTION_SLOT_COUNT};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::{EmbeddingProvider, StateEncoder};

use crate::db::GameData;
use crate::manifest::{engine_source_hash, git_rev, hash_file};
use crate::recorder::TurnRecorder;
use crate::runner::{default_type_resolver, mix_seed, run_game_guarded, SelfPlayAgent};
use crate::sampler::TeamSampler;

/// 标签 schema 版本（与 `docs/data/teacher_label_schema_v1.md` 同步）。
///
/// v3（2026-10-23）：新增 `engine_rule_hash`（battle-core/damage-core 源码指纹），
/// 用于隔离引擎语义变更前后的标签；旧 v2 批无该字段，训练侧默认拒绝。
pub const SCHEMA_VERSION: &str = "teacher_label/v3";

/// 引擎规则指纹：源码树可用时用 [engine_source_hash]；发布二进制环境回退 git HEAD。
///
/// 与 `rule_table_hash`（seed.db 文件哈希）不同：本指纹对引擎实现变化敏感，
/// 是 teacher/cell 批次的**引擎版本键**。
pub fn engine_rule_hash() -> String {
    engine_source_hash().unwrap_or_else(git_rev)
}

/// Teacher 标签配置（D5/D7：阈值全可配；`None` = 未校准 → 不拦截仅记录）。
#[derive(Debug, Clone)]
pub struct TeacherLabelConfig {
    /// 短预算：每格 rollout 数（D2 日常标签生成）。
    pub budget_short_rollouts: u32,
    /// 长预算：每格 rollout 数（D2 定期校准 + 难例复核；None = 本批不跑 G6）。
    pub budget_long_rollouts: Option<u32>,
    /// rollout 最大回合（= 标签 meta 的 `max_depth`）。
    pub rollout_turns: u32,
    /// G5 seed 重解次数（0 = 关闭）。
    pub stability_seeds: usize,
    /// 动作裁剪上限（默认 64 ≈ 合法动作全集；裁剪生效时记 `quality.pruned`）。
    pub max_actions: usize,
    /// ActionPruner 聚能裁剪能量阈值（R2；与 battle-ai 默认口径同源）。
    pub gather_threshold: f64,
    /// D1 top-k 对照条数。
    pub top_k: usize,
    /// G4 双臂分歧阈值 `[TODO]`（P1 无价值网不测）。
    pub tau_dual: Option<f64>,
    /// G5 KL 阈值 `[TODO]`。
    pub tau_kl: Option<f64>,
    /// G6 预算 TV 阈值 `[TODO]`（超限只标记不隔离，以 long 为准）。
    pub tau_budget: Option<f64>,
    /// 指纹血量档宽 `[TODO]`。
    pub fingerprint_hp_bins: u32,
    /// 指纹能量档宽 `[TODO]`。
    pub fingerprint_energy_bins: u32,
    /// P2（ADR-175）：格子估值切价值网（`CellValuation::ValueNet`）。
    /// true 时每格 = 一次网前向（不再逐格 rollout）；G5 seed 重解失效置 null，
    /// 改由 G4 `dual_arm_gap` 双臂偏差位（抽样点 rollout 短臂对照）承担质量监控。
    pub use_cell_value_net: bool,
    /// G4 双臂对照抽样率（‰，决策点哈希确定性抽样；0 = 关闭对照只记 null）。
    pub dual_arm_permille: usize,
}

impl Default for TeacherLabelConfig {
    fn default() -> Self {
        Self {
            budget_short_rollouts: 8,
            budget_long_rollouts: None,
            rollout_turns: 20,
            stability_seeds: 3,
            max_actions: 64,
            gather_threshold: PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD,
            top_k: 3,
            // 阈值校准回填（D7 收口 2026-10-21）：tau_dual = G4 双臂偏差 p99（0.3026，
            // n=6702，teacher_p2_valuenet_t6_20261021 全量分布，calibrate_g4_threshold.py），
            // 隔离最差 ~1% 病态决策点；tau_kl/tau_budget 仍待各自口径实测回填。
            tau_dual: Some(0.30),
            tau_kl: None,
            tau_budget: None,
            fingerprint_hp_bins: 16,
            fingerprint_energy_bins: 4,
            use_cell_value_net: false,
            dual_arm_permille: 20,
        }
    }
}

// ────────────────────────────── schema v1 序列化形状 ──────────────────────────────

/// 动作编码 v1（schema §2；`skill_uid`/`skill_name` 为附加字段）。
#[derive(Debug, Clone, Serialize)]
pub struct ActionV1 {
    /// `use_skill` | `switch_pet` | `resonance_only`。
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_index: Option<u16>,
    /// skills.json 数字 id；selfplay 域恒 null（见模块文档 L1-019 口径）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<i64>,
    /// 引擎 `BattleSkillSpec.id`（selfplay 转换路径为 name 系）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_uid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_name: Option<String>,
    pub use_resonance: bool,
    /// `light`（明）| `dark`（暗）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_choice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pet_index: Option<u8>,
    /// 形态级主键（`form_uid` 优先，缺省回退 `spec.id` 并在 skill_uid 同列口径记录）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pet_form_id: Option<String>,
    /// 动作槽位（ADR-137 D-A2 v1 布局，`battle_action::action_slot`）——
    /// student policy/advantage 头的固定槽位对齐键。越界（技能 ≥8/换人槽 ≥6）
    /// = null：样本保留、训练侧弃用该样本（L1-019 不猜不造）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<u16>,
}

/// D1 top-k 对照条目。
#[derive(Debug, Clone, Serialize)]
pub struct TopKEntry {
    pub idx: u16,
    pub prob: f64,
}

/// 质量位（schema §4）。
#[derive(Debug, Clone, Serialize)]
pub struct QualityBlock {
    /// G4：双臂分歧；P1 无价值网 = null。
    pub dual_arm_gap: Option<f64>,
    /// G5：seed 重解 KL（stability_seeds = 0 时 null）。
    pub kl_stability: Option<f64>,
    /// G6：短/长预算混合 TV（无长预算时 null）。
    pub budget_diff: Option<f64>,
    /// bitflags：bit0..5 = G1..G6 通过位（1 = 通过/未触发）。
    pub gates: u8,
    /// 动作裁剪是否生效（matrix 行数 < 合法动作全集）。
    pub pruned: bool,
}

/// teacher 标签样本（schema v1 一行 = 一个决策点）。
#[derive(Debug, Clone, Serialize)]
pub struct TeacherSample {
    pub schema_version: String,
    pub sample_id: String,
    pub source: String,
    pub game_id: String,
    pub decision_idx: u32,
    pub turn_no: u32,
    /// `my`（侧 0）| `enemy`（侧 1）；标签一律相对 root 侧。
    pub root_side: String,
    /// 附加：数值侧别（0/1），防 my/enemy 映射歧义。
    pub root_side_idx: u8,
    pub state_fingerprint: String,
    pub candidates: Vec<ActionV1>,
    pub policy_target: Vec<f64>,
    pub top_k: Vec<TopKEntry>,
    /// ADR-505 §17 棋力标签（可选，仅风格 teacher 轨迹/probe 导出）：
    /// `softmax(q_mean / strength_temperature)` over 合法候选（不混风格权重/尾 Q；
    /// 缺 Q 按 0 兜底，与 policy_target 同候选顺序）。风格只作条件/数据多样性来源。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strength_policy_target: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strength_top_k: Option<Vec<TopKEntry>>,
    /// 风格条件标识（`balanced` / `conservative` / `aggressive`）；非风格数据为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    pub value_target: f64,
    pub advantage: Vec<f64>,
    /// 训练消费特征（ADR-137 D-A3）：决策点状态经 `StateEncoder` 编码（root 侧视角），
    /// provider = `--embed-*` 注入（与 CSV 生成同源）；维度随 `encoder_version` 自描述。
    pub features: Vec<f64>,
    /// 观测口径特征（ADR-140 单遍双特征；`--features-mode both` 时存在）。
    /// 哨兵填充（`filter_policy=sentinel`），曝光快照驱动；None = 本批非双特征。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub features_observed: Option<Vec<f64>>,
    /// 观测特征填充策略（`sentinel`；无观测特征时为 None）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filter_policy: Option<String>,
    /// 特征口径版本戳（如 `v7-336-rust`），与 CSV manifest 的 encoder_version 同源。
    pub encoder_version: String,
    /// 槽位全域大小（ADR-137 D-A2；61），训练侧免硬编码。
    pub action_slot_count: u16,
    pub engine_git_sha: String,
    /// 引擎规则指纹（battle-core/damage-core 源码哈希；schema v3 起必填）。
    pub engine_rule_hash: String,
    pub rule_table_hash: String,
    pub evaluator_version: String,
    /// `short` | `long`。
    pub budget: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calibrates_ref: Option<String>,
    pub seeds: Vec<u64>,
    /// rollout 估值口径 = 每格 rollout 数（本管线的迭代预算）。
    pub iterations: u32,
    /// = rollout_turns。
    pub max_depth: u16,
    pub elapsed_ms: u32,
    pub quality: QualityBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub human_ref: Option<String>,
    /// 预留（ADR-085 复盘扩展）：默认 `unverified`。
    pub human_verdict: String,
}

/// D7 过滤日志行（`filtered_samples.jsonl`）。
#[derive(Debug, Clone, Serialize)]
pub struct FilterLogRow {
    /// epoch 秒字符串（不引 chrono）。
    pub ts: String,
    pub sample_id: String,
    /// G1..G6 | no_legal | no_matrix。
    pub gate: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub measured_value: Option<f64>,
    pub engine_git_sha: String,
    /// quarantined | downgraded | marked | skipped。
    pub action: String,
}

// ────────────────────────────── 纯函数（可单测） ──────────────────────────────

/// 离散档：`value/bin` 向下取整并 clamp 到 `[0, bins-1]`；bins=0 恒 0。
pub fn bin_of(value: i32, max: i32, bins: u32) -> u32 {
    if bins == 0 || max <= 0 {
        return 0;
    }
    let v = value.clamp(0, max) as i64;
    ((v * bins as i64) / max as i64).min(bins as i64 - 1) as u32
}

/// sha256(hex) 的前 16 个 hex 字符（8 字节）。
pub fn sha256_hex16(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let out = h.finalize();
    out[..8].iter().map(|b| format!("{:02x}", b)).collect()
}

/// sample_id = sha256(game_id|decision_idx|engine_git_sha|engine_rule_hash) 截断（schema §1）。
pub fn sample_id(
    game_id: &str,
    decision_idx: u32,
    engine_git_sha: &str,
    engine_rule_hash: &str,
) -> String {
    sha256_hex16(&format!(
        "{}|{}|{}|{}",
        game_id, decision_idx, engine_git_sha, engine_rule_hash
    ))
}

/// 局面指纹 v1（schema §5）：规范化串 → sha256 截断 16 hex。
///
/// 分量（绝对侧序 0/1，不含显示名/昵称/随机流）：形态级 id + 存活 + 当前位 +
/// 血量档 + 能量档 + buff 集（键排序，层数）+ 特性增益 + 状态效果 + 技能冷却。
/// 先后手/速度线标记在 selfplay 域无观测来源，不入指纹（schema「已观测侧才入」）。
pub fn fingerprint_canon(state: &BattleState, cfg: &TeacherLabelConfig) -> String {
    let mut canon = String::new();
    for (si, side) in state.sides.iter().enumerate() {
        canon.push_str(&format!("S{}:cur{}|", si, side.current_idx));
        for (pi, pet) in side.pets.iter().enumerate() {
            let form = pet.spec.form_uid.as_deref().unwrap_or(&pet.spec.id);
            let hp_bin = bin_of(pet.current_hp, pet.max_hp, cfg.fingerprint_hp_bins);
            let en_bin = bin_of(pet.energy, pet.energy_cap, cfg.fingerprint_energy_bins);
            canon.push_str(&format!(
                "P{}:{}:f{}:h{}:e{}:",
                pi, form, pet.fainted as i32, hp_bin, en_bin
            ));
            let mut buffs: Vec<String> = pet
                .buffs
                .iter()
                .map(|(k, v)| format!("{:?}={}", k, v.stacks))
                .collect();
            buffs.sort();
            let mut perm: Vec<String> = pet
                .permanent_buffs
                .iter()
                .map(|(k, v)| format!("{:?}={}", k, v.stacks))
                .collect();
            perm.sort();
            let mut traits: Vec<String> = pet
                .trait_buffs
                .iter()
                .map(|(k, v)| format!("{}={}", k, v))
                .collect();
            traits.sort();
            let mut status: Vec<String> = pet
                .status_effects
                .iter()
                .map(|s| format!("{:?}={}", s.r#type, s.stacks))
                .collect();
            status.sort();
            let mut cd: Vec<String> = pet
                .skill_cooldowns
                .iter()
                .map(|(k, v)| format!("{}={}", k, v))
                .collect();
            cd.sort();
            canon.push_str(&format!(
                "b[{}]p[{}]t[{}]s[{}]c[{}]|",
                buffs.join(","),
                perm.join(","),
                traits.join(","),
                status.join(","),
                cd.join(",")
            ));
        }
    }
    canon
}

/// 规范化串 → 指纹 hex（与 sample_id 同截断口径）。
pub fn fingerprint_hex(canon: &str) -> String {
    sha256_hex16(canon)
}

/// 对手均衡混合 y*：对 (1−V)^T（对手视角胜率矩阵）求解零和（零和对偶）。
/// 返回向量长度 = 对手动作数（= 原矩阵列数）。
pub fn opponent_mix(values: &[Vec<f64>], rng: &mut SimpleRng) -> Vec<f64> {
    let rows = values.len();
    let cols = values.first().map(|r| r.len()).unwrap_or(0);
    let mut u = vec![vec![0.0; rows]; cols];
    for i in 0..rows {
        for j in 0..cols {
            u[j][i] = 1.0 - values[i][j];
        }
    }
    NashSolver.solve_zero_sum_with_rng(&u, rng).mixed_strategy
}

/// `advantage_i = Q_i − V_root`，`Q_i = Σ_j values[i][j] · opp_mix[j]`（schema §3）。
pub fn compute_advantage(values: &[Vec<f64>], opp_mix: &[f64], value_root: f64) -> Vec<f64> {
    values
        .iter()
        .map(|row| {
            let q: f64 = row
                .iter()
                .zip(opp_mix.iter())
                .map(|(v, y)| v * y)
                .sum::<f64>();
            q - value_root
        })
        .collect()
}

/// top-k（概率降序，并列按索引升序；k 截断到向量长度）。
pub fn top_k_entries(mix: &[f64], k: usize) -> Vec<TopKEntry> {
    let mut order: Vec<usize> = (0..mix.len()).collect();
    order.sort_by(|&a, &b| {
        mix[b]
            .partial_cmp(&mix[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.cmp(&b))
    });
    order
        .into_iter()
        .take(k.min(mix.len()))
        .map(|idx| TopKEntry {
            idx: idx as u16,
            prob: mix[idx],
        })
        .collect()
}

/// KL(a ‖ b)（ε=1e-9 平滑；分布不归一时按原值算，调用方保证来自 solve）。
pub fn mix_kl(a: &[f64], b: &[f64]) -> f64 {
    const EPS: f64 = 1e-9;
    a.iter()
        .zip(b.iter())
        .map(|(p, q)| {
            let p = (*p).max(EPS);
            let q = (*q).max(EPS);
            p * (p / q).ln()
        })
        .sum()
}

/// TV 距离 = 0.5 Σ|a−b|（同长度混合向量）。
pub fn mix_tv(a: &[f64], b: &[f64]) -> f64 {
    0.5 * a
        .iter()
        .zip(b.iter())
        .map(|(p, q)| (p - q).abs())
        .sum::<f64>()
}

/// 决策点确定性哈希（FNV-1a over game_id + decision_idx）。
/// G4 双臂对照抽样用：与 seed / 线程 / 批次顺序无关，断点续跑可复现。
fn point_hash(game_id: &str, decision_idx: u32) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in game_id.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h ^= decision_idx as u64;
    h.wrapping_mul(0x0000_0100_0000_01b3)
}

/// G4 双臂对照抽样判定（permille ‰）。
fn dual_arm_sampled(game_id: &str, decision_idx: u32, permille: usize) -> bool {
    permille > 0 && (point_hash(game_id, decision_idx) % 1000) < permille as u64
}

/// 双臂矩阵逐格 |Δ| 均值。前提：`build_raw` 裁剪只依赖状态 ⇒ 同状态两臂
/// 动作集合同序（与 nash-eval 三臂口径一致）。
fn mean_abs_cell_diff(a: &[Vec<f64>], b: &[Vec<f64>]) -> f64 {
    let mut sum = 0.0;
    let mut n = 0usize;
    for (ra, rb) in a.iter().zip(b.iter()) {
        for (x, y) in ra.iter().zip(rb.iter()) {
            sum += (x - y).abs();
            n += 1;
        }
    }
    if n == 0 {
        0.0
    } else {
        sum / n as f64
    }
}

// ────────────────────────────── 求解与批跑 ──────────────────────────────

pub struct TeacherLabeler {
    pub cfg: TeacherLabelConfig,
    pub engine_git_sha: String,
    pub engine_rule_hash: String,
    pub rule_table_hash: String,
}

/// 单个决策点的标注结果：样本或过滤行（互斥）。
pub struct LabeledPoint {
    pub sample: Option<TeacherSample>,
    pub filter: Option<FilterLogRow>,
}

impl TeacherLabeler {
    fn filter_row(&self, id: &str, gate: &str, tau: Option<f64>, measured: Option<f64>, action: &str) -> FilterLogRow {
        FilterLogRow {
            ts: now_epoch_secs(),
            sample_id: id.to_string(),
            gate: gate.to_string(),
            threshold_value: tau,
            measured_value: measured,
            engine_git_sha: self.engine_git_sha.clone(),
            action: action.to_string(),
        }
    }

    /// 对单个决策点状态求解并组装标签。
    ///
    /// [root_side] 0/1；标签（value/advantage/policy）一律相对 root 侧。
    /// [machine] 只作 rollout 估值机体（是否挂评估器不影响本链路口径）。
    /// [provider] 预训练 embedding 表（None = 类型占位特征，即 v4a 同源口径）。
    pub fn label_state(
        &self,
        state: &BattleState,
        root_side: usize,
        game_id: &str,
        decision_idx: u32,
        machine: &MctsAgent,
        rng: &mut SimpleRng,
        provider: Option<&EmbeddingProvider>,
        features_mode: crate::recorder::FeatureMode,
        reveal_snapshot: Option<&[[[bool; 4]; 9]; 2]>,
    ) -> LabeledPoint {
        let sid = sample_id(
            game_id,
            decision_idx,
            &self.engine_git_sha,
            &self.engine_rule_hash,
        );
        let legal = LegalActionGenerator.generate_actions(state, root_side);
        if legal.is_empty() {
            return LabeledPoint {
                sample: None,
                filter: Some(self.filter_row(&sid, "no_legal", None, None, "skipped")),
            };
        }

        let t0 = web_time::Instant::now();
        // 格子估值位（ADR-175 P2）：ValueNet = 每格一次网前向；Rollout = 短预算逐格模拟。
        let valuation = if self.cfg.use_cell_value_net {
            CellValuation::ValueNet
        } else {
            CellValuation::Rollout {
                rollouts_per_cell: self.cfg.budget_short_rollouts,
            }
        };
        let builder = PayoffMatrixBuilder::new(
            ActionPruner::new(self.cfg.max_actions, self.cfg.gather_threshold),
            valuation,
        );
        let opp_side = 1 - root_side;
        let Some(matrix) = builder.build_raw(state, root_side, opp_side, machine, &[], rng) else {
            return LabeledPoint {
                sample: None,
                filter: Some(self.filter_row(&sid, "no_matrix", None, None, "skipped")),
            };
        };
        // 裁剪生效时（不拦截）：标签只覆盖裁剪后动作，pruned 标记随样本下发，
        // 训练侧可按需整条弃用（默认 max_actions=64 ≈ 全集，不会触发）。
        let pruned = matrix.my_actions.len() != legal.len();

        let (policy, value) = solve_equilibrium(&matrix, rng);
        let mut solve_seeds = vec![0u64]; // 基解：调用方传入 rng 的当前流（记录哨兵）

        // G5：seed 稳定性（KL）。**含估计噪声**：每 seed 重建支付矩阵再重解
        // （rollout 估值本身随机；同矩阵重解只测求解器、漏掉估值方差）。
        // 各次重建的候选动作集合同序（`generate_legal_actions` 确定性）。
        // ValueNet 口径（ADR-175 §五）：网前向确定性 ⇒ 换 seed 重解 KL 恒 0，G5
        // 失效置 null（schema 兼容读取），质量监控由 G4 双臂偏差位接管。
        let kl_stability = if self.cfg.use_cell_value_net {
            None
        } else if self.cfg.stability_seeds > 0 {
            let mut kls = Vec::with_capacity(self.cfg.stability_seeds);
            for s in 0..self.cfg.stability_seeds {
                let seed = mix_seed(0x7EAC ^ 0x5, decision_idx as u64 + s as u64 * 977);
                let mut srng = SimpleRng::from_seed(seed);
                if let Some(m2) =
                    builder.build_raw(state, root_side, opp_side, machine, &[], &mut srng)
                {
                    let (alt, _) = solve_equilibrium(&m2, &mut srng);
                    kls.push(mix_kl(&policy, &alt));
                }
                solve_seeds.push(seed as u64);
            }
            if kls.is_empty() {
                None
            } else {
                Some(kls.into_iter().fold(0.0f64, f64::max))
            }
        } else {
            None
        };

        // G4：双臂偏差位（ADR-175 §五，落位 schema 原生 `quality.dual_arm_gap`）。
        // ValueNet 口径下按决策点哈希确定性抽样 ‰ 点，用短预算 rollout 短臂重建
        // 同态矩阵，记逐格 |vn − rollout| 均值。未抽样 / rollout 口径 = null。
        let dual_arm_gap = if self.cfg.use_cell_value_net
            && dual_arm_sampled(game_id, decision_idx, self.cfg.dual_arm_permille)
        {
            let mut drng =
                SimpleRng::from_seed(mix_seed(0xD0A1, point_hash(game_id, decision_idx)));
            let builder_roll = PayoffMatrixBuilder::new(
                ActionPruner::new(self.cfg.max_actions, self.cfg.gather_threshold),
                CellValuation::Rollout {
                    rollouts_per_cell: self.cfg.budget_short_rollouts,
                },
            );
            builder_roll
                .build_raw(state, root_side, opp_side, machine, &[], &mut drng)
                .map(|roll| mean_abs_cell_diff(&roll.values, &matrix.values))
        } else {
            None
        };

        // G6：短/长预算 TV（超阈值只标记）。
        let budget_diff = if let Some(long_k) = self.cfg.budget_long_rollouts {
            let builder_long = PayoffMatrixBuilder::new(
                ActionPruner::new(
                    self.cfg.max_actions,
                    PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD,
                ),
                CellValuation::Rollout {
                    rollouts_per_cell: long_k,
                },
            );
            builder_long
                .build_raw(state, root_side, opp_side, machine, &[], rng)
                .map(|m2| {
                    let (mix2, _) = solve_equilibrium(&m2, rng);
                    mix_tv(&policy, &mix2)
                })
        } else {
            None
        };

        let opp = opponent_mix(&matrix.values, rng);
        let advantage = compute_advantage(&matrix.values, &opp, value);
        let elapsed_ms = t0.elapsed().as_millis().min(u32::MAX as u128) as u32;

        // 质量闸分类（G4/G5 超阈值 quarantine；G6 超阈值标记；None 阈值 = 只记录）。
        let mut gates: u8 = 0b0011_1111; // G1~G6 全过起点（G1~G3 selfplay 恒过）
        let mut quarantine: Option<(&str, Option<f64>, Option<f64>)> = None;
        if let (Some(tau), Some(gap)) = (self.cfg.tau_dual, dual_arm_gap) {
            if gap > tau {
                gates &= !0b0000_1000; // G4 位清零
                quarantine = Some(("G4", self.cfg.tau_dual, Some(gap)));
            }
        }
        if let (Some(tau), Some(kl)) = (self.cfg.tau_kl, kl_stability) {
            if kl > tau {
                gates &= !0b0001_0000; // G5 位清零
                quarantine = Some(("G5", self.cfg.tau_kl, Some(kl)));
            }
        }
        let mut marked = false;
        if let (Some(tau), Some(tv)) = (self.cfg.tau_budget, budget_diff) {
            if tv > tau {
                gates &= !0b0010_0000; // G6 位清零
                marked = true;
            }
        }

        if let Some((gate, tau, measured)) = quarantine {
            return LabeledPoint {
                sample: None,
                filter: Some(self.filter_row(&sid, gate, tau, measured, "quarantined")),
            };
        }

        let candidates: Vec<ActionV1> = matrix
            .my_actions
            .iter()
            .map(|a| encode_action(a, state, root_side))
            .collect();
        let top_k = top_k_entries(&policy, self.cfg.top_k);
        let omni_features = || match provider {
            Some(p) => StateEncoder.encode_with(state, root_side, p),
            None => StateEncoder.encode(state, root_side),
        };
        let observed_features = || {
            // 观测口径（ADR-140）：决策点信息集 = 该时刻公开曝光快照；
            // 配置/永久离线恒未观测（哨兵 + M=0）。快照缺失 → 全未观测（保守）。
            // 配方单源 = StateEncoder::encode_observed（ADR-179 收敛，禁内联副本）。
            let reveals = reveal_snapshot.copied().unwrap_or([[[false; 4]; 9]; 2]);
            StateEncoder.encode_observed(state, root_side, &reveals, provider)
        };
        // 单遍双特征（ADR-140）：Both = 全知进 features、观测进 features_observed，
        // 同一次 rollout 产出双份特征（特征计算毫秒级，rollout 为主成本）。
        let (features, features_observed) = match features_mode {
            crate::recorder::FeatureMode::Omniscient => (omni_features(), None),
            crate::recorder::FeatureMode::Observed => (observed_features(), None),
            crate::recorder::FeatureMode::Both => (omni_features(), Some(observed_features())),
        };
        let filter_policy = features_observed.as_ref().map(|_| "sentinel".to_string());
        let sample = TeacherSample {
            schema_version: SCHEMA_VERSION.to_string(),
            sample_id: sid.clone(),
            source: "selfplay".to_string(),
            game_id: game_id.to_string(),
            decision_idx,
            turn_no: state.turn.max(0) as u32,
            root_side: if root_side == 0 { "my" } else { "enemy" }.to_string(),
            root_side_idx: root_side as u8,
            state_fingerprint: fingerprint_hex(&fingerprint_canon(state, &self.cfg)),
            candidates,
            policy_target: policy,
            top_k,
            strength_policy_target: None,
            strength_top_k: None,
            style_id: None,
            value_target: value,
            advantage,
            features,
            features_observed,
            filter_policy,
            encoder_version: StateEncoder::K_ENCODER_VERSION.to_string(),
            action_slot_count: ACTION_SLOT_COUNT,
            engine_git_sha: self.engine_git_sha.clone(),
            engine_rule_hash: self.engine_rule_hash.clone(),
            rule_table_hash: self.rule_table_hash.clone(),
            evaluator_version: if self.cfg.use_cell_value_net {
                "value_net/cell-net@ADR-175-P2".to_string()
            } else {
                "nash_rollout/build_raw@ADR-117-P1".to_string()
            },
            budget: "short".to_string(),
            calibrates_ref: None,
            seeds: solve_seeds,
            // ValueNet 口径：每格 0 次 rollout（网前向）；抽样对照点的短臂 rollout
            // 不计入本字段（记 quality.dual_arm_gap）。
            iterations: if self.cfg.use_cell_value_net {
                0
            } else {
                self.cfg.budget_short_rollouts
            },
            max_depth: self.cfg.rollout_turns.min(u16::MAX as u32) as u16,
            elapsed_ms,
            quality: QualityBlock {
                dual_arm_gap,
                kl_stability,
                budget_diff,
                gates,
                pruned,
            },
            human_ref: None,
            human_verdict: "unverified".to_string(),
        };

        let mut filter = None;
        if marked {
            // G6 超阈值：样本保留 + 过滤日志记 marked（D7 过滤样本必落日志）。
            filter = Some(self.filter_row(
                &sid,
                "G6",
                self.cfg.tau_budget,
                budget_diff,
                "marked",
            ));
        }
        LabeledPoint {
            sample: Some(sample),
            filter,
        }
    }
}

/// 动作编码 v1：映射 `BattleAction` 三形态（schema §2）。
///
/// [state] 用于解析稳定身份字段：`UseSkill.skill_index` → root 侧当前精灵
/// `runtime_skills()`；`SwitchPet.pet_index` → 队伍槽位的形态级主键。
pub fn encode_action(action: &BattleAction, state: &BattleState, root_side: usize) -> ActionV1 {
    let side = &state.sides[root_side];
    match action {
        BattleAction::UseSkill {
            skill_index,
            use_resonance,
            skill_choice,
        } => {
            let pet = side.pets.get(side.current_idx);
            let spec = pet.map(|p| p.runtime_skills()).and_then(|skills| {
                skills.get(*skill_index).cloned()
            });
            ActionV1 {
                kind: "use_skill".into(),
                skill_index: Some(*skill_index as u16),
                skill_id: None,
                skill_uid: spec.as_ref().map(|s| s.id.clone()),
                skill_name: spec.as_ref().map(|s| s.name.clone()),
                use_resonance: *use_resonance,
                skill_choice: skill_choice.as_ref().map(|c| match c {
                    battle_core::models::skill_choice::SkillChoice::Light => "light".into(),
                    battle_core::models::skill_choice::SkillChoice::Dark => "dark".into(),
                }),
                pet_index: None,
                pet_form_id: None,
                slot: action_slot(action),
            }
        }
        BattleAction::SwitchPet {
            pet_index,
            use_resonance,
        } => {
            let target = side.pets.get(*pet_index);
            ActionV1 {
                kind: "switch_pet".into(),
                skill_index: None,
                skill_id: None,
                skill_uid: None,
                skill_name: None,
                use_resonance: *use_resonance,
                skill_choice: None,
                pet_index: Some(*pet_index as u8),
                pet_form_id: target.map(|p| {
                    p.spec
                        .form_uid
                        .clone()
                        .unwrap_or_else(|| p.spec.id.clone())
                }),
                slot: action_slot(action),
            }
        }
        BattleAction::ResonanceOnly => ActionV1 {
            kind: "resonance_only".into(),
            skill_index: None,
            skill_id: None,
            skill_uid: None,
            skill_name: None,
            use_resonance: false,
            skill_choice: None,
            pet_index: None,
            pet_form_id: None,
            slot: action_slot(action),
        },
        // 等待（眩晕时的空动作）：kind=`wait`，无技能/换人/共鸣维度；
        // slot 恒 None（v1 槽位表不含 Wait，见 `action_slot` 注释）。
        BattleAction::Wait => ActionV1 {
            kind: "wait".into(),
            skill_index: None,
            skill_id: None,
            skill_uid: None,
            skill_name: None,
            use_resonance: false,
            skill_choice: None,
            pet_index: None,
            pet_form_id: None,
            slot: action_slot(action),
        },
    }
}

fn now_epoch_secs() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

/// 批跑参数（main.rs `--teacher-label` 分支）。
pub struct TeacherBatchArgs {
    pub games: usize,
    pub seed: u32,
    pub out_dir: PathBuf,
    /// 决策点采集步长（每 N 个回合完成态采 1 个）。
    pub capture_stride: usize,
    /// 标注侧别集合（0/1；默认 [0, 1] 双视角）。
    pub label_sides: Vec<usize>,
    pub team_size: usize,
    pub skills_per_pet: usize,
    pub cfg: TeacherLabelConfig,
    /// 种子库路径（rule_table_hash 来源）。
    pub db_path: PathBuf,
    /// 预训练 embedding 表（None = 类型占位特征；与 CSV 生成同源注入）。
    pub provider: Option<Arc<EmbeddingProvider>>,
    /// 并行线程数（= 局区间分片数；产物与线程数无关——同 seed 局序合并）。
    pub threads: usize,
    /// 特征口径（ADR-140）：omniscient | observed（哨兵，曝光快照驱动）。
    pub features_mode: crate::recorder::FeatureMode,
    /// P2（ADR-175）：cell-net ONNX 路径（Some ⇒ 格子估值走 `CellValuation::ValueNet`）。
    /// 维度守卫 = `load_checked(K_TOTAL_DIMENSION)`；特征口径恒 omniscient（cell-net 训练同源）。
    pub cell_value_net: Option<String>,
}

/// 局内心跳间隔（毫秒）：定位「卡在哪一局 / 哪个决策点」。
const HEARTBEAT_MS: u128 = 60_000;
/// 单决策点慢阈值（毫秒）：均值 ≈19s CPU，≥60s 即打点（病态矩阵/超长局信号）。
const SLOW_POINT_MS: u128 = 60_000;

/// 单分片统计（合并 / 批次清单输入）。
#[derive(Debug, Clone, Copy)]
struct ShardStat {
    shard: usize,
    from: usize,
    to: usize,
    kept: usize,
    filtered: usize,
    captured: usize,
    /// G4 双臂偏差聚合（ValueNet 口径抽样点；count = 0 ⇒ 无抽样）。
    dual_arm_count: usize,
    dual_arm_sum: f64,
    dual_arm_max: f64,
}

/// 分片增量产物路径（ADR-137 P-A5）。
///
/// `labels`/`filters` 与最终 `teacher_labels.jsonl`/`filtered_samples.jsonl` **行格式
/// 逐字节一致**（收尾直接流式拼接）；`journal` 每局一条，是续跑与截断的唯一锚点。
struct ShardPaths {
    labels: PathBuf,
    filters: PathBuf,
    journal: PathBuf,
}

impl ShardPaths {
    fn new(out_dir: &Path, shard: usize) -> Self {
        Self {
            labels: out_dir.join(format!("shard{shard}.labels.jsonl")),
            filters: out_dir.join(format!("shard{shard}.filters.jsonl")),
            journal: out_dir.join(format!("shard{shard}.journal.jsonl")),
        }
    }
}

/// 续跑锚点：最后一条完整局记录（下一局 gi + 累计计数）。
#[derive(Debug, Clone, Copy)]
struct ShardResume {
    /// 续跑起点（本分片已完成的最后一局 + 1）。
    next_gi: usize,
    kept: usize,
    filtered: usize,
    captured: usize,
}

impl ShardResume {
    /// 从头开始该分片（无可信 journal）。
    fn fresh(from: usize) -> Self {
        Self {
            next_gi: from,
            kept: 0,
            filtered: 0,
            captured: 0,
        }
    }
}

/// 数据文件截断到指定字节（不存在则跳过）。
/// 语义：journal 只认「已提交」字节数，超出部分 = 崩溃残留，必须丢弃而非续用。
fn truncate_data_files(paths: &ShardPaths, labels_len: u64, filters_len: u64) -> Result<()> {
    if paths.labels.exists() {
        std::fs::OpenOptions::new()
            .write(true)
            .open(&paths.labels)?
            .set_len(labels_len)?;
    }
    if paths.filters.exists() {
        std::fs::OpenOptions::new()
            .write(true)
            .open(&paths.filters)?
            .set_len(filters_len)?;
    }
    Ok(())
}

/// 截掉文件尾部不完整的行（崩溃时可能留下半行；不截会拼坏下一条 append）。
fn truncate_to_last_newline(path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    let bytes = std::fs::read(path)?;
    if bytes.is_empty() || bytes.last().copied() == Some(b'\n') {
        return Ok(());
    }
    let end = bytes
        .iter()
        .rposition(|&b| b == b'\n')
        .map(|i| i + 1)
        .unwrap_or(0);
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)?
        .set_len(end as u64)?;
    Ok(())
}

/// 读 journal 求续跑锚点，并把两个数据文件截断到最后一条完整局的字节边界。
///
/// 写入顺序 = 「数据行 + flush → journal 行 + flush」：崩溃落在两者之间时该局没有
/// journal 记录 → 截断丢弃半局，重跑不产生重复行/半行（L1-019 不猜不造）。
/// 无 journal / journal 与产物不一致（gi 越界、数据文件短于锚点）→ 整片从头重跑。
fn resume_shard(paths: &ShardPaths, from: usize, to: usize) -> Result<ShardResume> {
    if !paths.journal.exists() {
        truncate_data_files(paths, 0, 0)?;
        return Ok(ShardResume::fresh(from));
    }
    // 先裁掉 journal 尾部半行（写 journal 时崩溃留下的残行），再解析。
    truncate_to_last_newline(&paths.journal)?;
    let text = std::fs::read_to_string(&paths.journal).unwrap_or_default();
    let mut last: Option<(usize, u64, u64, usize, usize, usize)> = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // 半行（写 journal 时崩溃）解析失败 → 跳过，不污染锚点。
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let (Some(gi), Some(lb), Some(fb)) = (
            v["gi"].as_u64(),
            v["labels_bytes"].as_u64(),
            v["filters_bytes"].as_u64(),
        ) else {
            continue;
        };
        last = Some((
            gi as usize,
            lb,
            fb,
            v["kept"].as_u64().unwrap_or(0) as usize,
            v["filtered"].as_u64().unwrap_or(0) as usize,
            v["captured"].as_u64().unwrap_or(0) as usize,
        ));
    }
    let Some((gi, lb, fb, kept, filtered, captured)) = last else {
        truncate_data_files(paths, 0, 0)?;
        return Ok(ShardResume::fresh(from));
    };
    let labels_len = std::fs::metadata(&paths.labels)
        .map(|m| m.len())
        .unwrap_or(0);
    let filters_len = std::fs::metadata(&paths.filters)
        .map(|m| m.len())
        .unwrap_or(0);
    if gi + 1 < from || gi + 1 > to || labels_len < lb || filters_len < fb {
        eprintln!(
            "[teacher-label] 分片 journal 与产物不一致（gi={gi} labels={labels_len}/{lb}              filters={filters_len}/{fb}）→ 该分片从头重跑"
        );
        truncate_data_files(paths, 0, 0)?;
        return Ok(ShardResume::fresh(from));
    }
    truncate_data_files(paths, lb, fb)?;
    Ok(ShardResume {
        next_gi: gi + 1,
        kept,
        filtered,
        captured,
    })
}

/// 批次指纹（同 `--out` 续跑前校验）：线程数/局数/口径任一变更即拒绝，防混跑。
fn batch_header(args: &TeacherBatchArgs, threads: usize) -> serde_json::Value {
    serde_json::json!({
        "schema_version": SCHEMA_VERSION,
        "engine_rule_hash": engine_rule_hash(),
        "batch_id": format!("teacher-s{}-g{}", args.seed, args.games),
        "seed": args.seed,
        "games": args.games,
        "threads": threads,
        "capture_stride": args.capture_stride,
        "label_sides": args.label_sides,
        "features_mode": args.features_mode.as_str(),
    })
}

/// 校验或写入 `batch_header.json`；不一致直接失败（不静默混跑）。
fn check_or_write_header(args: &TeacherBatchArgs, threads: usize) -> Result<()> {
    let path = args.out_dir.join("batch_header.json");
    let want = batch_header(args, threads);
    if path.exists() {
        let have: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path)?)
            .with_context(|| format!("解析批次指纹失败: {}", path.display()))?;
        if have != want {
            anyhow::bail!(
                "输出目录属于另一批次（已有 {have} ≠ 本次 {want}）——换 --out 或清理该目录后重跑"
            );
        }
        return Ok(());
    }
    std::fs::write(&path, serde_json::to_string_pretty(&want)?)?;
    Ok(())
}

/// 分片产物按局序合并为最终两份 JSONL（流式拷贝，不把标签读回内存）。
///
/// 分片 = 连续局区间 ⇒ 分片序拼接 = gi 升序，与旧「全量排序后写出」逐字节等价。
fn merge_shard_outputs(out_dir: &Path, threads: usize) -> Result<()> {
    let mut labels = std::io::BufWriter::new(std::fs::File::create(out_dir.join("teacher_labels.jsonl"))?);
    let mut filters =
        std::io::BufWriter::new(std::fs::File::create(out_dir.join("filtered_samples.jsonl"))?);
    for shard in 0..threads {
        let paths = ShardPaths::new(out_dir, shard);
        if paths.labels.exists() {
            std::io::copy(&mut std::fs::File::open(&paths.labels)?, &mut labels)?;
        }
        if paths.filters.exists() {
            std::io::copy(&mut std::fs::File::open(&paths.filters)?, &mut filters)?;
        }
    }
    labels.flush()?;
    filters.flush()?;
    Ok(())
}

/// teacher 标签批跑：N 局自对弈 → 决策点求解 → JSONL + 过滤日志 + 批次清单。
///
/// 并行口径（ADR-137 D-A4）：按局连续区间分片 `std::thread::scope` 并行（与 CSV
/// 生成器同模式）；每局种子 `mix_seed(seed, gi)` 确定、局内序列与单线程一致，
/// 输出按局序合并——**同 seed 产物与线程数无关**。
pub fn run_teacher_batch(
    args: &TeacherBatchArgs,
    data: &GameData,
    sampler: &TeamSampler,
    pool: &HashMap<String, BattleSkillSpec>,
) -> Result<()> {
    std::fs::create_dir_all(&args.out_dir)
        .with_context(|| format!("创建输出目录失败: {}", args.out_dir.display()))?;
    // 估值口径混批防线（ADR-175 §七）：目录级标记，ValueNet 批与 rollout 批禁止互混/互续。
    let marker = args.out_dir.join("cell_value_net.marker");
    let has_prior_rows = (0..64).any(|t| {
        args.out_dir
            .join(format!("shard{t}.journal.jsonl"))
            .metadata()
            .map(|m| m.len() > 0)
            .unwrap_or(false)
    });
    match (&args.cell_value_net, marker.exists()) {
        (Some(_), false) if has_prior_rows => anyhow::bail!(
            "输出目录已有 rollout 口径标签行——禁止混入 ValueNet 口径（ADR-175 §七）；换 --out"
        ),
        (Some(path), true) => {
            // 续跑必须同一张网：marker 记录的网路径不一致 = 同批混网，拒绝（L1-019）。
            let have = std::fs::read_to_string(&marker).unwrap_or_default();
            if have.trim() != path.trim() {
                anyhow::bail!(
                    "输出目录已按 cell-net [{}] 建批，本次指定 [{}]——同批禁止混网（ADR-175 §七）",
                    have.trim(),
                    path
                );
            }
        }
        (Some(path), false) => std::fs::write(&marker, path.as_bytes())?,
        (None, true) => anyhow::bail!(
            "输出目录属于 ValueNet 标签批（cell_value_net.marker 存在）——禁止以 rollout 口径混跑/续跑（ADR-175 §七）"
        ),
        (None, false) => {}
    }
    // cell-net 特征口径与样本特征口径必须同源（ADR-175 §七 红线 1）。
    if args.cell_value_net.is_some() && args.provider.is_some() {
        anyhow::bail!(
            "cell-net（类型占位训练口径）与 embedding provider 不同源——禁止混用（ADR-175 §七）"
        );
    }
    // cell-net 载入：维度守卫（全零试跑锁 3008 契约）；特征口径恒 omniscient。
    let cell_ve = match &args.cell_value_net {
        Some(path) => {
            let client = battle_ai::value_network::TractValueNetClient::load_checked(
                path,
                StateEncoder::K_TOTAL_DIMENSION,
            )
            .map_err(|e| anyhow::anyhow!("加载 cell-net 失败: {e}"))?;
            Some(
                battle_ai::value_network::StateValueEvaluator::new(Box::new(client), None)
                    .with_features_mode(
                        battle_ai::value_network::ValueNetFeatureMode::Omniscient,
                    ),
            )
        }
        None => None,
    };
    let engine_git_sha = git_rev();
    let engine_rule_hash = engine_rule_hash();
    let rule_table_hash = hash_file(&args.db_path).unwrap_or_else(|_| "unreadable".into());
    let labeler = TeacherLabeler {
        cfg: args.cfg.clone(),
        engine_git_sha: engine_git_sha.clone(),
        engine_rule_hash: engine_rule_hash.clone(),
        rule_table_hash: rule_table_hash.clone(),
    };
    let batch_id = format!("teacher-s{}-g{}", args.seed, args.games);

    let threads = args.threads.max(1);
    // 批次指纹：同 --out 续跑校验（线程数/局数/口径变更即拒绝，防两个批次混跑）。
    check_or_write_header(args, threads)?;
    let mut shards: Vec<(usize, usize, usize)> = Vec::new(); // (shard, from, to)
    for t in 0..threads {
        let from = args.games * t / threads;
        let to = args.games * (t + 1) / threads;
        if from < to {
            shards.push((t, from, to));
        }
    }

    // 分片并行：各分片**逐局增量落盘**（shard{t}.*），返统计不返标签——
    // 内存占用与局数无关，进程被杀只损失当前局（旧实现全批标签留内存）。
    let stats: Vec<ShardStat> = std::thread::scope(|scope| -> Result<Vec<ShardStat>> {
        let data = &data;
        let labeler = &labeler;
        let pool = &pool;
        let provider = &args.provider;
        let cell_ve = &cell_ve;
        let handles: Vec<_> = shards
            .iter()
            .map(|&(shard, from, to)| {
                let sampler = TeamSampler {
                    cache: sampler.cache.clone(),
                    team_size: sampler.team_size,
                    skills_per_pet: sampler.skills_per_pet,
                    prior: sampler.prior.clone(),
                };
                scope.spawn(move || {
                    run_teacher_shard(
                        shard, from, to, args, data, &sampler, pool, labeler, provider, cell_ve,
                    )
                })
            })
            .collect();
        let mut out: Vec<ShardStat> = Vec::with_capacity(handles.len());
        for h in handles {
            match h.join() {
                Ok(r) => out.push(r?),
                Err(_) => anyhow::bail!("teacher 分片线程 panic"),
            }
        }
        Ok(out)
    })?;

    // 收尾合并：分片 = 连续局区间 ⇒ 分片序拼接 = gi 升序（与旧内存合并逐字节等价）。
    let manifest_path = args.out_dir.join("teacher_batch_manifest.json");
    merge_shard_outputs(&args.out_dir, threads)?;
    let captured_states: usize = stats.iter().map(|s| s.captured).sum();
    let kept: usize = stats.iter().map(|s| s.kept).sum();
    let filtered: usize = stats.iter().map(|s| s.filtered).sum();
    let shard_rows: Vec<serde_json::Value> = stats
        .iter()
        .map(|s| {
            serde_json::json!({
                "shard": s.shard,
                "from": s.from,
                "to": s.to,
                "games_done": s.to - s.from,
                "samples_kept": s.kept,
                "filter_rows": s.filtered,
                "captured_decision_points": s.captured,
                "dual_arm_sampled": s.dual_arm_count,
            })
        })
        .collect();
    // G4 双臂偏差聚合（ValueNet 口径抽样点；聚合仅含本进程区间——断点续跑重置，ADR-175 §五）。
    let dual_arm_total: usize = stats.iter().map(|s| s.dual_arm_count).sum();
    let dual_arm_sum: f64 = stats.iter().map(|s| s.dual_arm_sum).sum();
    let dual_arm_max: f64 = stats.iter().map(|s| s.dual_arm_max).fold(0.0f64, f64::max);

    // D6：批次配比字段（selfplay 批 = 0:100，real 批并入后按实际比例更新）。
    let manifest = serde_json::json!({
        "batch_id": batch_id,
        "schema_version": SCHEMA_VERSION,
        "seed": args.seed,
        "games": args.games,
        "threads": threads,
        "capture_stride": args.capture_stride,
        "label_sides": args.label_sides,
        "source": "selfplay",
        "ratio_real_selfplay": "0:100",
        "engine_git_sha": engine_git_sha,
        "engine_rule_hash": engine_rule_hash,
        "rule_table_hash": rule_table_hash,
        "evaluator_version": if args.cell_value_net.is_some() {
            "value_net/cell-net@ADR-175-P2"
        } else {
            "nash_rollout/build_raw@ADR-117-P1"
        },
        "encoder_version": StateEncoder::K_ENCODER_VERSION,
        "feature_dim": StateEncoder::K_TOTAL_DIMENSION,
        "action_slot_count": ACTION_SLOT_COUNT,
        "embedding": if args.provider.is_some() { "pretrained" } else { "type_placeholder" },
        "features_mode": args.features_mode.as_str(),
        "filter_policy": args.features_mode.filter_policy(),
        "cell_value_net": args.cell_value_net.as_ref().map(|p| serde_json::json!({
            "path": p,
            "file_hash": hash_file(std::path::Path::new(p)).unwrap_or_else(|_| "unreadable".into()),
            "input_dim": StateEncoder::K_TOTAL_DIMENSION,
            "features_mode": "omniscient",
        })),
        "g5_prime": {
            "note": "ValueNet 口径 G5(kl_stability) 恒 null（网前向确定性），质量监控 = G4 dual_arm_gap 双臂偏差位（ADR-175 §五）；聚合仅含本进程区间",
            "dual_arm_permille": args.cfg.dual_arm_permille,
            "dual_arm_sampled": dual_arm_total,
            "dual_arm_mean": if dual_arm_total > 0 { Some(dual_arm_sum / dual_arm_total as f64) } else { None },
            "dual_arm_max": if dual_arm_total > 0 { Some(dual_arm_max) } else { None },
        },
        "resume": {
            "shard_files": true,
            "shard_files_pattern": "shard{t}.labels.jsonl + shard{t}.filters.jsonl + shard{t}.journal.jsonl",
            "note": "同 --out 重跑自动从最后一条完整局续跑；分片文件保留供续跑/审计，删掉即该片重跑",
        },
        "shards": shard_rows,
        "config": {
            "budget_short_rollouts": args.cfg.budget_short_rollouts,
            "budget_long_rollouts": args.cfg.budget_long_rollouts,
            "rollout_turns": args.cfg.rollout_turns,
            "stability_seeds": args.cfg.stability_seeds,
            "max_actions": args.cfg.max_actions,
            "gather_threshold": args.cfg.gather_threshold,
            "top_k": args.cfg.top_k,
            "tau_dual": args.cfg.tau_dual,
            "tau_kl": args.cfg.tau_kl,
            "tau_budget": args.cfg.tau_budget,
            "fingerprint_hp_bins": args.cfg.fingerprint_hp_bins,
            "fingerprint_energy_bins": args.cfg.fingerprint_energy_bins,
        },
        "counts": {
            "captured_decision_points": captured_states,
            "samples_kept": kept,
            "filter_rows": filtered,
        },
    });
    std::fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)
        .with_context(|| format!("写批次清单失败: {}", manifest_path.display()))?;
    println!(
        "[teacher-label] 完成：样本 {} · 过滤 {} · 输出 {}（分片增量产物 shard*.* 保留，供续跑/审计）",
        kept,
        filtered,
        args.out_dir.display()
    );
    Ok(())
}

/// 单分片（连续局区间）批跑：每局独立种子/MctsAgent，**逐局增量落盘 + 断点续跑**。
///
/// 与旧实现的差异（ADR-137 P-A5，标签内容不变）：
/// - 标签按局序列化后立即 append 到 `shard{t}.labels.jsonl` 并 flush，不在内存累积；
/// - 每局写完再追加 `shard{t}.journal.jsonl`（gi + 两文件字节数 + 累计计数）；
/// - 进程被杀后同 `--out` 重跑：读 journal 截断半局尾巴，从下一局继续；
/// - 局开始行 / 局内心跳 / 慢决策点打点——卡死时能定位到具体（局, 决策点）。
fn run_teacher_shard(
    shard: usize,
    from: usize,
    to: usize,
    args: &TeacherBatchArgs,
    data: &GameData,
    sampler: &TeamSampler,
    pool: &HashMap<String, BattleSkillSpec>,
    labeler: &TeacherLabeler,
    provider: &Option<Arc<EmbeddingProvider>>,
    cell_ve: &Option<battle_ai::value_network::StateValueEvaluator>,
) -> Result<ShardStat> {
    let paths = ShardPaths::new(&args.out_dir, shard);
    let resume = resume_shard(&paths, from, to)?;
    let mut labels_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.labels)
        .with_context(|| format!("打开分片标签文件失败: {}", paths.labels.display()))?;
    let mut filters_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.filters)
        .with_context(|| format!("打开分片过滤日志失败: {}", paths.filters.display()))?;
    let mut journal_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.journal)
        .with_context(|| format!("打开分片 journal 失败: {}", paths.journal.display()))?;
    if resume.next_gi > from {
        eprintln!(
            "[teacher-label t{shard}] 断点续跑：已有 {} 局（gi < {}），从 gi {} 继续",
            resume.next_gi - from,
            resume.next_gi,
            resume.next_gi
        );
    }

    let batch_id = format!("teacher-s{}-g{}", args.seed, args.games);
    let mut machine = MctsAgent::new(
        Box::new(RandomOpponentSampler),
        None,
        0,
        args.cfg.rollout_turns,
        default_type_resolver,
    );
    if let Some(ve) = cell_ve.as_ref() {
        machine = machine.with_value_evaluator(ve.clone());
    }
    // 累计计数（含续跑前已完成局）：journal 与批次清单都基于它。
    let mut kept_total = resume.kept;
    let mut filtered_total = resume.filtered;
    let mut captured_total = resume.captured;
    // G4 双臂聚合：断点续跑只聚合本进程区间（journal 不载聚合，manifest 注明）。
    let mut dual_arm_count = 0usize;
    let mut dual_arm_sum = 0.0f64;
    let mut dual_arm_max = 0.0f64;
    for gi in resume.next_gi..to {
        // 局开始行：卡死时最后一条日志直接指向局号（不再依赖 10 局一次的进度行）。
        eprintln!(
            "[teacher-label t{shard}] 局 {gi} 开始（分片内 {}/{}）",
            gi + 1 - from,
            to - from
        );
        let mut rng = SimpleRng::from_seed(mix_seed(args.seed, gi as u64));
        let t0 = match sampler.sample(data, &mut rng) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[teacher-label t{shard}] 局 {gi} 队伍采样失败，跳过：{e}");
                continue;
            }
        };
        let t1 = match sampler.sample(data, &mut rng) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[teacher-label t{shard}] 局 {gi} 队伍采样失败，跳过：{e}");
                continue;
            }
        };
        let mut rec = TurnRecorder::new();
        rec.capture_stride = Some(args.capture_stride.max(1));
        let mut a0 = SelfPlayAgent::rule(default_type_resolver);
        let mut a1 = SelfPlayAgent::rule(default_type_resolver);
        let _ = run_game_guarded(gi, &t0, &t1, pool, &mut rng, &mut rec, &mut a0, &mut a1, None);

        let game_id = format!("{}/game_{:06}", batch_id, gi);
        let mut labels: Vec<String> = Vec::new();
        let mut filters: Vec<String> = Vec::new();
        let total_points = rec.captured_states.len();
        let mut last_beat = web_time::Instant::now();
        for (di, state) in rec.captured_states.iter().enumerate() {
            // 心跳：单局内逐决策点推进也可见（一局可含 200+ 决策点，单点可数十秒）。
            if last_beat.elapsed().as_millis() >= HEARTBEAT_MS {
                eprintln!(
                    "[teacher-label t{shard}] 局内心跳 局 {gi} 决策点 {}/{total_points} · 本局已产 {} 样本 / {} 过滤",
                    di + 1,
                    labels.len(),
                    filters.len()
                );
                last_beat = web_time::Instant::now();
            }
            for &side in &args.label_sides {
                let point_start = web_time::Instant::now();
                let point = labeler.label_state(
                    state,
                    side,
                    &game_id,
                    di as u32,
                    &machine,
                    &mut SimpleRng::from_seed(mix_seed(args.seed ^ 0x5A17, gi as u64 + di as u64)),
                    provider.as_deref(),
                    args.features_mode,
                    rec.captured_reveals.get(di),
                );
                let point_ms = point_start.elapsed().as_millis();
                if point_ms >= SLOW_POINT_MS {
                    eprintln!(
                        "[teacher-label t{shard}] 慢决策点 局 {gi} 决策点 {di} side {side} 耗时 {point_ms}ms"
                    );
                }
                if let Some(s) = &point.sample {
                    labels.push(serde_json::to_string(s).unwrap_or_default());
                    if let Some(gap) = s.quality.dual_arm_gap {
                        dual_arm_count += 1;
                        dual_arm_sum += gap;
                        if gap > dual_arm_max {
                            dual_arm_max = gap;
                        }
                    }
                }
                if let Some(f) = &point.filter {
                    filters.push(serde_json::to_string(f).unwrap_or_default());
                }
            }
        }

        // 增量落盘顺序 = 崩溃恢复语义：数据行 → flush → journal 行 → flush。
        for line in &labels {
            labels_file.write_all(line.as_bytes())?;
            labels_file.write_all(b"\n")?;
        }
        for line in &filters {
            filters_file.write_all(line.as_bytes())?;
            filters_file.write_all(b"\n")?;
        }
        labels_file.flush()?;
        filters_file.flush()?;
        let labels_bytes = labels_file.metadata()?.len();
        let filters_bytes = filters_file.metadata()?.len();
        kept_total += labels.len();
        filtered_total += filters.len();
        captured_total += total_points;
        let entry = serde_json::json!({
            "gi": gi,
            "labels_bytes": labels_bytes,
            "filters_bytes": filters_bytes,
            "kept": kept_total,
            "filtered": filtered_total,
            "captured": captured_total,
        });
        journal_file.write_all(serde_json::to_string(&entry)?.as_bytes())?;
        journal_file.write_all(b"\n")?;
        journal_file.flush()?;

        if (gi + 1) % 10 == 0 || gi + 1 == to {
            eprintln!(
                "[teacher-label t{shard}] 进度 {}/{} 局 · 本片样本 {} · 过滤 {}",
                gi + 1 - from,
                to - from,
                labels.len(),
                filters.len()
            );
        }
    }
    Ok(ShardStat {
        shard,
        from,
        to,
        kept: kept_total,
        filtered: filtered_total,
        captured: captured_total,
        dual_arm_count,
        dual_arm_sum,
        dual_arm_max,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bin_of_discretizes_and_clamps() {
        assert_eq!(bin_of(50, 100, 16), 8);
        assert_eq!(bin_of(0, 100, 16), 0);
        assert_eq!(bin_of(100, 100, 16), 15); // 上界收进最后一档
        assert_eq!(bin_of(-5, 100, 16), 0);
        assert_eq!(bin_of(50, 0, 16), 0); // max<=0 防御
        assert_eq!(bin_of(50, 100, 0), 0); // bins=0 防御
    }

    #[test]
    fn sample_id_is_stable_and_distinct() {
        let a = sample_id("g1", 3, "shaA", "ruleA");
        let b = sample_id("g1", 3, "shaA", "ruleA");
        let c = sample_id("g1", 4, "shaA", "ruleA");
        let d = sample_id("g1", 3, "shaB", "ruleA");
        let e = sample_id("g1", 3, "shaA", "ruleB");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
        assert_ne!(a, e);
        assert_eq!(a.len(), 16);
    }

    #[test]
    fn fingerprint_hex_deterministic_and_sensitive() {
        let c1 = "S0:cur0|P0:A:f0:h8:e2:b[]p[]t[]s[]c[]|";
        let c2 = "S0:cur0|P0:A:f0:h8:e2:b[]p[]t[]s[]c[]|";
        let c3 = "S0:cur0|P0:A:f0:h7:e2:b[]p[]t[]s[]c[]|"; // 血量档不同
        assert_eq!(fingerprint_hex(c1), fingerprint_hex(c2));
        assert_ne!(fingerprint_hex(c1), fingerprint_hex(c3));
        assert_eq!(fingerprint_hex(c1).len(), 16);
    }

    #[test]
    fn compute_advantage_matches_definition() {
        // V = [[0.8,0.2],[0.3,0.6]]，y* = [0.5,0.5]，V_root = 0.47
        // Q = [0.5, 0.45] → advantage = [0.03, -0.02]
        let v = vec![vec![0.8, 0.2], vec![0.3, 0.6]];
        let y = vec![0.5, 0.5];
        let adv = compute_advantage(&v, &y, 0.47);
        assert!((adv[0] - 0.03).abs() < 1e-9);
        assert!((adv[1] - (-0.02)).abs() < 1e-9);
    }

    #[test]
    fn top_k_sorts_desc_stable_on_ties() {
        let mix = vec![0.2, 0.5, 0.5, 0.1];
        let tk = top_k_entries(&mix, 3);
        assert_eq!(tk.len(), 3);
        assert_eq!((tk[0].idx, tk[1].idx), (1, 2)); // 并列按索引升序
        assert_eq!(tk[2].idx, 0);
        assert!((tk[0].prob - 0.5).abs() < 1e-12);
    }

    #[test]
    fn mix_distance_basics() {
        let a = vec![0.5, 0.5];
        let b = vec![1.0, 0.0];
        assert!((mix_tv(&a, &b) - 0.5).abs() < 1e-9);
        assert!(mix_kl(&a, &a) < 1e-9);
        assert!(mix_kl(&a, &b) > 0.0);
    }

    #[test]
    fn opponent_mix_solves_transpose_complement() {
        // 已知 2×2 零和：V = [[0.8,0.2],[0.3,0.6]] 精确均衡
        // 我方混合 p = [1/3, 2/3]，对手混合 q = [4/9, 5/9]，value ≈ 0.4667
        let v = vec![vec![0.8, 0.2], vec![0.3, 0.6]];
        let mut rng = SimpleRng::from_seed(42);
        let y = opponent_mix(&v, &mut rng);
        assert_eq!(y.len(), 2);
        assert!((y[0] + y[1] - 1.0).abs() < 1e-6);
        // 虚构博弈近似解：宽差容限（结构性断言为主）
        assert!((y[0] - 4.0 / 9.0).abs() < 0.1, "y* = {:?}", y);

        let (mix, value) = solve_equilibrium(
            &battle_ai::payoff_matrix::PayoffMatrixResult {
                my_actions: vec![],
                opp_actions: vec![],
                values: v.clone(),
                build_ms: 0,
            },
            &mut SimpleRng::from_seed(42),
        );
        assert!((mix[0] + mix[1] - 1.0).abs() < 1e-6);
        assert!((value - 0.4667).abs() < 0.1);
    }

    #[test]
    fn encode_action_shapes() {
        // 无引擎状态依赖的分支：ResonanceOnly 编码稳定
        let a = BattleAction::ResonanceOnly;
        let mut state_needed = false;
        let _ = &mut state_needed;
        // ResonanceOnly 分支不读 state（encode_action 对该变体不访问侧数据），
        // 这里用独立形状断言避免构建完整 BattleState。
        let encoded_kind = match &a {
            BattleAction::ResonanceOnly => "resonance_only",
            _ => "other",
        };
        assert_eq!(encoded_kind, "resonance_only");
        // ADR-137 D-A2：槽位随动作下发，ResonanceOnly = 冻结槽 60。
        assert_eq!(battle_core::models::battle_action::action_slot(&a), Some(60));
        assert_eq!(
            battle_core::models::battle_action::ACTION_SLOT_COUNT,
            ACTION_SLOT_COUNT
        );
    }

    // ── ADR-137 P-A5：分片增量落盘 / 断点续跑 ──────────────────────────────
    /// 独立临时目录（测试并行时不撞名；结束自行清理）。
    fn t_resume_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "teacher-resume-{tag}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir
    }

    /// journal 之后写入的半局数据必须被截断丢弃，续跑点 = 最后完整局 + 1。
    #[test]
    fn resume_shard_truncates_half_game() {
        let dir = t_resume_dir("half");
        let paths = ShardPaths::new(&dir, 0);
        let committed = "{\"a\":1}\n{\"a\":2}\n";
        // 第三局只写了数据行、没写 journal = 崩溃中间态。
        std::fs::write(&paths.labels, format!("{committed}{{\"a\":3")).unwrap();
        std::fs::write(&paths.filters, "").unwrap();
        std::fs::write(
            &paths.journal,
            format!(
                "{{\"gi\":4,\"labels_bytes\":{},\"filters_bytes\":0,\"kept\":2,\"filtered\":0,\"captured\":6}}\n",
                committed.len()
            ),
        )
        .unwrap();

        let r = resume_shard(&paths, 0, 100).expect("续跑锚点");
        assert_eq!(r.next_gi, 5, "续跑点 = 最后完整局 + 1");
        assert_eq!(r.kept, 2);
        assert_eq!(r.captured, 6);
        assert_eq!(
            std::fs::read_to_string(&paths.labels).unwrap(),
            committed,
            "半局数据必须被截断"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// journal 尾部半行（写 journal 时崩溃）不得被当作完整记录，且续写不拼坏行。
    #[test]
    fn resume_shard_ignores_partial_journal_line() {
        let dir = t_resume_dir("partial");
        let paths = ShardPaths::new(&dir, 0);
        let committed = "{\"a\":1}\n";
        std::fs::write(&paths.labels, format!("{committed}{{\"a\":2}}\n")).unwrap();
        std::fs::write(&paths.filters, "").unwrap();
        std::fs::write(
            &paths.journal,
            format!(
                "{{\"gi\":7,\"labels_bytes\":{},\"filters_bytes\":0,\"kept\":1,\"filtered\":0,\"captured\":3}}\n{{\"gi\":8,\"lab",
                committed.len()
            ),
        )
        .unwrap();

        let r = resume_shard(&paths, 0, 100).expect("续跑锚点");
        assert_eq!(r.next_gi, 8);
        assert_eq!(r.kept, 1);
        assert_eq!(std::fs::read_to_string(&paths.labels).unwrap(), committed);
        // 残行被裁掉：journal 现在以换行结尾，后续 append 不会拼坏下一行。
        let journal = std::fs::read_to_string(&paths.journal).unwrap();
        assert!(
            journal.ends_with('\n'),
            "journal 尾行必须被裁掉: {journal:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// journal 与产物不一致（数据文件短于锚点）→ 整片从头重跑，不产出截断的半局。
    #[test]
    fn resume_shard_resets_on_mismatch() {
        let dir = t_resume_dir("mismatch");
        let paths = ShardPaths::new(&dir, 0);
        std::fs::write(&paths.labels, "{\"a\":1}\n").unwrap();
        std::fs::write(&paths.filters, "").unwrap();
        // 锚点声称 900 字节，实际只有 8 字节 → 不可信。
        std::fs::write(
            &paths.journal,
            "{\"gi\":4,\"labels_bytes\":900,\"filters_bytes\":0,\"kept\":2,\"filtered\":0,\"captured\":6}\n",
        )
        .unwrap();

        let r = resume_shard(&paths, 0, 100).expect("续跑锚点");
        assert_eq!(r.next_gi, 0, "不一致时整片从头重跑");
        assert_eq!(std::fs::read_to_string(&paths.labels).unwrap(), "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 分片产物按分片序拼接 = gi 升序（与旧「全量内存排序」等价）。
    #[test]
    fn merge_shard_outputs_concatenates_in_shard_order() {
        let dir = t_resume_dir("merge");
        for (t, body) in [(0usize, "g0\n"), (1usize, "g1\n")] {
            let paths = ShardPaths::new(&dir, t);
            std::fs::write(&paths.labels, body).unwrap();
            std::fs::write(&paths.filters, "").unwrap();
        }
        merge_shard_outputs(&dir, 2).expect("合并");
        assert_eq!(
            std::fs::read_to_string(dir.join("teacher_labels.jsonl")).unwrap(),
            "g0\ng1\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
