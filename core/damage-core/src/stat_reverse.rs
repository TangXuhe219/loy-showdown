//! 六维 total → (个体值 × 性格) 枚举反解器 —— 反推域第一块砖（2026-10-04 开工）。
//!
//! 架构口径（2026-10-04 用户拍板，`docs/反推现状摸底与合作准备_20261004.md` §7）：
//! - **协议无关**：本模块只消费「种族值 + 观测 total」，total 可来自任何通道
//!   （0x0102 六维 / 视觉 OCR / 伤害反推联立解），不依赖协议字段——协议被封、
//!   转纯视觉时反推链不重写（L1-016 隔离变化点）。
//! - **正向同源反解**：不重写属性公式，逐 (个体值 × 性格方向) 正向调用
//!   [`crate::damage_core::calculate_pet_stats`] 比对观测值（L1-018 数值规则
//!   单一真相源；正向枚举反解天然免疫取整次序类陷阱）。
//! - **诚实输出**（L1-019）：返回**全部**一致组合，不做单点猜测；下游按
//!   区间 / 分布消费（伤害收窄、速度线先手收窄、浮窗展示）。
//!
//! 组合空间：单属性 = **合法个体档位**（[`crate::cultivation::effective_iv_domain`]，
//! 离散 5 档，不是连续 `0..=iv_max`）× 该属性性格方向 {+20%, 0, -10%}；
//! 整只 = 逐属性候选集 × 合法性格联合过滤（性格全表 = 中性 + 30 个
//! 「一升一降」有序对，与引擎伤害预览的 IV×性格枚举同一口径）+ 单只最多
//! 3 维非零的跨维约束（[`enforce_max_nonzero_iv`]，部分收敛见 DBT-ENGINE-041）。
//!
//! 导出接线 [PENDING]：桌面 0x0102 缓存 / ffi / wasm 消费面待并行批收尾后接。

use crate::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, PetStats, RoundingMode,
    StatType,
};

/// 属性枚举顺序（与 0x0102 六维、引擎展示顺序一致）。
pub const STAT_ORDER: [StatType; 6] = [
    StatType::Hp,
    StatType::Attack,
    StatType::MagicAttack,
    StatType::Defense,
    StatType::MagicDefense,
    StatType::Speed,
];

/// 单属性维度上，观测 total 对性格的约束只有三档方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NatureDirection {
    /// 该属性为性格提升项（+20%）。
    Up,
    /// 该属性不受性格增减影响。
    Neutral,
    /// 该属性为性格降低项（-10%）。
    Down,
}

impl NatureDirection {
    fn for_stat(nature: &NatureModifier, stat: StatType) -> Self {
        if nature.increased_stat == Some(stat) {
            Self::Up
        } else if nature.decreased_stat == Some(stat) {
            Self::Down
        } else {
            Self::Neutral
        }
    }

    /// 与 [`NatureModifier::modifier_for`] 对应的修正系数。
    pub fn modifier(self) -> f64 {
        match self {
            NatureDirection::Up => 0.2,
            NatureDirection::Neutral => 0.0,
            NatureDirection::Down => -0.1,
        }
    }
}

/// 单属性反解候选：(个体值, 该属性的性格方向)。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatCandidate {
    pub iv: i32,
    pub direction: NatureDirection,
}

/// 整只反解的一条解：一种与全部六维观测一致的合法性格 + 逐属性可行个体值。
#[derive(Debug, Clone, PartialEq)]
pub struct NatureSolution {
    pub nature: NatureModifier,
    /// 与 [`STAT_ORDER`] 同序：该性格下每属性的全部可行个体值（升序枚举序）。
    pub per_stat_ivs: [Vec<i32>; 6],
}

impl NatureSolution {
    /// 该解的全组合数（各属性可行数乘积；仅统计/日志用途）。
    pub fn combination_count(&self) -> u64 {
        self.per_stat_ivs
            .iter()
            .map(|v| v.len().max(1) as u64)
            .product()
    }
}

/// 全部合法性格：中性 + 「一升一降（不同属性）」30 个有序对，共 31 个。
pub fn all_natures() -> Vec<NatureModifier> {
    let mut out = vec![NatureModifier::neutral()];
    for &inc in &STAT_ORDER {
        for &dec in &STAT_ORDER {
            if inc != dec {
                out.push(NatureModifier::new(Some(inc), Some(dec)));
            }
        }
    }
    out
}

/// 单属性反解：枚举 (个体值 × 性格方向)，正向计算比对观测 total。
///
/// 正向公式各属性独立 ⇒ 探针用哑元（1 / 0）填充其余属性不影响目标属性结果。
/// 培养口径 = PVP 满培养（60级/5星）；参数化版本见 [`reverse_single_stat_at`]。
pub fn reverse_single_stat(
    stat: StatType,
    base_stat: i32,
    observed_total: i32,
    rounding_mode: RoundingMode,
    iv_max: i32,
) -> Vec<StatCandidate> {
    reverse_single_stat_at(
        stat,
        base_stat,
        observed_total,
        rounding_mode,
        iv_max,
        crate::cultivation::Cultivation::pvp(),
    )
}

