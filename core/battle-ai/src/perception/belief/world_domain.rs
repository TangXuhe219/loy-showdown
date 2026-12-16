//! ADR-487 · 信念世界合法域宿主输入契约 `belief_domain/v1` 与热替换仓库。
//!
//! ## 当前实际实现效果
//! - **输入契约**（`belief_domain/v1`，纯 JSON，宿主注入）：原始形态数据（`form_uid` / 物种名 /
//!   六维种族值 / 属性 / 特性名 / 可学习技能名） + 技能完整规格（`BattleSkillSpec` 同形）；
//!   **不包含**引擎规则推导值（初始能量 / 能量上限 / 初始生命百分比）——这些由本模块在
//!   构建期经 `battle_core::abilities::TraitRegistry` 单点求得（L1-018，宿主禁止自算）。
//! - **构建**：`BeliefWorldDomain::from_input` 规范化组装 `BeliefWorldDomain`（纯函数，无 IO）；
//!   形态按输入顺序登记，同物种多形态时首个为 `by_species` 主形态（与 self-play 建库顺序
//!   同口径：`or_insert_with` 保留首个）；技能按名索引（同名后者覆盖前者，与既有建库口径一致）。
//! - **热替换仓库** `BeliefDomainStore`：语义同 `PriorStore`——解析/校验/构建全部成功后才
//!   原子替换；失败保留旧域且 generation 不递增；`snapshot()` 返回不可变 `Arc`。
//! - 本模块不读数据库/不读文件（宿主负责加载与注入，L1-013）；wasm / FFI 导出仅做薄包装。
//!
//! 合规：✅ L1-016 / L1-018 / L1-019；F12（纯构建函数）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use serde::{Deserialize, Serialize};

use battle_core::abilities::TraitRegistry;
use battle_core::models::battle_skill_spec::BattleSkillSpec;

use super::world_sampler::{BeliefWorldDomain, FormDomain, DOMAIN_VERSION_UNKNOWN};

/// 宿主输入契约版本（破坏性字段变化必须升版本，旧消费端拒绝）。
pub const BELIEF_DOMAIN_SCHEMA: &str = "belief_domain/v1";

/// 单个形态的原始输入（引擎规则推导值缺省，由构建期补全）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeliefDomainFormInput {
    pub form_uid: String,
    /// 物种名（与 `BattlePetSpec.name` 同空间）。
    pub species: String,
    /// 六维种族值 `[HP, 物攻, 魔攻, 物防, 魔防, 速度]`。
    pub base_stats: [i32; 6],
    #[serde(default)]
    pub types: Vec<String>,
    /// 该形态种族特性名（DB `pet_forms.trait_name`；None = 无特性）。
    #[serde(default)]
    pub trait_name: Option<String>,
    /// 特性候选分布（缺省 = `trait_name` 单元素；显式给出时原样使用）。
    #[serde(default)]
    pub trait_candidates: Vec<String>,
    /// 可学习技能名（有序；采样器按此顺序作为「学习面均匀」候选）。
    #[serde(default)]
    pub learnable_skills: Vec<String>,
}

/// 合法域宿主输入（`belief_domain/v1`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeliefDomainInput {
    /// 契约版本（缺省 / 空 = 按本版本解析；给出且不等于 `belief_domain/v1` 即拒绝）。
    #[serde(default)]
    pub schema: String,
    /// 域版本锚（db_hash / 构建标识；仅审计与报告用）。
    #[serde(default)]
    pub version: String,
    pub forms: Vec<BeliefDomainFormInput>,
    /// 技能完整规格（`BattleSkillSpec` JSON 形状：含 `id/name/power/type/...`）。
    pub skills: Vec<BattleSkillSpec>,
}

impl BeliefDomainInput {
    /// 解析 JSON 并校验契约版本（不构建域）。
    pub fn from_json(raw: &str) -> Result<Self, String> {
        let input: Self = serde_json::from_str(raw)
            .map_err(|e| format!("belief_domain_json_invalid: {e}"))?;
        if !input.schema.is_empty() && input.schema != BELIEF_DOMAIN_SCHEMA {
            return Err(format!(
                "belief_domain_schema_mismatch: {} (expected {})",
                input.schema, BELIEF_DOMAIN_SCHEMA
            ));
        }
        Ok(input)
    }
}

