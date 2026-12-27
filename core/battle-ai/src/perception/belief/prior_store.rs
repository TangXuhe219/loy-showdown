//! 先验包热替换仓库（ADR-141）。
//!
//! 目标：先验更新（新赛季/新段位/新精灵）**不需要重启进程、不需要重训模型**。
//! 调用方在启动或收到新包时调用 [`PriorStore::install_json`]，之后所有消费点
//! 通过 [`PriorStore::snapshot`] 拿到最新快照；读侧全程无锁竞争（只克隆一个 Arc）。
//!
//! 关键不变量：
//! - **失败即无操作**：解析/校验失败时旧快照原样保留，generation 不递增；
//! - **快照不可变**：已发出的 `Arc<PriorSnapshot>` 永远自洽，不会被半更新污染；
//! - **可回滚**：保留上一份包即可用同一入口装回（generation 持续递增，便于审计）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use super::build_prior_db::BuildPriorDB;
use super::prior_bundle::{IssueSeverity, PriorBundle, ValidationIssue};

/// 安装失败原因（错误里携带全部校验问题，便于生成器定位）。
#[derive(Debug)]
pub enum PriorInstallError {
    Parse(Vec<ValidationIssue>),
    Validation(Vec<ValidationIssue>),
    Io(String),
    NoPath,
}

impl PriorInstallError {
    pub fn issues(&self) -> &[ValidationIssue] {
        match self {
            Self::Parse(v) | Self::Validation(v) => v,
            Self::Io(_) | Self::NoPath => &[],
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Parse(_) => "先验包解析失败".to_string(),
            Self::Validation(_) => "先验包校验失败".to_string(),
            Self::Io(e) => format!("先验包读取失败: {e}"),
            Self::NoPath => "未设置先验包路径（先调用 set_path）".to_string(),
        }
    }
}

impl std::fmt::Display for PriorInstallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message())?;
        for issue in self.issues() {
            write!(
                f,
                " [{:?}] {}: {}",
                issue.severity, issue.code, issue.message
            )?;
        }
        Ok(())
    }
}

impl std::error::Error for PriorInstallError {}

/// 一次成功安装的不可变快照。
#[derive(Debug)]
pub struct PriorSnapshot {
    pub bundle: Arc<PriorBundle>,
    /// 物化后的旧消费面（`BuildPriorDB`），避免每个调用点重复做回退计算。
    pub legacy: Arc<BuildPriorDB>,
    /// 单调递增安装序号（回滚/审计用；wasm 侧没有墙钟时只看它）。
    pub generation: u64,
    pub source: String,
    /// 安装时刻（native 才有效；wasm 恒 0）。
    pub installed_epoch_ms: u64,
}

/// 一次成功的「使用率先验表」热替换快照（`usage_priors.json`，ADR-093/ADR-534）。
///
/// 与 [`PriorSnapshot`]（完整信念先验包 `prior_bundle/v2`，ADR-141）**分槽**：
/// 先验表只提供技能使用率 / 血脉 / 性格 / 天分占比 / 先验组合，供 `BuildPriorDB::current()` 消费；
/// 优先级 = 完整先验包 > 热更先验表 > 内嵌使用率表，互不覆盖（失败保留旧表）。
#[derive(Debug)]
pub struct UsagePriorSnapshot {
    /// 物化后的先验表（`BuildPriorDB::from_usage_json` 解析 + 组合合成结果）。
    pub db: Arc<BuildPriorDB>,
    /// 单调递增安装序号（独立于先验包 generation，审计用）。
    pub generation: u64,
    pub source: String,
}

/// 全局先验仓库。
#[derive(Debug, Default)]
pub struct PriorStore {
    current: RwLock<Option<Arc<PriorSnapshot>>>,
    generation: AtomicU64,
    /// 使用率先验表热替换槽，与 `current`（完整先验包）分槽。
    usage: RwLock<Option<Arc<UsagePriorSnapshot>>>,
    usage_generation: AtomicU64,
    #[cfg(not(target_arch = "wasm32"))]
    path: RwLock<Option<std::path::PathBuf>>,
}

