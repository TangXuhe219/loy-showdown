//! 游戏客户端伤害公式 oracle（**ADR-423 D5**）——旁路模块，**不进引擎主链**。
//!
//! ## 这是什么
//!
//! 游戏客户端 `runtime.js` L2734 的 `Xo` 函数是「显示伤害」的公式源头（同行 k0-damage.js
//! 逐字照抄，含 `Math.fround` 精度链）。本模块把它**逐位忠实移植**到 Rust，用于：
//!
//! - 与 `golden/k0_damage_parity.json`（由 JS 原件直接生成的快照）对拍，证明移植保真；
//! - 作为离线对账的三方之一（协议 `et=4` 实际伤害 / 本 oracle / 引擎预估），
//!   把「公式分歧」与「输入缺失」「引擎规则错」分开（ADR-423 D5 的定位职责）。
//!
//! ## 边界（违反即失去 oracle 资格）
//!
//! - **生产路径禁止调用**：引擎推演、军师、信念、预览一律继续用 `damage_core::calculate_damage`；
//!   本模块只允许出现在测试、离线报告与对账工具里（ADR-423 D5「定位分歧而非替换」）。
//! - **逐位口径**：JS 用 double 做运算、在 `qkF32` 处收敛到 f32；这里同样用 `f64` 运算、
//!   在相同位置 `as f32` 收敛。不要"顺手优化"成纯 f32 或纯 f64——那会改变边界取整。
//! - **不做取整"修正"**：k0 的 `Math.floor` / `Math.max` 位置逐条保留，包括
//!   有效威力先 floor、`power+flat` 先 clamp 到 ≥1 这类与我方引擎不同的语义。
//!
//! ## 来源与可复现
//!
//! - JS 原件 SHA-256：`754bf4f5d3bff2030b45eeae18a56521c881b18f867fe6dd2af94467a5ab6327`
//! - 快照生成器：`tools/formula_oracle/gen_k0_damage_fixture.mjs`（固定种子 20261128）
//! - 对拍测试：`tests/k0_damage_parity.rs`（移植 vs 快照断言 0 差异）

/// k0 `damage(a, i, c, n, l, m)` 的参数对象 `m`（默认值语义与 JS `||` / `??` 逐条对齐）。
#[derive(Debug, Clone)]
pub struct K0Options {
    /// 固定威力增减（`flatPowerBonus`）。
    pub flat_power_bonus: f64,
    /// 有效威力百分比（`effectivePowerPercent`；k0 只取非负值进威力）。
    pub effective_power_percent: f64,
    /// 额外威力百分比（`powerPercent`；仅在无 `damageMultiplierPercents` 时并入乘区步骤）。
    pub power_percent: f64,
    /// 攻方属性百分比（`attackModifierPercent`）。
    pub attack_modifier_percent: f64,
    /// 守方属性百分比（`defenseModifierPercent`）。
    pub defense_modifier_percent: f64,
    /// 段数（`hitCount`）。
    pub hit_count: f64,
    /// 附加固定伤害（`extraDamage`）。
    pub extra_damage: f64,
    /// 结算次数（`uses`）。
    pub uses: f64,
    /// 显示层杂项乘区（`displayMiscMultiplier`）。
    pub display_misc_multiplier: f64,
    /// 攻方独立乘区（`attackerIndependentMultiplier`）。
    pub attacker_independent_multiplier: f64,
    /// 守方独立乘区（`defenderIndependentMultiplier`）。
    pub defender_independent_multiplier: f64,
    /// 逐条伤害乘区百分比（`damageMultiplierPercents`）。
    pub damage_multiplier_percents: Vec<f64>,
    /// 攻方等级（`attackerLevel`；k0 非法值归一为 60）。
    pub attacker_level: f64,
}

impl Default for K0Options {
    fn default() -> Self {
        Self {
            flat_power_bonus: 0.0,
            effective_power_percent: 0.0,
            power_percent: 0.0,
            attack_modifier_percent: 0.0,
            defense_modifier_percent: 0.0,
            hit_count: 1.0,
            extra_damage: 0.0,
            uses: 1.0,
            display_misc_multiplier: 1.0,
            attacker_independent_multiplier: 1.0,
            defender_independent_multiplier: 1.0,
            damage_multiplier_percents: Vec::new(),
            attacker_level: 60.0,
        }
    }
}

/// k0 `damage()` 的返回（只保留对账需要的字段）。
#[derive(Debug, Clone, PartialEq)]
pub struct K0Damage {
    /// 总伤害（`min`，k0 的 min 与 max 恒相等）。
    pub total: i64,
    /// 首段伤害。
    pub per_hit: i64,
    /// 逐段伤害（每段 floor 后相加，再乘 `uses`）。
    pub segment_damages: Vec<i64>,
    /// 有效威力（k0 内部 `f`，可能为小数）。
    pub effective_power: f64,
    /// 参与计算的攻方属性（`qkCanonicalPercentValue` 后）。
    pub attack: f64,
    /// 参与计算的守方属性。
    pub defense: f64,
}

/// JS `Math.fround` 等价：double → f32 → double（值已是 f32 精确可表示）。
#[inline]
fn qk_f32(value: f64) -> f64 {
    f64::from(value as f32)
}

/// `qkPercentFactorF32`：正百分比 `1 + p/100`；负百分比 `1 / (1 + |p|/100)`。
fn percent_factor(value: f64) -> f64 {
    let i = qk_f32(value);
    if i >= 0.0 {
        qk_f32(1.0 + qk_f32(i / 100.0))
    } else {
        qk_f32(1.0 / qk_f32(1.0 + qk_f32(i.abs() / 100.0)))
    }
}