impl BeliefWorldDomain {
    /// 由宿主输入构建合法域（纯函数；引擎规则数值经 `TraitRegistry` 单点求得）。
    ///
    /// 失败条件：`form_uid` 为空 / `base_stats` 含负值 / 技能名为空。失败不产生半成品。
    pub fn from_input(input: &BeliefDomainInput) -> Result<Self, String> {
        let registry = TraitRegistry::default_registry();
        let mut forms = std::collections::BTreeMap::new();
        let mut by_species = std::collections::BTreeMap::new();
        for f in &input.forms {
            let uid = f.form_uid.trim();
            if uid.is_empty() {
                return Err("belief_domain_form_uid_empty".to_string());
            }
            let species = f.species.trim();
            if species.is_empty() {
                return Err(format!("belief_domain_species_empty: {uid}"));
            }
            if f.base_stats.iter().any(|v| *v < 0) {
                return Err(format!("belief_domain_base_stats_negative: {uid}"));
            }
            let trait_name = f
                .trait_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let trait_candidates: Vec<String> = if f.trait_candidates.is_empty() {
                trait_name.clone().into_iter().collect()
            } else {
                f.trait_candidates
                    .iter()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            };
            let initial_energy = registry.initial_energy_for(trait_name.as_deref());
            let energy_cap = registry.energy_cap_for(trait_name.as_deref());
            let initial_hp_percent = registry.initial_hp_percent_for(trait_name.as_deref());
            let form = FormDomain {
                form_uid: uid.to_string(),
                species: species.to_string(),
                base_stats: f.base_stats,
                types: f.types.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
                trait_name,
                trait_candidates,
                learnable_skills: f
                    .learnable_skills
                    .iter()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect(),
                initial_energy,
                energy_cap,
                initial_hp_percent,
            };
            by_species
                .entry(species.to_string())
                .or_insert_with(|| uid.to_string());
            forms.insert(uid.to_string(), form);
        }
        let mut skills = std::collections::BTreeMap::new();
        for s in &input.skills {
            let name = s.name.trim();
            if name.is_empty() {
                return Err("belief_domain_skill_name_empty".to_string());
            }
            let mut spec = s.clone();
            if spec.id.trim().is_empty() {
                spec.id = name.to_string();
            }
            specs_insert(&mut skills, name.to_string(), spec);
        }
        Ok(Self {
            version: if input.version.trim().is_empty() {
                DOMAIN_VERSION_UNKNOWN.to_string()
            } else {
                input.version.trim().to_string()
            },
            forms,
            by_species,
            skills,
        })
    }

    /// 解析 `belief_domain/v1` JSON 并构建（宿主注入单点入口）。
    pub fn from_json(raw: &str) -> Result<Self, String> {
        let input = BeliefDomainInput::from_json(raw)?;
        Self::from_input(&input)
    }
}

/// 独立函数避免借用检查干扰（`skills` 已声明为 BTreeMap）。
fn specs_insert(
    skills: &mut std::collections::BTreeMap<String, BattleSkillSpec>,
    name: String,
    spec: BattleSkillSpec,
) {
    skills.insert(name, spec);
}

/// 合法域热替换仓库（语义同 `PriorStore`：失败保留旧域，generation 单调递增）。
#[derive(Debug, Default)]
pub struct BeliefDomainStore {
    current: RwLock<Option<Arc<BeliefWorldDomain>>>,
    generation: AtomicU64,
}

