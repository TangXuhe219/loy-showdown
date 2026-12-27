//! 伤害预览单点实现（E7 / E2 · ADR-206 D6）。
//!
//! 背景：wasm 与 ffi 的 `battle_session` 是两份手工镜像，预览通道已实质分叉
//! （FFI v2 缺 counter/effective_power/power_delta 与特性百分比/天气/印记/buff/
//! 下次攻击/防御减伤等修正通道 ⇒ Android 与 Web 同屏数值系统性不一致）。本模块
//! 把「单技能全通道演算」与「三段威胁分」收敛为单一实现（L1-016），wasm/ffi
//! 双边界只做薄壳调用，禁止再各自复制。
//!
//! 通道清单与 wasm `preview_power_modifiers`（2026-10-20 ADR-170 P1 口径）逐位一致：
//! 攻击方特性威力% / 特性固定威力 / 平叠固定 / 雨天水系 +75% / 永久威力% buff /
//! 下次攻击倍率与平叠 / 队伍印记（按先手）/ 条件固定威力 / 技能威力倍率；
//! 受击方特性减伤 × 本回合防御技减乘区（E1 after_defense 经 `incoming_override`
//! 注入，走引擎真实通道而非前端乘算）。
//!
//! ✅ 符合 L1-001~019（L1-016 单点 / L1-018 数值规则单源），L2-015。

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::models::battle_state::BattleState;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::pet_battle_state::PetBattleState;

/// 单技能三场景演算结果（E1 三场景的字段子集；范围由调用方按侧枚举聚合）。
#[derive(Debug, Clone, PartialEq)]
pub struct SkillOutcome {
    /// 最可能总伤害（单次 × 连击段数）。
    pub damage: i32,
    /// 占受击方最大 HP 的百分比（1 位小数）。
    pub hp_percent: f64,
    /// 应对成功场景总伤害（非应对技 = damage）。
    pub counter_damage: i32,
    pub counter_hp_percent: f64,
    /// 连击段数（与实时结算同源 `derive_hit_count`）。
    pub hit_count: i32,
    /// 有效威力（落雷 35→75→115 类面板展示口径）。
    pub effective_power: i32,
    /// 该技是否有应对场景（UI 决定是否呈现）。
    pub counter_capable: bool,
    /// ADR-334：伤害推演（公式输入 + 分步 + 通道归因）。
    ///
    /// 只有「最可能」那条曲线带推演（应对场景不采）；`None` = 该路径无可展示推演
    /// （如状态/防御技零伤害早退）。UI 见 `None` 就不显示明细入口（L1-019）。
    pub derivation: Option<battle_core::models::damage_derivation::DamageDerivation>,
}

/// 攻击方威力修正五元组（与 wasm `preview_power_modifiers` 同形）：
/// (power_percent_delta, trait_power_delta, fixed_power_delta, multiplier, effective_power)。
#[allow(clippy::too_many_arguments)]
pub fn power_modifiers(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker: &PetBattleState,
    skill: &BattleSkillSpec,
) -> (f64, f64, i32, f64, i32) {
    let mut percent = engine
        .ability_hooks
        .get_power_percent_delta(state, attacker_side, skill);
    let trait_power = engine
        .ability_hooks
        .get_power_modifier(state, attacker_side, skill);
    let mut fixed = attacker.power_flat_delta(skill)
        + attacker.skill_power_delta(skill)
        + attacker.buff_power_flat_delta()
        + engine
            .ability_hooks
            .get_fixed_power_modifier(state, attacker_side, skill);
    // 天气威力加成（与主路径同口径；雷鸣无加成，DBT-ENGINE-010）
    if matches!(state.weather, battle_core::models::Weather::Rain) && skill.r#type == "water" {
        percent += 0.75;
    }
    // 永久威力% buff（放晴等）
    percent += attacker.buff_power_percent_delta(skill);
    // 下次攻击威力倍率（预览按当前状态纳入）
    if let Some(m) = attacker.next_attack_power_multiplier {
        if m > 0.0 {
            percent += m - 1.0;
        }
    }
    // 队伍印记威力修正（预览保守按先手）
    let (mark_percent, mark_flat) =
        battle_core::engine::mark_effect_resolver::MarkEffectResolver::get_skill_power_modifiers(
            state, attacker_side, skill, true,
        );
    percent += mark_percent;
    fixed += mark_flat;
    if let Some(b) = attacker.next_attack_power_flat_bonus {
        fixed += b;
    }
    // 条件固定威力（钢铁洪流/械斗/磁暴/离子震荡等位置相关）+ 条件威力%（扇风等）
    if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
        fixed += effect.get_conditional_fixed_power_bonus(state, attacker_side, skill);
        percent += effect.get_conditional_power_percent_delta(state, attacker_side, skill);
    }
    // 迸发固定威力（电弧 +40 等，本次使用有效）：与结算阶段同一判定（入场窗口内
    // 技能自带/特性授予）；旧预览漏此通道 ⇒ 入场回合电弧等被系统性低估。
    if battle_core::SkillPhaseResolver::burst_active_for(state, engine, attacker_side, skill) {
        if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            fixed += effect.get_burst_fixed_power_bonus(state, attacker_side, skill);
        }
    }
    let mult = attacker.skill_power_multiplier(skill);
    // ADR-561：常规威力%（含 trait get_power_modifier）统一加法进第一乘区。
    let effective_power =
        ((skill.power as f64 * mult).floor() * (1.0 + percent + trait_power)).floor() as i32
            + fixed;
    (percent, trait_power, fixed, mult, effective_power)
}