/// [`reverse_single_stat`] 的培养参数化版本（`iv` 仍为公式个体口径，
/// 域由 `iv_max` 控制：PVE 0星传 [`crate::cultivation::RAW_IV_MAX`] 即原始个体域）。
pub fn reverse_single_stat_at(
    stat: StatType,
    base_stat: i32,
    observed_total: i32,
    rounding_mode: RoundingMode,
    iv_max: i32,
    cultivation: crate::cultivation::Cultivation,
) -> Vec<StatCandidate> {
    reverse_single_stat_at_inner(stat, base_stat, observed_total, rounding_mode, iv_max, cultivation, None)
}

fn reverse_single_stat_at_inner(
    stat: StatType,
    base_stat: i32,
    observed_total: i32,
    rounding_mode: RoundingMode,
    iv_max: i32,
    cultivation: crate::cultivation::Cultivation,
    rules: Option<&crate::cultivation::NatureRules>,
) -> Vec<StatCandidate> {
    assert!(base_stat > 0, "种族值必须大于 0");
    assert!(iv_max >= 0, "个体值上限不能为负");
    let probe_base = make_base(stat, base_stat);
    // 枚举域 = 游戏合法档位（离散），不是连续整数：见
    // [`crate::cultivation::effective_iv_domain`]（2026-11-10「物防 2/6」修正）。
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
            let calc = crate::damage_core::calculate_pet_stats_at_inner(
                &probe_base, &ivs, &nature, cultivation, rounding_mode, rules,
            );
            if total_stat_of(&calc, stat) == observed_total {
                out.push(StatCandidate { iv, direction });
            }
        }
    }
    out
}

/// 整只反解：六维观测 → 全部一致的 (性格, 逐属性个体值集合)。
///
/// 任一属性在公式空间内无候选 ⇒ 返回空（观测与空间矛盾，禁止兜底猜测）。
/// 培养口径 = PVP 满培养；参数化版本见 [`reverse_pet_stats_at`]。
pub fn reverse_pet_stats(
    base: &PetBaseStats,
    observed: &PetStats,
    rounding_mode: RoundingMode,
    iv_max: i32,
) -> Vec<NatureSolution> {
    reverse_pet_stats_at(base, observed, rounding_mode, iv_max, crate::cultivation::Cultivation::pvp())
}

/// [`reverse_pet_stats`] 的培养参数化版本。
pub fn reverse_pet_stats_at(
    base: &PetBaseStats,
    observed: &PetStats,
    rounding_mode: RoundingMode,
    iv_max: i32,
    cultivation: crate::cultivation::Cultivation,
) -> Vec<NatureSolution> {
    reverse_pet_stats_at_inner(base, observed, rounding_mode, iv_max, cultivation, None)
}

/// 显式使用指定版本的性格规则，其余口径同 [`reverse_pet_stats_at`]。
pub fn reverse_pet_stats_at_with_rules(
    base: &PetBaseStats,
    observed: &PetStats,
    rounding_mode: RoundingMode,
    iv_max: i32,
    cultivation: crate::cultivation::Cultivation,
    rules: &crate::cultivation::NatureRules,
) -> Vec<NatureSolution> {
    reverse_pet_stats_at_inner(base, observed, rounding_mode, iv_max, cultivation, Some(rules))
}

fn reverse_pet_stats_at_inner(
    base: &PetBaseStats,
    observed: &PetStats,
    rounding_mode: RoundingMode,
    iv_max: i32,
    cultivation: crate::cultivation::Cultivation,
    rules: Option<&crate::cultivation::NatureRules>,
) -> Vec<NatureSolution> {
    let mut per_stat: Vec<Vec<StatCandidate>> = Vec::with_capacity(STAT_ORDER.len());
    for &stat in &STAT_ORDER {
        let cands = reverse_single_stat_at_inner(
            stat,
            base_stat_of(base, stat),
            total_stat_of(observed, stat),
            rounding_mode,
            iv_max,
            cultivation,
            rules,
        );
        if cands.is_empty() {
            return Vec::new();
        }
        per_stat.push(cands);
    }

    let mut out = Vec::new();
    for nature in all_natures() {
        let mut per_ivs: [Vec<i32>; 6] = std::array::from_fn(|_| Vec::new());
        let mut consistent = true;
        for (i, cands) in per_stat.iter().enumerate() {
            // 候选已按培养阶段正算验证。联合过滤只比较方向，不依赖展示倍率。
            let direction = NatureDirection::for_stat(&nature, STAT_ORDER[i]);
            let matching: Vec<i32> = cands
                .iter()
                .filter(|c| c.direction == direction)
                .map(|c| c.iv)
                .collect();
            if matching.is_empty() {
                consistent = false;
                break;
            }
            per_ivs[i] = matching;
        }
        if consistent && enforce_max_nonzero_iv(&mut per_ivs) {
            out.push(NatureSolution {
                nature,
                per_stat_ivs: per_ivs,
            });
        }
    }
    out
}

