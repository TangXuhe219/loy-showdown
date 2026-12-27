//! 培养域（等级 × 突破星级 × 个体值换算 × 星级成长值）——游戏规则数值单一真相源
//! （L1-018：目标端禁止自行硬编码，FFI/WASM 必须经导出消费）。
//!
//! 证据链（2026-10-25 落地，ADR 见 docs/adr）：
//! - 数据源：external-source `stat-f32-round-down` 金标准 846 行公开审计（游戏客户端
//!   PETBASE_CONF / BREAK_NUMBER_CONF / GROW_LEVEL_CONF / PET_GLOBAL_CONFIG 的
//!   社区权威蒸馏），fixture 存档 `tests/fixtures/stat_f32_audit.json`，
//!   蒸馏脚本 `tools/fetch_stat_f32_fixture.py`；
//! - 公式个体 = 原始个体 × (min(突破阶段,5) + 1)：846/846 全量验证（stage ≤ 5）；
//!   **6~10 星封顶 ×6**（2026-11-05 五宠实机定案，ADR-290）；
//! - 星级成长值：HP = 20×阶段、非 HP = 10×阶段：846/846 全量验证
//!   （`growth_stat_bonus` 字段，L60/5星 = +100/+50 与既有公式尾部常数吻合）；
//! - 星级上限 0~10（2026-10-29 用户口径由 0~8 上调）；**星级与等级完全解耦**，不存在任何
//!   「等级 → 星级」门槛（1 级也能升到 10 星），唯一门槛方向是「成长等级 + 材料 → 星级」。
//! - **6~10 星（觉醒阶段）面板规则（2026-11-05 五宠实机定案，ADR-290）**：公式个体倍率
//!   封顶 ×6、性格提升% 封顶 20%、非 HP 属性在性格乘算前 +10（不随觉醒层数增长）、
//!   生命不加 10 且成长加成无封顶。1~5 星行为与 846 金标准逐位恒等。
//!   游戏内 6~10 星无独立星标，为「圆环觉醒」档（5 星 + 觉醒 N 次）。
//!
//! PVE 野怪假设：无培养（0星、成长值 0、公式个体 = 原始个体×1）——[待实证]，
//! 已登记数据债（见 docs/数据债台账.md）。

use crate::damage_core::{IndividualValues, StatType};

/// PVP 平衡等级（现行天梯口径；快照/预览链缺省等级）。
pub const PVP_LEVEL: i32 = 60;

/// 等级合法上界（ADR-478 D2：等级合法域 1..=60；与 [`PVP_LEVEL`] 同值，满级口径）。
pub const MAX_LEVEL: i32 = 60;

/// 最高突破星级（0~10；2026-10-29 用户口径由 8 上调为 10）。
///
/// 游戏内语义：**星级 0~5 + 觉醒 0~5**（圆环觉醒档），引擎 stage = 星级 + 觉醒。
pub const MAX_BREAKTHROUGH_STAGE: i32 = 10;

/// 每星级对应的成长等级跨度（升 1 星 = 成长等级 +10）。
pub const GROWTH_PER_STAGE: i32 = 10;

/// 成长等级上限 = **5 星满配 50**（2026-11-06 用户口径 + 五宠实机定案）。
///
/// 成长等级只与**星级**挂钩（升到 N 星需成长 ≥ 10×N，N ≤ 5），**觉醒不增加也不消耗
/// 成长等级**（觉醒消耗「灵魂 / 契约本源」等材料）；五只 8/9/10 星样本的成长值
/// 全部为 HP100/其余50 = 成长等级 50，与 5 星满配一致（ADR-292 / DBT-ENGINE-039）。
pub const MAX_GROWTH_LEVEL: i32 = GROWTH_PER_STAGE * PVP_STANDARD_STAGE;

/// 站内展示 / 天梯平衡的标准突破星级（历史 5 星口径，不随上限提升而漂移）。
pub const PVP_STANDARD_STAGE: i32 = 5;

/// 标准口径的成长等级（5 星满配 = 50）。
pub const PVP_STANDARD_GROWTH_LEVEL: i32 = GROWTH_PER_STAGE * PVP_STANDARD_STAGE;