/// 单技能全通道演算（三场景）。
///
/// `incoming_override`：`Some(x)` = 受击方最终减伤乘区覆盖（0.5 = 被减伤 50% 的
/// 防御技挡下）；`None` = 沿用受击方当前 `incoming_damage_multiplier_this_turn`。
#[allow(clippy::too_many_arguments)]
pub fn one_skill(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skill: &BattleSkillSpec,
    incoming_override: Option<f64>,
) -> SkillOutcome {
    let defender_side = state.opponent_index(attacker_side);
    let cond = |sidx: usize, stat: &str| -> f64 {
        engine.ability_hooks.get_conditional_stat_bonus(state, sidx, stat)
    };
    let incoming_modifier = {
        // 第三参 = 技能系别（不是分类）：绝对秩序/偏振按「攻击技能系别」判定。
        let base = engine.ability_hooks.get_incoming_damage_modifier(
            state,
            defender_side,
            &skill.r#type,
            battle_core::abilities::ability_hooks::DamageSource::MainSkill,
            skill.energy_cost.max(0),
        );
        base * incoming_override
            .unwrap_or_else(|| defender.incoming_damage_multiplier_this_turn.unwrap_or(1.0))
    };
    let (power_percent, trait_power, fixed_power, power_mult, effective_power) =
        power_modifiers(state, engine, attacker_side, attacker, skill);
    // ADR-334：PVE/军师预览采集推演（UI 明细表的唯一数据源）。
    let mut derivation = battle_core::models::damage_derivation::DamageDerivation::default();
    let single = engine.calculate_skill_damage(
        attacker,
        defender,
        skill,
        attacker_side,
        defender_side,
        &cond,
        power_percent + trait_power,
        0.0,
        None,
        incoming_modifier,
        fixed_power,
        power_mult,
        Some(&mut derivation),
    );
    // ADR-561：常规威力%（含特性百分比 + trait get_power_modifier）统一进第一乘区；
    // 第二乘区是应对成功百分比（此调用 counter=0）。
    derivation.inputs.power_percent_delta = power_percent + trait_power;
    derivation.inputs.trait_power_percent_delta =
        engine
            .ability_hooks
            .get_power_percent_delta(state, attacker_side, skill);
    derivation.inputs.trait_power_modifier_delta = trait_power;
    let hit_count =
        battle_core::SkillPhaseResolver::derive_hit_count(state, engine, attacker_side, skill)
            .max(1);
    let damage = single.saturating_mul(hit_count);
    let hp_percent = if defender.max_hp > 0 {
        damage as f64 / defender.max_hp as f64 * 100.0
    } else {
        0.0
    };
    // 应对成功 = 可能性（用户口径 2026-10-19）：应对威力倍率通道进第二条伤害曲线。
    let counter_effect = engine.skill_effect_registry.resolve(&skill.name);
    let counter_delta = counter_effect
        .map(|e| e.get_counter_success_power_percent_delta(state, attacker_side, skill))
        .unwrap_or(0.0);
    // 应对无视抵抗（虫击类：「本次技能威力变为2倍，无视敌方系别抵抗」）：
    // 与实战结算 `skill_phase_resolver::calculate_damage` 同口径——仅当克制倍率
    // < 1.0 时抬到 1.0（克制倍率 > 1.0 保持不变）。旧预览只乘威力倍率、漏了这一半
    // ⇒ 虫击应对抵抗目标显示 2× 而实战 4×，面板/军师预估系统性偏低。
    let counter_type_override = if counter_effect
        .is_some_and(|e| e.counter_success_ignores_resistance())
    {
        let original = (engine.type_resolver)(&skill.r#type, &defender.spec.types);
        if original < 1.0 {
            Some(1.0)
        } else {
            None
        }
    } else {
        None
    };
    let counter_single = if counter_delta != 0.0 || counter_type_override.is_some() {
        engine.calculate_skill_damage(
            attacker,
            defender,
            skill,
            attacker_side,
            defender_side,
            &cond,
            power_percent + trait_power,
            counter_delta,
            counter_type_override,
            incoming_modifier,
            fixed_power,
            power_mult,
            // 应对场景不采集推演（推演只描述「最可能」那条曲线）。
            None,
        )
    } else {
        single
    };
    let counter_damage = counter_single.saturating_mul(hit_count);
    let counter_hp_percent = if defender.max_hp > 0 {
        counter_damage as f64 / defender.max_hp as f64 * 100.0
    } else {
        0.0
    };
    let counter_capable =
        (!skill.counter_type.is_empty() && skill.counter_type != "none") || counter_delta != 0.0;
    SkillOutcome {
        damage,
        hp_percent: round1(hp_percent),
        counter_damage,
        counter_hp_percent: round1(counter_hp_percent),
        hit_count,
        effective_power,
        counter_capable,
        // 零伤害（状态/防御技早退）时 formula 全 0 ⇒ 不产推演，UI 不显示明细入口。
        derivation: if damage > 0 { Some(derivation) } else { None },
    }
}

// ── 「若 X 对 Y 使用技能 S」的事后预估（ADR-404 G+H，2026-11-25）──────────────────
//
// 为什么需要：B 面板的随机技格要显示「可能变成的威胁最高一技」，按用户口径是
// **对当前选中的精灵**的预估伤害排序——候选技能不在攻击者的携带面里，受击方也未必是
// 当前出战位，`preview_skill_damages`（只枚举出战位的行动技能面）与
// `preview_skill_variants`（要求双方出战位可战）都覆盖不了。
//
// 纪律：只在**状态副本**上做，不触碰真实对局（同 `bench_entry_preview`）；数值走
// [`one_skill`]（与实战预览同一公式、同一连击推导、同一应对通道），不另写公式。

/// 在状态副本上把双方出战位临时切到指定精灵。
///
/// 只对**原本不在出战位**的那一侧触发入场特性（与 `bench_entry_preview` 同口径；
/// 已在出战位的一侧其入场效果早已在真实状态里，再触发一次会重复叠加）。
/// 任一侧不可战（阵亡 / 占位）或下标越界 ⇒ `None`。
pub(crate) fn scratch_state_with(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker_pet_idx: usize,
    defender_pet_idx: usize,
) -> Option<BattleState> {
    let defender_side = state.opponent_index(attacker_side);
    let attacker = state.sides.get(attacker_side)?.pets.get(attacker_pet_idx)?;
    let defender = state.sides.get(defender_side)?.pets.get(defender_pet_idx)?;
    if !attacker.is_active_combatant() || !defender.is_active_combatant() {
        return None;
    }
    let mut scratch = state.clone();
    let entry_turn = scratch.turn;
    for (side, pet_idx) in [(attacker_side, attacker_pet_idx), (defender_side, defender_pet_idx)] {
        if scratch.sides[side].current_idx != pet_idx {
            scratch.sides[side].current_idx = pet_idx;
            // 与真实换人阶段同口径：入场回合（迸发窗口）+ 入场特性 + 被动入场技能
            // （落雷每次入场 +40 等），否则替补/选中宠预览漏落雷成长与迸发威力。
            scratch.sides[side].current_pet_mut().burst_entry_turn = entry_turn;
            engine.ability_hooks.on_switch_in(
                &mut scratch,
                side,
                pet_idx,
                battle_core::abilities::r#trait::EntryType::Active,
            );
            engine
                .skill_effect_registry
                .invoke_initial_entry(&mut scratch, side, entry_turn);
        }
    }
    Some(scratch)
}

/// 「攻击方第 `attacker_pet_idx` 只精灵对防御方第 `defender_pet_idx` 只精灵使用 `skills`」的预估。
///
/// 返回与入参**同序同长**的演算结果；任一只不可战 / 下标越界 ⇒ `None`（调用方如实显示不可算）。
/// 技能按**名字**走引擎技能效果注册表（如「虫群」的奉献加成）——技能规格里的连击 / 应对 /
/// 蓄力等判定字段须由调用方按技能真源填全（缺省全 false 会按普通单段技算）。
pub fn skills_against(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker_pet_idx: usize,
    defender_pet_idx: usize,
    skills: &[BattleSkillSpec],
) -> Option<Vec<SkillOutcome>> {
    let scratch = scratch_state_with(state, engine, attacker_side, attacker_pet_idx, defender_pet_idx)?;
    let defender_side = scratch.opponent_index(attacker_side);
    let attacker = scratch.sides[attacker_side].current_pet();
    let defender = scratch.sides[defender_side].current_pet();
    Some(
        skills
            .iter()
            .map(|skill| one_skill(&scratch, engine, attacker_side, attacker, defender, skill, None))
            .collect(),
    )
}

/// 敌方愿力冲击的「威胁最高」预估（用户 2026-11-25 口径）。
///
/// 愿力冲击的伤害类型 = 施放者的**血脉属性**。血脉是玩家个体配置，游戏内不可见敌方血脉
/// ⇒ 不读取、不猜测，按「威胁最高」口径：对全部属性各演算一遍，取**应对成功伤害**最大的
/// 一个（B 项口径：有应对形态的技能默认按应对成功算），随结果带回属性名供界面标注。
/// 只对具备系别血脉资格的精灵成立（`bloodline_type != "type"` ⇒ `None`：首领血脉 / 无血脉
/// 不授予愿力冲击）。
pub struct WishThreat {
    /// 取得最高威胁的属性（引擎键，如 `fighting`）。
    pub element: String,
    /// 该属性下的演算结果。
    pub outcome: SkillOutcome,
}

pub fn wish_strike_threat(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker_pet_idx: usize,
    defender_pet_idx: usize,
) -> Option<WishThreat> {
    let attacker = state.sides.get(attacker_side)?.pets.get(attacker_pet_idx)?;
    if attacker.spec.bloodline_type.as_deref() != Some("type") {
        return None;
    }
    let (attack, magic_attack) = (attacker.spec.stats.attack, attacker.spec.stats.magic_attack);
    let elements: Vec<&'static str> = damage_core::ElementType::all().iter().map(|e| e.name()).collect();
    let skills: Vec<BattleSkillSpec> = elements
        .iter()
        .map(|element| {
            BattleSkillSpec::willpower_strike(
                battle_core::engine::resonance_phase_resolver::RESONANCE_WISH_STRIKE_ID.to_string(),
                element,
                attack,
                magic_attack,
            )
        })
        .collect();
    let outcomes = skills_against(
        state,
        engine,
        attacker_side,
        attacker_pet_idx,
        defender_pet_idx,
        &skills,
    )?;
    // 取最大：先比应对成功伤害，并列比普通伤害，再并列保持 `ElementType::all()` 的固定顺序
    //（同输入同输出）。
    let mut best: Option<WishThreat> = None;
    for (outcome, element) in outcomes.into_iter().zip(elements) {
        let better = match &best {
            None => true,
            Some(current) => {
                outcome.counter_damage > current.outcome.counter_damage
                    || (outcome.counter_damage == current.outcome.counter_damage
                        && outcome.damage > current.outcome.damage)
            }
        };
        if better {
            best = Some(WishThreat { element: element.to_string(), outcome });
        }
    }
    best
}

/// E2：敌方候选技能三段威胁分（ADR-206 D2 · 引擎侧单点）。
///
/// 威胁 ≠ 伤害高，三段取最大：
/// - **KO 风险**（0~3）：最可能伤害 / 我方出战当前 HP，打空记满档 3.0，1/3 血 = 1.0；
/// - **应对抑制**（防御 2.0 / 有应对场景的攻击 1.5）：防住 = 我方本回合零收益；
/// - **状态控制**（变化技 1.5）：冻结/强制换人等节奏损失（类别级保守口径）。
///
/// 返回行按 threat 降序（稳定：同分保持入参序）；`reasons` 为可展示依据。
pub fn rank_threat(
    state: &BattleState,
    engine: &BattleEngine,
    enemy_side: usize,
    candidates: &[BattleSkillSpec],
) -> Vec<ThreatRow> {
    let my_side = state.opponent_index(enemy_side.min(1));
    let Some(attacker) = state.sides.get(enemy_side.min(1)).and_then(|s| s.pets.get(s.current_idx))
    else {
        return Vec::new();
    };
    let Some(defender) = state.sides.get(my_side).and_then(|s| s.pets.get(s.current_idx)) else {
        return Vec::new();
    };
    let mut rows: Vec<ThreatRow> = candidates
        .iter()
        .enumerate()
        .map(|(i, skill)| {
            let o = one_skill(state, engine, enemy_side.min(1), attacker, defender, skill, None);
            let hp_now = defender.current_hp.max(1) as f64;
            let ko_ratio = (o.damage as f64 / hp_now).clamp(0.0, 1.0);
            let ko = ko_ratio * 3.0;
            let suppression = if skill.category == "defense" {
                2.0
            } else if skill.category == "attack" && o.counter_capable {
                1.5
            } else {
                0.0
            };
            let control = if skill.category == "status" { 1.5 } else { 0.0 };
            let score = (ko.max(suppression).max(control) * 100.0).round() / 100.0;
            let mut reasons = Vec::new();
            if ko >= suppression && ko >= control && o.damage > 0 {
                reasons.push(format!("KO 风险 {}%", round1(ko_ratio * 100.0)));
            }
            if suppression >= ko && suppression >= control {
                reasons.push(if skill.category == "defense" {
                    "防御应对抑制".to_string()
                } else {
                    "应对反制".to_string()
                });
            }
            if control >= ko && control >= suppression {
                reasons.push("状态控制".to_string());
            }
            ThreatRow {
                index: i,
                name: skill.name.clone(),
                category: skill.category.clone(),
                power: skill.power,
                energy_cost: skill.energy_cost,
                damage: o.damage,
                hp_percent: o.hp_percent,
                counter_capable: o.counter_capable,
                threat_score: score,
                threat_reasons: reasons,
            }
        })
        .collect();
    rows.sort_by(|a, b| b.threat_score.partial_cmp(&a.threat_score).unwrap_or(std::cmp::Ordering::Equal));
    rows
}

/// E2 威胁行（序列化由边界层拼 JSON）。
#[derive(Debug, Clone, PartialEq)]
pub struct ThreatRow {
    pub index: usize,
    pub name: String,
    pub category: String,
    pub power: i32,
    pub energy_cost: i32,
    pub damage: i32,
    pub hp_percent: f64,
    pub counter_capable: bool,
    pub threat_score: f64,
    pub threat_reasons: Vec<String>,
}

// ── E1 三场景变体（ADR-206 D6 · wasm/ffi 单点）────────────────────────────

/// 配置不确定性来源（决定 `range_source` 展示口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VariantSource {
    /// 该侧配置已知（我方），min = max = most。
    Known,
    /// 信念解集两极（随观测收窄，优先）。观测后若启用使用率先验，解集已按先验收窄/排序。
    Belief,
    /// 公开使用率先验区间（无信念/未造伤时的先验条件范围；先验非真值）。
    Prior,
    /// IV×性格全枚举（无信念且无先验时的理论区间）。
    Enumerate,
    /// 旧客户端兼容通道 `set_enemy_variants` 注入的两极。
    Legacy,
}