/// 「单只最多 3 维非零个体」约束（用户口径 2026-11-10，游戏规则的跨维约束）。
///
/// 现有表示是**逐维可行集的乘积包络**，跨维计数约束放不进去；这里只做两件
/// **保守可行**的事（不改变表示，也不会误删合法解）：
/// - 已确定 ≥4 维必须非零（这些维的可行集不含 0）⇒ 整解不合法，返回 `false`；
/// - 恰好 3 维必须非零 ⇒ 其余维只能取 0，把其可行集裁到 `{0}`。
///
/// **未覆盖部分**（仍按包络放宽，登记 `DBT-ENGINE-041`）：`< 3` 维被强制非零时，
/// 无法在逐维表示里判定「哪一维要归零」，包络会包含 4~6 维非零的组合。
/// 收敛路径 = 解集改为联合枚举（≤3 约束下每性格约 1545 条组合，规模可接受）。
fn enforce_max_nonzero_iv(per_ivs: &mut [Vec<i32>; 6]) -> bool {
    const MAX_NONZERO: usize = 3;
    let forced_nonzero = per_ivs
        .iter()
        .filter(|set| !set.is_empty() && !set.contains(&0))
        .count();
    if forced_nonzero > MAX_NONZERO {
        return false;
    }
    if forced_nonzero == MAX_NONZERO {
        for set in per_ivs.iter_mut() {
            if set.contains(&0) {
                set.retain(|&v| v == 0);
            }
        }
    }
    true
}

/// 一回合内的先手关系观测（缺口③通道）。
///
/// 官方规则「速度相同时，会按随机顺序触发」（CORR-BATTLE-001）⇒ 先手方是谁
/// **无法区分**「严格更快」与「平速随机先手」，观测语义按闭区间口径映射：
/// [`EnemyFirst`] ⇒ 敌方速度 ≥ 我方；[`OurFirst`] ⇒ 我方速度 ≥ 敌方。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeedOrdering {
    /// 敌方先行动（⇒ 敌速 ≥ 我速，含平速随机先手）。
    EnemyFirst,
    /// 我方先行动（⇒ 我速 ≥ 敌速，含平速随机先手）。
    OurFirst,
}

/// 先手观察 → 敌方速度维 (个体值 × 性格方向) 候选（缺口③，2026-10-04 落地）。
///
/// 正向同源：枚举 (iv × 方向) 经 [`calculate_pet_stats`] 正向算速度总量，按
/// [`SpeedOrdering`] 的闭区间语义过滤。`our_speed` 须为**结算时刻的有效速度**
/// （含等级修正等），先手类技能（priority）回合不得作为观测——两口径由调用方
/// 消解后传入（协议无关，观测可来自手动确认 / 协议动作序 / 视觉）。
/// 培养口径 = PVP 满培养；参数化版本见 [`reverse_speed_from_ordering_at`]。
pub fn reverse_speed_from_ordering(
    enemy_speed_base: i32,
    our_speed: i32,
    ordering: SpeedOrdering,
    rounding_mode: RoundingMode,
    iv_max: i32,
) -> Vec<StatCandidate> {
    reverse_speed_from_ordering_at(
        enemy_speed_base,
        our_speed,
        ordering,
        rounding_mode,
        iv_max,
        crate::cultivation::Cultivation::pvp(),
    )
}

/// [`reverse_speed_from_ordering`] 的培养参数化版本。
pub fn reverse_speed_from_ordering_at(
    enemy_speed_base: i32,
    our_speed: i32,
    ordering: SpeedOrdering,
    rounding_mode: RoundingMode,
    iv_max: i32,
    cultivation: crate::cultivation::Cultivation,
) -> Vec<StatCandidate> {
    assert!(enemy_speed_base > 0, "种族值必须大于 0");
    assert!(our_speed > 0, "我方有效速度必须大于 0");
    assert!(iv_max >= 0, "个体值上限不能为负");

    let probe_base = make_base(StatType::Speed, enemy_speed_base);
    // 同 [`reverse_single_stat_at`]：只在游戏合法档位上枚举（离散域）。
    let domain = crate::cultivation::effective_iv_domain(cultivation.breakthrough_stage, iv_max);
    let mut out = Vec::new();
    for direction in [
        NatureDirection::Up,
        NatureDirection::Neutral,
        NatureDirection::Down,
    ] {
        let nature = direction_probe_nature(StatType::Speed, direction);
        for &iv in &domain {
            let ivs = make_ivs(StatType::Speed, iv);
            let calc = calculate_pet_stats_at(&probe_base, &ivs, &nature, cultivation, rounding_mode);
            let enemy_speed = calc.speed;
            let keep = match ordering {
                SpeedOrdering::EnemyFirst => enemy_speed >= our_speed,
                SpeedOrdering::OurFirst => enemy_speed <= our_speed,
            };
            if keep {
                out.push(StatCandidate { iv, direction });
            }
        }
    }
    out
}

/// 信念解集 → 逐属性两极总属性值 (min, max)（缺口④消费面提取器）。
///
/// 对每属性，在全部解上正向计算该解可行个体值集合的总属性值，取全局两极——
/// 即 FFI 消费链 `set_enemy_variants` 两极注入所需的「敌方未知配置」区间表达
/// （受击方枚举 3750 组合的信念收窄替代品）。空信念 ⇒ `None`（观测矛盾，
/// 调用方不得注入兜底值）。
pub fn belief_stat_extremes(
    base: &PetBaseStats,
    solutions: &[NatureSolution],
    rounding_mode: RoundingMode,
) -> Option<(PetStats, PetStats)> {
    belief_stat_extremes_at(base, solutions, rounding_mode, crate::cultivation::Cultivation::pvp())
}

