//! 伤害观测 → 攻/防属性 (个体值 × 性格方向) 候选 —— 反推域第二块砖（缺口②，2026-10-04 开工）。
//!
//! 与 [`crate::stat_reverse`]（六维 total 反解）同构的三条架构口径：
//! - **协议无关**：`observed_damage` 只是整数，可来自 LOSE_HP 协议帧 / 视觉血量差分 /
//!   手动记录，本模块不感知来源（L1-016 隔离变化点；协议只作校验预言机）。
//! - **正向同源反解**：枚举 (个体值 × 性格方向)，经 [`calculate_pet_stats`] +
//!   [`calculate_damage`] 正向重放比对观测值，不重写公式、不做代数逆解（L1-018；
//!   正向重放天然免疫取整次序与浮点陷阱）。
//! - **诚实输出**（L1-019）：返回**全部**一致候选，空 = 观测与公式空间矛盾
//!   （上下文消解错误 / 观测噪声 / 粒度错位），调用方排查而非兜底猜测。
//!
//! 确定性口径（2026-10-04 摸底结论，三方一致）：[`calculate_damage`] 公式链无
//! 随机因子；第三方公式详解页无随机项；第三方 Luokepvp 反推原型按确定性公式 +
//! ±1% 容差过滤（该容差系**血条读数误差**，非伤害浮动）。因此本模块不设容差参数：
//! 协议帧通道给精确整数 ⇒ 硬过滤（0/1 似然）；视觉血量差分通道的量化误差由调用方
//! 折算成观测值区间后逐值枚举（防容差口径在各通道间漂移）。
//!
//! 两条观测方向：
//! - **敌方攻击我方**（LOSE_HP 落我方侧）：未知 = 敌方**进攻**属性 ⇒
//!   [`reverse_attacker_stat_from_damage`]。
//! - **我方攻击敌方**（LOSE_HP 落敌方侧）：未知 = 敌方**防御**属性 ⇒
//!   [`reverse_defender_stat_from_damage`]。LOSE_HP 的 damage 字段未被剩余血截断
//!   （633−119=514 溢出实证），击杀回合的观测同样可用。
//!
//! 观测粒度契约：`observed_damage` 必须与单次 [`calculate_damage`] 调用同粒度
//! （单段结算伤害）。连击/多段技能由调用方折算：等段数技能（引擎口径
//! mainDamage = singleDamage × hitCount）按段数除回；随机段数技能把段数当离散
//! 隐变量枚举后分别反解再并集。
//!
//! 隐藏变量契约：`context` 必须是调用方已完全消解的上下文（等级/本系/克制/
//! 攻防等级/威力增减/最终乘区）。敌方特性等**未知的上下文维**由调用方枚举多个
//! context 变体分别反解后并集（先验边缘化在信念融合层做，缺口④，不在本模块）。
//!
//! 信念原语：单属性候选可经 [`solutions_from_partial_observation`] 提升为整只
//! 信念解集（与 stat_reverse 的六维全量口径互补），再由
//! [`filter_solutions_by_stat_candidates`] 逐观测增量收窄。

use crate::damage_core::{
    calculate_damage, calculate_pet_stats_at, BattleContext, PetBaseStats, PetStats, RoundingMode,
    Skill, SkillCategory, StatType,
};
use crate::cultivation::Cultivation;
use crate::stat_reverse::{
    all_natures, direction_probe_nature, make_ivs, NatureDirection, NatureSolution, StatCandidate,
    STAT_ORDER,
};

/// 敌方攻击我方：观测伤害 → 敌方进攻属性 (个体值 × 性格方向) 候选。
///
/// 技能分类决定作用属性：物攻技 → [`StatType::Attack`]，魔攻技 →
/// [`StatType::MagicAttack`]。`attacker_base` 为敌方攻击者种族值（图鉴已知），
/// `defender` 为我方受击者实际属性（我方配置已知，正向可算）。
/// 培养口径 = PVP 满培养；参数化版本见 [`reverse_attacker_stat_from_damage_at`]。
pub fn reverse_attacker_stat_from_damage(
    attacker_base: &PetBaseStats,
    defender: &PetStats,
    skill: &Skill,
    context: &BattleContext,
    observed_damage: i32,
    iv_max: i32,
) -> Vec<StatCandidate> {
    // ADR-341 / CORR-BATTLE-068：**训练参数（等级）跟随实战等级**——此前固定 `pvp()`(60 级)，
    // 对降级精灵（冥古龙）反解会整档错位：候选面板按 60 级算，与协议下发的实际面板不符。
    // `context.attacker_level` 已是战斗内有效等级（ADR-338 三通道 / 协议 f91）。
    reverse_attacker_stat_from_damage_at(
        attacker_base,
        defender,
        skill,
        context,
        observed_damage,
        iv_max,
        Cultivation {
            level: context.attacker_level.max(1),
            ..Cultivation::pvp()
        },
    )
}

/// [`reverse_attacker_stat_from_damage`] 的培养参数化版本（培养等级建议与
/// `context.attacker_level` 同源，星级由观测目标的培养状态决定）。
pub fn reverse_attacker_stat_from_damage_at(
    attacker_base: &PetBaseStats,
    defender: &PetStats,
    skill: &Skill,
    context: &BattleContext,
    observed_damage: i32,
    iv_max: i32,
    cultivation: Cultivation,
) -> Vec<StatCandidate> {
    let stat = offensive_stat_of(skill.category);
    enumerate_damage_candidates(
        attacker_base,
        stat,
        iv_max,
        context.rounding_mode,
        cultivation,
        observed_damage,
        |attacker| calculate_damage(attacker, defender, skill, context).damage,
    )
}