impl PriorStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 进程级单例（FFI/WASM/自对弈共用同一份热更新状态）。
    pub fn global() -> &'static Self {
        static GLOBAL: OnceLock<PriorStore> = OnceLock::new();
        GLOBAL.get_or_init(Self::new)
    }

    /// 当前快照（未安装过先验包时返回 None，调用方回退内嵌使用率先验表）。
    pub fn snapshot(&self) -> Option<Arc<PriorSnapshot>> {
        self.current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// 最近一次成功安装的序号；0 = 从未安装。
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// 卸载当前先验包与使用率先验表（回到内嵌口径）。各 generation 不重置，保持审计连续性。
    pub fn clear(&self) {
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = None;
        *self.usage.write().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// 从 JSON 安装「使用率先验表」（`usage_priors.json` 形状，ADR-093/ADR-534）。
    ///
    /// 实际实现效果：解析 + 校验（`species` 非空且含有效技能使用率）→ 原子替换
    /// 使用率表槽快照，返回单调递增安装序号；解析失败或空表返回错误并**保留旧表**
    /// （不递增 generation）。与 [`Self::install_json`]（完整先验包 `prior_bundle/v2`）
    /// 分槽，互不覆盖；`BuildPriorDB::current()` 按「先验包 > 热更先验表 > 内嵌表」取值。
    pub fn install_usage_priors_json(
        &self,
        raw: &str,
        source: impl Into<String>,
    ) -> Result<u64, PriorInstallError> {
        let db = BuildPriorDB::from_usage_json(raw).ok_or_else(|| {
            PriorInstallError::Parse(vec![ValidationIssue {
                severity: IssueSeverity::Error,
                code: "parse",
                message: "先验表 JSON 解析失败或 species 为空".to_string(),
            }])
        })?;
        let generation = self.usage_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let snapshot = Arc::new(UsagePriorSnapshot {
            db: Arc::new(db),
            generation,
            source: source.into(),
        });
        *self.usage.write().unwrap_or_else(|e| e.into_inner()) = Some(snapshot);
        Ok(generation)
    }

    /// 当前热更使用率先验表快照（从未安装返回 None，调用方回退内嵌表）。
    pub fn usage_snapshot(&self) -> Option<Arc<UsagePriorSnapshot>> {
        self.usage.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 使用率先验表最近一次成功安装的序号；0 = 从未安装。
    pub fn usage_generation(&self) -> u64 {
        self.usage_generation.load(Ordering::SeqCst)
    }

    /// 从 JSON 安装。先完成解析、校验、物化，再原子替换；任何一步失败都不改动现状。
    pub fn install_json(
        &self,
        raw: &str,
        source: impl Into<String>,
    ) -> Result<u64, PriorInstallError> {
        let bundle = PriorBundle::from_json(raw).map_err(PriorInstallError::Parse)?;
        self.install_bundle(bundle, source)
    }

    /// 从已解析的包安装（供宿主侧先做外部校验再注入）。
    pub fn install_bundle(
        &self,
        bundle: PriorBundle,
        source: impl Into<String>,
    ) -> Result<u64, PriorInstallError> {
        let issues = bundle.validate();
        if issues
            .iter()
            .any(|i| matches!(i.severity, IssueSeverity::Error))
        {
            return Err(PriorInstallError::Validation(issues));
        }
        // 物化在替换之前完成：即使这里 panic，也不会留下半更新状态。
        let legacy = Arc::new(bundle.to_build_prior_db());
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let snapshot = Arc::new(PriorSnapshot {
            bundle: Arc::new(bundle),
            legacy,
            generation,
            source: source.into(),
            installed_epoch_ms: now_epoch_ms(),
        });
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = Some(snapshot);
        Ok(generation)
    }

    /// 绑定先验包文件路径（供 [`Self::reload`] 使用）。
    #[cfg(not(target_arch = "wasm32"))]
    pub fn set_path(&self, path: impl Into<std::path::PathBuf>) {
        *self.path.write().unwrap_or_else(|e| e.into_inner()) = Some(path.into());
    }

    /// 重新读取已绑定路径并安装（文件更新 → 一次调用完成热替换）。
    ///
    /// 失败语义：保留当前快照，返回错误；调用方可继续用旧包运行。
    #[cfg(not(target_arch = "wasm32"))]
    pub fn reload(&self) -> Result<u64, PriorInstallError> {
        let path = self
            .path
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or(PriorInstallError::NoPath)?;
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| PriorInstallError::Io(format!("{}: {e}", path.display())))?;
        self.install_json(&raw, format!("file:{}", path.display()))
    }
}

fn now_epoch_ms() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }
    #[cfg(target_arch = "wasm32")]
    {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle_json(version: &str, species: &str, share: f64) -> String {
        serde_json::json!({
            "schema_version": version,
            "generated_at": "2026-10-18T00:00:00Z",
            "shrinkage_k": 20.0,
            "min_species_samples": 30,
            "global": {"n": 100, "members": 1, "skill_share": {"通用": 0.5}},
            "species": {
                species: {
                    "n": 50, "usage_share": 1.0,
                    "skill_share": {"通用": share}
                }
            }
        })
        .to_string()
    }

    #[test]
    fn install_swaps_atomically_and_materializes_legacy() {
        let store = PriorStore::new();
        assert!(store.snapshot().is_none());
        assert_eq!(store.generation(), 0);

        let gen = store
            .install_json(&bundle_json(super::super::prior_bundle::SCHEMA_VERSION, "甲", 0.8), "test")
            .expect("首次安装");
        assert_eq!(gen, 1);
        let snap = store.snapshot().expect("快照存在");
        assert_eq!(snap.generation, 1);
        assert_eq!(snap.source, "test");
        // 物化值 = 全局 0.5 与物种 0.8 按 n=50 / k=20 收缩：
        // (50*0.8 + 20*0.5) / 70 = 0.7142857
        assert!((snap.legacy.skill_share_for("甲", "通用").unwrap() - 50.0 / 70.0).abs() < 1e-9);
    }

    #[test]
    fn failed_install_keeps_previous_snapshot() {
        let store = PriorStore::new();
        let v1 = bundle_json(super::super::prior_bundle::SCHEMA_VERSION, "甲", 0.8);
        store.install_json(&v1, "v1").unwrap();
        let before = store.snapshot().unwrap();

        let bad_version = bundle_json("prior_bundle/v0", "甲", 0.1);
        let err = store.install_json(&bad_version, "bad").unwrap_err();
        assert!(matches!(err, PriorInstallError::Parse(_)));

        let after = store.snapshot().unwrap();
        assert_eq!(after.generation, before.generation, "失败不得递增");
        assert!(Arc::ptr_eq(&before, &after), "快照必须原样保留");

        let bad_share = bundle_json(super::super::prior_bundle::SCHEMA_VERSION, "甲", 1.5);
        assert!(store.install_json(&bad_share, "bad").is_err());
        assert_eq!(store.snapshot().unwrap().generation, 1);
    }

    #[test]
    fn generation_is_monotonic_across_clear_and_reinstall() {
        let store = PriorStore::new();
        let v = bundle_json(super::super::prior_bundle::SCHEMA_VERSION, "甲", 0.8);
        store.install_json(&v, "a").unwrap();
        store.clear();
        assert!(store.snapshot().is_none());
        let gen = store.install_json(&v, "b").unwrap();
        assert_eq!(gen, 2, "generation 不因 clear 重置");
        assert_eq!(store.generation(), 2);
    }

    #[test]
    fn concurrent_readers_never_observe_partial_state() {
        let store = Arc::new(PriorStore::new());
        let v1 = bundle_json(super::super::prior_bundle::SCHEMA_VERSION, "甲", 0.8);
        let v2 = bundle_json(super::super::prior_bundle::SCHEMA_VERSION, "乙", 0.6);
        store.install_json(&v1, "seed").unwrap();

        let mut handles = Vec::new();
        for _ in 0..4 {
            let s = Arc::clone(&store);
            handles.push(std::thread::spawn(move || {
                for _ in 0..500 {
                    let snap = s.snapshot().expect("安装后不得为空");
                    // 任一快照内部必须自洽：legacy 与 bundle 同代且非空
                    assert!(snap.generation >= 1);
                    assert!(!snap.bundle.species.is_empty());
                    assert!(!snap.legacy.skill_share.is_empty());
                }
            }));
        }
        let writer = {
            let s = Arc::clone(&store);
            std::thread::spawn(move || {
                for i in 0..100 {
                    let body = if i % 2 == 0 { &v1 } else { &v2 };
                    s.install_json(body, "race").unwrap();
                }
            })
        };
        writer.join().unwrap();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(store.generation(), 101);
    }

    // ── ADR-534：使用率先验表（usage_priors.json）热替换槽 ──

    fn usage_priors_json(name: &str, share: f64) -> String {
        serde_json::json!({
            "schema_version": 1,
            "generated_at": "2026-12-25T00:00:00Z",
            "source": "test",
            "semantics": "test",
            "species": {
                name: {
                    "form_uid": "u1",
                    "skills": [{"name": "通用", "share": share}],
                    "bloodlines": [{"name": "草", "share": 0.9}]
                }
            }
        })
        .to_string()
    }

    #[test]
    fn usage_priors_install_swaps_atomically_and_keeps_bundle_slot() {
        let store = PriorStore::new();
        assert!(store.usage_snapshot().is_none());
        assert_eq!(store.usage_generation(), 0);
        let gen = store
            .install_usage_priors_json(&usage_priors_json("甲", 0.8), "test")
            .expect("先验表安装成功");
        assert_eq!(gen, 1);
        let snap = store.usage_snapshot().expect("先验表快照存在");
        assert_eq!(snap.generation, 1);
        assert_eq!(snap.source, "test");
        assert!((snap.db.skill_share_for("甲", "通用").unwrap() - 0.8).abs() < 1e-9);
        // 分槽：先验包槽不受影响
        assert!(store.snapshot().is_none());
        assert_eq!(store.generation(), 0);
    }

    #[test]
    fn usage_priors_failed_install_keeps_previous_and_generation() {
        let store = PriorStore::new();
        store
            .install_usage_priors_json(&usage_priors_json("甲", 0.8), "v1")
            .unwrap();
        let before = store.usage_snapshot().unwrap();
        assert!(store.install_usage_priors_json("{bad", "bad").is_err());
        assert!(store.install_usage_priors_json(r#"{"species":{}}"#, "empty").is_err());
        let after = store.usage_snapshot().unwrap();
        assert_eq!(after.generation, before.generation, "失败不得递增");
        assert!(Arc::ptr_eq(&before, &after), "旧先验表必须原样保留");
        assert_eq!(store.usage_generation(), 1);
    }

    #[test]
    fn usage_priors_clear_and_reinstall_keeps_generation_monotonic() {
        let store = PriorStore::new();
        store
            .install_usage_priors_json(&usage_priors_json("甲", 0.8), "a")
            .unwrap();
        store.clear();
        assert!(store.usage_snapshot().is_none(), "clear 回到内嵌表");
        let gen = store
            .install_usage_priors_json(&usage_priors_json("乙", 0.6), "b")
            .unwrap();
        assert_eq!(gen, 2, "usage generation 不因 clear 重置");
    }
}
