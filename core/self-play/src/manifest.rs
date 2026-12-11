//! Run manifest（ADR-058 AD-3）：训练数据机器可判「模型过期」的版本戳。
//!
//! 三元组：engine rev（git）+ 编码器版本戳（`StateEncoder::K_ENCODER_VERSION`）
//! + 种子库内容 hash（FNV-1a 64，变更即变）。编码器或引擎任何改动 ⇒ 戳变
//! ⇒ 模型过期须重训。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

/// 单分片统计。
#[derive(Debug, Default, Clone, Serialize)]
pub struct ShardStats {
    pub shard: usize,
    pub file: String,
    pub games_from: usize,
    pub games_to: usize,
    pub games_ok: usize,
    pub engine_errors: usize,
    pub rows: usize,
    pub wins0: usize,
    pub wins1: usize,
    pub turns_sum: i64,
    /// `lives_depleted` / `all_pets_fainted` / `max_turns` / `engine_error` 计数。
    pub end_reasons: HashMap<String, usize>,
    /// `{team0Source}_{team1Source}` → 方 0 胜率统计（Dart `sourceWinRates` 口径）。
    pub source_pair: HashMap<String, SourcePairStat>,
    /// 引擎异常详情（按消息去重）。
    pub error_details: Vec<String>,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct SourcePairStat {
    pub games: usize,
    pub wins0: usize,
}

impl ShardStats {
    pub fn merge(&mut self, other: ShardStats) {
        self.games_ok += other.games_ok;
        self.engine_errors += other.engine_errors;
        self.rows += other.rows;
        self.wins0 += other.wins0;
        self.wins1 += other.wins1;
        self.turns_sum += other.turns_sum;
        for (k, v) in other.end_reasons {
            *self.end_reasons.entry(k).or_insert(0) += v;
        }
        for (k, v) in other.source_pair {
            let e = self.source_pair.entry(k).or_default();
            e.games += v.games;
            e.wins0 += v.wins0;
        }
        for d in other.error_details {
            if !self.error_details.contains(&d) {
                self.error_details.push(d);
            }
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RunManifest {
    pub status: &'static str,
    /// Unix 秒。
    pub run_id: u64,
    pub args: ManifestArgs,
    pub encoder: ManifestEncoder,
    /// CSV 产物 schema 版本（v1 = 7 元数据列；v2 = +final_skill/skill_choice）。
    pub csv_schema: &'static str,
    /// `git rev-parse HEAD`（失败 = "unknown"）。
    pub engine_rev: String,
    /// 种子库文件内容 FNV-1a 64（hex）。
    pub db_hash: String,
    /// 规则指纹（ADR-141 AD-1）：引擎源码 + 克制表 + `app_meta.rules_rev`。
    /// **变化 ⇒ 必须全量重训**（新旧规则数据混批会训出错误动力学）。
    #[serde(default)]
    pub rule_hash: String,
    /// 内容指纹：图鉴/技能/学习面/特性。只变它 ⇒ 建议 warm-start，
    /// 不需要从零重训（新增精灵/配装/描述都属于这一档）。
    #[serde(default)]
    pub content_hash: String,
    /// 预训练 embedding 表内容哈希（P2;空 = 未使用表,特征为类型占位口径）。
    pub embedding_hashes: std::collections::BTreeMap<String, String>,
    pub totals: ShardStats,
    /// 各分片的胜率视图（`src0_src1` → 方 0 胜率）。
    pub source_win_rates: HashMap<String, f64>,
    pub avg_turns: f64,
    pub shards: Vec<ShardStats>,
}

#[derive(Debug, Serialize)]
pub struct ManifestArgs {
    pub games: usize,
    pub seed: u32,
    pub threads: usize,
    pub team_size: usize,
    pub skills_per_pet: usize,
    pub db: String,
    pub teams_file: Option<String>,
    pub out: String,
    pub prefix: String,
    pub embed_species: Option<String>,
    pub embed_skills: Option<String>,
    /// 特征口径（ADR-140 filter_policy 版本化）：omniscient | observed。
    pub features_mode: String,
    /// 观测口径填充策略：none（全知）| sentinel（哨兵 MVP）。
    pub filter_policy: String,
    pub agent0: String,
    pub agent1: String,
    pub mcts_time_ms: u64,
    pub value_net: Option<String>,
    /// 价值网使用方式（leaf|hybrid）。ADR-184 记录缺口收口（2026-10-31 前未序列化，
    /// 三口径复核门禁只能靠命令行留痕）；ADR-242 §4.4 勿重犯同型缺口。
    #[serde(default)]
    pub value_mode: String,
    /// ADR-242 方案 A · policy 头根层先验（None = 未启用；参数全量留痕，§4.4）。
    #[serde(default)]
    pub policy_net: Option<String>,
    #[serde(default)]
    pub policy_prior_visits: Option<u32>,
    /// 候选掩码配方（= policy sidecar teacher_prune，显式传参已等值断言）。
    #[serde(default)]
    pub policy_prune_max_actions: Option<usize>,
    #[serde(default)]
    pub policy_prune_gather_threshold: Option<f64>,
    pub label_mode: String,
    pub teacher_time_ms: u64,
    /// S2a 分布修复（ADR-070 AD-4）：true = 超时局整局不写训练样本。
    #[serde(default)]
    pub exclude_max_turns_games: bool,
}

#[derive(Debug, Serialize)]
pub struct ManifestEncoder {
    pub name: &'static str,
    pub version: &'static str,
    pub total_dim: usize,
}

/// FNV-1a 64（非加密，内容变更检测用）。
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x1000_0000_01b3);
    }
    h
}

pub fn hash_file(path: &Path) -> std::io::Result<String> {
    let bytes = std::fs::read(path)?;
    Ok(format!("{:016x}", fnv1a64(&bytes)))
}

/// 当前工作区 HEAD（进程内缓存：构建身份在一次运行内恒定）。
///
/// 缓存动机：`ai_bench --selftest` 在同一进程内双跑并逐字节比对报告；若并发
/// 会话在两次运行之间提交，逐次 `git rev-parse` 会让 `engine_rev` 不同而误报。
/// 构建身份本就应在进程生命周期内固定（运行中源码变化不影响已编译二进制）。
pub fn git_rev() -> String {
    static CACHE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    CACHE.get_or_init(read_git_rev).clone()
}

fn read_git_rev() -> String {
    std::process::Command::new("git")
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

/// 引擎源码指纹（`battle-core/src` + `damage-core/src` 全量 `.rs`）。
///
/// 与 `git_rev` 的区别：只对**规则实现**的变化敏感，不受文档/前端/提交顺序噪声影响。
/// 源码树缺失（发布二进制在别的机器上运行）时返回 None，调用方回退 `git_rev`。
/// 进程内缓存（同 [git_rev]：同一次运行的构建身份必须恒定，不受并发会话改写源码影响）。
pub fn engine_source_hash() -> Option<String> {
    static CACHE: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    CACHE.get_or_init(read_engine_source_hash).clone()
}

fn read_engine_source_hash() -> Option<String> {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files: Vec<(String, u64)> = Vec::new();
    for rel in ["../battle-core/src", "../damage-core/src"] {
        let root = base.join(rel);
        collect_rs(&root, &root, &mut files).ok()?;
    }
    if files.is_empty() {
        return None;
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for (rel, file_hash) in files {
        for byte in rel.as_bytes() {
            h ^= *byte as u64;
            h = h.wrapping_mul(0x1000_0000_01b3);
        }
        for byte in file_hash.to_le_bytes() {
            h ^= byte as u64;
            h = h.wrapping_mul(0x1000_0000_01b3);
        }
    }
    Some(format!("{h:016x}"))
}

fn collect_rs(root: &Path, dir: &Path, out: &mut Vec<(String, u64)>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_rs(root, &path, out)?;
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let bytes = std::fs::read(&path)?;
            out.push((rel, fnv1a64(&bytes)));
        }
    }
    Ok(())
}

/// 模型失效判据（ADR-141 AD-1）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetrainPolicy {
    /// 指纹完全一致：旧模型可继续用。
    Reuse,
    /// 只有内容新增：旧模型 warm-start + 新一季自对弈数据微调即可。
    WarmStart,
    /// 规则/编码器变化：必须从零重训（禁止混批）。
    FullRetrain,
}