/// 原始个体上限（单属性，游戏 PETBASE_CONF：0 或 7~10）。
pub const RAW_IV_MAX: i32 = 10;

/// 原始个体合法取值域（升序；倍率换算见 [`effective_iv`]）。
pub const RAW_IV_VALUES: [i32; 5] = [0, 7, 8, 9, 10];

/// 星级突破所需的最低成长等级：`(stage, minimum_grow_times)`。
///
/// **不含任何等级门槛**——等级与星级完全解耦，1 级也能升到 [`MAX_BREAKTHROUGH_STAGE`]
/// （2026-10-26 用户口径）。唯一约束方向是「成长等级 + 材料 → 星级」。
///
/// 6~10（觉醒档）**不再追加成长门槛**：觉醒只看材料，成长需求沿用 5 星满配 50
/// （2026-11-06 用户口径 + 五宠实机样本，ADR-292）。
pub const BREAKTHROUGH_STAGE_REQUIREMENTS: [(i32, i32); 11] = [
    (0, 0),
    (1, 10),
    (2, 20),
    (3, 30),
    (4, 40),
    (5, 50),
    (6, 50),
    (7, 50),
    (8, 50),
    (9, 50),
    (10, 50),
];

/// 培养上下文：等级 + 突破星级 + 成长等级（属性公式的三个培养自由度）。
///
/// 成长等级（游戏内「成长等级」/ 资质页「成长值」÷倍率）：**独立培养轴，不由星级推导**。
/// 每星级 10 级，刚升星时为 0；成长值 = 成长等级 × 2（HP）/ × 1（其他）。
/// 证据（2026-10-25 资质页六连）：火神 3 星（资质 +32 = 原始 8×4）成长值 40，
/// 而同为 3 星的玳塔成长值 30 ⇒ 成长等级可独立于星级（DBT-ENGINE-026 → ADR-190 修订八）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cultivation {
    /// 等级（1~60）。
    pub level: i32,
    /// 突破星级（0~10，与等级完全解耦）。
    pub breakthrough_stage: i32,
    /// 成长等级（0~50；0 = 刚升星，每星级 10 级）。成长值 = 等级 × 2（HP）/ × 1（其他）。
    pub growth_level: i32,
}

impl Cultivation {
    /// 便捷构造：成长等级取「星级满配」min(10×星, 50)。
    ///
    /// **觉醒档（stage > 5）不再提高成长**：觉醒只看材料，成长上限恒为 5 星满配 50
    /// （2026-11-06 用户口径 + 五宠实机定案；旧实现按 10×stage 会在觉醒 5 推出 100
    /// → 面板成长值 200/100，全错，ADR-292）。
    pub const fn new(level: i32, breakthrough_stage: i32) -> Self {
        let star = if breakthrough_stage > PVP_STANDARD_STAGE {
            PVP_STANDARD_STAGE
        } else {
            breakthrough_stage
        };
        Self {
            level,
            breakthrough_stage,
            growth_level: GROWTH_PER_STAGE * star,
        }
    }

    /// 显式指定成长等级（资质页「成长值」÷2 对 HP、÷1 对其他）。
    pub const fn with_growth_level(
        level: i32,
        breakthrough_stage: i32,
        growth_level: i32,
    ) -> Self {
        Self {
            level,
            breakthrough_stage,
            growth_level,
        }
    }

    /// PVP 标准培养口径（60级 / 5星 / 成长 50）——现行天梯平衡默认，不随星级上限提升。
    pub const fn pvp() -> Self {
        Self::new(PVP_LEVEL, PVP_STANDARD_STAGE)
    }

    /// PVE 野怪口径（0星无培养假设，等级随关卡）。
    pub const fn wild(level: i32) -> Self {
        Self::new(level, 0)
    }
}

impl Default for Cultivation {
    fn default() -> Self {
        Self::pvp()
    }
}