/// [`belief_stat_extremes`] 的培养参数化版本。
pub fn belief_stat_extremes_at(
    base: &PetBaseStats,
    solutions: &[NatureSolution],
    rounding_mode: RoundingMode,
    cultivation: crate::cultivation::Cultivation,
) -> Option<(PetStats, PetStats)> {
    if solutions.is_empty() {
        return None;
    }
    let mut mins: [i32; 6] = [i32::MAX; 6];
    let mut maxs: [i32; 6] = [i32::MIN; 6];
    for solution in solutions {
        for (i, &stat) in STAT_ORDER.iter().enumerate() {
            for &iv in &solution.per_stat_ivs[i] {
                let ivs = make_ivs(stat, iv);
                let probe = calculate_pet_stats_at(base, &ivs, &solution.nature, cultivation, rounding_mode);
                let total = total_stat_of(&probe, stat);
                mins[i] = mins[i].min(total);
                maxs[i] = maxs[i].max(total);
            }
        }
    }
    Some((
        PetStats::new(mins[0], mins[1], mins[2], mins[3], mins[4], mins[5]),
        PetStats::new(maxs[0], maxs[1], maxs[2], maxs[3], maxs[4], maxs[5]),
    ))
}

/// 单维反解候选 `(个体档, 性格方向)` → 隐含有效属性值（ADR-478 I2）。
///
/// 反向原语（[`reverse_single_stat_at`] / `damage_reverse::reverse_*_from_damage_at`）
/// 产出的 `StatCandidate` 只含 `(iv, direction)`；本函数用**同一正向公式单源**
/// [`calculate_pet_stats_at`] 把它映射回该维的面板有效值（禁止另写公式）。
/// 探针构造与反向枚举（[`direction_probe_nature`] + [`make_ivs`]）逐位同构。
pub fn stat_candidate_value(
    base: &PetBaseStats,
    stat: StatType,
    candidate: &StatCandidate,
    cultivation: crate::cultivation::Cultivation,
    rounding_mode: RoundingMode,
) -> i32 {
    let probe_base = make_base(stat, base_stat_of(base, stat));
    let ivs = make_ivs(stat, candidate.iv);
    let nature = direction_probe_nature(stat, candidate.direction);
    let calc = calculate_pet_stats_at(&probe_base, &ivs, &nature, cultivation, rounding_mode);
    total_stat_of(&calc, stat)
}

/// 单维候选集 hull：全部候选隐含有效属性的 `(min, max)`（ADR-478 I2 / D5 信念收窄）。
///
/// 空候选集 ⇒ `None`（观测矛盾 / 不在格内：显式 Unknown，不猜不扩域）。
pub fn stat_candidate_hull(
    base: &PetBaseStats,
    stat: StatType,
    candidates: &[StatCandidate],
    cultivation: crate::cultivation::Cultivation,
    rounding_mode: RoundingMode,
) -> Option<(i32, i32)> {
    if candidates.is_empty() {
        return None;
    }
    let mut min = i32::MAX;
    let mut max = i32::MIN;
    for candidate in candidates {
        let value = stat_candidate_value(base, stat, candidate, cultivation, rounding_mode);
        min = min.min(value);
        max = max.max(value);
    }
    Some((min, max))
}

/// 整只解集（`NatureSolution`）→ 逐维 `StatCandidate` 列表（ADR-478 I2 / ADR-504）。
///
/// 返回数组顺序与 [`STAT_ORDER`] 同序；每维候选按 `(iv, direction)` 升序去重
/// （方向序 `Up < Neutral < Down`），空解集 / 无可行 iv ⇒ 该维空列表（调用方按空候选
/// 显式 Unknown，不扩域，L1-019）。纯函数、确定性、不读隐藏真值（解集由观测通道给出）。
pub fn nature_solutions_to_stat_candidates(
    solutions: &[NatureSolution],
) -> [Vec<StatCandidate>; 6] {
    fn direction_rank(d: NatureDirection) -> u8 {
        match d {
            NatureDirection::Up => 0,
            NatureDirection::Neutral => 1,
            NatureDirection::Down => 2,
        }
    }
    let mut out: [Vec<StatCandidate>; 6] = Default::default();
    for sol in solutions {
        for (idx, stat) in STAT_ORDER.iter().enumerate() {
            let direction = NatureDirection::for_stat(&sol.nature, *stat);
            for &iv in &sol.per_stat_ivs[idx] {
                out[idx].push(StatCandidate { iv, direction });
            }
        }
    }
    for dim in out.iter_mut() {
        dim.sort_by(|a, b| {
            a.iv.cmp(&b.iv)
                .then_with(|| direction_rank(a.direction).cmp(&direction_rank(b.direction)))
        });
        dim.dedup();
    }
    out
}

// ──────────────────────────────────────────────
//  私有辅助：按 StatType 读写六维字段
// ──────────────────────────────────────────────

/// 探针性格：只给目标属性挂上指定方向（其余属性取值不影响目标属性结果）。
///
/// [`damage_reverse`](crate::damage_reverse) 枚举攻/防属性候选时复用同一探针口径。
pub(crate) fn direction_probe_nature(
    stat: StatType,
    direction: NatureDirection,
) -> NatureModifier {
    NatureModifier::new(
        (direction == NatureDirection::Up).then_some(stat),
        (direction == NatureDirection::Down).then_some(stat),
    )
}