/// 我方攻击敌方：观测伤害 → 敌方防御属性 (个体值 × 性格方向) 候选。
///
/// 技能分类决定作用属性：物攻技 → [`StatType::Defense`]，魔攻技 →
/// [`StatType::MagicDefense`]。`attacker` 为我方攻击者实际属性（已知），
/// `defender_base` 为敌方受击者种族值（图鉴已知）。
///
/// 敌方 HP 不进伤害公式（仅进 hp_percent），故本函数对敌方 HP 维零约束；
/// 敌方 HP 的约束来自 stat_reverse 的 total 反解通道。
/// 培养口径 = PVP 满培养；参数化版本见 [`reverse_defender_stat_from_damage_at`]。
pub fn reverse_defender_stat_from_damage(
    attacker: &PetStats,
    defender_base: &PetBaseStats,
    skill: &Skill,
    context: &BattleContext,
    observed_damage: i32,
    iv_max: i32,
) -> Vec<StatCandidate> {
    reverse_defender_stat_from_damage_at(
        attacker,
        defender_base,
        skill,
        context,
        observed_damage,
        iv_max,
        Cultivation::pvp(),
    )
}

/// [`reverse_defender_stat_from_damage`] 的培养参数化版本。
pub fn reverse_defender_stat_from_damage_at(
    attacker: &PetStats,
    defender_base: &PetBaseStats,
    skill: &Skill,
    context: &BattleContext,
    observed_damage: i32,
    iv_max: i32,
    cultivation: Cultivation,
) -> Vec<StatCandidate> {
    let stat = defensive_stat_of(skill.category);
    enumerate_damage_candidates(
        defender_base,
        stat,
        iv_max,
        context.rounding_mode,
        cultivation,
        observed_damage,
        |defender| calculate_damage(attacker, defender, skill, context).damage,
    )
}

/// 模型可达伤害区间（枚举全部候选配置后的最小/最大单段伤害）。
///
/// 2026-10-20（F-138④ 自解释）：观测与模型矛盾时必须能回答「差多少」——只报
/// 「正向模型无候选」无法区分「公式/上下文接错」与「存在未建模的增益」。调用方把
/// 区间随矛盾原因透出（日志/面板），实机一局即可定位是量级错还是增益缺。
/// 培养口径 = PVP 满培养；参数化版本见 [`damage_reach_range_at`]。
pub fn damage_reach_range(
    base: &PetBaseStats,
    stat: StatType,
    iv_max: i32,
    rounding_mode: RoundingMode,
    damage_of_probe: impl Fn(&PetStats) -> i32,
) -> (i32, i32) {
    damage_reach_range_at(base, stat, iv_max, rounding_mode, Cultivation::pvp(), damage_of_probe)
}

/// [`damage_reach_range`] 的培养参数化版本。
pub fn damage_reach_range_at(
    base: &PetBaseStats,
    stat: StatType,
    iv_max: i32,
    rounding_mode: RoundingMode,
    cultivation: Cultivation,
    damage_of_probe: impl Fn(&PetStats) -> i32,
) -> (i32, i32) {
    assert!(iv_max >= 0, "个体值上限不能为负");
    let mut lo = i32::MAX;
    let mut hi = i32::MIN;
    // 枚举域 = 游戏合法个体档位（离散），不是连续 0..=iv_max（2026-11-10 修正）。
    let domain = crate::cultivation::effective_iv_domain(cultivation.breakthrough_stage, iv_max);
    for direction in [
        NatureDirection::Up,
        NatureDirection::Neutral,
        NatureDirection::Down,
    ] {
        let nature = direction_probe_nature(stat, direction);
        for &iv in &domain {
            let ivs = make_ivs(stat, iv);
            let probe = calculate_pet_stats_at(base, &ivs, &nature, cultivation, rounding_mode);
            let d = damage_of_probe(&probe);
            lo = lo.min(d);
            hi = hi.max(d);
        }
    }
    if lo == i32::MAX { (0, 0) } else { (lo, hi) }
}