/// 公式个体 = 原始个体 × (min(突破阶段, 5) + 1)。
///
/// external-source `individual_rule` 846/846 验证（样本 stage ≤ 5）；**6~10 星（觉醒阶段）
/// 倍率封顶在 5 星口径 ×6**——2026-11-05 五宠实机面板定案（8/9/10 星资质页天分加值
/// 均显示 +60 = 原始个体 10 × 6，且按 ×6 反解面板逐位命中），旧同式外推（stage+1 →
/// ×7~×11）被实拍否证（ADR-290）。
pub const fn effective_iv(raw_iv: i32, breakthrough_stage: i32) -> i32 {
    let capped_stage = if breakthrough_stage > PVP_STANDARD_STAGE {
        PVP_STANDARD_STAGE
    } else {
        breakthrough_stage
    };
    raw_iv * (capped_stage + 1)
}

/// 公式个体 → 原始个体**纯查表反查**（ADR-351 P2 B4 装配侧映射）。
///
/// 用途：B4 个体值显示恒**原始档** [`RAW_IV_VALUES`] {0,7,8,9,10}（ADR-327；用户
/// 2026-11-17 裁定），而 stat_reverse 反解产出是公式档（5 星 PVP = 原始×6 =
/// [0,42,48,54,60]，且 stat_reverse 恒钉 5 星）——装配方用本函数把 effective
/// 反查回 raw 再上屏。倍率 ≥1 且原始档互异 ⇒ 反查唯一，无歧义。
///
/// 值域外（如 25/30/31 等非法档位）⇒ `None`：**输入可疑，调用方必须丢弃留痕**，
/// 禁止就近取整 / 外推（L1-019：近似值不得以「看起来正确」形态流入下游）。
pub fn raw_iv_from_effective(effective: i32, breakthrough_stage: i32) -> Option<i32> {
    RAW_IV_VALUES
        .iter()
        .copied()
        .find(|&raw| effective_iv(raw, breakthrough_stage) == effective)
}

/// 性格「提升项」加成百分比 = min(10 + 2×星级, 20)（0星10% → 5星20% 封顶）。
///
/// 线性段为 2026-10-26 实测反解；**封顶 20% = 5 星口径**（2026-11-05 五宠实机定案：
/// 8/9/10 星速度↑面板仍按 ×1.2 逐位命中，旧同式外推 26%/28%/30% 被否证，ADR-290）。
pub const fn nature_up_percent(breakthrough_stage: i32) -> i32 {
    const NATURE_UP_PERCENT_CAP: i32 = 20;
    let linear = 10 + 2 * breakthrough_stage;
    if linear > NATURE_UP_PERCENT_CAP {
        NATURE_UP_PERCENT_CAP
    } else {
        linear
    }
}

/// 性格「降低项」加成百分比（恒 −10%）。
pub const fn nature_down_percent() -> i32 {
    -10
}

/// 单次计算使用的完整性格规则。版本由宿主绑定，数组下标为突破阶段。
/// 不改变已有培养入口、技能描述或快照格式。
#[derive(Debug)]
pub struct NatureRules {
    version: String,
    up: [i32; MAX_BREAKTHROUGH_STAGE as usize + 1],
    down: i32,
}

impl NatureRules {
    /// 单位为整数百分比。试点限定提升 1..=100、降低 -99..=-1，
    /// 保证方向不反转且降低后保留正倍率。缺行/多行不能构造定长数组。
    pub fn new(
        version: &str,
        up: [i32; MAX_BREAKTHROUGH_STAGE as usize + 1],
        down: i32,
    ) -> Result<Self, &'static str> {
        if version.is_empty() || version.trim() != version {
            return Err("性格规则版本为空或带首尾空白");
        }
        if !up.iter().all(|p| (1..=100).contains(p)) {
            return Err("性格提升百分比越界");
        }
        if !(-99..=-1).contains(&down) {
            return Err("性格降低百分比越界");
        }
        Ok(Self { version: version.to_owned(), up, down })
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    pub(crate) fn percentages(&self, stage: i32) -> (i32, i32) {
        (self.up[stage as usize], self.down)
    }
}

/// 成长值：HP = 2×成长等级，非 HP = 1×成长等级（游戏内「每级 HP +2 / 其余 +1」）。
///
/// 旧口径 `10×星级` 等价于「成长等级 = 10×星」（升星即满）——多数样本符合，
/// 但火神 3 星成长等级 40 证明可独立培养（ADR-190 修订八）。
pub const fn growth_bonus(stat: StatType, growth_level: i32) -> i32 {
    if matches!(stat, StatType::Hp) {
        2 * growth_level
    } else {
        growth_level
    }
}