fn make_base(stat: StatType, value: i32) -> PetBaseStats {
    PetBaseStats {
        hp: if stat == StatType::Hp { value } else { 1 },
        attack: if stat == StatType::Attack { value } else { 1 },
        magic_attack: if stat == StatType::MagicAttack { value } else { 1 },
        defense: if stat == StatType::Defense { value } else { 1 },
        magic_defense: if stat == StatType::MagicDefense { value } else { 1 },
        speed: if stat == StatType::Speed { value } else { 1 },
    }
}

/// 探针个体值：只给目标属性挂指定值（其余属性填 0，不影响目标属性结果）。
///
/// [`damage_reverse`](crate::damage_reverse) 枚举攻/防属性候选时复用同一探针口径。
pub(crate) fn make_ivs(stat: StatType, value: i32) -> IndividualValues {
    IndividualValues::new(
        if stat == StatType::Hp { value } else { 0 },
        if stat == StatType::Attack { value } else { 0 },
        if stat == StatType::MagicAttack { value } else { 0 },
        if stat == StatType::Defense { value } else { 0 },
        if stat == StatType::MagicDefense { value } else { 0 },
        if stat == StatType::Speed { value } else { 0 },
    )
}

fn base_stat_of(base: &PetBaseStats, stat: StatType) -> i32 {
    match stat {
        StatType::Hp => base.hp,
        StatType::Attack => base.attack,
        StatType::MagicAttack => base.magic_attack,
        StatType::Defense => base.defense,
        StatType::MagicDefense => base.magic_defense,
        StatType::Speed => base.speed,
    }
}