/// `qkDamagePercentFactorF32`：乘区步骤的百分比因子（下限 0）。
fn damage_percent_factor(value: f64) -> f64 {
    f64::max(0.0, qk_f32(1.0 + qk_f32(qk_f32(value) / 100.0)))
}

/// `qkCanonicalPercentValue`：属性先 clamp 到 ≥0，再乘百分比因子，再 clamp 到 ≥1。
fn canonical_percent_value(value: f64, percent: f64) -> f64 {
    f64::max(1.0, qk_f32(qk_f32(value.max(0.0)) * percent_factor(percent)))
}

/// `qkNormalizeCombatLevelV1`：非法等级（null/布尔/非安全整数/<1）归一为 60。
fn normalize_level(rules: &crate::balance::BattleRules, value: f64) -> f64 {
    if value.is_finite() && value.fract() == 0.0 && value >= 1.0 {
        value
    } else {
        f64::from(rules.param_i32(914, 60))
    }
}

/// `qkDamageLevelTermF32V1`：`fround(fround(fround(fround(L)*45)/100) + 10)`。
fn level_term(rules: &crate::balance::BattleRules, value: f64) -> f64 {
    let level = normalize_level(rules, value);
    qk_f32(
        qk_f32(qk_f32(qk_f32(level) * qk_f32(rules.param_f64(259, 45.0))) / qk_f32(100.0)) + qk_f32(rules.param_f64(258, 10.0)),
    )
}

/// `qkDamagePercentSteps`：额外乘区步骤列表（空 = 无步骤）。
fn damage_percent_steps(options: &K0Options) -> Vec<f64> {
    let finite: Vec<f64> = options
        .damage_multiplier_percents
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect();
    if !finite.is_empty() {
        let mut steps = vec![options.effective_power_percent.min(0.0)];
        steps.extend(finite);
        steps.retain(|value| *value != 0.0);
        return steps;
    }
    let step = options.effective_power_percent.min(0.0) + options.power_percent;
    if step != 0.0 {
        vec![step]
    } else {
        Vec::new()
    }
}

/// 游戏客户端伤害公式（k0 `damage()` 的逐位移植）。
///
/// 参数与 JS 位置一致：`attack` / `defense` 是**已含个体/性格/养成修正后的六维值**，
/// `power` 是技能原始威力，`effectiveness` 是克制倍率（K3 查询结果，本模块不查表），
/// `stab` 是否本系（true → 1.25）。
pub fn k0_damage(
    attack: f64,
    defense: f64,
    power: f64,
    effectiveness: f64,
    stab: bool,
    options: &K0Options,
) -> K0Damage {
    k0_damage_with_rules(&crate::balance::BattleRules::UPSTREAM, attack, defense, power, effectiveness, stab, options)
}

pub fn k0_damage_with_rules(
    rules: &crate::balance::BattleRules,
    attack: f64,
    defense: f64,
    power: f64,
    effectiveness: f64,
    stab: bool,
    options: &K0Options,
) -> K0Damage {
    // z = max(1, fround(power + flat))
    let z = f64::max(1.0, qk_f32(power + options.flat_power_bonus));

    // h = max(0, effectivePowerPercent)
    // f = h > 0 ? max(1, floor(fround(z * percentFactor(h)))) : z
    // 注意：k0 在有效威力百分比为正时**先 floor 威力**；这是与我方引擎的已知语义差异。
    let h = f64::max(0.0, options.effective_power_percent);
    let f = if h > 0.0 {
        f64::max(1.0, qk_f32(z * percent_factor(h)).floor())
    } else {
        z
    };

    let applied_attack = canonical_percent_value(attack, options.attack_modifier_percent);
    let applied_defense = canonical_percent_value(defense, options.defense_modifier_percent);

    // q = max(1, round(hitCount))
    let hit_count = f64::max(1.0, options.hit_count.round()) as usize;

    // w = fround(attack / fround(fround(41) * defense))
    let w = qk_f32(applied_attack / qk_f32(qk_f32(rules.param_f64(257, 41.0)) * applied_defense));

    // S = fround(fround(f * levelTerm) * w)
    let per_hit_base = qk_f32(qk_f32(f * level_term(rules, options.attacker_level)) * w);

    // 乘区顺序与 k0 的 D 数组一致：克制 → 本系 → 步骤 → 显示层 → 攻方独立 → 守方独立。
    let mut steps: Vec<f64> = Vec::new();
    steps.push(f64::max(0.0, effectiveness));
    steps.push(if stab { rules.param_f64(146, 1.25) } else { 1.0 });
    for percent in damage_percent_steps(options) {
        steps.push(f64::max(0.0, damage_percent_factor(percent)));
    }
    steps.push(f64::max(0.0, options.display_misc_multiplier));
    steps.push(f64::max(0.0, options.attacker_independent_multiplier));
    steps.push(f64::max(0.0, options.defender_independent_multiplier));

    let mut segment_damages = Vec::with_capacity(hit_count);
    for _ in 0..hit_count {
        let mut value = per_hit_base;
        for step in &steps {
            // M = fround(M * fround(I))
            value = qk_f32(value * qk_f32(*step));
        }
        segment_damages.push(f64::max(0.0, value.floor()) as i64);
    }

    let extra_damage = f64::max(0.0, options.extra_damage.floor()) as i64;
    let uses = f64::max(1.0, options.uses.round()) as i64;
    let total = (segment_damages.iter().sum::<i64>() + extra_damage) * uses;

    K0Damage {
        total,
        per_hit: segment_damages.first().copied().unwrap_or(0),
        segment_damages,
        effective_power: f,
        attack: applied_attack,
        defense: applied_defense,
    }
}
