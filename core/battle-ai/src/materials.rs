//! 规范化效果材料（ADR-071 D5 · LLM 消费层派生资产）。
//!
//! ## 定位与派生链（单向）
//! 官方文本（引擎语义真源，CORR-BATTLE-003）→ **引擎实现** → 本材料（实现的
//! 结构化转述）。材料是 LLM 消费层的**派生物**，不是新的语义真源；与实现冲突
//! 时以引擎实测为准并当场修材料（ADR-071 D5 内容标准）。
//!
//! ## 实际实现效果
//! - [`trait_materials_map`]：特性名 → 实现级描述（触发/结算/数值/持续/叠加
//!   微结构），`include_str!` 随包内嵌、`OnceLock` 缓存（冷路径，F12 零运行时
//!   依赖）；消费方 = [`crate::llm_context::build_context`]（自动合并，请求侧
//!   覆盖物优先——宿主可临时扩展）。
//! - **锁定测试**（防漂移三闸）：①材料键 ⊆ `TraitRegistry` 注册名（注册表
//!   改名/删除 → 测试红，强制同步）；②条目数下限（批量删条 → 红）；③每条
//!   text 非空 + anchors 非空（空壳条目 → 红）。
//! - 白板特性如实标注「白板：注册但无行为实现」——诚实未知优于看似正确的泛述
//!   （L1-019 / 用户 B② 裁定：官方文本不入 LLM 上下文）。
//!
//! ## 维护纪律
//! 修改特性实现（行为/数值/相位）或注册表改名时，**同批**更新
//! `materials/trait_materials.json` 对应条目并让锁定测试通过；条目批改递增
//! [`MATERIAL_REV`]。

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::Deserialize;

/// 材料资产版本（条目批改时递增；进 provenance 叙述）。
pub const MATERIAL_REV: &str = "2026-10-23-r3";

/// 单条材料：实现级描述 + 锚点（文件名 + 关键钩子/方法名，无行号）。
#[derive(Debug, Clone, Deserialize)]
pub struct TraitMaterialEntry {
    pub text: String,
    #[serde(default)]
    pub anchors: Vec<String>,
}

static TRAIT_MATERIALS_JSON: &str = include_str!("materials/trait_materials.json");

/// 名词材料（S2 名词面）：**机器生成**自 `assets/seed_data/term_glossaries.json`
/// （category ∈ status/mechanic 且 is_real_term=1，Bwiki 对账校准链
/// `check_term_glossary_bwiki.py` 防漂移）——重新生成用脚本，勿手改本文件。
/// 来源 = 词库官方/自定义释义（CORR-BATTLE-005 语义真源），非实现级转述；
/// 与实现冲突时以引擎实测为准并回修词库。
static NOUN_MATERIALS_JSON: &str = include_str!("materials/noun_materials.json");

/// 技能效果材料（S2 技能面）：与特性材料同派生链（实现 → 材料），
/// 键 = 技能名（与 `SkillEffectRegistry` 注册名同源），锁定测试闸同款。
static SKILL_MATERIALS_JSON: &str = include_str!("materials/skill_materials.json");

fn cache() -> &'static BTreeMap<String, TraitMaterialEntry> {
    static CACHE: OnceLock<BTreeMap<String, TraitMaterialEntry>> = OnceLock::new();
    CACHE.get_or_init(|| {
        serde_json::from_str(TRAIT_MATERIALS_JSON).expect("materials/trait_materials.json 解析失败")
    })
}

fn noun_cache() -> &'static BTreeMap<String, TraitMaterialEntry> {
    static CACHE: OnceLock<BTreeMap<String, TraitMaterialEntry>> = OnceLock::new();
    CACHE.get_or_init(|| {
        serde_json::from_str(NOUN_MATERIALS_JSON).expect("materials/noun_materials.json 解析失败")
    })
}

fn skill_cache() -> &'static BTreeMap<String, TraitMaterialEntry> {
    static CACHE: OnceLock<BTreeMap<String, TraitMaterialEntry>> = OnceLock::new();
    CACHE.get_or_init(|| {
        serde_json::from_str(SKILL_MATERIALS_JSON).expect("materials/skill_materials.json 解析失败")
    })
}

/// 特性材料表（名 → 实现级描述；BTreeMap 保序确定性）。
pub fn trait_materials_map() -> BTreeMap<String, String> {
    cache()
        .iter()
        .map(|(k, v)| (k.clone(), v.text.clone()))
        .collect()
}

/// 名词材料表（term → 释义；战斗相关 status/mechanic 子集）。
pub fn noun_materials_map() -> BTreeMap<String, String> {
    noun_cache()
        .iter()
        .map(|(k, v)| (k.clone(), v.text.clone()))
        .collect()
}

/// 技能效果材料表（技能名 → 实现级描述）。
pub fn skill_materials_map() -> BTreeMap<String, String> {
    skill_cache()
        .iter()
        .map(|(k, v)| (k.clone(), v.text.clone()))
        .collect()
}

/// 已收录条目数（观测/测试用）。
pub fn trait_material_count() -> usize {
    cache().len()
}

/// 名词材料条目数。
pub fn noun_material_count() -> usize {
    noun_cache().len()
}