fn total_stat_of(stats: &PetStats, stat: StatType) -> i32 {
    match stat {
        StatType::Hp => stats.hp,
        StatType::Attack => stats.attack,
        StatType::MagicAttack => stats.magic_attack,
        StatType::Defense => stats.defense,
        StatType::MagicDefense => stats.magic_defense,
        StatType::Speed => stats.speed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::damage_core::calculate_pet_stats;

    const NORMAL: RoundingMode = RoundingMode::Normal;

    fn sample_base() -> PetBaseStats {
        PetBaseStats {
            hp: 95,
            attack: 110,
            magic_attack: 105,
            defense: 90,
            magic_defense: 92,
            speed: 100,
        }
    }

    #[test]
    fn complete_nature_rules_reject_invalid_inputs() {
        use crate::cultivation::{NatureRules, MAX_BREAKTHROUGH_STAGE};
        let mut up = [1; MAX_BREAKTHROUGH_STAGE as usize + 1];
        for version in ["", " ", " v"] {
            assert!(NatureRules::new(version, up, -1).is_err());
        }
        for down in [-100, 0, 1] {
            assert!(NatureRules::new("v", up, down).is_err());
        }
        for bad in [0, 101] {
            up[MAX_BREAKTHROUGH_STAGE as usize] = bad;
            assert!(NatureRules::new("v", up, -1).is_err());
        }
    }

    #[test]
    fn explicit_nature_versions_are_isolated() {
        use crate::cultivation::{
            nature_down_percent, nature_up_percent, Cultivation, NatureRules, MAX_BREAKTHROUGH_STAGE,
        };
        use crate::damage_core::calculate_pet_stats_at_with_rules;
        let up = std::array::from_fn(|stage| nature_up_percent(stage as i32));
        let a = NatureRules::new("a", up, nature_down_percent()).unwrap();
        let b = NatureRules::new("b", up.map(|p| p + 5), -15).unwrap();
        assert_eq!(a.version(), "a");
        let base = sample_base();
        let iv = IndividualValues::new(42, 48, 60, 0, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack));
        let calculate = |rules: &NatureRules, c, mode| {
            calculate_pet_stats_at_with_rules(&base, &iv, &nature, c, mode, rules)
        };
        for stage in 0..=MAX_BREAKTHROUGH_STAGE {
            let c = Cultivation::new(Cultivation::pvp().level, stage);
            for mode in [NORMAL, RoundingMode::Floor, RoundingMode::Ceil] {
                assert_eq!(calculate(&a, c, mode), calculate_pet_stats_at(&base, &iv, &nature, c, mode));
            }
        }
        let c = Cultivation::pvp();
        let run = |rules: &NatureRules| {
            let stats = calculate(rules, c, NORMAL);
            let solutions = reverse_pet_stats_at_with_rules(&base, &stats, NORMAL, 60, c, rules);
            assert!(solutions.iter().any(|s| s.nature == nature
                && s.per_stat_ivs.iter().zip([42, 48, 60, 0, 0, 0]).all(|(set, v)| set.contains(&v))));
            stats
        };
        let first = run(&a);
        let second = run(&b);
        assert!(second.speed > first.speed && second.attack < first.attack);
        assert_eq!(second.hp, first.hp);
        assert_eq!(run(&a), first);
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| run(&a));
            assert_eq!(run(&b), second);
            assert_eq!(worker.join().unwrap(), first);
        });
    }

    #[test]
    fn directions_match_all_natures() {
        for nature in all_natures() {
            for stat in STAT_ORDER {
                let direction = NatureDirection::for_stat(&nature, stat);
                assert_eq!(direction == NatureDirection::Up, nature.increased_stat == Some(stat));
                assert_eq!(direction == NatureDirection::Down, nature.decreased_stat == Some(stat));
            }
        }
    }

    #[test]
    fn all_natures_shape() {
        let natures = all_natures();
        assert_eq!(natures.len(), 31, "中性 + 30 个一升一降有序对");
        assert!(natures.iter().any(|n| *n == NatureModifier::neutral()));
        for &inc in &STAT_ORDER {
            for &dec in &STAT_ORDER {
                if inc != dec {
                    assert!(
                        natures.iter().any(|n| n.increased_stat == Some(inc)
                            && n.decreased_stat == Some(dec)),
                        "缺性格 ({inc:?}↑, {dec:?}↓)"
                    );
                }
            }
        }
    }

    #[test]
    fn single_stat_hand_computed() {
        // base=100, iv=60, 中性: round(round(1.1×100 + 0.55×60 + 10) × 1.0) + 50 = 153 + 50 = 203
        let neutral = reverse_single_stat(StatType::Attack, 100, 203, NORMAL, 60);
        assert!(
            neutral
                .iter()
                .any(|c| c.iv == 60 && c.direction == NatureDirection::Neutral),
            "cands={neutral:?}"
        );
        // 同 base / iv，性格提升（旧序：round(153 × 1.2) + 50 = 184 + 50 = 234；
        // 2026-10-25 修订二回退确认，龙息帕尔实测 6/6）
        let up = reverse_single_stat(StatType::Attack, 100, 234, NORMAL, 60);
        assert!(
            up.iter()
                .any(|c| c.iv == 60 && c.direction == NatureDirection::Up),
            "cands={up:?}"
        );
    }

    #[test]
    fn round_trip_recovers_true_config() {
        let base = sample_base();
        // 真值必须同时满足两条游戏规则：合法档位（{0,42,48,54,60}）+ **最多 3 维非零**。
        let truth_ivs = IndividualValues::new(42, 48, 60, 0, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack));
        let observed = calculate_pet_stats(&base, &truth_ivs, &nature, NORMAL);

        let solutions = reverse_pet_stats(&base, &observed, NORMAL, 60);
        assert!(!solutions.is_empty(), "合法观测必须有解");

        let hit = solutions
            .iter()
            .find(|s| s.nature == nature)
            .expect("真值性格必须在解集中");
        for (i, &truth) in [42, 48, 60, 0, 0, 0].iter().enumerate() {
            assert!(
                hit.per_stat_ivs[i].contains(&truth),
                "stat[{i}] 可行 ivs={:?} 缺真值 {truth}",
                hit.per_stat_ivs[i]
            );
        }
    }

    #[test]
    fn impossible_observation_returns_empty() {
        let base = sample_base();
        // 各属性公式空间下界远高于 1 ⇒ 观测矛盾，必须空解（禁止兜底）
        let observed = PetStats::new(1, 1, 1, 1, 1, 1);
        assert!(reverse_pet_stats(&base, &observed, NORMAL, 60).is_empty());
    }

    #[test]
    fn iv_max_bounds_search_space() {
        // iv=60 的观测在 iv_max=30 的搜索空间下不可达（组合被裁剪）
        let cands = reverse_single_stat(StatType::Attack, 100, 203, NORMAL, 30);
        assert!(cands.iter().all(|c| c.iv <= 30));
        assert!(!cands.iter().any(|c| c.iv == 60));
    }

    #[test]
    fn speed_only_scenario() {
        // 先手观察场景：仅有速度一维观测（速度线 Phase 3 收窄的素材形态）
        let base = sample_base(); // speed 基础 100
        let truth = IndividualValues::new(0, 0, 0, 0, 0, 42);
        let nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Hp));
        let observed = calculate_pet_stats(&base, &truth, &nature, NORMAL);

        let cands = reverse_single_stat(StatType::Speed, base.speed, observed.speed, NORMAL, 60);
        assert!(
            cands
                .iter()
                .any(|c| c.iv == 42 && c.direction == NatureDirection::Up),
            "cands={cands:?}"
        );
    }

    #[test]
    fn speed_ordering_closed_interval_semantics() {
        // 真值：speed base=100, iv=42, ↑ ⇒ 总速度见 speed_only_scenario
        let truth = IndividualValues::new(0, 0, 0, 0, 0, 42);
        let truth_nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Hp));
        let truth_speed = calculate_pet_stats(&sample_base(), &truth, &truth_nature, NORMAL).speed;

        // 敌方先手（敌速 ≥ 我速）：真值速度恰好等于我速时必须保留（平速随机先手不可排除）
        let cands = reverse_speed_from_ordering(100, truth_speed, SpeedOrdering::EnemyFirst, NORMAL, 60);
        assert!(
            cands.iter().any(|c| c.iv == 42 && c.direction == NatureDirection::Up),
            "平速边界必须保留（随机先手语义），cands.len={}",
            cands.len()
        );
        // 敌方先手 ⇒ 候选速度全部 ≥ 我速（正向验证）
        for c in &cands {
            let nature = NatureModifier::new(
                (c.direction == NatureDirection::Up).then_some(StatType::Speed),
                (c.direction == NatureDirection::Down).then_some(StatType::Speed),
            );
            let speed = calculate_pet_stats(
                &make_base(StatType::Speed, 100),
                &make_ivs(StatType::Speed, c.iv),
                &nature,
                NORMAL,
            )
            .speed;
            assert!(speed >= truth_speed, "候选 {c:?} 速度 {speed} 低于我方 {truth_speed}");
        }

        // 我方先手（我速 ≥ 敌速）：真值(敌速=我速)同样保留，且更快方向的高段候选被剔除
        let our = reverse_speed_from_ordering(100, truth_speed, SpeedOrdering::OurFirst, NORMAL, 60);
        assert!(
            our.iter().any(|c| c.iv == 42 && c.direction == NatureDirection::Up),
            "平速边界对称保留"
        );
        let max_cand_speed = our
            .iter()
            .map(|c| {
                let nature = NatureModifier::new(
                    (c.direction == NatureDirection::Up).then_some(StatType::Speed),
                    (c.direction == NatureDirection::Down).then_some(StatType::Speed),
                );
                calculate_pet_stats(
                    &make_base(StatType::Speed, 100),
                    &make_ivs(StatType::Speed, c.iv),
                    &nature,
                    NORMAL,
                )
                .speed
            })
            .max()
            .unwrap();
        assert_eq!(max_cand_speed, truth_speed, "我方先手 ⇒ 候选上界 = 我方速度");
    }

    #[test]
    fn speed_ordering_narrows_and_lifts() {
        // 缺口③→④链路：先手观察 → 速度候选 → 信念提升 → 两极提取
        use crate::damage_reverse::{filter_solutions_by_stat_candidates, solutions_from_partial_observation};

        let base = sample_base();
        // 我方有效速度 200（该种族速度上限 234 内），敌方先手 ⇒ 敌速 ≥ 200
        let cands = reverse_speed_from_ordering(base.speed, 200, SpeedOrdering::EnemyFirst, NORMAL, 60);
        assert!(!cands.is_empty());
        let belief = solutions_from_partial_observation(StatType::Speed, &cands, 60);
        assert!(!belief.is_empty());

        // 第二源：0x0102 风格速度 total 反解（另一观测通道），真值 iv=42 ↑
        let truth_speed_total = calculate_pet_stats(
            &base,
            &IndividualValues::new(0, 0, 0, 0, 0, 42),
            &NatureModifier::new(Some(StatType::Speed), Some(StatType::Hp)),
            NORMAL,
        )
        .speed;
        let total_cands = reverse_single_stat(StatType::Speed, base.speed, truth_speed_total, NORMAL, 60);
        let narrowed = filter_solutions_by_stat_candidates(&belief, StatType::Speed, &total_cands);
        assert!(
            narrowed.len() < belief.len(),
            "total 反解须进一步收窄：{} → {}",
            belief.len(),
            narrowed.len()
        );

        // 两极提取：速度下界 ≥ 200（先手观测），上界 = 真值速度（total 精确反解锁定上界）
        let (mins, maxs) = belief_stat_extremes(&base, &narrowed, NORMAL).expect("非空信念必有两极");
        assert!(mins.speed >= 200, "速度下界须受先手观测约束：{}", mins.speed);
        assert_eq!(maxs.speed, truth_speed_total, "速度上界被精确 total 锁定");
    }

    #[test]
    fn belief_extremes_empty_returns_none() {
        assert!(belief_stat_extremes(&sample_base(), &[], NORMAL).is_none());
    }

    #[test]
    fn belief_extremes_cover_truth() {
        // 六维全量反解信念的两极必须罩住真值六维
        let base = sample_base();
        // 合法档位 + 最多 3 维非零（同上）。
        let truth_ivs = IndividualValues::new(42, 48, 60, 0, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack));
        let observed = calculate_pet_stats(&base, &truth_ivs, &nature, NORMAL);

        let solutions = reverse_pet_stats(&base, &observed, NORMAL, 60);
        assert!(!solutions.is_empty());
        let (mins, maxs) = belief_stat_extremes(&base, &solutions, NORMAL).unwrap();

        let truth = [
            observed.hp,
            observed.attack,
            observed.magic_attack,
            observed.defense,
            observed.magic_defense,
            observed.speed,
        ];
        let mins_arr = [mins.hp, mins.attack, mins.magic_attack, mins.defense, mins.magic_defense, mins.speed];
        let maxs_arr = [maxs.hp, maxs.attack, maxs.magic_attack, maxs.defense, maxs.magic_defense, maxs.speed];
        for i in 0..6 {
            assert!(mins_arr[i] <= truth[i], "属性[{i}] 下界 {} 超过真值 {}", mins_arr[i], truth[i]);
            assert!(maxs_arr[i] >= truth[i], "属性[{i}] 上界 {} 低于真值 {}", maxs_arr[i], truth[i]);
        }
    }

    // ── 2026-11-10：枚举域改为游戏合法档位（「物防 2/物防 6」修正） ──────────

    /// 「物防 12」这类非法档位即使算出同一面板值，也不能出现在候选里。
    ///
    /// 回归锚点：连续枚举 `0..=60` 时代，反解会返回内部 12/36，UI 按 ÷6 换算后
    /// 上屏「物防 2 / 物防 6」——游戏个体只有 {0,7,8,9,10}（公式个体 {0,42,48,54,60}）。
    #[test]
    fn illegal_iv_never_returned_even_if_same_total() {
        use crate::cultivation::PVP_EFFECTIVE_IV_CANDIDATES;
        let cultivation = crate::cultivation::Cultivation::pvp();
        let probe_base = make_base(StatType::Defense, 90);
        let neutral = NatureModifier::neutral();

        let mut hit_illegal_total = 0;
        for iv in 0..=60 {
            let ivs = make_ivs(StatType::Defense, iv);
            let total = total_stat_of(
                &calculate_pet_stats_at(&probe_base, &ivs, &neutral, cultivation, NORMAL),
                StatType::Defense,
            );
            let cands =
                reverse_single_stat_at(StatType::Defense, 90, total, NORMAL, 60, cultivation);
            for c in &cands {
                assert!(
                    PVP_EFFECTIVE_IV_CANDIDATES.contains(&c.iv),
                    "反解返回非法个体档位 iv={}（total={}）",
                    c.iv,
                    total
                );
            }
            if !PVP_EFFECTIVE_IV_CANDIDATES.contains(&iv) && !cands.is_empty() {
                hit_illegal_total += 1;
            }
        }
        assert!(
            hit_illegal_total > 0,
            "用例失效：连续域时代的非法档位没有一条能复现同面板值，回归断言变成空测"
        );
    }

    /// 合法档位必须仍能被反解命中（域收窄不能带来假阴性）。
    #[test]
    fn legal_iv_still_recovered() {
        let cultivation = crate::cultivation::Cultivation::pvp();
        let probe_base = make_base(StatType::Defense, 90);
        let neutral = NatureModifier::neutral();
        for &iv in &crate::cultivation::PVP_EFFECTIVE_IV_CANDIDATES {
            let ivs = make_ivs(StatType::Defense, iv);
            let total = total_stat_of(
                &calculate_pet_stats_at(&probe_base, &ivs, &neutral, cultivation, NORMAL),
                StatType::Defense,
            );
            let cands =
                reverse_single_stat_at(StatType::Defense, 90, total, NORMAL, 60, cultivation);
            assert!(
                cands.iter().any(|c| c.iv == iv),
                "合法档位 iv={iv}（total={total}）未被反解命中"
            );
        }
    }

    /// 「单只最多 3 维非零」跨维约束：4 维强制非零 ⇒ 整解不合法；
    /// 恰好 3 维强制非零 ⇒ 其余维裁到 0。
    #[test]
    fn max_three_nonzero_iv_constraint() {
        let mut four: [Vec<i32>; 6] = [
            vec![42],
            vec![42],
            vec![42],
            vec![48],
            vec![0, 42],
            vec![0],
        ];
        assert!(!enforce_max_nonzero_iv(&mut four), "4 维强制非零必须判非法");

        let mut three: [Vec<i32>; 6] = [
            vec![42],
            vec![48],
            vec![54],
            vec![0, 42],
            vec![0],
            vec![0, 60],
        ];
        assert!(enforce_max_nonzero_iv(&mut three));
        assert_eq!(three[3], vec![0], "已 3 维强制非零 ⇒ 其余维只能取 0");
        assert_eq!(three[5], vec![0]);
        assert_eq!(three[2], vec![54], "强制非零维的可行集不得被改动");
    }

    #[test]
    fn nature_solutions_to_stat_candidates_projects_and_dedups() {
        let up_attack = NatureModifier::new(Some(StatType::Attack), Some(StatType::Speed));
        let neutral = NatureModifier::neutral();
        let sol_a = NatureSolution {
            nature: up_attack,
            per_stat_ivs: [
                vec![0, 42],
                vec![48, 42],
                vec![],
                vec![0],
                vec![0],
                vec![54],
            ],
        };
        let sol_b = NatureSolution {
            nature: neutral,
            per_stat_ivs: [vec![0], vec![42], vec![], vec![], vec![], vec![]],
        };
        let dims = nature_solutions_to_stat_candidates(&[sol_a, sol_b]);
        // 顺序 = STAT_ORDER = [Hp, Attack, MagicAttack, Defense, MagicDefense, Speed]
        assert_eq!(
            dims[0],
            vec![
                StatCandidate { iv: 0, direction: NatureDirection::Neutral },
                StatCandidate { iv: 42, direction: NatureDirection::Neutral },
            ]
        );
        // Attack：42 同时以 Up（sol_a）与 Neutral（sol_b）出现，按 (iv, direction) 升序去重。
        assert_eq!(
            dims[1],
            vec![
                StatCandidate { iv: 42, direction: NatureDirection::Up },
                StatCandidate { iv: 42, direction: NatureDirection::Neutral },
                StatCandidate { iv: 48, direction: NatureDirection::Up },
            ]
        );
        assert!(dims[2].is_empty(), "无可行 iv 的维输出空列表");
        assert_eq!(dims[5], vec![StatCandidate { iv: 54, direction: NatureDirection::Down }]);
        assert!(nature_solutions_to_stat_candidates(&[]).iter().all(Vec::is_empty));
    }
}