impl RetrainPolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reuse => "reuse",
            Self::WarmStart => "warm_start",
            Self::FullRetrain => "full_retrain",
        }
    }
}

/// 可跨批次比较的指纹（从 `*_manifest.json` 读取，旧 manifest 缺字段时为空串）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fingerprint {
    pub encoder_version: String,
    pub total_dim: usize,
    pub rule_hash: String,
    pub content_hash: String,
}

/// 判定策略（纯函数，便于工具与测试复用）。
pub fn decide_policy(current: &Fingerprint, previous: &Fingerprint) -> RetrainPolicy {
    if current.encoder_version != previous.encoder_version || current.total_dim != previous.total_dim
    {
        return RetrainPolicy::FullRetrain;
    }
    // 旧 manifest 没有拆分指纹 → 保守按全量重训处理（不拿旧模型赌新环境）
    if previous.rule_hash.is_empty()
        || previous.content_hash.is_empty()
        || current.rule_hash != previous.rule_hash
    {
        return RetrainPolicy::FullRetrain;
    }
    if current.content_hash != previous.content_hash {
        return RetrainPolicy::WarmStart;
    }
    RetrainPolicy::Reuse
}

#[derive(Debug, Deserialize)]
struct StoredEncoder {
    version: String,
    total_dim: usize,
}