/// 技能效果材料条目数。
pub fn skill_material_count() -> usize {
    skill_cache().len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// 锁定闸①：材料键必须全部是注册表内的特性名（改名/删除/孤儿条目 → 红）。
    #[test]
    fn keys_are_registered_traits() {
        let registry = battle_core::abilities::TraitRegistry::default_registry();
        let names: HashSet<String> = registry
            .registered_names()
            .into_iter()
            .map(|s| s.to_string())
            .collect();
        let orphans: Vec<&String> = cache().keys().filter(|k| !names.contains(*k)).collect();
        assert!(
            orphans.is_empty(),
            "材料键未在特性注册表命中（改名或孤儿条目）: {orphans:?}"
        );
    }

    /// 锁定闸②：条目数下限（注册表规模 × 材料覆盖下限；批量删条 → 红）。
    ///
    /// 2026-10-28（ADR-206 B6 遗留收口）：S5 爆料批新增 11 条特性（注册表 242 → 253），
    /// 材料文本尚未补齐——按「登记即债、闸值不静默降」处理：
    /// - 注册表数**显式**改为 253（变更必须有人审，这是闸的本意）；
    /// - 覆盖下限保持 S2 的 240 条不变（不因新增特性而放宽已有覆盖）；
    /// - 11 条缺口登记为 `DBT-DATA-058`（收敛路径 = S5 实装后按 pak 真值补材料）。
    ///
    /// 2026-11-11：`42041b568` 把 5 条种子特性正式注册进引擎（吐水 / 圣龙的心愿 /
    /// 深层侵蚀 / 烈冰钻 / 圣龙的守护），注册表 253 → **258**、未覆盖 11 → **16**。
    /// 按同一口径显式重定闸值（258 / ≤16），并把新增的 5 条并入 `DBT-DATA-058`
    /// （不新建重复债条）。**收敛后应把上限收紧到 0 并删除该债条。**
    ///
    /// 2026-12-26：外部审计批 PR #484 内联注册「幸福铃音」（官方 SKILL_CONF 200339：
    /// 霞光梦境时回合末敌方 +3 层寄生），注册表 258 → **259**；材料条目同日按数据提取文本补齐，
    /// 未覆盖数不变（上限 16 不放宽）。
    #[test]
    fn coverage_floor() {
        let registered = battle_core::abilities::TraitRegistry::default_registry()
            .registered_names()
            .len();
        assert_eq!(
            registered, 259,
            "注册表规模变化需同步材料覆盖目标与闸值（现 259 = 253 + 2026-11-07 注册的 5 条 + 2026-12-26 #484 注册的幸福铃音；见 DBT-DATA-058）"
        );
        assert!(
            trait_material_count() >= 240,
            "特性材料覆盖 {} < 240，S2 全量目标回退",
            trait_material_count()
        );
        // 16 条未覆盖（DBT-DATA-058）：缺口既不允许扩大，也不许装看不见。
        let uncovered = registered.saturating_sub(trait_material_count());
        assert!(
            uncovered <= 16,
            "未覆盖特性 {uncovered} 条 > 16（DBT-DATA-058 上限），说明又新增了无材料特性且未登记"
        );
    }

    /// 锁定闸③：每条材料 text 非空 + anchors 非空（空壳条目 → 红）。
    #[test]
    fn entries_are_non_empty() {
        let bad: Vec<&String> = cache()
            .iter()
            .filter(|(_, v)| v.text.trim().is_empty() || v.anchors.is_empty())
            .map(|(k, _)| k)
            .collect();
        assert!(bad.is_empty(), "空壳材料条目（缺 text 或 anchors）: {bad:?}");
    }

    /// 名词材料：战斗相关子集覆盖下限 + 空壳检查（源 = 词库 Bwiki 对账链）。
    #[test]
    fn noun_materials_sane() {
        assert!(
            noun_material_count() >= 70,
            "名词材料 {0} < 70，词库接线回退",
            noun_material_count()
        );
        let bad: Vec<&String> = noun_cache()
            .iter()
            .filter(|(_, v)| v.text.trim().is_empty() || v.anchors.is_empty())
            .map(|(k, _)| k)
            .collect();
        assert!(bad.is_empty(), "空壳名词条目: {bad:?}");
    }

    /// 技能材料锁定闸（S2 技能面）：键 ⊆ SkillEffectRegistry 注册名 + 覆盖下限 + 空壳检查。
    #[test]
    fn skill_materials_lock() {
        let registry = battle_core::abilities::SkillEffectRegistry::default_registry();
        let names: HashSet<String> = registry
            .registered_names()
            .into_iter()
            .map(|s| s.to_string())
            .collect();
        let orphans: Vec<&String> = skill_cache()
            .keys()
            .filter(|k| !names.contains(*k))
            .collect();
        assert!(
            orphans.is_empty(),
            "技能材料键未在效果注册表命中: {orphans:?}"
        );
        assert!(
            skill_material_count() >= 400,
            "技能材料覆盖 {} < 400，技能面全量目标回退",
            skill_material_count()
        );
        let bad: Vec<&String> = skill_cache()
            .iter()
            .filter(|(_, v)| v.text.trim().is_empty() || v.anchors.is_empty())
            .map(|(k, _)| k)
            .collect();
        assert!(bad.is_empty(), "空壳技能材料条目: {bad:?}");
    }
}
