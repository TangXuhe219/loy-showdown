use std::collections::HashMap;

use crate::rng::SimpleRng;

/// 一次配置观测：某精灵携带的技能/血脉/共鸣（来自天梯对局或助手残缺数据）。
#[derive(Debug, Clone)]
pub struct BuildObservation {
    /// 精灵种类 ID（species_id，非形态 form_id 的聚合键）。
    pub species_id: String,
    /// 技能 ID 列表（通常 4 个，顺序无关）。
    pub skills: Vec<String>,
    /// 血脉类型（未知/未观测为 None）。
    pub bloodline: Option<String>,
    /// 共鸣魔法类型（未知/未观测为 None）。
    pub resonance: Option<String>,
}

impl BuildObservation {
    pub fn new(
        species_id: String,
        skills: Vec<String>,
        bloodline: Option<String>,
        resonance: Option<String>,
    ) -> Self {
        Self {
            species_id,
            skills,
            bloodline,
            resonance,
        }
    }
}

/// 配置先验条目：一种精灵的一种常见配置 + 概率。
#[derive(Debug, Clone)]
pub struct BuildPriorEntry {
    /// 技能 ID 列表（Top-K 常见配置，通常 4 个）。
    pub skills: Vec<String>,
    /// 血脉类型（该配置的血脉，可能 None）。
    pub bloodline: Option<String>,
    /// 共鸣魔法类型（可能 None）。
    pub resonance: Option<String>,
    /// P(build | species)，归一化概率（同一物种内求和为 1）。
    pub probability: f64,
}

impl BuildPriorEntry {
    pub fn new(
        skills: Vec<String>,
        bloodline: Option<String>,
        resonance: Option<String>,
        probability: f64,
    ) -> Self {
        Self {
            skills,
            bloodline,
            resonance,
            probability,
        }
    }
}

/// 配置先验数据库（ADR-014 3b-offline 最小集）。
///
/// 与设计文档 §6.2 [BuildPriorDB] 对齐：
/// - [skill_priors]：species_id → Top-K 常见配置（概率降序，覆盖 ~80% 概率）
/// - [bloodline_priors]：species_id → 血脉 → P(bloodline | species)
/// - [resonance_priors]：共鸣类型 → P(resonance)（队伍级，MVP 用全局分布）
/// - [species_usage]：species_id → 观测次数（天梯使用率，候选池采样权重）
#[derive(Debug, Clone)]
pub struct BuildPriorDB {
    /// P(skills | species)：species_id → Top-K 配置（概率降序）。
    pub skill_priors: HashMap<String, Vec<BuildPriorEntry>>,
    /// P(bloodline | species)。
    pub bloodline_priors: HashMap<String, HashMap<String, f64>>,
    /// P(resonance)：全局共鸣魔法分布（MVP，队伍级先验留待数据量）。
    pub resonance_priors: HashMap<String, f64>,
    /// species_id → 观测次数（天梯使用率，候选池采样权重）。
    pub species_usage: HashMap<String, u32>,
    /// P(skill | species)：技能携带率边缘分布（ADR-093 五批——对手动作加权用；
    /// wiki 先验为源数据无近似，观测聚合按携带次数/观测数）。
    pub skill_share: HashMap<String, HashMap<String, f64>>,
}

impl BuildPriorDB {
    /// wiki 培养参考先验表（内嵌，`tools/export_build_priors.py` 从
    /// assets/seed_data/training_reference.json 派生；ADR-093 五批）。
    pub const WIKI_JSON: &str = include_str!("../../data/wiki_build_priors.json");

    pub fn new(
        skill_priors: HashMap<String, Vec<BuildPriorEntry>>,
        bloodline_priors: HashMap<String, HashMap<String, f64>>,
        resonance_priors: HashMap<String, f64>,
        species_usage: HashMap<String, u32>,
    ) -> Self {
        Self {
            skill_priors,
            bloodline_priors,
            resonance_priors,
            species_usage,
            skill_share: HashMap::new(),
        }
    }