/// ADR-445 D1：产生 `target` 伤害的**整数有效属性区间** `[lo, hi]`（二分）。
///
/// 这是「可辨识量」的直接表达：伤害 = `floor(stat × C)`（攻击侧）或
/// `floor(N / stat)`（防御侧），对 stat 单调；因此区间 = 所有产生同一伤害的整数
/// 有效属性值。格内分解（个体 × 性格 × 培养假设）只是对该区间做离散采样——
/// 格解为空不代表观测无信息，区间仍然可报（协作者「全加生命」样本的正式出口）。
///
/// - `increasing`：攻击侧 true（伤害随属性非减），防御侧 false（非增）；
/// - `stat_min..=stat_max`：搜索域（防御侧下限 ≥1，避免除零）；
/// - `damage_of`：**必须**是引擎同一伤害函数（调用方用 `calculate_damage` 构造），
///   本函数不另写浮点公式，避免 f32/floor 边界差 1。
///
/// 无解（该伤害在搜索域内不可达）⇒ `None`（不猜）。
pub fn stat_interval_from_damage(
    target: i32,
    increasing: bool,
    stat_min: i32,
    stat_max: i32,
    mut damage_of: impl FnMut(i32) -> i32,
) -> Option<(i32, i32)> {
    if target <= 0 || stat_min <= 0 || stat_max < stat_min {
        return None;
    }
    let t = if increasing { target as i64 } else { -(target as i64) };
    // 统一成「非减」比较：防御侧取负。
    let mut g = |s: i32| -> i64 {
        let d = damage_of(s) as i64;
        if increasing { d } else { -d }
    };
    fn first_true(low: i32, high_exclusive: i32, mut pred: impl FnMut(i32) -> bool) -> i32 {
        let mut lo = low;
        let mut hi = high_exclusive;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if pred(mid) {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        lo
    }
    let ge = first_true(stat_min, stat_max + 1, |s| g(s) >= t);
    if ge > stat_max || g(ge) != t {
        return None;
    }
    let gt = first_true(ge, stat_max + 1, |s| g(s) > t);
    Some((ge, gt - 1))
}

/// 观测相对模型可达区间的乘区证据分类（ADR-401 批A）。
///
/// 背景：反解矛盾（观测落在模型可达区间外）不再只是「拒收留痕」——观测与模型的
/// 比值本身就是「存在未建模乘区」的**量化证据**（首领化属性膨胀 / 未实现机制 /
/// 等级口径等）。本类型只做分类；比值累积由 [`MultiplierEvidence`] 持有。
/// **不参与属性解**（L1-019：证据与结论分离，禁止把乘区猜测折算成属性区间）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObservedVsModel {
    /// 观测落在模型可达区间内（不构成乘区证据）。
    Inside,
    /// 观测高于模型上限（比值 = observed / model_max，恒 > 1）。
    Above,
    /// 观测低于模型下限（比值 = observed / model_min，恒 < 1；如未建模减伤）。
    Below,
}

/// 观测 vs 模型区间分类。
///
/// 非法区间（任一 ≤0 / min>max）或非正观测 ⇒ [`ObservedVsModel::Inside`]
/// （不可判 ≠ 证据，宁缺毋错；区间为 `(0,0)` 占位是既有约定）。
pub fn classify_observed_vs_model(observed: i32, model_range: (i32, i32)) -> ObservedVsModel {
    let (lo, hi) = model_range;
    if lo <= 0 || hi <= 0 || lo > hi || observed <= 0 {
        return ObservedVsModel::Inside;
    }
    if observed > hi {
        ObservedVsModel::Above
    } else if observed < lo {
        ObservedVsModel::Below
    } else {
        ObservedVsModel::Inside
    }
}

/// 单条乘区证据样本（技能名 + 观测 + 模型区间 + 方向）。
#[derive(Debug, Clone, PartialEq)]
pub struct MultiplierSample {
    /// 施放技能名（协议观测名原样；截断 24 字符防载荷膨胀）。
    pub skill: String,
    /// 单段观测伤害（调用方已按 hit_count 折回）。
    pub observed: i32,
    /// 模型可达区间下界（[`damage_reach_range_at`] 产出）。
    pub model_min: i32,
    /// 模型可达区间上界。
    pub model_max: i32,
    /// true = 观测高于上限（上限侧）；false = 低于下限（下限侧，如未建模减伤）。
    pub over: bool,
}

impl MultiplierSample {
    /// 观测/模型比值：over ⇒ observed/model_max（>1）；under ⇒ observed/model_min（<1）。
    pub fn ratio(&self) -> f64 {
        let denom = if self.over { self.model_max } else { self.model_min };
        if denom <= 0 { 0.0 } else { f64::from(self.observed) / f64::from(denom) }
    }
}

/// 有界乘区证据账本（每宠一份；ADR-401 批A）。
///
/// 只累计「观测落在模型区间外」的样本，**不改动属性解**——属性信念仍按既有
/// 「矛盾不污染」口径保留旧解；本账本用于推断页展示与机制缺口台账的量化归因
/// （L1-019：近似/未建模面显性化，禁止静默）。
#[derive(Debug, Clone, Default)]
pub struct MultiplierEvidence {
    samples: Vec<MultiplierSample>,
}

impl MultiplierEvidence {
    /// 单宠样本上限（24：够看聚类/中位数，又不让报告载荷膨胀）。
    pub const MAX_SAMPLES: usize = 24;

    /// 记一条证据：观测落在模型区间外才记（区间内/非法区间/观测非正 ⇒ 忽略并返回 false）。
    pub fn record(&mut self, skill: &str, observed: i32, model_range: (i32, i32)) -> bool {
        let over = match classify_observed_vs_model(observed, model_range) {
            ObservedVsModel::Inside => return false,
            ObservedVsModel::Above => true,
            ObservedVsModel::Below => false,
        };
        if self.samples.len() >= Self::MAX_SAMPLES {
            // 有界：丢最旧（保留最近证据，与诊断日志「最近优先」同倾向）。
            self.samples.remove(0);
        }
        self.samples.push(MultiplierSample {
            skill: skill.chars().take(24).collect(),
            observed,
            model_min: model_range.0,
            model_max: model_range.1,
            over,
        });
        true
    }

    pub fn samples(&self) -> &[MultiplierSample] {
        &self.samples
    }