/// 标准口径（5星）公式个体候选域 = [`RAW_IV_VALUES`] × 6。
///
/// 与既有预览枚举口径 `[0, 42, 48, 54, 60]` 恒等（原始个体域 × (5+1)）。
/// 固定使用 [`PVP_STANDARD_STAGE`]，不随星级上限提升而漂移。
pub const PVP_EFFECTIVE_IV_CANDIDATES: [i32; 5] = [
    effective_iv(0, PVP_STANDARD_STAGE),
    effective_iv(7, PVP_STANDARD_STAGE),
    effective_iv(8, PVP_STANDARD_STAGE),
    effective_iv(9, PVP_STANDARD_STAGE),
    effective_iv(10, PVP_STANDARD_STAGE),
];

/// 公式个体**合法候选域**（升序、去重、`≤ cap`）= [`RAW_IV_VALUES`] × (min(星级,5)+1)。
///
/// 游戏的个体值是**离散档位**（原始每维 0 或 7~10，单只最多 3 维非零），
/// **不是连续整数**。反解器必须在合法域内枚举：连续枚举 `0..=iv_max` 会把
/// 「恰好算出同一面板值的非法整数」当成可行解——2026-11-10 事故即此：
/// 反解给出内部 12 / 36，UI 按 ÷6 换算后上屏「物防 2 / 物防 6」（游戏不存在该档位）。
///
/// 域随星级变化（`公式个体 = 原始个体 × (min(星级,5)+1)`）：
/// - 5 星（PVP 标准）⇒ `[0, 42, 48, 54, 60]`（与 [`PVP_EFFECTIVE_IV_CANDIDATES`] 恒等）；
/// - 0 星（PVE 野怪）⇒ `[0, 7, 8, 9, 10]`（= [`RAW_IV_VALUES`]）。
///
/// `cap` 保留既有 `iv_max` 入参语义（只做上限裁剪，不再代表枚举步长）。
pub fn effective_iv_domain(breakthrough_stage: i32, cap: i32) -> Vec<i32> {
    assert!(cap >= 0, "个体值上限不能为负");
    let mut out: Vec<i32> = Vec::with_capacity(RAW_IV_VALUES.len());
    for &raw in &RAW_IV_VALUES {
        let v = effective_iv(raw, breakthrough_stage);
        if v <= cap && !out.contains(&v) {
            out.push(v);
        }
    }
    out
}

/// 把原始个体六维（0~10）换算为公式个体六维。
pub fn effective_ivs(
    raw: &IndividualValues,
    breakthrough_stage: i32,
) -> IndividualValues {    IndividualValues::new(
        effective_iv(raw.hp, breakthrough_stage),
        effective_iv(raw.attack, breakthrough_stage),
        effective_iv(raw.magic_attack, breakthrough_stage),
        effective_iv(raw.defense, breakthrough_stage),
        effective_iv(raw.magic_defense, breakthrough_stage),
        effective_iv(raw.speed, breakthrough_stage),
    )
}