    /// 从内嵌 wiki 先验表构建（解析失败/空表返回 None——调用方回退无先验口径）。
    pub fn from_wiki() -> Option<Self> {
        Self::from_wiki_json(Self::WIKI_JSON)
    }

    /// 进程级缓存的 wiki 先验（ADR-122 P1-1，2026-10-15）：内嵌 JSON 只解析一次，
    /// 多次查询零解析开销（军师标注/对手采样共用，L2-011 禁重复实现解析）。
    pub fn cached_wiki() -> Option<&'static Self> {
        static CACHED: std::sync::OnceLock<Option<BuildPriorDB>> = std::sync::OnceLock::new();
        CACHED.get_or_init(Self::from_wiki).as_ref()
    }

    /// 当前生效的先验（ADR-141 热更新优先，其次内嵌 wiki）。
    ///
    /// 实际实现效果：`PriorStore` 安装过先验包时返回该包的物化表（逐级收缩后的
    /// 有效值，含新赛季/新段位数据）；未安装时回退内嵌 wiki；两者都缺失返回 None。
    pub fn current() -> Option<std::sync::Arc<Self>> {
        if let Some(snapshot) = super::prior_store::PriorStore::global().snapshot() {
            return Some(snapshot.legacy.clone());
        }
        static WIKI_ARC: std::sync::OnceLock<Option<std::sync::Arc<BuildPriorDB>>> =
            std::sync::OnceLock::new();
        WIKI_ARC
            .get_or_init(|| Self::from_wiki().map(std::sync::Arc::new))
            .clone()
    }

    /// 从 wiki 先验表 JSON 构建。
    ///
    /// 实际实现效果：
    /// - `skill_share` / `bloodline_priors` = 源数据携带率/占比（无近似）；
    /// - `skill_priors` 组合 = **独立伯努利伪观测合成**（每物种 64 次、至多 4 技、
    ///   种子由物种名确定性派生）——联合分布为独立近似（L1-019，见 DBT-DATA-024）；
    /// - `species_usage` = 10000（快照样本池，供候选池权重量纲一致）。
    pub fn from_wiki_json(raw: &str) -> Option<Self> {
        let root: serde_json::Value = serde_json::from_str(raw).ok()?;
        let species = root.get("species")?.as_object()?;
        let mut skill_priors: HashMap<String, Vec<BuildPriorEntry>> = HashMap::new();
        let mut bloodline_priors: HashMap<String, HashMap<String, f64>> = HashMap::new();
        let mut species_usage: HashMap<String, u32> = HashMap::new();
        let mut skill_share: HashMap<String, HashMap<String, f64>> = HashMap::new();

        for (name, rec) in species {
            let mut shares: Vec<(String, f64)> = Vec::new();
            if let Some(arr) = rec.get("skills").and_then(|v| v.as_array()) {
                for item in arr {
                    if let (Some(n), Some(s)) = (
                        item.get("name").and_then(|v| v.as_str()),
                        item.get("share").and_then(|v| v.as_f64()),
                    ) {
                        shares.push((n.to_string(), s));
                    }
                }
            }
            if shares.is_empty() {
                continue;
            }
            // 组合先验：确定性伪观测合成（独立伯努利近似联合——L1-019）。
            // `| 1` 必须保留：这条随机流决定先验库的伪观测计数（由入库的使用率数据在加载时
            // 合成）。`from_seed` 逐位保留种子后奇数种子的流不变；去掉 `| 1` 会让偶数哈希的
            // 条目换流、先验库跟着变——RNG 修复不该波及先验数据。
            let seed = name
                .bytes()
                .fold(0u32, |a, b| a.wrapping_mul(31).wrapping_add(b as u32));
            let mut rng = SimpleRng::from_seed(seed | 1);
            let mut counts: HashMap<String, u32> = HashMap::new();
            for _ in 0..64 {
                let mut picked: Vec<String> = Vec::new();
                for (skill, share) in &shares {
                    if picked.len() >= 4 {
                        break;
                    }
                    if rng.next_f64() < *share {
                        picked.push(skill.clone());
                    }
                }
                if picked.is_empty() {
                    // 全未命中 → 保底最高携带技（防空配置）
                    picked.push(shares[0].0.clone());
                }
                picked.sort();
                *counts.entry(picked.join("|")).or_insert(0) += 1;
            }
            let total: u32 = counts.values().sum();
            let mut entries: Vec<BuildPriorEntry> = counts
                .iter()
                .map(|(sig, c)| {
                    let skills = sig.split('|').map(|s| s.to_string()).collect();
                    BuildPriorEntry::new(skills, None, None, *c as f64 / total as f64)
                })
                .collect();
            entries.sort_by(|a, b| {
                b.probability
                    .partial_cmp(&a.probability)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    // counts 为 HashMap；等概率时按技能顺序全序 tie-break，保证截断确定
                    // （同 prior_bundle::blend_builds 口径）。
                    .then_with(|| a.skills.cmp(&b.skills))
            });
            entries.truncate(5);
            skill_priors.insert(name.clone(), entries);

            let mut bl: HashMap<String, f64> = HashMap::new();
            if let Some(arr) = rec.get("bloodlines").and_then(|v| v.as_array()) {
                for item in arr {
                    if let (Some(n), Some(s)) = (
                        item.get("name").and_then(|v| v.as_str()),
                        item.get("share").and_then(|v| v.as_f64()),
                    ) {
                        bl.insert(n.to_string(), s);
                    }
                }
            }
            if !bl.is_empty() {
                bloodline_priors.insert(name.clone(), bl);
            }
            skill_share.insert(name.clone(), shares.into_iter().collect());
            species_usage.insert(name.clone(), 10000);
        }
        if skill_share.is_empty() {
            return None;
        }
        Some(Self {
            skill_priors,
            bloodline_priors,
            resonance_priors: HashMap::new(),
            species_usage,
            skill_share,
        })
    }

    /// P(skill | species) 携带率（wiki/观测边缘；无数据 None）。
    pub fn skill_share_for(&self, species_id: &str, skill_name: &str) -> Option<f64> {
        self.skill_share
            .get(species_id)?
            .get(skill_name)
            .copied()
    }

    /// 从观测记录聚合先验。
    ///
    /// 实际实现效果：
    /// - 技能组合按「去重排序后的技能签名」计数（顺序无关）
    /// - 每物种归一化后取 Top-[top_k]（默认 10，覆盖常见配置）
    /// - 血脉 / 共鸣按频率归一化
    /// - 样本不足的物种（< [min_samples]）不入库（防噪声先验）
    pub fn from_observations(
        observations: &[BuildObservation],
        top_k: usize,
        min_samples: u32,
    ) -> Self {
        // 技能组合计数：species_id → skill_signature → count
        let mut skill_counts: HashMap<String, HashMap<String, u32>> = HashMap::new();
        let mut skill_set_by_id: HashMap<String, HashMap<String, Vec<String>>> = HashMap::new();
        let mut bloodline_counts: HashMap<String, HashMap<String, u32>> = HashMap::new();
        let mut resonance_counts: HashMap<String, u32> = HashMap::new();
        let mut usage_counts: HashMap<String, u32> = HashMap::new();

        for obs in observations {
            let species = &obs.species_id;
            *usage_counts.entry(species.clone()).or_insert(0) += 1;

            let mut skills = obs.skills.clone();
            skills.sort();
            let signature = skills.join("|");

            let set_counts = skill_counts
                .entry(species.clone())
                .or_insert_with(HashMap::new);
            *set_counts.entry(signature.clone()).or_insert(0) += 1;

            let set_by_id = skill_set_by_id
                .entry(species.clone())
                .or_insert_with(HashMap::new);
            set_by_id.entry(signature).or_insert_with(|| skills.clone());

            if let Some(ref bl) = obs.bloodline {
                let bc = bloodline_counts
                    .entry(species.clone())
                    .or_insert_with(HashMap::new);
                *bc.entry(bl.clone()).or_insert(0) += 1;
            }

            if let Some(ref res) = obs.resonance {
                *resonance_counts.entry(res.clone()).or_insert(0) += 1;
            }
        }

        // 归一化 + Top-K
        let mut skill_priors: HashMap<String, Vec<BuildPriorEntry>> = HashMap::new();
        for (species, counts) in &skill_counts {
            let total: u32 = counts.values().sum();
            if total < min_samples {
                continue;
            }
            let mut sorted: Vec<(&String, &u32)> = counts.iter().collect();
            sorted.sort_by(|a, b| b.1.cmp(a.1));

            let entries: Vec<BuildPriorEntry> = sorted
                .iter()
                .take(top_k)
                .map(|(sig, count)| {
                    let skills = skill_set_by_id[species][*sig].clone();
                    BuildPriorEntry::new(skills, None, None, **count as f64 / total as f64)
                })
                .collect();

            skill_priors.insert(species.clone(), entries);
        }

        let mut bloodline_priors: HashMap<String, HashMap<String, f64>> = HashMap::new();
        for (species, counts) in &bloodline_counts {
            let total: u32 = counts.values().sum();
            let probs: HashMap<String, f64> = counts
                .iter()
                .map(|(k, v)| (k.clone(), *v as f64 / total as f64))
                .collect();
            bloodline_priors.insert(species.clone(), probs);
        }

        let res_total: u32 = resonance_counts.values().sum();
        let resonance_priors: HashMap<String, f64> = if res_total > 0 {
            resonance_counts
                .iter()
                .map(|(k, v)| (k.clone(), *v as f64 / res_total as f64))
                .collect()
        } else {
            HashMap::new()
        };

        // 技能携带率边缘（ADR-093 五批）：携带次数 / 观测数
        let mut skill_share: HashMap<String, HashMap<String, f64>> = HashMap::new();
        for obs in observations {
            let entry = skill_share.entry(obs.species_id.clone()).or_default();
            for s in &obs.skills {
                *entry.entry(s.clone()).or_insert(0.0) += 1.0;
            }
        }
        for (species, m) in skill_share.iter_mut() {
            let n = usage_counts.get(species).copied().unwrap_or(0) as f64;
            if n > 0.0 {
                for v in m.values_mut() {
                    *v /= n;
                }
            }
        }

        Self {
            skill_priors,
            bloodline_priors,
            resonance_priors,
            species_usage: usage_counts,
            skill_share,
        }
    }

    /// 查询某物种的 Top-K 配置先验（概率降序，可能为空 = 无数据）。
    pub fn skill_prior_for(&self, species_id: &str) -> Option<&Vec<BuildPriorEntry>> {
        self.skill_priors.get(species_id)
    }

    /// 按概率采样一个配置假设（无数据返回 None）。
    pub fn sample_build(
        &self,
        species_id: &str,
        rng: &mut SimpleRng,
    ) -> Option<&BuildPriorEntry> {
        let priors = self.skill_priors.get(species_id)?;
        if priors.is_empty() {
            return None;
        }
        Some(self.weighted_pick(priors, |e| e.probability, rng))
    }

    /// 查询某物种的血脉分布（可能为空）。
    pub fn bloodline_prior_for(&self, species_id: &str) -> Option<&HashMap<String, f64>> {
        self.bloodline_priors.get(species_id)
    }

    /// 按概率采样一个血脉类型（无数据返回 None）。
    pub fn sample_bloodline(&self, species_id: &str, rng: &mut SimpleRng) -> Option<String> {
        let priors = self.bloodline_priors.get(species_id)?;
        if priors.is_empty() {
            return None;
        }
        let entries: Vec<(&String, &f64)> = priors.iter().collect();
        let picked = self.weighted_pick(&entries, |e| *e.1, rng);
        Some(picked.0.clone())
    }

    /// 按概率采样一个共鸣魔法类型（无数据返回 None）。
    pub fn sample_resonance(&self, rng: &mut SimpleRng) -> Option<String> {
        if self.resonance_priors.is_empty() {
            return None;
        }
        let entries: Vec<(&String, &f64)> = self.resonance_priors.iter().collect();
        let picked = self.weighted_pick(&entries, |e| *e.1, rng);
        Some(picked.0.clone())
    }

    fn weighted_pick<'a, T>(
        &self,
        items: &'a [T],
        weight: impl Fn(&T) -> f64,
        rng: &mut SimpleRng,
    ) -> &'a T {
        let total: f64 = items.iter().map(|item| weight(item)).sum();
        let mut roll: f64 = rng.next_f64() * total;
        for item in items {
            roll -= weight(item);
            if roll <= 0.0 {
                return item;
            }
        }
        &items[items.len() - 1]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wiki_priors_load_share_and_normalize() {
        let db = BuildPriorDB::from_wiki().expect("内嵌 wiki 先验表应可解析");
        assert!(!db.skill_share.is_empty(), "物种表非空");
        let shares = db.skill_share.get("迪莫").expect("迪莫应在表内");
        assert!(shares.values().all(|s| (0.0..=1.0).contains(s)));
        // 携带率边缘 = 源数据（棘突为迪莫 PVP 头名携带技，快照 share≈0.66）
        let top = db.skill_share_for("迪莫", "棘突").expect("棘突携带率");
        assert!(top > 0.3 && top <= 1.0, "棘突携带率 {top}");
        // 组合先验 = 伪观测 top-5 截断（与 from_observations 同口径：不重归一，
        // 概率和 ≤ 1 且为正；采样侧 weighted_pick 按实际和归一）
        let entries = db.skill_prior_for("迪莫").expect("组合先验");
        let sum: f64 = entries.iter().map(|e| e.probability).sum();
        assert!(sum > 0.0 && sum <= 1.0 + 1e-9, "top-k 概率和 {sum}");
    }

    #[test]
    fn wiki_priors_deterministic_and_missing_fallback() {
        let a = BuildPriorDB::from_wiki().unwrap();
        let b = BuildPriorDB::from_wiki().unwrap();
        let ea = a.skill_prior_for("迪莫").unwrap();
        let eb = b.skill_prior_for("迪莫").unwrap();
        assert_eq!(ea.len(), eb.len());
        assert!(ea
            .iter()
            .zip(eb)
            .all(|(x, y)| (x.probability - y.probability).abs() < 1e-12));
        let ea_skills: Vec<Vec<String>> = ea.iter().map(|e| e.skills.clone()).collect();
        for _ in 0..20 {
            let again = BuildPriorDB::from_wiki().unwrap();
            let got: Vec<Vec<String>> = again
                .skill_prior_for("迪莫")
                .unwrap()
                .iter()
                .map(|e| e.skills.clone())
                .collect();
            assert_eq!(got, ea_skills, "等概率条目须按技能顺序确定性 tie-break");
        }
        assert!(a.skill_share_for("不存在的精灵", "棘突").is_none());
        assert!(BuildPriorDB::from_wiki_json("not json").is_none());
    }

    #[test]
    fn wiki_priors_sample_build_respects_presence() {
        let db = BuildPriorDB::from_wiki().unwrap();
        let mut rng = SimpleRng::from_seed(7);
        let picked = db.sample_build("迪莫", &mut rng).expect("可采样");
        assert!(!picked.skills.is_empty());
        assert!(picked.skills.len() <= 4);
    }
}