    pub fn len(&self) -> usize {
        self.samples.len()
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    /// 观测高于上限的样本数。
    pub fn over_count(&self) -> usize {
        self.samples.iter().filter(|s| s.over).count()
    }

    /// 观测低于下限的样本数。
    pub fn under_count(&self) -> usize {
        self.samples.iter().filter(|s| !s.over).count()
    }

    /// 上限侧比值中位数（无样本 ⇒ None；偶数样本取中间两值均值）。
    pub fn over_median_ratio(&self) -> Option<f64> {
        Self::median(self.samples.iter().filter(|s| s.over).map(MultiplierSample::ratio))
    }

    /// 下限侧比值中位数（无样本 ⇒ None）。
    pub fn under_median_ratio(&self) -> Option<f64> {
        Self::median(self.samples.iter().filter(|s| !s.over).map(MultiplierSample::ratio))
    }

    pub fn clear(&mut self) {
        self.samples.clear();
    }

    fn median(values: impl Iterator<Item = f64>) -> Option<f64> {
        let mut v: Vec<f64> = values.filter(|x| x.is_finite()).collect();
        if v.is_empty() {
            return None;
        }
        v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let n = v.len();
        Some(if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 })
    }
}

/// 伤害观测 + 模型可达区间（ADR-401 批A：乘区证据的结构化载体）。
///
/// `model_range` 仅在**候选为空**（观测无法被任何合法配置复现）时可得——此时调用方
/// 才能把「观测/模型比值」记入 [`MultiplierEvidence`]；候选非空 = 观测已被解释，
/// 不构成乘区证据。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DamageObservation {
    /// 单段观测伤害（已按 hit_count 折回）。
    pub observed: i32,
    /// 模型可达单段伤害区间 `[lo, hi]`；候选非空/区间不可得 ⇒ None。
    pub model_range: Option<(i32, i32)>,
}

/// 单属性候选 → 整只信念解集（部分观测起步原语）。
///
/// 与 [`crate::stat_reverse::reverse_pet_stats`] 的六维全量口径互补：先手/伤害等
/// 单维观测起步时，把候选提升为「与观测一致的全部合法性格 + 目标属性可行个体值 +
/// 其余属性全区间未知」的解集。`candidates` 为空 ⇒ 返回空（观测矛盾，禁止兜底）。
pub fn solutions_from_partial_observation(
    stat: StatType,
    candidates: &[StatCandidate],
    iv_max: i32,
) -> Vec<NatureSolution> {
    solutions_from_partial_observation_at(
        stat,
        candidates,
        iv_max,
        crate::cultivation::PVP_STANDARD_STAGE,
    )
}

/// [`solutions_from_partial_observation`] 的星级参数化版本。
///
/// `breakthrough_stage` 决定「其余属性未知」的合法档位域：
/// 5 星（PVP 标准）⇒ `{0,42,48,54,60}`；0 星（原始个体口径，PVE）⇒ `{0,7,8,9,10}`。
/// 禁止用「`iv_max` 大小反推星级」——那会把口径埋成隐式近似（L1-019）。
pub fn solutions_from_partial_observation_at(
    stat: StatType,
    candidates: &[StatCandidate],
    iv_max: i32,
    breakthrough_stage: i32,
) -> Vec<NatureSolution> {
    let idx = stat_index(stat);
    // 「其余属性未知」= **游戏合法档位全集**（离散 5 档），不是连续 0..=iv_max：
    // 连续域会让未观测维的解集含非法值，且逐维包络被放宽（2026-11-10 修正）。
    let unknown = crate::cultivation::effective_iv_domain(breakthrough_stage, iv_max);
    let mut out = Vec::new();
    for nature in all_natures() {
        let matching: Vec<i32> = candidates
            .iter()
            .filter(|c| c.direction.modifier() == nature.modifier_for(stat))
            .map(|c| c.iv)
            // 外部传入的候选也裁到合法域：旧客户端/旧产物可能带连续域的非法值。
            .filter(|iv| unknown.contains(iv))
            .collect();
        if matching.is_empty() {
            continue;
        }
        let mut per_ivs: [Vec<i32>; 6] = std::array::from_fn(|_| unknown.clone());
        per_ivs[idx] = matching;
        out.push(NatureSolution {
            nature,
            per_stat_ivs: per_ivs,
        });
    }
    out
}

/// 信念硬过滤 + 收窄：保留 `stat` 维与该观测候选有交集的解，并把存活解该维
/// 个体值集收敛为交集（增量收窄原语，双层语义）。
///
/// - 解级：解的性格方向须与候选某方向一致，且该方向下存在共同可行个体值，
///   否则整解剔除；
/// - 维级：存活解的目标维个体值集更新为与候选的交集——观测信息既淘汰性格，
///   也收窄该性格下的可行个体值（不做维级收敛会把观测信息浪费一半）。
///
/// 每条新观测（六维 total / 伤害 / 先手）转成 [`StatCandidate`] 后调用本函数，
/// 即得「剔除不一致」的确定性收窄（后验加权在信念融合层，缺口④）。
pub fn filter_solutions_by_stat_candidates(
    solutions: &[NatureSolution],
    stat: StatType,
    candidates: &[StatCandidate],
) -> Vec<NatureSolution> {
    let idx = stat_index(stat);
    let mut out = Vec::new();
    for sol in solutions {
        let dir_mod = sol.nature.modifier_for(stat);
        let observed_ivs: Vec<i32> = candidates
            .iter()
            .filter(|c| c.direction.modifier() == dir_mod)
            .map(|c| c.iv)
            .collect();
        let intersect: Vec<i32> = sol.per_stat_ivs[idx]
            .iter()
            .filter(|iv| observed_ivs.contains(iv))
            .copied()
            .collect();
        if intersect.is_empty() {
            continue;
        }
        let mut narrowed = sol.clone();
        narrowed.per_stat_ivs[idx] = intersect;
        out.push(narrowed);
    }
    out
}