impl VariantSource {
    /// 契约字符串（与 TS `SkillVariantsPreview.range_source` 同名同值）。
    pub fn as_str(self) -> &'static str {
        match self {
            VariantSource::Known => "none",
            VariantSource::Belief => "belief",
            VariantSource::Prior => "prior",
            VariantSource::Enumerate | VariantSource::Legacy => "enumerate",
        }
    }
}

/// 未知侧统计变体集合（`side` = 被替换的那一侧）。
#[derive(Debug, Clone, PartialEq)]
pub struct StatVariants {
    pub side: usize,
    pub stats: Vec<battle_core::models::battle_pet_spec::PetStatsSpec>,
    pub source: VariantSource,
    /// 区间来源假设（L1-019：先验来源/覆盖/近似口径显式留痕；非先验为空）。
    pub assumptions: Vec<String>,
}

/// 解析「配置未知侧」的统计变体（信念两极 > 使用率先验 > IV×性格全枚举 > 旧变体通道）。
///
/// `belief_solutions`：该侧当前信念解集（`None` = 无信念）；`legacy`：仅 ffi 侧
/// 存在的历史注入通道（wasm 传空切片）。
///
/// 我方（side 0）配置已知 ⇒ 恒返回空 + [VariantSource::Known]。
///
/// ADR-540：无信念（未造伤/冷门队伍）时先用公开使用率先验（性格 × 个体边际支持，经
/// 引擎公式在实战等级计算）给出比中性全枚举更窄的 `prior` 区间；先验缺失/残差过大
/// 自动回落完整枚举（不拿噪声先验硬收窄）。
pub fn unknown_stat_variants(
    state: &BattleState,
    unknown_side: usize,
    belief_solutions: Option<&[damage_core::stat_reverse::NatureSolution]>,
    legacy: &[battle_core::models::battle_pet_spec::PetStatsSpec],
) -> StatVariants {
    let known = StatVariants {
        side: unknown_side,
        stats: Vec::new(),
        source: VariantSource::Known,
        assumptions: Vec::new(),
    };
    let Some(pet) = state
        .sides
        .get(unknown_side)
        .and_then(|s| s.pets.get(s.current_idx))
    else {
        return known;
    };
    // 我方（home 侧）配置已知：不枚举、不出区间（L1-019 禁近似区间）。
    if unknown_side == 0 {
        return known;
    }
    let base = damage_core::PetBaseStats::new(
        pet.spec.base_stats.hp,
        pet.spec.base_stats.attack,
        pet.spec.base_stats.magic_attack,
        pet.spec.base_stats.defense,
        pet.spec.base_stats.magic_defense,
        pet.spec.base_stats.speed,
    );
    if let Some(solutions) = belief_solutions {
        if let Some((min, max)) = damage_core::stat_reverse::belief_stat_extremes(
            &base,
            solutions,
            damage_core::RoundingMode::Normal,
        ) {
            return StatVariants {
                side: unknown_side,
                stats: vec![to_stats_spec(min), to_stats_spec(max)],
                source: VariantSource::Belief,
                assumptions: Vec::new(),
            };
        }
    }
    // ADR-540：公开使用率先验区间（无信念时收窄；先验来源/覆盖/近似显式入 assumptions）。
    if let Some((stats, assumption)) = prior_stat_variants_for_pet(pet) {
        return StatVariants {
            side: unknown_side,
            stats,
            source: VariantSource::Prior,
            assumptions: vec![assumption],
        };
    }
    let enumerated = battle_core::engine::battle_engine::enumerate_defender_stat_variants(
        &base,
        &pet.spec.stats,
        std::slice::from_ref(&pet.spec.trait_name),
        // ADR-341：候选面板按**实战等级**（协议 f91/引擎三通道），此前恒 60 级。
        pet.battle_level(),
    );
    if !enumerated.is_empty() {
        return StatVariants {
            side: unknown_side,
            stats: enumerated.into_iter().map(|v| v.stats).collect(),
            source: VariantSource::Enumerate,
            assumptions: Vec::new(),
        };
    }
    if !legacy.is_empty() {
        return StatVariants {
            side: unknown_side,
            stats: legacy.to_vec(),
            source: VariantSource::Legacy,
            assumptions: Vec::new(),
        };
    }
    known
}