/// 原始个体六维全取某值（探针/默认构造便捷函数）。
pub const fn raw_ivs_all(value: i32) -> IndividualValues {
    IndividualValues::new(value, value, value, value, value, value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn breakthrough_has_no_level_gate() {
        // 星级只受成长等级 + 材料约束，等级与星级完全解耦：1 级也能直接 10 星。
        let maxed = Cultivation::new(1, MAX_BREAKTHROUGH_STAGE);
        assert_eq!(maxed.level, 1);
        assert_eq!(maxed.breakthrough_stage, 10);
        // 成长上限恒为 5 星满配 50：觉醒不提高成长（2026-11-06 用户口径 + 五宠实机）
        assert_eq!(maxed.growth_level, MAX_GROWTH_LEVEL);
        assert_eq!(MAX_GROWTH_LEVEL, 50);
        // 门槛表：0~5 星逐星 +10；6~10（觉醒档）不追加成长门槛，沿用 50。
        assert_eq!(BREAKTHROUGH_STAGE_REQUIREMENTS.len(), 11);
        for (idx, &(stage, min_grow_times)) in BREAKTHROUGH_STAGE_REQUIREMENTS.iter().enumerate() {
            assert_eq!(stage, idx as i32);
            let expected = std::cmp::min(GROWTH_PER_STAGE * stage, MAX_GROWTH_LEVEL);
            assert_eq!(min_grow_times, expected, "stage {stage} 成长门槛");
        }
    }

    #[test]
    fn awakening_does_not_raise_growth_level() {
        // 觉醒档的默认成长等级恒为 50（不是 10×stage）——旧实现会推出 60~100，
        // 面板成长值随之翻倍（HP 200 / 其余 100），与实机 100/50 冲突。
        for stage in [6, 7, 8, 9, 10] {
            assert_eq!(Cultivation::new(60, stage).growth_level, 50, "stage {stage}");
        }
        assert_eq!(Cultivation::new(60, 3).growth_level, 30);
        assert_eq!(Cultivation::new(60, 5).growth_level, 50);
    }

    #[test]
    fn effective_iv_caps_at_five_star_multiplier() {
        assert_eq!(effective_iv(0, 0), 0);
        assert_eq!(effective_iv(10, 0), 10);
        assert_eq!(effective_iv(10, 5), 60);
        assert_eq!(effective_iv(8, 4), 40);
        // 觉醒阶段（6~10 星）倍率封顶在 5 星口径 ×6（2026-11-05 五宠实机定案）
        assert_eq!(effective_iv(10, 6), 60);
        assert_eq!(effective_iv(10, 8), 60);
        assert_eq!(effective_iv(10, MAX_BREAKTHROUGH_STAGE), 60);
    }

    /// ADR-351 P2 B4：raw↔effective 每档双向恒等 + 域外值丢弃 + 0/5 星两极性。
    #[test]
    fn raw_iv_from_effective_roundtrip_and_out_of_domain() {
        // 双向：全星级 × 全原始档，raw → effective → raw 恒等（含觉醒档封顶）。
        for stage in 0..=MAX_BREAKTHROUGH_STAGE {
            for &raw in &RAW_IV_VALUES {
                let eff = effective_iv(raw, stage);
                assert_eq!(
                    raw_iv_from_effective(eff, stage),
                    Some(raw),
                    "stage {stage} raw {raw} 反查必须回到自身"
                );
            }
        }
        // 两极性：0 星 = 原始档原样（×1）；5 星 = 公式档（×6）。
        assert_eq!(raw_iv_from_effective(0, 0), Some(0));
        assert_eq!(raw_iv_from_effective(10, 0), Some(10));
        assert_eq!(raw_iv_from_effective(42, PVP_STANDARD_STAGE), Some(7));
        assert_eq!(raw_iv_from_effective(60, PVP_STANDARD_STAGE), Some(10));
        // 觉醒档与 5 星同口径 ×6（stat_reverse 恒钉 5 星 ⇒ 装配方按 5 星反查同效）。
        assert_eq!(raw_iv_from_effective(60, 8), Some(10));
        // 域外值 ⇒ None（丢弃不猜，L1-019）：非档位整数（含反解事故值 12/36 的换算域）。
        for &bad in &[25, 30, 31, 1, 6, 11, 12, 36, 61, -1] {
            assert_eq!(
                raw_iv_from_effective(bad, PVP_STANDARD_STAGE),
                None,
                "5 星域外档 {bad} 必须丢弃"
            );
            assert_eq!(raw_iv_from_effective(bad, 0), None, "0 星域外档 {bad} 必须丢弃");
        }
    }

    #[test]
    fn nature_up_percent_caps_at_five_star_value() {
        assert_eq!(nature_up_percent(0), 10);
        assert_eq!(nature_up_percent(5), 20);
        // 觉醒阶段封顶 20%（2026-11-05 五宠实机定案：8/9/10 星速度↑仍 ×1.2）
        assert_eq!(nature_up_percent(6), 20);
        assert_eq!(nature_up_percent(10), 20);
    }

    #[test]
    fn growth_bonus_doubles_for_hp() {
        // 参数语义 = 成长等级（5 星满配 = 50 = MAX_GROWTH_LEVEL）
        assert_eq!(growth_bonus(StatType::Hp, 50), 100);
        assert_eq!(growth_bonus(StatType::Defense, 50), 50);
        assert_eq!(growth_bonus(StatType::Speed, 0), 0);
        assert_eq!(growth_bonus(StatType::Hp, 30), 60);
        assert_eq!(growth_bonus(StatType::Hp, MAX_GROWTH_LEVEL), 100);
        assert_eq!(growth_bonus(StatType::Attack, MAX_GROWTH_LEVEL), 50);
    }

    /// 2026-11-05 五宠实机面板回归锁（ADR-290 · 觉醒阶段封顶规则）。
    ///
    /// 样本 = 用户朋友提供的 5 只高星宠物基础属性页（60级 / 成长值 生命100 其余50 /
    /// 个体加点见各行），面板为游戏内实拍。
    #[test]
    fn ring_stage_five_pet_panel_regression_lock() {
        use crate::damage_core::{calculate_pet_stats_at, NatureModifier, PetBaseStats, RoundingMode};

        // (名字, stage, base(6), rawiv(6), nature(up,down), 期望面板(6))
        let cases: &[(&str, i32, [i32; 6], [i32; 6], (Option<StatType>, Option<StatType>), [i32; 6])] = &[
            (
                "冰钻布鲁斯",
                9,
                [73, 90, 21, 114, 88, 90],
                [10, 10, 0, 0, 0, 10],
                (Some(StatType::Attack), Some(StatType::MagicAttack)),
                [345, 220, 80, 185, 157, 192],
            ),
            (
                "火神",
                10,
                [117, 139, 61, 94, 72, 130],
                [10, 10, 0, 0, 0, 10],
                (Some(StatType::Attack), Some(StatType::MagicAttack)),
                [420, 285, 119, 163, 139, 236],
            ),
            (
                "迪莫",
                10,
                [120, 80, 80, 105, 105, 92],
                [0, 10, 10, 0, 0, 10],
                (Some(StatType::Speed), Some(StatType::MagicDefense)),
                [374, 181, 181, 175, 163, 223],
            ),
            (
                "龙息帕尔",
                8,
                [130, 127, 57, 131, 87, 100],
                [10, 10, 0, 0, 0, 10],
                (Some(StatType::Attack), Some(StatType::MagicAttack)),
                [442, 270, 116, 204, 156, 203],
            ),
            (
                "恶魔狼",
                8,
                [115, 114, 45, 91, 63, 120],
                [10, 10, 0, 0, 10, 0],
                (Some(StatType::Attack), Some(StatType::MagicAttack)),
                [417, 252, 104, 160, 162, 192],
            ),
        ];

        for (name, stage, base, raw, (up, dn), expect) in cases {
            let base_stats = PetBaseStats::new(base[0], base[1], base[2], base[3], base[4], base[5]);
            let raw_ivs = IndividualValues::new(raw[0], raw[1], raw[2], raw[3], raw[4], raw[5]);
            let nature = NatureModifier::new(*up, *dn);
            let cultivation = Cultivation::with_growth_level(60, *stage, 50);
            let stats = calculate_pet_stats_at(
                &base_stats,
                &effective_ivs(&raw_ivs, *stage),
                &nature,
                cultivation,
                RoundingMode::Normal,
            );
            let got = [stats.hp, stats.attack, stats.magic_attack, stats.defense, stats.magic_defense, stats.speed];
            assert_eq!(got, *expect, "{name} 面板逐位不匹配");
        }
    }

    #[test]
    fn cultivation_growth_level_defaults_to_star_max() {
        assert_eq!(Cultivation::new(60, 4).growth_level, 40);
        assert_eq!(Cultivation::pvp().growth_level, PVP_STANDARD_GROWTH_LEVEL);
        assert_eq!(Cultivation::pvp().breakthrough_stage, PVP_STANDARD_STAGE);
        assert_eq!(Cultivation::pvp().growth_level, 50);
        assert_eq!(Cultivation::wild(30).growth_level, 0);
        // 显式指定（火神实机：3 星但成长等级 40）
        assert_eq!(Cultivation::with_growth_level(60, 3, 40).growth_level, 40);
    }

    #[test]
    fn pvp_effective_iv_candidates_match_legacy_preview_domain() {
        assert_eq!(PVP_EFFECTIVE_IV_CANDIDATES, [0, 42, 48, 54, 60]);
    }
}