// ──────────────────────────────────────────────
//  私有辅助
// ──────────────────────────────────────────────

/// 枚举 (个体值 × 性格方向)，正向重放伤害比对观测值。
///
/// 探针口径与 [`crate::stat_reverse::reverse_single_stat`] 同构：只给目标属性挂
/// 候选值，其余属性取哑元——伤害公式只消费攻/防单维属性值，哑元不影响结果。
/// 威力区坍缩（base_power_zone ≤ 0 / effective_power ≤ 0 ⇒ 恒 0 伤害）时观测 0
/// 会保留全部候选：这是「零信息」的诚实呈现，非缺陷。
fn enumerate_damage_candidates(
    base: &PetBaseStats,
    stat: StatType,
    iv_max: i32,
    rounding_mode: RoundingMode,
    cultivation: Cultivation,
    observed_damage: i32,
    damage_of_probe: impl Fn(&PetStats) -> i32,
) -> Vec<StatCandidate> {
    assert!(iv_max >= 0, "个体值上限不能为负");
    // 同 [`damage_reach_range_at`]：只在游戏合法档位上枚举（离散域）。
    let domain = crate::cultivation::effective_iv_domain(cultivation.breakthrough_stage, iv_max);
    let mut out = Vec::new();
    for direction in [
        NatureDirection::Up,
        NatureDirection::Neutral,
        NatureDirection::Down,
    ] {
        let nature = direction_probe_nature(stat, direction);
        for &iv in &domain {
            let ivs = make_ivs(stat, iv);
            let probe = calculate_pet_stats_at(base, &ivs, &nature, cultivation, rounding_mode);
            if damage_of_probe(&probe) == observed_damage {
                out.push(StatCandidate { iv, direction });
            }
        }
    }
    out
}

fn offensive_stat_of(category: SkillCategory) -> StatType {
    match category {
        SkillCategory::Physical => StatType::Attack,
        SkillCategory::Magical => StatType::MagicAttack,
    }
}

fn defensive_stat_of(category: SkillCategory) -> StatType {
    match category {
        SkillCategory::Physical => StatType::Defense,
        SkillCategory::Magical => StatType::MagicDefense,
    }
}