fn to_stats_spec(s: damage_core::PetStats) -> battle_core::models::battle_pet_spec::PetStatsSpec {
    battle_core::models::battle_pet_spec::PetStatsSpec {
        hp: s.hp,
        attack: s.attack,
        magic_attack: s.magic_attack,
        defense: s.defense,
        magic_defense: s.magic_defense,
        speed: s.speed,
    }
}

/// ADR-540：单只敌方精灵的使用率先验六维变体（实战等级 + 5 星标准培养；引擎公式单点）。
///
/// 伤害预览（E1 三场景 / `preview_skill_damages_v2` / 愿力威胁）共用。返回
/// `(变体六维, 先验假设)`；先验缺失/残差过大/无合法个体组合 ⇒ `None`（调用方回落全枚举，
/// 不拿噪声先验硬收窄，L1-019）。
pub fn prior_stat_variants_for_pet(
    pet: &battle_core::models::pet_battle_state::PetBattleState,
) -> Option<(
    Vec<battle_core::models::battle_pet_spec::PetStatsSpec>,
    String,
)> {
    // 种族值未注入（任一维 ≤ 0）⇒ 先验区间不可算：引擎公式对非正种族值直接断言
    // （`validate_base_stats`），而先验查表只看物种名、与种族值是否注入无关。此处返回
    // `None` 让调用方走既有的「全枚举不可用 ⇒ 旧变体通道」回退，与下方全枚举路径同口径。
    let b = &pet.spec.base_stats;
    if b.hp <= 0 || b.attack <= 0 || b.magic_attack <= 0 || b.defense <= 0 || b.magic_defense <= 0
        || b.speed <= 0
    {
        return None;
    }
    let base = damage_core::PetBaseStats::new(b.hp, b.attack, b.magic_attack, b.defense, b.magic_defense, b.speed);
    let (stats, assumption) = battle_ai::perception::belief::species_stat_variants(
        &pet.spec.name,
        &base,
        damage_core::cultivation::Cultivation {
            level: pet.battle_level().max(1),
            ..damage_core::cultivation::Cultivation::pvp()
        },
        damage_core::RoundingMode::Normal,
    )?;
    Some((stats.into_iter().map(to_stats_spec).collect(), assumption))
}

/// 单场景数值（直接命中 / 应对成功共用）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VariantNumbers {
    pub damage: i32,
    pub hp_percent: f64,
    pub hp_percent_min: f64,
    pub hp_percent_max: f64,
    pub hit_count: i32,
    pub effective_power: i32,
}

/// 「被候选防御技挡下」一行（减伤走引擎 `incoming_damage_multiplier` 真实通道）。
#[derive(Debug, Clone, PartialEq)]
pub struct AfterDefenseRow {
    pub name: String,
    pub reduction: f64,
    pub damage: i32,
    pub hp_percent: f64,
    pub hp_percent_min: f64,
    pub hp_percent_max: f64,
}

/// E1 三场景结果（JSON 形状由本模块 [SkillVariants::to_json] 单点产出）。
#[derive(Debug, Clone, PartialEq)]
pub struct SkillVariants {
    pub range_source: &'static str,
    pub normal: VariantNumbers,
    pub counter: Option<VariantNumbers>,
    pub after_defense: Vec<AfterDefenseRow>,
    /// 区间来源假设（ADR-540 先验区间时带来源/覆盖；其余为空）。
    pub assumptions: Vec<String>,
}

impl SkillVariants {
    /// 契约 JSON（wasm `battle_preview_skill_variants` 与 FFI `preview_skill_variants`
    /// 逐字同形；字段名禁止单边改）。
    pub fn to_json(&self) -> serde_json::Value {
        let numbers = |n: &VariantNumbers| {
            serde_json::json!({
                "damage": n.damage,
                "hp_percent": n.hp_percent,
                "hp_percent_min": n.hp_percent_min,
                "hp_percent_max": n.hp_percent_max,
                "hit_count": n.hit_count,
                "effective_power": n.effective_power,
            })
        };
        serde_json::json!({
            "ok": true,
            "range_source": self.range_source,
            "assumptions": self.assumptions,
            "normal": numbers(&self.normal),
            "counter": self.counter.as_ref().map(|n| {
                let mut v = numbers(n);
                // 应对场景不单列 hit/power（契约副对象只含四项）。
                if let Some(o) = v.as_object_mut() {
                    o.remove("hit_count");
                    o.remove("effective_power");
                }
                v
            }),
            "after_defense": self
                .after_defense
                .iter()
                .map(|r| {
                    serde_json::json!({
                        "name": r.name,
                        "reduction": r.reduction,
                        "damage": r.damage,
                        "hp_percent": r.hp_percent,
                        "hp_percent_min": r.hp_percent_min,
                        "hp_percent_max": r.hp_percent_max,
                    })
                })
                .collect::<Vec<_>>(),
        })
    }
}

/// E1：假设技能三场景预览（直接命中 / 被候选防御技挡下 / 应对成功）。
///
/// 技能不必属于 `runtime_skills`（敌方候选 / 随机假设都要能预览）。减伤经
/// `one_skill` 的 `incoming_override` 注入引擎真实通道，**禁止前端乘算**。
#[allow(clippy::too_many_arguments)]
pub fn skill_variants(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_side: usize,
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skill: &BattleSkillSpec,
    defense_candidates: &[(String, f64)],
    variants: &StatVariants,
) -> SkillVariants {
    let base = one_skill(state, engine, attacker_side, attacker, defender, skill, None);
    let mut n_min = base.hp_percent;
    let mut n_max = base.hp_percent;
    let mut c_min = base.counter_hp_percent;
    let mut c_max = base.counter_hp_percent;

    // 变体代入：只替换「配置未知侧」，另一侧沿用当前真值。
    let with_variant = |stats: &battle_core::models::battle_pet_spec::PetStatsSpec,
                        override_mult: Option<f64>| {
        let (mut a, mut d) = (attacker.clone(), defender.clone());
        if variants.side == state.opponent_index(attacker_side) {
            d.spec.stats = stats.clone();
            d.max_hp = stats.hp.max(1);
        } else {
            a.spec.stats = stats.clone();
        }
        one_skill(state, engine, attacker_side, &a, &d, skill, override_mult)
    };

    for stats in &variants.stats {
        let o = with_variant(stats, None);
        // 零伤害技（变化/防御）不出区间（wasm 同口径）。
        if base.hp_percent > 0.0 {
            n_min = n_min.min(o.hp_percent);
            n_max = n_max.max(o.hp_percent);
        }
        if base.counter_hp_percent > 0.0 {
            c_min = c_min.min(o.counter_hp_percent);
            c_max = c_max.max(o.counter_hp_percent);
        }
    }

    let mut after_defense = Vec::with_capacity(defense_candidates.len());
    for (name, reduction) in defense_candidates {
        let reduction = reduction.clamp(0.0, 1.0);
        let mult = 1.0 - reduction;
        let o = one_skill(state, engine, attacker_side, attacker, defender, skill, Some(mult));
        let mut mn = o.hp_percent;
        let mut mx = o.hp_percent;
        for stats in &variants.stats {
            let ov = with_variant(stats, Some(mult));
            if o.hp_percent > 0.0 {
                mn = mn.min(ov.hp_percent);
                mx = mx.max(ov.hp_percent);
            }
        }
        after_defense.push(AfterDefenseRow {
            name: name.clone(),
            reduction,
            damage: o.damage,
            hp_percent: o.hp_percent,
            hp_percent_min: mn,
            hp_percent_max: mx,
        });
    }

    SkillVariants {
        range_source: variants.source.as_str(),
        assumptions: variants.assumptions.clone(),
        normal: VariantNumbers {
            damage: base.damage,
            hp_percent: base.hp_percent,
            hp_percent_min: n_min,
            hp_percent_max: n_max,
            hit_count: base.hit_count,
            effective_power: base.effective_power,
        },
        counter: if base.counter_capable {
            Some(VariantNumbers {
                damage: base.counter_damage,
                hp_percent: base.counter_hp_percent,
                hp_percent_min: c_min,
                hp_percent_max: c_max,
                hit_count: base.hit_count,
                effective_power: base.effective_power,
            })
        } else {
            None
        },
        after_defense,
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// 阿布「心愿入场 → 首领化守护」的纯规则预览（无战斗状态，供计算器使用）。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct WishGuardianPreview {
    pub entry_level: i32,
    pub gained_levels: i32,
    /// 守护物攻乘区（未首领化 = 1.0）。
    pub attack_multiplier: f64,
    pub capped: bool,
    pub fragile_below_80: bool,
}

/// 纯规则：入场等级 = 基础等级 + 2×3 耗次数（1~99），守护 +5%/级。
/// 规则常量全部取自引擎特性实现，UI 不复制数值（L1-018）。
pub fn wish_guardian_preview(
    base_level: i32,
    cost3_count: i32,
    transformed: bool,
) -> WishGuardianPreview {
    use battle_core::abilities::traits::sheng_long_de_shou_hu_trait::ShengLongDeShouHuTrait;
    use battle_core::abilities::traits::sheng_long_de_xin_yuan_trait::ShengLongDeXinYuanTrait;
    use battle_core::models::pet_battle_state::PetBattleState;

    let count = cost3_count.max(0);
    let entry_level = (base_level + ShengLongDeXinYuanTrait::LEVEL_PER_COUNT * count)
        .clamp(PetBattleState::LEVEL_MIN, PetBattleState::LEVEL_MAX);
    let gained_levels = (entry_level - base_level).max(0);
    let attack_multiplier = if transformed {
        1.0 + ShengLongDeShouHuTrait::ATK_PER_LEVEL * gained_levels as f64
    } else {
        1.0
    };
    WishGuardianPreview {
        entry_level,
        gained_levels,
        attack_multiplier,
        capped: entry_level >= PetBattleState::LEVEL_MAX,
        fragile_below_80: entry_level < ShengLongDeShouHuTrait::FRAGILE_LEVEL_THRESHOLD,
    }
}

/// 替补入场预估的单技能行（UI 只渲染，不重算）。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BenchEntrySkillRow {
    pub index: usize,
    pub name: String,
    pub power: i32,
    #[serde(rename = "type")]
    pub type_name: String,
    pub category: String,
    pub energy_cost: i32,
    pub damage: i32,
    pub hp_percent: f64,
    pub hit_count: i32,
    /// ADR-404 B：应对成功伤害（与 `damage` 同一次 `one_skill` 调用产出；此前行 DTO 丢弃了它，
    /// 选中场下精灵时前端拿不到应对值）。`counter_capable=false` 或非应对技 ⇒ 0。
    /// `serde(default)`：旧行 JSON（无此字段）仍可反序列化（向后兼容，§6.2）。
    #[serde(default)]
    pub counter_damage: i32,
    /// ADR-404 B：应对成功伤害占受击方 HP 的百分比。
    #[serde(default)]
    pub counter_hp_percent: f64,
    /// ADR-404 B：该技是否有应对形态（UI 决定是否默认按「应对成功」呈现）。
    #[serde(default)]
    pub counter_capable: bool,
}