impl BeliefDomainStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 进程级单例（FFI / WASM 各进程一份；与 PriorStore 同构）。
    pub fn global() -> &'static Self {
        static GLOBAL: OnceLock<BeliefDomainStore> = OnceLock::new();
        GLOBAL.get_or_init(Self::new)
    }

    /// 当前合法域快照（未安装过返回 None）。
    pub fn snapshot(&self) -> Option<Arc<BeliefWorldDomain>> {
        self.current.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 最近一次成功安装的序号；0 = 从未安装。
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// 卸载当前域（回到「无域」状态，调用方按 domain_missing 显式回退）。
    pub fn clear(&self) {
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// 从 `belief_domain/v1` JSON 安装：校验 + 构建全部成功后原子替换；
    /// 任何一步失败都不改动现状且 generation 不递增。
    pub fn install_json(&self, raw: &str) -> Result<u64, String> {
        let domain = BeliefWorldDomain::from_json(raw)?;
        Ok(self.install_domain(domain))
    }

    /// 从已构建的域安装；返回新 generation。
    pub fn install_domain(&self, domain: BeliefWorldDomain) -> u64 {
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(domain));
        generation
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill_json(name: &str) -> serde_json::Value {
        serde_json::json!({
            "id": name,
            "name": name,
            "power": 60,
            "type": "normal",
            "category": "physical",
            "priority": 0,
            "energy_cost": 1,
            "max_hits": null,
            "has_additional_effects": false,
            "transmission": 0,
            "has_burst": false,
            "counter_type": "none",
            "is_combo": false,
            "is_interrupt": false,
            "is_charge_skill": false,
            "is_swift": false,
            "is_common": false,
            "qiao_bian_scope": null,
            "self_cooldown": 0
        })
    }

    fn raw_json() -> String {
        serde_json::json!({
            "schema": BELIEF_DOMAIN_SCHEMA,
            "version": "test-db-v1",
            "forms": [
                {
                    "form_uid": "uid-cao",
                    "species": "草苗",
                    "base_stats": [60, 61, 62, 63, 64, 65],
                    "types": ["grass"],
                    "trait_name": "氧循环",
                    "learnable_skills": ["撞击", "飞叶快刀"]
                }
            ],
            "skills": [skill_json("撞击"), skill_json("飞叶快刀")]
        })
        .to_string()
    }

    #[test]
    fn from_json_builds_domain_with_engine_rule_values() {
        let domain = BeliefWorldDomain::from_json(&raw_json()).expect("合法输入");
        assert_eq!(domain.version, "test-db-v1");
        assert_eq!(domain.by_species.get("草苗").map(String::as_str), Some("uid-cao"));
        let form = domain.forms.get("uid-cao").expect("形态在域内");
        assert_eq!(form.base_stats, [60, 61, 62, 63, 64, 65]);
        assert_eq!(form.trait_name.as_deref(), Some("氧循环"));
        assert_eq!(form.trait_candidates, vec!["氧循环".to_string()]);
        assert_eq!(form.learnable_skills, vec!["撞击".to_string(), "飞叶快刀".to_string()]);
        // 初始能量 / 上限 / 生命% 经引擎 TraitRegistry 求得（与手写规则值不同源）。
        let registry = TraitRegistry::default_registry();
        assert_eq!(form.initial_energy, registry.initial_energy_for(Some("氧循环")));
        assert_eq!(form.energy_cap, registry.energy_cap_for(Some("氧循环")));
        assert_eq!(form.initial_hp_percent, registry.initial_hp_percent_for(Some("氧循环")));
        assert_eq!(domain.skills.len(), 2);
        assert!(domain.skills.contains_key("撞击"));
    }

    #[test]
    fn from_json_rejects_schema_mismatch_and_bad_forms() {
        let mut v: serde_json::Value = serde_json::from_str(&raw_json()).unwrap();
        v["schema"] = serde_json::json!("belief_domain/v0");
        let err = BeliefWorldDomain::from_json(&v.to_string()).unwrap_err();
        assert!(err.contains("schema_mismatch"), "err={err}");

        let mut v: serde_json::Value = serde_json::from_str(&raw_json()).unwrap();
        v["forms"][0]["base_stats"] = serde_json::json!([-1, 0, 0, 0, 0, 0]);
        let err = BeliefWorldDomain::from_json(&v.to_string()).unwrap_err();
        assert!(err.contains("base_stats_negative"), "err={err}");

        let err = BeliefWorldDomain::from_json("{not json").unwrap_err();
        assert!(err.contains("json_invalid"), "err={err}");
    }

    #[test]
    fn store_install_replace_clear_and_failure_keeps_old() {
        let store = BeliefDomainStore::new();
        assert_eq!(store.generation(), 0);
        assert!(store.snapshot().is_none());
        let g1 = store.install_json(&raw_json()).expect("安装成功");
        assert_eq!(g1, 1);
        assert_eq!(store.generation(), 1);
        let first = store.snapshot().expect("有域");
        assert_eq!(first.version, "test-db-v1");

        // 失败安装：旧域保持、generation 不递增。
        assert!(store.install_json("{bad").is_err());
        assert_eq!(store.generation(), 1);
        assert!(Arc::ptr_eq(&first, &store.snapshot().expect("旧域仍在")));

        // 替换：版本更新、generation 递增。
        let mut v: serde_json::Value = serde_json::from_str(&raw_json()).unwrap();
        v["version"] = serde_json::json!("test-db-v2");
        let g2 = store.install_json(&v.to_string()).expect("替换成功");
        assert_eq!(g2, 2);
        assert_eq!(store.snapshot().unwrap().version, "test-db-v2");

        store.clear();
        assert!(store.snapshot().is_none());
    }
}