#[derive(Debug, Deserialize)]
struct StoredManifest {
    encoder: StoredEncoder,
    #[serde(default)]
    rule_hash: String,
    #[serde(default)]
    content_hash: String,
}

/// 读取既有 manifest 的指纹（字段缺失/文件损坏返回 None）。
pub fn read_fingerprint(path: &Path) -> Option<Fingerprint> {
    let raw = std::fs::read(path).ok()?;
    let stored: StoredManifest = serde_json::from_slice(&raw).ok()?;
    Some(Fingerprint {
        encoder_version: stored.encoder.version,
        total_dim: stored.encoder.total_dim,
        rule_hash: stored.rule_hash,
        content_hash: stored.content_hash,
    })
}

impl RunManifest {
    pub fn build(
        args: ManifestArgs,
        db_hash: String,
        rule_hash: String,
        content_hash: String,
        encoder_version: &'static str,
        total_dim: usize,
        mut shards: Vec<ShardStats>,
        embedding_hashes: std::collections::BTreeMap<String, String>,
    ) -> Self {
        let mut totals = ShardStats::default();
        for s in shards.iter() {
            totals.merge(s.clone());
        }
        // merge 会把 shard/file 区间字段也搬走语义外数据——totals 只保留计数字段
        totals.shard = 0;
        totals.file = String::new();
        totals.games_from = 0;
        totals.games_to = 0;

        let mut source_win_rates = HashMap::new();
        for (k, v) in &totals.source_pair {
            let rate = if v.games > 0 {
                v.wins0 as f64 / v.games as f64
            } else {
                0.0
            };
            source_win_rates.insert(k.clone(), rate);
        }
        let avg_turns = if totals.games_ok > 0 {
            totals.turns_sum as f64 / totals.games_ok as f64
        } else {
            0.0
        };
        shards.sort_by_key(|s| s.shard);
        Self {
            status: "complete",
            run_id: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
            encoder: ManifestEncoder {
                name: "StateEncoder",
                version: encoder_version,
                total_dim,
            },
            csv_schema: crate::recorder::CSV_SCHEMA_VERSION,
            engine_rev: git_rev(),
            db_hash,
            rule_hash,
            content_hash,
            embedding_hashes,
            totals,
            source_win_rates,
            avg_turns,
            shards,
            args,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv_hash_changes_with_content() {
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_ne!(fnv1a64(b"abc"), fnv1a64(b"abd"));
    }

    #[test]
    fn merge_counts_and_dedup_errors() {
        let mut a = ShardStats::default();
        a.games_ok = 2;
        a.wins0 = 1;
        a.error_details.push("boom".into());
        let mut b = ShardStats::default();
        b.games_ok = 1;
        b.engine_errors = 1;
        b.error_details.push("boom".into());
        b.error_details.push("bang".into());
        b.end_reasons.insert("max_turns".into(), 1);
        a.merge(b);
        assert_eq!(a.games_ok, 3);
        assert_eq!(a.engine_errors, 1);
        assert_eq!(a.error_details.len(), 2); // "boom" 去重
        assert_eq!(a.end_reasons["max_turns"], 1);
    }

    fn fp(encoder: &str, dim: usize, rule: &str, content: &str) -> Fingerprint {
        Fingerprint {
            encoder_version: encoder.into(),
            total_dim: dim,
            rule_hash: rule.into(),
            content_hash: content.into(),
        }
    }

    #[test]
    fn retrain_policy_splits_rules_from_content() {
        let base = fp("v8-3008-rust", 3008, "r1", "c1");
        assert_eq!(decide_policy(&base, &base), RetrainPolicy::Reuse);
        // 只加精灵/配装/改描述 → 内容变、规则不变 → warm-start
        assert_eq!(
            decide_policy(&fp("v8-3008-rust", 3008, "r1", "c2"), &base),
            RetrainPolicy::WarmStart
        );
        // 引擎源码/克制表/rules_rev 变 → 必须全量重训
        assert_eq!(
            decide_policy(&fp("v8-3008-rust", 3008, "r2", "c1"), &base),
            RetrainPolicy::FullRetrain
        );
        // 编码器维度变化 → 特征不可比 → 全量重训
        assert_eq!(
            decide_policy(&fp("v9-4096-rust", 4096, "r1", "c1"), &base),
            RetrainPolicy::FullRetrain
        );
        // 旧 manifest 没有拆分指纹 → 保守全量重训
        assert_eq!(
            decide_policy(&base, &fp("v8-3008-rust", 3008, "", "")),
            RetrainPolicy::FullRetrain
        );
    }

    #[test]
    fn fingerprint_round_trips_through_manifest_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.json");
        let body = serde_json::json!({
            "encoder": {"name": "StateEncoder", "version": "v8-3008-rust", "total_dim": 3008},
            "rule_hash": "abc",
            "content_hash": "def",
            "other": 1
        });
        std::fs::write(&path, serde_json::to_vec(&body).unwrap()).unwrap();
        let got = read_fingerprint(&path).expect("可解析");
        assert_eq!(got, fp("v8-3008-rust", 3008, "abc", "def"));

        // 旧 manifest（无拆分字段）→ 空串，策略侧判全量重训
        let old = dir.path().join("old.json");
        std::fs::write(
            &old,
            serde_json::to_vec(&serde_json::json!({
                "encoder": {"name": "StateEncoder", "version": "v7-336-rust", "total_dim": 336}
            }))
            .unwrap(),
        )
        .unwrap();
        let got = read_fingerprint(&old).expect("旧 manifest 可解析");
        assert!(got.rule_hash.is_empty() && got.content_hash.is_empty());
    }

    #[test]
    fn engine_source_hash_is_available_in_repo() {
        let h = engine_source_hash().expect("仓库内应能读取 battle-core/damage-core 源码");
        assert_eq!(h.len(), 16);
        assert_ne!(h, "0000000000000000");
    }
}