/// 替补入场预估结果（ADR-383 扩展）。
///
/// `changed=false` = 入场没有等级/形态/特性变化（UI 可不展示预估区）；
/// `branch_pending=true` = 分支进化需选择方向，当前按未进化形态预估。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BenchEntryPreview {
    pub supported: bool,
    pub reason: Option<String>,
    pub projected_level: i32,
    pub base_level: i32,
    pub trait_name: Option<String>,
    pub original_trait_name: Option<String>,
    pub changed: bool,
    pub assumed_evolution: bool,
    pub branch_pending: bool,
    /// 入场时受击乘区（>1 = 该特性/状态会加重承伤）。
    pub incoming_multiplier: f64,
    pub rows: Vec<BenchEntrySkillRow>,
}

/// 若现在把替补换上：克隆状态 → 触发入场特性 → 必要时假设进化之力 →
/// 按引擎真实公式逐技能演算。只读，不触碰真实对局状态 / 日志 / RNG。
pub fn bench_entry_preview(
    state: &BattleState,
    engine: &BattleEngine,
    side_idx: usize,
    pet_idx: usize,
    assume_evolution: bool,
) -> BenchEntryPreview {
    let unsupported = |reason: &str| BenchEntryPreview {
        supported: false,
        reason: Some(reason.to_string()),
        projected_level: 0,
        base_level: 0,
        trait_name: None,
        original_trait_name: None,
        changed: false,
        assumed_evolution: false,
        branch_pending: false,
        incoming_multiplier: 1.0,
        rows: Vec::new(),
    };
    let Some(side) = state.sides.get(side_idx) else {
        return unsupported("side 越界");
    };
    let Some(pet) = side.pets.get(pet_idx) else {
        return unsupported("pet 越界");
    };
    if !pet.is_active_combatant() {
        return unsupported("替补不可战（阵亡/占位）");
    }
    let defender_side = state.opponent_index(side_idx);
    let Some(defender_original) = state
        .sides
        .get(defender_side)
        .and_then(|s| s.pets.get(s.current_idx))
    else {
        return unsupported("敌方出战未知");
    };
    if !defender_original.is_active_combatant() {
        return unsupported("敌方出战不可战");
    }

    let original_trait = pet.spec.trait_name.clone();
    let base_level = pet.battle_level();
    let mut preview = state.clone();
    let entry_turn = preview.turn;
    preview.sides[side_idx].current_idx = pet_idx;
    // 替补入场同真实换人口径：记录入场回合（迸发窗口）并触发被动入场技能（落雷 +40）。
    preview.sides[side_idx].current_pet_mut().burst_entry_turn = entry_turn;
    engine.ability_hooks.on_switch_in(
        &mut preview,
        side_idx,
        pet_idx,
        battle_core::abilities::r#trait::EntryType::Active,
    );
    engine
        .skill_effect_registry
        .invoke_initial_entry(&mut preview, side_idx, entry_turn);

    let mut assumed_evolution = false;
    let mut branch_pending = false;
    if assume_evolution {
        let (has_leader, already_leader) = {
            let p = preview.sides[side_idx].current_pet();
            (p.spec.has_leader_form, p.is_leader_transformed)
        };
        if has_leader && !already_leader {
            let paused = engine.activate_evolution_power(&mut preview, side_idx);
            if paused {
                branch_pending = true;
            } else if preview.sides[side_idx].current_pet().is_leader_transformed {
                assumed_evolution = true;
            }
        } else if already_leader {
            assumed_evolution = true;
        }
    }

    let attacker = preview.sides[side_idx].current_pet();
    let defender = preview.sides[defender_side].current_pet();
    let skills = battle_core::engine::resonance_phase_resolver::runtime_skills_for_side(
        &preview, side_idx,
    );
    let rows = skills
        .iter()
        .enumerate()
        .map(|(index, skill)| {
            let outcome = one_skill(&preview, engine, side_idx, attacker, defender, skill, None);
            BenchEntrySkillRow {
                index,
                name: skill.name.clone(),
                power: skill.power,
                type_name: skill.r#type.clone(),
                category: skill.category.clone(),
                energy_cost: skill.energy_cost,
                damage: outcome.damage,
                hp_percent: outcome.hp_percent,
                hit_count: outcome.hit_count,
                // ADR-404 B：应对值与 `damage` 同源同次计算（`one_skill` 单点），不另算。
                counter_damage: outcome.counter_damage,
                counter_hp_percent: outcome.counter_hp_percent,
                counter_capable: outcome.counter_capable,
            }
        })
        .collect::<Vec<_>>();
    let incoming_multiplier = engine.ability_hooks.get_incoming_damage_modifier(
        &preview,
        side_idx,
        "normal",
        battle_core::abilities::ability_hooks::DamageSource::MainSkill,
        0,
    );
    let trait_name = attacker.spec.trait_name.clone();
    let changed = attacker.battle_level() != base_level
        || trait_name != original_trait
        || assumed_evolution
        || branch_pending;
    BenchEntryPreview {
        supported: true,
        reason: if branch_pending {
            Some("分支进化需选择方向，当前按未进化形态预估".to_string())
        } else {
            None
        },
        projected_level: attacker.battle_level(),
        base_level,
        trait_name,
        original_trait_name: original_trait,
        changed,
        assumed_evolution,
        branch_pending,
        incoming_multiplier,
        rows,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::{build_state, SnapBattle};

    fn snap() -> String {
        r#"{
            "my": {"pets": [{
                "name": "白金独角兽", "types": ["ice"], "hp": 379,
                "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 100,
                "base_stats": {"hp": 80, "attack": 90, "magic_attack": 70, "defense": 80, "magic_defense": 80, "speed": 100},
                "skills": [{"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4}]
            }]},
            "enemy": {"pets": [{
                "name": "石刺蜥", "types": ["ground"], "hp": 300,
                "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": 85,
                "base_stats": {"hp": 70, "attack": 95, "magic_attack": 60, "defense": 85, "magic_defense": 70, "speed": 85},
                "skills": [{"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4}]
            }]}
        }"#
        .to_string()
    }

    fn skill(name: &str, power: i32, category: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power,
            r#type: "ground".to_string(),
            category: category.to_string(),
            energy_cost: 3,
            ..Default::default()
        }
    }

    /// 虫击（应对状态）：官方文本「本次技能威力变为2倍，无视敌方系别抵抗」。
    /// 预览 `counter_damage` 必须与实战同口径：抵抗目标（火抵抗虫 0.5）下
    /// 应对伤害 ≈ 普通伤害 × 2（威力）× 2（拆掉抵抗）= 约 4 倍，而不是只 ×2。
    #[test]
    fn one_skill_bug_strike_counter_ignores_resistance() {
        let snap_json = snap();
        let sb: SnapBattle = serde_json::from_str(&snap_json).unwrap();
        let mut state = build_state(&sb);
        let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
        state.sides[1].current_pet_mut().spec.types = vec!["fire".to_string()];
        let s = BattleSkillSpec {
            id: "虫击".to_string(),
            name: "虫击".to_string(),
            power: 90,
            r#type: "bug".to_string(),
            category: "physical".to_string(),
            energy_cost: 3,
            counter_type: "counter_status".to_string(),
            ..Default::default()
        };
        let a = &state.sides[0].pets[0];
        let d = &state.sides[1].pets[0];
        let o = one_skill(&state, &engine, 0, a, d, &s, None);
        assert!(o.damage > 0 && o.counter_damage > 0, "两者均应有伤害: {o:?}");
        assert!(
            o.counter_damage >= o.damage * 3,
            "抵抗目标下应对伤害应 ≈ 4× 普通伤害（2× 威力 + 无视抵抗），实际 {} vs {}",
            o.counter_damage,
            o.damage
        );
    }

    #[test]
    fn one_skill_defense_override_halves_damage() {
        let snap_json = snap();
        let sb: SnapBattle = serde_json::from_str(&snap_json).unwrap();
        let state = build_state(&sb);
        let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
        let a = &state.sides[1].pets[0];
        let d = &state.sides[0].pets[0];
        let s = skill("岩崩", 75, "physical");
        let normal = one_skill(&state, &engine, 1, a, d, &s, None);
        let guarded = one_skill(&state, &engine, 1, a, d, &s, Some(0.5));
        assert!(normal.damage > 0, "normal > 0: {normal:?}");
        assert!(
            guarded.damage * 2 <= normal.damage + 1,
            "50% 减伤应约减半: normal={} guarded={}",
            normal.damage,
            guarded.damage
        );
    }

    #[test]
    fn rank_threat_defense_outranks_low_damage_and_sorts_desc() {
        let snap_json = snap();
        let sb: SnapBattle = serde_json::from_str(&snap_json).unwrap();
        let state = build_state(&sb);
        let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
        let cands = vec![
            skill("落石", 30, "physical"),
            skill("硬化", 0, "defense"),
            skill("咆哮", 0, "status"),
        ];
        let rows = rank_threat(&state, &engine, 1, &cands);
        assert_eq!(rows.len(), 3);
        // 降序：威胁分单调不增。
        for w in rows.windows(2) {
            assert!(w[0].threat_score >= w[1].threat_score, "应降序: {rows:?}");
        }
        // 防御技（应对抑制 2.0）应排在低伤害攻击技（KO 通道 < 2.0）之前。
        let defense_idx = rows.iter().position(|r| r.name == "硬化").unwrap();
        let low_atk_idx = rows.iter().position(|r| r.name == "落石").unwrap();
        assert!(
            defense_idx < low_atk_idx,
            "防御威胁应高于低伤攻击: {rows:?}"
        );
    }

    #[test]
    fn bench_entry_preview_abu_combo() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let stats = PetStatsSpec {
            hp: 400,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let abu = BattlePetSpec {
            name: "阿布".to_string(),
            level: 60,
            trait_name: Some("圣龙的心愿".to_string()),
            has_leader_form: true,
            leader_trait_name: Some("圣龙的守护".to_string()),
            stats,
            base_stats: PetStatsSpec {
                hp: 126,
                attack: 105,
                magic_attack: 45,
                defense: 122,
                magic_defense: 80,
                speed: 100,
            },
            ivs: Some(PetStatsSpec {
                hp: 60,
                attack: 60,
                magic_attack: 60,
                defense: 60,
                magic_defense: 60,
                speed: 60,
            }),
            skills: vec![BattleSkillSpec {
                name: "龙炮".to_string(),
                power: 100,
                r#type: "dragon".to_string(),
                category: "physical".to_string(),
                energy_cost: 3,
                ..Default::default()
            }],
            ..Default::default()
        };
        let enemy = BattlePetSpec {
            name: "迪莫".to_string(),
            level: 60,
            stats: PetStatsSpec {
                hp: 425,
                attack: 80,
                magic_attack: 80,
                defense: 105,
                magic_defense: 105,
                speed: 92,
            },
            ..Default::default()
        };
        let side0 = BattleSide {
            pets: vec![PetBattleState::new(abu, 0, 400, 10, 10)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![PetBattleState::new(enemy, 1, 425, 10, 10)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let mut state = BattleState::new(vec![side0, side1]);
        state.cost3_skill_use_count[0] = 5;
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        let preview = bench_entry_preview(&state, &engine, 0, 0, true);
        assert!(preview.supported, "{preview:?}");
        assert_eq!(preview.base_level, 60);
        assert_eq!(preview.projected_level, 70);
        assert_eq!(preview.trait_name.as_deref(), Some("圣龙的守护"));
        assert!(preview.changed);
        assert!(preview.assumed_evolution);
        assert!(preview.rows.iter().any(|r| r.name == "龙炮" && r.damage > 0));
        // 只读：真实状态不得被预览改动。
        assert_eq!(state.cost3_skill_use_count[0], 5);
        assert_eq!(state.sides[0].current_pet().battle_level(), 60);
    }

    /// 扩展：入场等级类特性不止阿布——「恶龙的奢望」入场 +39 同样可预估。
    #[test]
    fn bench_entry_preview_covers_other_entry_level_traits() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let stats = PetStatsSpec {
            hp: 400,
            attack: 120,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let ming = BattlePetSpec {
            name: "冥古龙".to_string(),
            level: 60,
            trait_name: Some("恶龙的奢望".to_string()),
            stats,
            base_stats: PetStatsSpec {
                hp: 118,
                attack: 128,
                magic_attack: 42,
                defense: 81,
                magic_defense: 63,
                speed: 70,
            },
            ivs: Some(PetStatsSpec {
                hp: 60,
                attack: 60,
                magic_attack: 60,
                defense: 60,
                magic_defense: 60,
                speed: 60,
            }),
            skills: vec![BattleSkillSpec {
                name: "龙之利爪".to_string(),
                power: 130,
                r#type: "dragon".to_string(),
                category: "physical".to_string(),
                energy_cost: 3,
                ..Default::default()
            }],
            ..Default::default()
        };
        let enemy = BattlePetSpec {
            name: "迪莫".to_string(),
            level: 60,
            stats: PetStatsSpec {
                hp: 425,
                attack: 80,
                magic_attack: 80,
                defense: 105,
                magic_defense: 105,
                speed: 92,
            },
            ..Default::default()
        };
        let state = BattleState::new(vec![
            BattleSide {
                pets: vec![PetBattleState::new(ming, 0, 400, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![PetBattleState::new(enemy, 1, 425, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        let preview = bench_entry_preview(&state, &engine, 0, 0, true);
        assert!(preview.supported, "{preview:?}");
        assert_eq!(preview.projected_level, 99, "60 + 39 入场加成（99 封顶）");
        assert_eq!(preview.trait_name.as_deref(), Some("恶龙的奢望"));
        assert!(preview.changed);
        assert!((preview.incoming_multiplier - 1.0).abs() < 1e-9);
        assert!(preview.rows.iter().any(|r| r.damage > 0));
    }

    #[test]
    fn wish_guardian_preview_rule_constants() {
        let n0 = wish_guardian_preview(60, 0, true);
        assert_eq!(n0.entry_level, 60);
        assert_eq!(n0.gained_levels, 0);
        assert!((n0.attack_multiplier - 1.0).abs() < 1e-9);

        let n3 = wish_guardian_preview(60, 3, true);
        assert_eq!(n3.entry_level, 66);
        assert!((n3.attack_multiplier - 1.30).abs() < 1e-9);

        let n5_off = wish_guardian_preview(60, 5, false);
        assert_eq!(n5_off.entry_level, 70);
        assert!((n5_off.attack_multiplier - 1.0).abs() < 1e-9);

        let n5 = wish_guardian_preview(60, 5, true);
        assert!(n5.fragile_below_80);
        assert!((n5.attack_multiplier - 1.50).abs() < 1e-9);

        let n10 = wish_guardian_preview(60, 10, true);
        assert!(!n10.fragile_below_80);

        let n20 = wish_guardian_preview(60, 20, true);
        assert_eq!(n20.entry_level, 99);
        assert!(n20.capped);
        assert!((n20.attack_multiplier - 2.95).abs() < 1e-9);
    }

    /// ADR-404 B：替补预估行必须携带应对值——与 `damage` 同源同次（`one_skill`），不另算。
    /// 此前行 DTO 丢弃了它 ⇒ 选中场下精灵时前端拿不到应对伤害，无法按「默认呈现应对成功」口径展示。
    #[test]
    fn bench_entry_rows_carry_counter_damage() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let stats = PetStatsSpec {
            hp: 400,
            attack: 120,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let skill = |name: &str, power: i32, element: &str| BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: element.to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        };
        let lead = BattlePetSpec {
            name: "首发".to_string(),
            level: 60,
            stats,
            skills: vec![skill("撞击", 40, "normal")],
            ..Default::default()
        };
        // 替补：闪燃（注册表 CounterPowerPercentSkillEffect(3.0) = 应对成功 4 倍）+ 无应对的撞击。
        let bench = BattlePetSpec {
            name: "替补".to_string(),
            level: 60,
            stats,
            skills: vec![skill("闪燃", 40, "fire"), skill("撞击", 40, "normal")],
            ..Default::default()
        };
        let enemy = BattlePetSpec { name: "对手".to_string(), level: 60, stats, ..Default::default() };
        let state = BattleState::new(vec![
            BattleSide {
                pets: vec![PetBattleState::new(lead, 0, 400, 10, 10), PetBattleState::new(bench, 1, 400, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![PetBattleState::new(enemy, 2, 400, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        let preview = bench_entry_preview(&state, &engine, 0, 1, false);
        assert!(preview.supported, "{preview:?}");

        let shan = preview.rows.iter().find(|r| r.name == "闪燃").expect("替补携带闪燃");
        assert!(shan.counter_capable, "闪燃有应对形态");
        assert!(
            shan.damage > 0 && shan.counter_damage > shan.damage * 3,
            "应对成功 4 倍：{} → {}",
            shan.damage,
            shan.counter_damage
        );
        assert!((shan.counter_hp_percent - shan.hp_percent * 4.0).abs() < shan.hp_percent * 0.3);

        let zhuang = preview.rows.iter().find(|r| r.name == "撞击").expect("替补携带撞击");
        assert!(!zhuang.counter_capable, "撞击无应对形态");
        assert_eq!(zhuang.counter_damage, zhuang.damage, "无应对技的应对值 = 普通值（引擎口径）");
    }

    /// ADR-404 G+H：「若 X 对 Y 使用 S」——候选技能**不在攻击者携带面**、受击方在**场下**也能算；
    /// 结果与入参同序同长；按技能名走效果注册表；不改真实状态；不可战 ⇒ None。
    #[test]
    fn skills_against_previews_uncarried_skills_vs_bench_pet() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let stats = PetStatsSpec {
            hp: 400, attack: 120, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100,
        };
        let mk = |name: &str, types: &[&str]| BattlePetSpec {
            name: name.to_string(),
            level: 60,
            stats,
            types: types.iter().map(|t| t.to_string()).collect(),
            ..Default::default()
        };
        let state = BattleState::new(vec![
            BattleSide {
                pets: vec![PetBattleState::new(mk("我方", &["bug"]), 0, 400, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![
                    PetBattleState::new(mk("敌方首发", &["fire"]), 1, 400, 10, 10),
                    PetBattleState::new(mk("敌方替补", &["water"]), 2, 400, 10, 10),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        let candidates = [
            BattleSkillSpec {
                name: "虫群".to_string(), power: 20, r#type: "bug".to_string(),
                category: "physical".to_string(), energy_cost: 1, ..Default::default()
            },
            BattleSkillSpec {
                name: "撞击".to_string(), power: 40, r#type: "normal".to_string(),
                category: "physical".to_string(), energy_cost: 1, ..Default::default()
            },
        ];
        let snapshot = format!("{:?}", state.sides[1].current_idx);
        let outcomes = skills_against(&state, &engine, 0, 0, 1, &candidates).expect("双方可战");
        assert_eq!(outcomes.len(), candidates.len(), "与入参同长");
        assert!(outcomes.iter().all(|o| o.damage > 0), "{outcomes:?}");
        assert_eq!(format!("{:?}", state.sides[1].current_idx), snapshot, "只读：真实出战位不变");

        // 奉献消费方（虫群）的预估随连击奉献层数变化——用户 2026-11-25 第 6 点的事实依据。
        let base_hits = outcomes[0].hit_count;
        let mut devoted = state.clone();
        devoted.sides[0].devotions.insert(battle_core::models::DevotionType::Combo, 2);
        let with_devotion =
            skills_against(&devoted, &engine, 0, 0, 1, &candidates).expect("双方可战");
        assert_eq!(
            with_devotion[0].hit_count,
            base_hits + 2,
            "虫群连击 +1/层：两层层连击奉献 ⇒ 段数 +2"
        );
        assert!(with_devotion[0].damage > outcomes[0].damage);

        // 受击方不可战 ⇒ None（不猜）。
        let mut dead = state.clone();
        dead.sides[1].pets[1].current_hp = 0;
        dead.sides[1].pets[1].fainted = true;
        assert!(skills_against(&dead, &engine, 0, 0, 1, &candidates).is_none());
        assert!(skills_against(&state, &engine, 0, 0, 99, &candidates).is_none());
    }

    /// ADR-404 G+H：敌方愿力冲击「威胁最高」——全部属性各算一遍取应对成功伤害最大者；
    /// 首领血脉不授予 ⇒ None。
    #[test]
    fn wish_strike_threat_picks_max_counter_damage_element() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let stats = PetStatsSpec {
            hp: 400, attack: 120, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100,
        };
        let mk = |name: &str, types: &[&str]| BattlePetSpec {
            name: name.to_string(),
            level: 60,
            stats,
            types: types.iter().map(|t| t.to_string()).collect(),
            ..Default::default()
        };
        let mut state = BattleState::new(vec![
            BattleSide {
                pets: vec![PetBattleState::new(mk("我方", &["normal"]), 0, 400, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![PetBattleState::new(mk("敌方", &["fire"]), 1, 400, 10, 10)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        {
            let enemy = state.sides[1].current_pet_mut();
            enemy.spec.bloodline_type = Some("type".to_string());
        }
        let threat = wish_strike_threat(&state, &engine, 1, 0, 0).expect("系别血脉可授予");
        // 克制恒 1.0 ⇒ 只有本系加成（1.25）拉开差距：与施放者属性一致的「火」威胁最高。
        assert_eq!(threat.element, "fire");
        assert!(threat.outcome.counter_damage > threat.outcome.damage, "默认按应对成功（+150%）");
        assert!(threat.outcome.counter_capable);
        // 全属性枚举不改动真实状态。
        assert_eq!(state.sides[1].current_pet().spec.bloodline_element, None);

        // 首领血脉 ⇒ 不授予愿力冲击。
        state.sides[1].current_pet_mut().spec.bloodline_type = Some("leader".to_string());
        assert!(wish_strike_threat(&state, &engine, 1, 0, 0).is_none());
    }

    /// ADR-540：无信念时伤害变体先走使用率先验（比中性全枚举窄），
    /// 先验缺失物种回落全枚举；先验假设显式带来源/覆盖/近似。
    #[test]
    fn unknown_stat_variants_use_usage_prior_before_full_enumeration() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let stats = PetStatsSpec {
            hp: 400, attack: 120, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100,
        };
        let mk = |name: &str| BattlePetSpec {
            name: name.to_string(),
            level: 60,
            stats,
            base_stats: PetStatsSpec {
                hp: 100, attack: 120, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100,
            },
            ..Default::default()
        };
        let state_for = |enemy_name: &str| {
            BattleState::new(vec![
                BattleSide {
                    pets: vec![PetBattleState::new(mk("我方"), 0, 400, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(mk(enemy_name), 1, 400, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ])
        };

        let state = state_for("冥古龙");
        let prior = unknown_stat_variants(&state, 1, None, &[]);
        assert_eq!(prior.source, VariantSource::Prior, "先验可用 ⇒ range_source=prior");
        assert!(
            prior.assumptions.iter().any(|a| a.contains("prior_conditioned[species=冥古龙")),
            "假设须显式留痕: {:?}",
            prior.assumptions
        );
        assert!(!prior.stats.is_empty());

        // 同状态若跳过先验全枚举：变体数应远大于先验（3750 vs 先验少量性格×合法个体组合）。
        let base = damage_core::PetBaseStats::new(100, 120, 100, 100, 100, 100);
        let full = battle_core::engine::battle_engine::enumerate_defender_stat_variants(
            &base,
            &stats,
            &[None],
            60,
        );
        assert!(
            prior.stats.len() < full.len(),
            "先验变体应收窄：prior={} full={}",
            prior.stats.len(),
            full.len()
        );
        // 先验区间应落在完整枚举包络内，且宽度更小（受击三属性 hp/物防/魔防）。
        let span = |vals: &[i32]| -> i64 {
            let lo = *vals.iter().min().unwrap() as i64;
            let hi = *vals.iter().max().unwrap() as i64;
            hi - lo
        };
        let full_hp: Vec<i32> = full.iter().map(|v| v.stats.hp).collect();
        let full_def: Vec<i32> = full.iter().map(|v| v.stats.defense).collect();
        let full_mdef: Vec<i32> = full.iter().map(|v| v.stats.magic_defense).collect();
        let prior_hp: Vec<i32> = prior.stats.iter().map(|v| v.hp).collect();
        let prior_def: Vec<i32> = prior.stats.iter().map(|v| v.defense).collect();
        let prior_mdef: Vec<i32> = prior.stats.iter().map(|v| v.magic_defense).collect();
        let full_width = span(&full_hp) + span(&full_def) + span(&full_mdef);
        let prior_width = span(&prior_hp) + span(&prior_def) + span(&prior_mdef);
        assert!(
            prior_width < full_width,
            "先验区间应更窄：prior={prior_width} full={full_width}"
        );

        // 先验表不存在的物种 ⇒ 回落完整枚举（不拿全局分布硬套）。
        let unknown = state_for("不存在的测试物种XYZ");
        let fallback = unknown_stat_variants(&unknown, 1, None, &[]);
        assert_eq!(fallback.source, VariantSource::Enumerate);
        assert!(fallback.assumptions.is_empty());
    }

    fn preview_test_pet(name: &str, types: &[&str], trait_name: Option<&str>) -> battle_core::models::battle_pet_spec::BattlePetSpec {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        let stats = PetStatsSpec {
            hp: 500,
            attack: 180,
            magic_attack: 180,
            defense: 120,
            magic_defense: 120,
            speed: 100,
        };
        BattlePetSpec {
            name: name.to_string(),
            types: types.iter().map(|t| (*t).to_string()).collect(),
            level: 60,
            stats: stats.clone(),
            base_stats: stats,
            trait_name: trait_name.map(|s| s.to_string()),
            ..Default::default()
        }
    }

    /// 2026-12-26 实机反馈（波普鹿电弧）：爆发威力（电弧 +40）必须进入面板预览与
    /// 威胁估算；超级电池层数（协议 stack 已是触发次数）也必须进入预览伤害。
    #[test]
    fn burst_skill_and_battery_stacks_change_preview_damage() {
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let mut state = BattleState::new(vec![
            BattleSide {
                pets: vec![PetBattleState::new(
                    preview_test_pet("波普鹿", &["electric"], Some("超级电池")),
                    0,
                    500,
                    10,
                    10,
                )],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![PetBattleState::new(
                    preview_test_pet("琉璃水母", &["water", "poison"], None),
                    1,
                    500,
                    10,
                    10,
                )],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ]);
        state.turn = 3;
        let dianhu = BattleSkillSpec {
            id: "电弧".to_string(),
            name: "电弧".to_string(),
            power: 80,
            r#type: "electric".to_string(),
            category: "physical".to_string(),
            energy_cost: 3,
            has_burst: true,
            ..Default::default()
        };
        let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);

        // 入场回合（burst_entry_turn == turn）→ 电弧 80 + 迸发 40 = 120。
        state.sides[0].pets[0].burst_entry_turn = state.turn;
        let with_burst = {
            let a = &state.sides[0].pets[0];
            let d = &state.sides[1].pets[0];
            one_skill(&state, &engine, 0, a, d, &dianhu, None)
        };
        assert_eq!(with_burst.effective_power, 120, "电弧 80 + 迸发 40");

        // 非入场窗口 → 不触发迸发。
        state.sides[0].pets[0].burst_entry_turn = -1;
        let without_burst = {
            let a = &state.sides[0].pets[0];
            let d = &state.sides[1].pets[0];
            one_skill(&state, &engine, 0, a, d, &dianhu, None)
        };
        assert_eq!(without_burst.effective_power, 80);
        assert!(
            with_burst.damage > without_burst.damage,
            "迸发应提高伤害：with={} without={}",
            with_burst.damage,
            without_burst.damage
        );

        // 超级电池 3 层 → +120% 双攻（协议 stack=3 原样入引擎，不再被 4 除成 1）。
        state.sides[0].pets[0].trait_buffs.insert("超级电池".to_string(), 3);
        state.sides[0].pets[0].burst_entry_turn = state.turn;
        let buffed = {
            let a = &state.sides[0].pets[0];
            let d = &state.sides[1].pets[0];
            one_skill(&state, &engine, 0, a, d, &dianhu, None)
        };
        assert!(
            buffed.damage > with_burst.damage,
            "超级电池 3 层应提高电弧伤害：buffed={} base={}",
            buffed.damage,
            with_burst.damage
        );
    }

    /// 替补/选中宠预览（`skills_against`）模拟入场时必须触发入场窗口（电弧迸发）
    /// 与被动入场技（落雷每次入场 +40）——旧实现只调 on_switch_in、漏这两项。
    #[test]
    fn scratch_bench_entry_preview_triggers_burst_and_luolei_growth() {
        use battle_core::models::battle_state::{BattleSide, BattleState};
        use battle_core::models::pet_battle_state::PetBattleState;

        let mut state = BattleState::new(vec![
            BattleSide {
                pets: vec![
                    PetBattleState::new(preview_test_pet("在场", &["normal"], None), 0, 500, 10, 10),
                    PetBattleState::new(
                        preview_test_pet("波普鹿", &["electric"], Some("超级电池")),
                        1,
                        500,
                        10,
                        10,
                    ),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![PetBattleState::new(
                    preview_test_pet("靶子", &["water"], None),
                    2,
                    500,
                    10,
                    10,
                )],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ]);
        let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
        let dianhu = BattleSkillSpec {
            id: "电弧".to_string(),
            name: "电弧".to_string(),
            power: 80,
            r#type: "electric".to_string(),
            category: "physical".to_string(),
            energy_cost: 3,
            has_burst: true,
            ..Default::default()
        };
        let luolei = BattleSkillSpec {
            id: "落雷".to_string(),
            name: "落雷".to_string(),
            power: 35,
            r#type: "electric".to_string(),
            category: "magical".to_string(),
            energy_cost: 3,
            ..Default::default()
        };
        // 被动入场技（落雷）由引擎按携带技能面查找，故替补宠的 spec.skills 必须含它。
        state.sides[0].pets[1].spec.skills = vec![dianhu.clone(), luolei.clone()];
        let rows = skills_against(&state, &engine, 0, 1, 0, &[dianhu, luolei])
            .expect("替补预览应有结果");
        assert_eq!(rows[0].effective_power, 120, "电弧入场迸发 80 + 40");
        assert_eq!(rows[1].effective_power, 75, "落雷入场被动 +40: 35 + 40");
    }
}