fn stat_index(stat: StatType) -> usize {
    STAT_ORDER
        .iter()
        .position(|&s| s == stat)
        .expect("STAT_ORDER 覆盖全部六维")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::damage_core::{calculate_pet_stats, IndividualValues, NatureModifier, RoundingMode};

    const IV_MAX: i32 = 60;

    fn enemy_base() -> PetBaseStats {
        PetBaseStats {
            hp: 95,
            attack: 110,
            magic_attack: 105,
            defense: 90,
            magic_defense: 92,
            speed: 100,
        }
    }

    fn my_pet_stats() -> PetStats {
        // 我方受击者：配置已知，正向可算
        let base = PetBaseStats {
            hp: 100,
            attack: 90,
            magic_attack: 80,
            defense: 95,
            magic_defense: 88,
            speed: 85,
        };
        let ivs = IndividualValues::new(30, 40, 20, 50, 10, 25);
        calculate_pet_stats(
            &base,
            &ivs,
            &NatureModifier::new(Some(StatType::Defense), Some(StatType::Speed)),
            RoundingMode::Normal,
        )
    }

    fn plain_context() -> BattleContext {
        BattleContext::default()
    }

    #[test]
    fn attacker_round_trip_recovers_truth() {
        let base = enemy_base();
        // 真值必须落在游戏合法档位（{0,42,48,54,60}；2026-11-10 离散域修正）。
        let truth_ivs = IndividualValues::new(42, 48, 60, 0, 0, 54);
        let truth_nature = NatureModifier::new(Some(StatType::Attack), Some(StatType::Speed));
        let attacker = calculate_pet_stats(&base, &truth_ivs, &truth_nature, RoundingMode::Normal);
        let defender = my_pet_stats();
        let skill = Skill::new("物攻技", 90, SkillCategory::Physical);
        let context = plain_context();

        let observed = calculate_damage(&attacker, &defender, &skill, &context).damage;
        assert!(observed > 0, "观测须为正伤害，实际 {observed}");

        let cands = reverse_attacker_stat_from_damage(
            &base, &defender, &skill, &context, observed, IV_MAX,
        );
        assert!(
            cands.iter().any(|c| c.iv == 48 && c.direction == NatureDirection::Up),
            "真值 (atk iv=48, 性格物攻↑) 必须在候选中，cands={cands:?}"
        );
        // 自洽性：每个候选正向重放都复现观测值
        for c in &cands {
            let nature = direction_probe_nature(StatType::Attack, c.direction);
            let probe = calculate_pet_stats(
                &base,
                &make_ivs(StatType::Attack, c.iv),
                &nature,
                RoundingMode::Normal,
            );
            assert_eq!(
                calculate_damage(&probe, &defender, &skill, &context).damage,
                observed,
                "候选 {c:?} 正向重放须复现观测"
            );
        }
    }

    #[test]
    fn defender_round_trip_recovers_truth() {
        let base = enemy_base();
        let truth_ivs = IndividualValues::new(42, 48, 0, 42, 0, 54);
        let truth_nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Defense));
        let defender = calculate_pet_stats(&base, &truth_ivs, &truth_nature, RoundingMode::Normal);
        let attacker = my_pet_stats();
        // 物攻技 ⇒ 约束物防维（真值性格降物防）；魔攻技约束的是魔防维
        let skill = Skill::new("物攻技", 90, SkillCategory::Physical);
        let context = plain_context();

        let observed = calculate_damage(&attacker, &defender, &skill, &context).damage;
        assert!(observed > 0);

        let cands = reverse_defender_stat_from_damage(
            &attacker, &base, &skill, &context, observed, IV_MAX,
        );
        assert!(
            cands.iter().any(|c| c.iv == 42 && c.direction == NatureDirection::Down),
            "真值 (def iv=42, 性格物防↓) 必须在候选中，cands={cands:?}"
        );
    }

    #[test]
    fn skill_category_selects_stat_dimension() {
        let base = enemy_base();
        let defender = my_pet_stats();
        let context = plain_context();

        // 同一攻击者，物攻技与魔攻技约束不同属性维
        let truth_ivs = IndividualValues::new(0, 42, 54, 0, 0, 0);
        let truth_nature = NatureModifier::new(Some(StatType::MagicAttack), Some(StatType::Hp));
        let attacker =
            calculate_pet_stats(&base, &truth_ivs, &truth_nature, RoundingMode::Normal);

        let phys = Skill::new("物攻技", 90, SkillCategory::Physical);
        let obs_phys = calculate_damage(&attacker, &defender, &phys, &context).damage;
        let phys_cands =
            reverse_attacker_stat_from_damage(&base, &defender, &phys, &context, obs_phys, IV_MAX);
        // floor 取整会把相邻 IV 落进同一伤害桶 ⇒ 候选是包含真值的一段区间，非唯一解
        assert!(
            phys_cands
                .iter()
                .any(|c| c.iv == 42 && c.direction == NatureDirection::Neutral),
            "物攻技候选须含真值 (atk iv=42 中性)，cands={phys_cands:?}"
        );
        assert!(
            phys_cands.iter().all(|c| c.direction == NatureDirection::Neutral),
            "真值物攻中性且其余方向落不同伤害桶，cands={phys_cands:?}"
        );

        let magic = Skill::new("魔攻技", 90, SkillCategory::Magical);
        let obs_magic = calculate_damage(&attacker, &defender, &magic, &context).damage;
        let magic_cands =
            reverse_attacker_stat_from_damage(&base, &defender, &magic, &context, obs_magic, IV_MAX);
        assert!(
            magic_cands
                .iter()
                .any(|c| c.iv == 54 && c.direction == NatureDirection::Up),
            "魔攻技约束魔攻维（真值 matk iv=54 ↑），cands={magic_cands:?}"
        );
    }

    #[test]
    fn partial_observation_lift_and_filter_chain() {
        // 起步：先手观察给速度维候选（真值 speed iv=54 中性；合法档位域）
        let speed_cands = vec![
            StatCandidate { iv: 54, direction: NatureDirection::Neutral },
            StatCandidate { iv: 60, direction: NatureDirection::Neutral },
        ];
        let belief = solutions_from_partial_observation(StatType::Speed, &speed_cands, IV_MAX);
        // 速度中性 ⇒ 保留全部「速度不受性格增减」的性格（中性 + 速度不在升降位的 10 个升降对）
        let speed_neutral_natures = all_natures()
            .iter()
            .filter(|n| n.modifier_for(StatType::Speed) == 0.0)
            .count();
        assert_eq!(belief.len(), speed_neutral_natures);

        // 第二观测：物攻技伤害 → 物攻维候选（真值 atk iv=48 ↑）
        let atk_cands = vec![
            StatCandidate { iv: 48, direction: NatureDirection::Up },
            StatCandidate { iv: 54, direction: NatureDirection::Up },
        ];
        let narrowed = filter_solutions_by_stat_candidates(&belief, StatType::Attack, &atk_cands);
        assert!(
            narrowed.len() < belief.len(),
            "第二观测必须收窄：{} → {}",
            belief.len(),
            narrowed.len()
        );
        // 真值性格 (atk↑, spd↓... 不，真值是 (atk↑, spd 中性) ⇒ 升降对 (Attack↑, X↓) X≠Speed/Attack)
        let truth = NatureModifier::new(Some(StatType::Attack), Some(StatType::Hp));
        assert!(
            narrowed.iter().any(|s| s.nature == truth),
            "真值性格须存活：{truth:?}"
        );
        // 方向矛盾的性格必须被剔除（如 (Speed↑, X↓) 与速度中性观测矛盾）
        assert!(
            !narrowed
                .iter()
                .any(|s| s.nature.modifier_for(StatType::Speed) != 0.0),
            "与速度中性观测矛盾的性格必须已被起步过滤"
        );
    }

    #[test]
    fn impossible_observation_returns_empty() {
        let base = enemy_base();
        let defender = my_pet_stats();
        let skill = Skill::new("物攻技", 90, SkillCategory::Physical);
        // 伤害对进攻属性单调递增 ⇒ 取一个远超全组合上界的观测值必无解
        let max_probe = calculate_pet_stats(
            &base,
            &make_ivs(StatType::Attack, IV_MAX),
            &direction_probe_nature(StatType::Attack, NatureDirection::Up),
            RoundingMode::Normal,
        );
        let ceiling = calculate_damage(&max_probe, &defender, &skill, &plain_context()).damage;
        let cands = reverse_attacker_stat_from_damage(
            &base,
            &defender,
            &skill,
            &plain_context(),
            ceiling + 1,
            IV_MAX,
        );
        assert!(cands.is_empty(), "超上界观测必须空解，cands={cands:?}");
    }

    #[test]
    fn collapsed_power_is_zero_information() {
        let base = enemy_base();
        let defender = my_pet_stats();
        let skill = Skill::new("零威力技", 0, SkillCategory::Physical);
        // base_power_zone = 0 ≤ 0 ⇒ 恒 0 伤害 ⇒ 全部合法档位 × 3 方向一致
        // （零信息的诚实呈现；域 = 离散 5 档，不再是连续 0..=60 的 183 个）
        let cands = reverse_attacker_stat_from_damage(
            &base,
            &defender,
            &skill,
            &plain_context(),
            0,
            IV_MAX,
        );
        assert_eq!(
            cands.len(),
            3 * crate::cultivation::PVP_EFFECTIVE_IV_CANDIDATES.len()
        );
    }


    #[test]
    fn reach_range_covers_exactly_the_candidate_space() {
        let base = enemy_base();
        let defender = my_pet_stats();
        let skill = Skill::new("威力技", 100, SkillCategory::Physical);
        let ctx = plain_context();
        let range = damage_reach_range(
            &base,
            StatType::Attack,
            IV_MAX,
            RoundingMode::Normal,
            |probe| calculate_damage(probe, &defender, &skill, &ctx).damage,
        );
        assert!(range.0 <= range.1, "区间必须有序：{range:?}");
        // 区间中点必可命中候选（区间不是空集）
        let mid = (range.0 + range.1) / 2;
        let hit = reverse_attacker_stat_from_damage(&base, &defender, &skill, &ctx, mid, IV_MAX);
        assert!(!hit.is_empty(), "区间内伤害 {mid} 必须有候选（range={range:?}）");
        // 区间外（上界 +100）必无候选——自解释口径与反解口径同源
        let miss = reverse_attacker_stat_from_damage(
            &base,
            &defender,
            &skill,
            &ctx,
            range.1 + 100,
            IV_MAX,
        );
        assert!(miss.is_empty(), "区间外伤害必须空解（range={range:?}）");
    }

    #[test]
    fn empty_candidates_lift_to_empty_belief() {
        let belief = solutions_from_partial_observation(StatType::Speed, &[], IV_MAX);
        assert!(belief.is_empty(), "矛盾观测起步必须空信念，禁止兜底");
    }

    // ── ADR-401 批A：乘区证据账本 ─────────────────────────────────────

    #[test]
    fn classify_observed_vs_model_three_bands() {
        // 区间内 / 超上限 / 低于下限
        assert_eq!(classify_observed_vs_model(60, (44, 69)), ObservedVsModel::Inside);
        assert_eq!(classify_observed_vs_model(133, (44, 69)), ObservedVsModel::Above);
        // 观测低于下限（未建模减伤，实机 48 vs 58~87 同态）
        assert_eq!(classify_observed_vs_model(48, (58, 87)), ObservedVsModel::Below);
        // 非法区间 / 非正观测 ⇒ Inside（不可判 ≠ 证据）
        assert_eq!(classify_observed_vs_model(100, (0, 0)), ObservedVsModel::Inside);
        assert_eq!(classify_observed_vs_model(0, (44, 69)), ObservedVsModel::Inside);
        // 恰等于上下限 ⇒ Inside（区间闭包，不算证据）
        assert_eq!(classify_observed_vs_model(69, (44, 69)), ObservedVsModel::Inside);
        assert_eq!(classify_observed_vs_model(44, (44, 69)), ObservedVsModel::Inside);
    }

    #[test]
    fn multiplier_evidence_records_only_out_of_range() {
        let mut ev = MultiplierEvidence::default();
        assert!(ev.record("燃尽", 274, (44, 69)), "超上限必须记账");
        assert!(!ev.record("水炮", 60, (44, 69)), "区间内不记账");
        assert!(!ev.record("水炮", 0, (44, 69)), "非正观测不记账");
        assert_eq!(ev.len(), 1);
        let s = &ev.samples()[0];
        assert_eq!((s.skill.as_str(), s.observed, s.over), ("燃尽", 274, true));
        assert!(
            (s.ratio() - 274.0 / 69.0).abs() < 1e-9,
            "上限侧比值 = observed/model_max"
        );
    }

    #[test]
    fn multiplier_evidence_under_side_ratio_is_separated() {
        let mut ev = MultiplierEvidence::default();
        assert!(ev.record("冰墙", 48, (58, 87)));
        assert_eq!((ev.over_count(), ev.under_count()), (0, 1));
        assert!(
            (ev.samples()[0].ratio() - 48.0 / 58.0).abs() < 1e-9,
            "下限侧比值 = observed/model_min"
        );
        // 中位数分侧：只有 under 侧 ⇒ over 侧 None（不跨侧混合造数）
        assert!(ev.over_median_ratio().is_none());
        assert!(ev.under_median_ratio().is_some());
    }

    #[test]
    fn multiplier_evidence_is_bounded_and_medianed() {
        let mut ev = MultiplierEvidence::default();
        // 观测 101..130（>100 上限才记账）、模型上限 100 ⇒ 比值 1.01~1.30
        for i in 1..=(MultiplierEvidence::MAX_SAMPLES + 6) {
            assert!(ev.record("技", 100 + i as i32, (50, 100)));
        }
        assert_eq!(ev.len(), MultiplierEvidence::MAX_SAMPLES, "有界：保留最近 N 条");
        assert_eq!(ev.samples()[0].observed, 107, "最旧的 6 条已丢弃");
        // 最近 24 条观测 107..130 ⇒ 中位 = (118+119)/2 /100 = 1.185
        let med = ev.over_median_ratio().expect("有样本必有中位");
        assert!((med - 1.185).abs() < 1e-9, "中位比值计算：{med}");
    }

    #[test]
    fn damage_observation_range_only_when_unexplained() {
        // 载体语义：候选为空才有区间（观测已被解释 ⇒ 不是乘区证据）
        let explained = DamageObservation { observed: 60, model_range: None };
        assert_eq!(explained.model_range, None);
        let unexplained = DamageObservation { observed: 133, model_range: Some((44, 69)) };
        assert_eq!(unexplained.model_range, Some((44, 69)));
    }

    /// ADR-445 D1：有效属性区间与「格内等值枚举」逐条等价（攻击侧）。
    #[test]
    fn stat_interval_matches_grid_enumeration_attacker() {
        use crate::damage_core::{calculate_damage, calculate_pet_stats_at, SkillCategory};
        use crate::stat_reverse::{direction_probe_nature, make_ivs, NatureDirection};
        let base = enemy_base();
        let cult = crate::cultivation::Cultivation::pvp();
        let def_stats = my_pet_stats();
        let skill = Skill::new("测试物攻", 80, SkillCategory::Physical);
        let ctx = BattleContext::new(60, 0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, RoundingMode::Normal);
        // 真值配置（5 星满培养）→ 观测伤害。
        let nature = NatureModifier::new(Some(StatType::Attack), Some(StatType::Defense));
        let ivs = IndividualValues::new(0, 60, 0, 0, 0, 0);
        let true_stats = calculate_pet_stats(&base, &ivs, &nature, RoundingMode::Normal);
        let observed = calculate_damage(&true_stats, &def_stats, &skill, &ctx).damage;
        assert!(observed > 0);

        let interval = stat_interval_from_damage(observed, true, 1, 4000, |s| {
            let probe = PetStats::new(1, s, 1, 1, 1, 1);
            calculate_damage(&probe, &def_stats, &skill, &ctx).damage
        })
        .expect("真值可达");
        assert!(
            interval.0 <= true_stats.attack && true_stats.attack <= interval.1,
            "真值攻击 {} 应落在区间 {:?}",
            true_stats.attack,
            interval
        );

        // 格内每个配置：伤害等值 ⇔ 面板攻击 ∈ 区间。
        let domain = crate::cultivation::effective_iv_domain(5, IV_MAX);
        for direction in [
            NatureDirection::Up,
            NatureDirection::Neutral,
            NatureDirection::Down,
        ] {
            let probe_nature = direction_probe_nature(StatType::Attack, direction);
            for &iv in &domain {
                let probe = calculate_pet_stats_at(
                    &base,
                    &make_ivs(StatType::Attack, iv),
                    &probe_nature,
                    cult,
                    RoundingMode::Normal,
                );
                let dmg = calculate_damage(&probe, &def_stats, &skill, &ctx).damage;
                let in_interval = interval.0 <= probe.attack && probe.attack <= interval.1;
                assert_eq!(
                    dmg == observed, in_interval,
                    "dir {direction:?} iv {iv}: 攻击 {} 伤害 {dmg} vs 观测 {observed}，区间 {:?}",
                    probe.attack, interval
                );
            }
        }
    }

    /// ADR-445 D1：防御侧（单调递减）+ 不可达 ⇒ None + 单调性抽样。
    #[test]
    fn stat_interval_defender_side_and_unreachable() {
        use crate::damage_core::{calculate_damage, SkillCategory};
        let base = enemy_base();
        let att_stats = my_pet_stats();
        let skill = Skill::new("测试特攻", 70, SkillCategory::Magical);
        let ctx = BattleContext::new(60, 0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, RoundingMode::Normal);
        let damage_of = |s: i32| {
            // 特攻技吃 magic_defense（PetStats 第 5 个参数）。
            let probe = PetStats::new(1, 1, 1, 1, s, 1);
            calculate_damage(&att_stats, &probe, &skill, &ctx).damage
        };
        // 单调不增（抽样）
        let mut prev = i32::MAX;
        for s in (1..400).step_by(7) {
            let d = damage_of(s);
            assert!(d <= prev, "防御侧应非增：s={s} d={d} prev={prev}");
            prev = d;
        }
        let target = damage_of(180);
        let interval = stat_interval_from_damage(target, false, 1, 4000, damage_of)
            .expect("180 必然可达");
        assert!(interval.0 <= 180 && 180 <= interval.1);
        // 不可达：打出比任何属性都高的伤害
        assert_eq!(
            stat_interval_from_damage(999_999, false, 1, 4000, damage_of),
            None
        );
    }
}
