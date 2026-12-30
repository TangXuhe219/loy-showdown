//! 敌方配置信念观测的**正向模型单点**（伤害 / 六维 total / 先手 三通道）。
//!
//! 为什么在 battle-core（ADR-404 · 2026-11-24）：这三段此前各在 wasm 与 ffi 里放一份，
//! 且已经漂移——wasm 侧随 F-138 / F-149 / F-186（2026-10-20）补齐了能力等级、防御方减伤、
//! 技能效果注册表（条件 / 应对 / 迸发威力）、印记、天气等全部乘区；ffi（Android）那份仍是
//! 旧模型（能力等级与减伤恒 1.0、无注册表通道），同类观测在 Android 上会大面积误判矛盾。
//! 一份实现两端调用（L1-016：业务规则只有一个实现），此后再改只改这里。
//!
//! 口径不变量（搬迁自 wasm 实现，逐句保留）：
//! - **正向同源**：context / 技能威力装配镜像结算期 `skill_phase_resolver` 与
//!   `preview_skill_damages`，不另写公式；
//! - **诚实输出**（L1-019）：候选为空 = 观测与公式空间矛盾，调用方记账，不兜底猜测；
//! - 只读：本模块不改任何状态，信念落账由调用方（会话层）统一完成。
//!
//! 入参 = 引擎会话里已有的 `(&BattleState, &BattleEngine)`；克制倍率走
//! `engine.type_resolver`（两端建会话注入的都是 `boundary_common::type_multiplier`，
//! 与结算期同一查询口）。

use crate::abilities::ability_hooks::DamageSource;
use crate::engine::battle_engine::BattleEngine;
use crate::engine::mark_effect_resolver::MarkEffectResolver;
use crate::engine::resonance_phase_resolver::{observed_willpower_strike, RESONANCE_WISH_STRIKE_ID};
use crate::engine::skill_effect_handler::SkillEffectHandler;
use crate::engine::turn_end_phase_resolver::{
    burn_tick_damage, parasite_tick_damage, poison_tick_damage,
};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::pet_battle_state::PetBattleState;
use damage_core::cultivation::Cultivation;
use damage_core::damage_reverse::DamageObservation;
use damage_core::stat_reverse::{NatureDirection, StatCandidate};
use damage_core::{
    calculate_pet_stats_at, BattleContext, IndividualValues, NatureModifier, PetBaseStats,
    RoundingMode, Skill, SkillCategory, StatType,
};

/// 伤害观测通道的候选结果。
///
/// `diag` 仅在候选为空时非空（「模型可达区间 + 关键输入」自解释文案，含「应对成功」标记）；
/// `observation` 仅在候选为空且区间有效时带 `model_range`（ADR-401 乘区证据载体）。
#[derive(Debug)]
pub struct DamageCandidates {
    pub stat: StatType,
    pub candidates: Vec<StatCandidate>,
    pub diag: String,
    pub observation: DamageObservation,
    /// ADR-444 D4.3：不可比原因（`Some` ⇒ 候选必为空；调用方输出 `not_comparable`，
    /// **不得计 contradiction / 冻结属性解**）。`None` = 正常可比或无需判定。
    pub not_comparable: Option<&'static str>,
}

/// ADR-445 D2：伤害观测的信念可信度（三档，取代 ADR-444 D4.3 的二元白名单）。
///
/// - `Clean`：全部输入为协议/引擎事实 ⇒ 更新主解集；
/// - `Conditional`：只差**可枚举**未知（当前为「无 f91 ⇒ 按 PVP 60 级单值假设」）
///   ⇒ B1 阶段按 Clean 落账并在回执标 tier，B2 起进条件解通道；
/// - `NotComparable`：不可枚举（volatile 威力 / 等级 stale / 防御未知 / 连击 / 亡宠
///   / 身份不符）⇒ 只入乘区证据，不计 contradiction、不冻结属性解（ADR-444 D4.3 原则）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BeliefComparability {
    Clean,
    Conditional(&'static str),
    NotComparable(&'static str),
}

impl BeliefComparability {
    pub fn reason(self) -> Option<&'static str> {
        match self {
            BeliefComparability::Clean => None,
            BeliefComparability::Conditional(r) | BeliefComparability::NotComparable(r) => Some(r),
        }
    }

    /// `NotComparable` 的原因码（供调用方判断是否进影子评估）。
    pub fn evidence_reason(self) -> Option<&'static str> {
        match self {
            BeliefComparability::NotComparable(r) => Some(r),
            _ => None,
        }
    }
}

fn classify_damage_observation(
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skill: &BattleSkillSpec,
    hit_count: i32,
    defense_unknown: bool,
    v: &serde_json::Value,
    ignore_level_gate: bool,
) -> BeliefComparability {
    if attacker.fainted {
        return BeliefComparability::NotComparable("dead_actor");
    }
    if defender.fainted {
        return BeliefComparability::NotComparable("dead_target");
    }
    if hit_count != 1 {
        return BeliefComparability::NotComparable("multi_hit");
    }
    // ADR-445 D2（取代 ADR-444 D4.3④）：f91 是协议一级真值（CORR-BATTLE-066），
    // 不再「一律 unverified」。只在**等级可能已变**时降档：有等级改变机制
    // （level_override / level_down_stacks，写入点已穷尽并锁定于 belief_policy）
    // 且观测未携带施放时刻冻结值 `level_at_cast` ⇒ 事后读到的等级不可信。
    let has_cast_level = v
        .get("level_at_cast")
        .and_then(|x| x.as_i64())
        .is_some_and(|l| l > 0);
    if !ignore_level_gate && !has_cast_level {
        let level_unsettled =
            |p: &PetBattleState| p.level_down_stacks > 0 || p.level_override.is_some();
        if level_unsettled(attacker) || level_unsettled(defender) {
            return BeliefComparability::NotComparable("level_stale");
        }
    }
    if defense_unknown {
        return BeliefComparability::NotComparable("defense_unknown");
    }
    // ADR-445 D4：技能可观测性走中央策略表（含源码分类覆盖测试），不再硬编码名字。
    let base = BattleSkillSpec::base_skill_name(&skill.name);
    if let Some(reason) = crate::belief_policy::belief_volatile_reason(base) {
        return BeliefComparability::NotComparable(reason);
    }
    if v.get("modifier_unknown").and_then(|x| x.as_bool()).unwrap_or(false) {
        return BeliefComparability::NotComparable("modifier_unknown");
    }
    if !has_cast_level && attacker.level_truth.is_none() && defender.level_truth.is_none() {
        return BeliefComparability::Conditional("assumed_pvp_level");
    }
    BeliefComparability::Clean
}

/// 伤害观测通道：敌攻我（attacker）/ 我攻敌（defender）→ 敌方对应维候选。
///
/// context/技能威力装配镜像结算期（同正向模型）；连击总量须可整除为等长单次
/// （三连破类段间增益技能不满足 ⇒ 拒收留痕，待 P4 段间模型）。
///
/// 事件契约（`event`）：
/// `{ direction: "attacker"|"defender", skill_name, observed_damage, hit_count?,
///    our_pet_slot?, enemy_stages?, counter_success?, defender_defense_skill? }`
/// - `side` / `pet_slot` = 被观测精灵（敌方）；`attacker` = 敌攻我，`defender` = 我攻敌；
/// - `skill_name` = 协议观测名，**允许带展示修饰**（「应对！」前缀 / 愿力「（X系）」后缀），
///   由 [`BattleSkillSpec::base_skill_name`] 归一；
/// - `counter_success` = 本次施放走应对触发通道的显式标记（调用方按 counterPairs 冻结）；
/// - `defender_defense_skill` = 受击方本回合被击前最后一次防御技（引擎名；事后观测专用，
///   见 [`post_hoc_defense_skill_multiplier`]）。
pub fn observe_damage_candidates(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    pet_slot: usize,
    v: &serde_json::Value,
    iv_max: i32,
) -> Result<DamageCandidates, String> {
    observe_damage_candidates_impl(state, engine, side, pet_slot, v, iv_max, false)
}

/// ADR-445 D5：**影子评估**专用入口——只放宽等级门，其余判定（volatile/防御/
/// 连击/存活/身份）不变。调用方用它回答「若等级门放行，这条会 applied 还是
/// contradiction」，结果只计数留痕、**不写信念**。
pub fn observe_damage_candidates_ignoring_level_gate(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    pet_slot: usize,
    v: &serde_json::Value,
    iv_max: i32,
) -> Result<DamageCandidates, String> {
    observe_damage_candidates_impl(state, engine, side, pet_slot, v, iv_max, true)
}

fn observe_damage_candidates_impl(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    pet_slot: usize,
    v: &serde_json::Value,
    iv_max: i32,
    ignore_level_gate: bool,
) -> Result<DamageCandidates, String> {
    let direction = v.get("direction").and_then(|x| x.as_str()).unwrap_or("");
    let skill_name = v.get("skill_name").and_then(|x| x.as_str()).unwrap_or("");
    let observed = v.get("observed_damage").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
    let hit_count = v.get("hit_count").and_then(|x| x.as_i64()).unwrap_or(1).clamp(1, (engine.rules().param_i32(528, 999) as i64)) as i32;
    if !matches!(direction, "attacker" | "defender") {
        return Err(format!("unknown direction: {direction}"));
    }
    if skill_name.is_empty() {
        return Err("missing skill_name".into());
    }
    if observed <= 0 {
        return Err(format!("non-positive observed_damage: {observed}"));
    }
    if observed % hit_count != 0 {
        return Err(format!(
            "observed {observed} not divisible by hit_count {hit_count}（段间增益类连击，P4 段间模型前拒收）"
        ));
    }
    let single = observed / hit_count;

    let enemy_side = side;
    let our_side = state.opponent_index(enemy_side);
    let enemy_pet = &state.sides[enemy_side].pets[pet_slot];
    // 2026-12-25：我方出战宠优先按**采集时刻冻结的协议名**定位（引擎我方槽位顺序可与协议
    // 名单不同/换人滞后时 current_idx 可能指错宠）；名字失配才回落显式槽位/引擎 current_idx。
    let our_pet_name = v
        .get("our_pet_name")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let our_slot = our_pet_name
        .and_then(|name| {
            state
                .sides
                .get(our_side)
                .and_then(|s| resolve_pet_slot_by_name(&s.pets, name))
        })
        .or_else(|| {
            v.get("our_pet_slot")
                .and_then(|x| x.as_u64())
                .map(|x| x as usize)
        })
        .unwrap_or(state.sides[our_side].current_idx);
    let Some(our_pet) = state.sides.get(our_side).and_then(|s| s.pets.get(our_slot)) else {
        return Err(format!("our pet slot {our_slot} not found"));
    };

    // 技能查**攻击者**携带表（attacker 方向 = 敌方攻击；defender 方向 = 我方攻击）。
    // ★ 2026-11-24（实机「敌方一直没有推断信息」定因①）：协议施放观测来的是**应对变体名**
    // 「应对！毒囊」，而携带表里是基础名「毒囊」⇒ 旧精确匹配恒 miss ⇒
    // `rejected skill not carried by attacker` ⇒ 该次伤害永不进信念链。
    // 归一单点 = `BattleSkillSpec::find_carried_by_name`（原名 → 去修饰基础名）。
    // ★ ADR-404（同日续）：愿力冲击是**共鸣授予技**，不在 `runtime_skills()` 里；且
    // `resonance_willpower_strike` 要求引擎已知该方携带愿力强化——对敌方不成立（协议
    // 不告诉我方敌方带了什么共鸣）⇒ 敌方面里根本没有它 ⇒ 428 点的愿力观测整条丢弃。
    // 第三跳 = 愿力冲击的「观测即证据」构造（只供事后演算、不入技能面）。`base_skill_name`
    // 已同时剥「应对！」前缀与「（X系）」后缀 ⇒ 任意调用方（wasm / ffi / Android）送原始名
    // 均可命中。
    // ★ 2026-11-25 修正（候选车 `WIN-cand-98a3627` 里的漏洞）：系别的取用顺序改为
    // **观测名里的「（X系）」优先，精灵血脉兜底**。旧实现只认精灵血脉——敌方血脉是玩家
    // 个体配置，对局中引擎里恒为空 ⇒ 敌方愿力观测仍会被拒收（单测夹具手工设了血脉才绿）。
    // 伤害类型是这次施放的**协议事实**（id 即系别、原名带系别），不依赖也不读取敌方的
    // 隐藏血脉。名字不带系别（核心版裸名 / 调用方已归一）⇒ 回落精灵血脉（我方成立）。
    let (attacker_side_idx, attacker_pet_idx, attacker_holder) = if direction == "attacker" {
        (enemy_side, pet_slot, enemy_pet)
    } else {
        (our_side, our_slot, our_pet)
    };
    let wish_strike_of_observation = |holder: &PetBattleState| {
        let element = observed_wish_element(skill_name);
        match element {
            Some(element) => Some(BattleSkillSpec::willpower_strike(
                RESONANCE_WISH_STRIKE_ID.to_string(),
                element,
                holder.spec.stats.attack,
                holder.spec.stats.magic_attack,
            )),
            None => observed_willpower_strike(state, attacker_side_idx, attacker_pet_idx),
        }
    };
    let skill = BattleSkillSpec::find_carried_by_name(&attacker_holder.runtime_skills(), skill_name)
        .cloned()
        .or_else(|| {
            let base = BattleSkillSpec::base_skill_name(skill_name);
            (base == "愿力冲击").then(|| wish_strike_of_observation(attacker_holder))?
        });
    let Some(skill) = skill else {
        return Err(format!("skill not carried by attacker: {skill_name}"));
    };
    if skill.is_status() || skill.is_defense() {
        return Err("non-damage skill (status/defense)".into());
    }

    // attacker = 敌攻我（敌方为攻击者，约束其进攻维）；defender = 我攻敌（约束其防御维）
    let (attacker, defender, attacker_side_idx, defender_side_idx) = if direction == "attacker" {
        (enemy_pet, our_pet, enemy_side, our_side)
    } else {
        (our_pet, enemy_pet, our_side, enemy_side)
    };
    // ★ ADR-404（2026-11-24 实机「应对！闪燃 681 判矛盾」）：应对判据 = 瞬时相位 **或**
    // 观测自带的应对通道事实。旧判据只看 `phase_context.counter_success_side`——那是
    // 回合结算期的状态，而信念观测是**事后**喂入的，到达时相位早已清空 ⇒ 按基础威力
    // 建模（实机：应对版 4 倍威力 681 点，模型按 40 威力给 246~361 ⇒ 整条判矛盾）。
    // 观测侧的两个来源，任一成立即为协议事实（不是推断）：
    // ① 显式 `counter_success`（调用方采集时刻冻结：counterPairs ∪ 游戏原名前缀）；
    // ② 技能名为协议原名的应对变体写法「应对！X」（ffi / Android 直送原始名）。
    let is_counter_success = state.phase_context.counter_success_side == Some(attacker_side_idx)
        || v
            .get("counter_success")
            .and_then(|x| x.as_bool())
            .unwrap_or(false)
        || BattleSkillSpec::is_counter_variant_name(skill_name);
    let counter_effect = if is_counter_success {
        engine.skill_effect_registry.resolve(&skill.name)
    } else {
        None
    };
    let hooks = &engine.ability_hooks;
    let cond = |sidx: usize, stat: &str| -> f64 {
        hooks.get_conditional_stat_bonus(state, sidx, stat)
    };
    // DBT-ENGINE-052：伤害口径不取整（与 `BattleEngine::calculate_skill_damage` 同口径）——
    // 基数面板进公式；**我方**（已知侧）的通道倍率不取整、折进下方 `rank_modifier`
    // （方向 attacker：我方为守方 → 除以我方物防/魔防倍率；方向 defender：我方为攻方 →
    // 乘以我方物攻/魔攻倍率）。敌方侧的通道倍率不进这里（敌方状态不含我方那种 buff）。
    let (att_stats, att_dmg_mult) =
        attacker.effective_damage_base(&|s: &str| cond(attacker_side_idx, s));
    let (def_stats, def_dmg_mult) =
        defender.effective_damage_base(&|s: &str| cond(defender_side_idx, s));
    let same_type = if attacker.spec.types.iter().any(|t| t == &skill.r#type) {
        engine.rules().param_f64(146, 1.25)
    } else {
        1.0
    };
    let mut type_modifier = engine.type_multiplier(&skill.r#type, &defender.spec.types);
    // 应对无视抵抗（虫击类）：应对成功时克制下限 1.0（克制倍率不变），与结算期
    // `skill_phase_resolver` 同口径——旧信念模型缺这一半，虫击应对观测必判矛盾。
    if type_modifier < 1.0 && counter_effect.is_some_and(|e| e.counter_success_ignores_resistance())
    {
        type_modifier = 1.0;
    }
    let category = match skill.category.as_str() {
        "magical" => SkillCategory::Magical,
        _ => SkillCategory::Physical,
    };
    // 2026-10-20（F-138② 用户口径）：敌方**能力等级**必须进公式——洛克无暴击、无随机
    // 浮动，唯一会让观测伤害落到「模型可达区间」外的就是攻/防等级与威力修正。未知侧
    // （敌方）属性由本函数按种族值+个体枚举，引擎 `effective_stats` 只含**我方** buff
    // （我方等级不在此叠加，防双计）。层数来源 = 协议 et=2 真值（调用方随观测送入）。
    // 层数上限 ±99（2026-12-19）：与协议注入侧 `protocol_effects::apply_effects_to_pet` 的层数
    // 钳制一致（CORR-BATTLE-031：层数可合法到两位数；协议效果账最大 92，能力等级攻方实测
    // +11~+40 / −10~−18 层）。旧 `clamp(-10, 10)` 会把 >10 层截成 10 层：12 层按 ×2.0 预测
    // （实际 ×2.2），这类高叠层观测更容易被判成模型可达区间外的矛盾。
    let stage_of = |key: &str| -> i32 {
        v.get("enemy_stages")
            .and_then(|s| s.get(key))
            .and_then(|x| x.as_i64())
            .unwrap_or(0)
            .clamp(-99, 99) as i32
    };
    let enemy_stage = match (direction, category) {
        ("attacker", SkillCategory::Physical) => stage_of("attack"),
        ("attacker", SkillCategory::Magical) => stage_of("magic_attack"),
        (_, SkillCategory::Physical) => stage_of("defense"),
        (_, SkillCategory::Magical) => stage_of("magic_defense"),
    };
    // 2026-10-20（F-149 用户口径）：未知侧（敌方）的**特性条件加成**必须入公式——
    // 如迪莫「最好的伙伴」造成克制伤害后攻防速 +20%/层（引擎 `ZuiHaoDeHuoBanTrait`
    // 已实现，trait_buffs 有真层数）。协议 et=2 只给能力等级、不含该类累积；旧反解
    // 只按种族值+个体枚举 ⇒ 每层少 20% 攻/防，观测必然落在可达区间外。
    // 合并方式（实现现状）：同号分量相加后进 `calculate_attack_defense_rank_modifier`
    // （提升率进分子、降低率进分母）。与引擎 `effective_stats`「先合净额、净额为负取倒数」
    // 在**混合符号**时不同（如 −3 层 + 条件 +20%：这里 (1+0.2)/(1+0.3)≈0.923，引擎
    // 1/(1.1)≈0.909，差约 1.5%）；同号时两侧一致。既有口径，登记 DBT-ENGINE-053。
    let cond_of = |stat: &str| -> f64 {
        let side = if direction == "attacker" {
            attacker_side_idx
        } else {
            defender_side_idx
        };
        hooks.get_conditional_stat_bonus(state, side, stat)
    };
    let cond_rate = if direction == "attacker" {
        match category {
            SkillCategory::Physical => cond_of("attack") + cond_of("physicalAttack"),
            SkillCategory::Magical => cond_of("attack") + cond_of("magicAttack"),
        }
    } else {
        match category {
            SkillCategory::Physical => cond_of("defense") + cond_of("physicalDefense"),
            SkillCategory::Magical => cond_of("defense") + cond_of("magicDefense"),
        }
    };
    let rank_modifier = {
        let rate = engine.rules().param_f64(177, 0.1) * f64::from(enemy_stage);
        if direction == "attacker" {
            damage_core::calculate_attack_defense_rank_modifier(
                rate.max(0.0) + cond_rate,
                0.0,
                (-rate).max(0.0),
                0.0,
            )
        } else {
            damage_core::calculate_attack_defense_rank_modifier(
                0.0,
                (-rate).max(0.0),
                0.0,
                rate.max(0.0) + cond_rate,
            )
        }
    };
    // DBT-ENGINE-052：我方（已知侧）通道倍率折进 rank_modifier（不取整；见上方 att/def base 注释）。
    let rank_modifier = if direction == "attacker" {
        let our_def_mult = match category {
            SkillCategory::Physical => def_dmg_mult.defense,
            SkillCategory::Magical => def_dmg_mult.magic_defense,
        };
        rank_modifier / our_def_mult
    } else {
        let our_att_mult = match category {
            SkillCategory::Physical => att_dmg_mult.attack,
            SkillCategory::Magical => att_dmg_mult.magic_attack,
        };
        rank_modifier * our_att_mult
    };
    // 2026-10-20（F-138① 根因）：**威力装配必须与引擎同源**。旧实现只取
    // `skill.power + power_flat_delta + skill_power_delta`，漏了 `skill_phase_resolver`
    // 里累加的全部通道：号位/条件固定威力（本局「械斗 1 号位 +60」「钢铁洪流 1 号位
    // +90」）、能力等级威力 buff、特性固定威力、技能效果固定/百分比威力、印记威力、
    // 天气百分比。以钢铁洪流为例：实际威力 70+90=160，模型按 70 算 ⇒ 伤害差 2.3 倍
    // ⇒ 28 条观测 27 条判矛盾（"正向模型无候选"）。
    let mut fixed_power_bonus: i32 = 0;
    let mut power_percent_delta: f64 = 0.0;
    let mut counter_power_percent: f64 = 0.0;
    // 天气通用威力加成改由后段 `Weather::water_power_bonus` 统一处理（#562）。
    power_percent_delta += attacker.buff_power_percent_delta(&skill);
    // 2026-12-25：采集时刻冻结的攻方效果账（协议 et=2 的威力增幅类效果）——这些效果在
    // 回合末清除/协议引擎 buff 表无 delta，事后观测读不到（实机：下注明分支 21080114 ×10
    // = 威力+100%；规则效果 20231140 威力提升50%）。由采集层把当时攻方效果原值随观测带入。
    power_percent_delta += observed_power_with_rules(v, engine.rules(), &skill.r#type);
    if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
        fixed_power_bonus += effect.get_conditional_fixed_power_bonus(state, attacker_side_idx, &skill);
        power_percent_delta +=
            effect.get_conditional_power_percent_delta(state, attacker_side_idx, &skill);
        if let Some(effect) = counter_effect {
            counter_power_percent +=
                effect.get_counter_success_power_percent_delta(state, attacker_side_idx, &skill);
            fixed_power_bonus +=
                effect.get_counter_success_fixed_power_bonus(state, attacker_side_idx, &skill);
        }
        if state.phase_context.burst_active_side == Some(attacker_side_idx) {
            fixed_power_bonus += effect.get_burst_fixed_power_bonus(state, attacker_side_idx, &skill);
        }
    }
    let is_first = state.phase_context.current_skill_first_idx == Some(attacker_side_idx);
    let (mark_pct, mark_flat) =
        MarkEffectResolver::get_skill_power_modifiers(state, attacker_side_idx, &skill, is_first);
    power_percent_delta += mark_pct;
    fixed_power_bonus += mark_flat;
    let total_fixed_power = fixed_power_bonus
        + attacker.power_flat_delta(&skill)
        + attacker.skill_power_delta(&skill)
        + attacker.buff_power_flat_delta()
        + hooks.get_fixed_power_modifier(state, attacker_side_idx, &skill);
    let trait_power_delta = hooks.get_power_modifier(state, attacker_side_idx, &skill);
    // 2026-10-20（ADR-170 P1,F-186）：**防御方最终减伤乘区必须进反解**——旧实现固定
    // final_modifier=1.0，漏掉特性/印记/防御技能减伤（如「60减伤」、偏振/光系减伤、
    // 防御技能 ×0.3），观测伤害会落在模型可达区间**下方**（实机 48 vs 58~87），
    // 被误判 contradiction。与引擎主伤害同一查询口，不另写公式。
    // ADR-404 A5：事后重放取回的防御技（名, 倍率），仅用于矛盾文案自解释。
    let mut defense_skill_note: Option<(String, f64)> = None;
    // ADR-444 D4.3：防御技已观测但减伤倍率取不回 ⇒ 不可比（不再按 1.0 冒充已知）。
    let mut defense_unknown = false;
    let incoming_damage_modifier = {
        let base = hooks.get_incoming_damage_modifier(
            state,
            defender_side_idx,
            // 第三参 = 技能系别（不是分类）：绝对秩序/偏振按系别判定。
            &skill.r#type,
            DamageSource::MainSkill,
            skill.energy_cost.max(0),
        );
        // 防御技能减伤：回合内的**现值**优先（结算期内的观测）；事后观测现值已被回合末清除
        // ⇒ 按观测自带的「受击方同回合防御技」在状态副本上重放引擎效果取回（ADR-404 A5）。
        let defender_slot = if direction == "attacker" { our_slot } else { pet_slot };
        let defense_skill_modifier = defender
            .incoming_damage_multiplier_this_turn
            .unwrap_or_else(|| {
                v.get("defender_defense_skill")
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|name| {
                        let multiplier =
                            post_hoc_defense_skill_multiplier(state, engine, defender_side_idx, defender_slot, name);
                        match multiplier {
                            Some(m) => {
                                defense_skill_note = Some((name.to_string(), m));
                                m
                            }
                            None => {
                                // 未注册 / 非防御技 / 取不回 ⇒ 条件不可判，交给可比性门。
                                defense_unknown = true;
                                1.0
                            }
                        }
                    })
                    .unwrap_or(1.0)
            });
        base * defense_skill_modifier
    };
    // ADR-445 D2：施放时刻冻结的敌方等级优先（采集层可选携带；B3 落 TS）；
    // 否则用引擎现值（f91 直取，不双扣）。
    let enemy_level = v
        .get("level_at_cast")
        .and_then(|x| x.as_i64())
        .filter(|l| *l > 0)
        .map(|l| l as i32)
        .unwrap_or_else(|| enemy_pet.battle_level().max(1));
    let attacker_level = if direction == "attacker" {
        enemy_level
    } else {
        attacker.battle_level().max(1)
    };
    // ADR-444 D4.3：候选计算前的可比性门（保守白名单）。不可比 ⇒ 直接返回空候选 +
    // 原因码，调用方输出 `not_comparable`，**不计 contradiction、不冻结属性解**。
    if let BeliefComparability::NotComparable(reason) = classify_damage_observation(
        attacker,
        defender,
        &skill,
        hit_count,
        defense_unknown,
        v,
        ignore_level_gate,
    ) {
        let stat = match (direction, category) {
            ("attacker", SkillCategory::Physical) => StatType::Attack,
            ("attacker", SkillCategory::Magical) => StatType::MagicAttack,
            (_, SkillCategory::Physical) => StatType::Defense,
            (_, SkillCategory::Magical) => StatType::MagicDefense,
        };
        return Ok(DamageCandidates {
            stat,
            candidates: Vec::new(),
            diag: format!("not_comparable({reason})"),
            observation: DamageObservation { observed: single, model_range: None },
            not_comparable: Some(reason),
        });
    }
    let skill_mult = attacker.skill_power_multiplier(&skill);
    // 混合判定 % 入参含 trait_power_delta（ADR-561 第一乘区成员），漏入参会
    // 在「雨+特性威力%」时误走 flat 截尾（复核实证，与正算/威胁估算同口径）。
    let (rain_pct, rain_flat) = state.weather.water_power_bonus(
        engine.rules(), &skill, total_fixed_power, power_percent_delta + trait_power_delta, skill_mult,
    );
    let context = BattleContext::new(
        // ADR-338：反推/观测通道按战斗内实际等级（协议真值 f91 或引擎三通道），
        // 不再按静态 spec.level（冥古龙局按 60 反推会整档错位）。
        attacker_level,
        total_fixed_power + rain_flat,
        power_percent_delta + trait_power_delta + rain_pct,
        counter_power_percent,
        same_type,
        type_modifier,
        rank_modifier,
        incoming_damage_modifier,
        damage_core::RoundingMode::Normal,
    );
    let dc_skill = Skill::new(
        &skill.name,
        (skill.power as f64 * skill_mult).round() as i32,
        category,
    );
    let enemy_base = PetBaseStats::new(
        enemy_pet.spec.base_stats.hp,
        enemy_pet.spec.base_stats.attack,
        enemy_pet.spec.base_stats.magic_attack,
        enemy_pet.spec.base_stats.defense,
        enemy_pet.spec.base_stats.magic_defense,
        enemy_pet.spec.base_stats.speed,
    );
    let cultivation =
        damage_core::cultivation::Cultivation { level: enemy_level, ..damage_core::cultivation::Cultivation::pvp() };
    let (stat, candidates, range) = if direction == "attacker" {
        let stat = match category {
            SkillCategory::Physical => StatType::Attack,
            SkillCategory::Magical => StatType::MagicAttack,
        };
        let cands = damage_core::damage_reverse::reverse_attacker_stat_from_damage_at(
            &enemy_base,
            &def_stats,
            &dc_skill,
            &context,
            single,
            iv_max,
            cultivation,
        );
        let range = if cands.is_empty() {
            damage_core::damage_reverse::damage_reach_range_at(
                &enemy_base,
                stat,
                iv_max,
                context.rounding_mode,
                cultivation,
                |probe| damage_core::calculate_damage_with_formula(engine.rules().damage_formula(), probe, &def_stats, &dc_skill, &context).damage,
            )
        } else {
            (0, 0)
        };
        (stat, cands, range)
    } else {
        let stat = match category {
            SkillCategory::Physical => StatType::Defense,
            SkillCategory::Magical => StatType::MagicDefense,
        };
        let cands = damage_core::damage_reverse::reverse_defender_stat_from_damage_at(
            &att_stats,
            &enemy_base,
            &dc_skill,
            &context,
            single,
            iv_max,
            cultivation,
        );
        let range = if cands.is_empty() {
            damage_core::damage_reverse::damage_reach_range_at(
                &enemy_base,
                stat,
                iv_max,
                context.rounding_mode,
                cultivation,
                |probe| damage_core::calculate_damage_with_formula(engine.rules().damage_formula(), &att_stats, probe, &dc_skill, &context).damage,
            )
        } else {
            (0, 0)
        };
        (stat, cands, range)
    };
    // ADR-445 B2a（诊断，不改解集/DTO）：格内无解时给出**可辨识量**——产生该伤害的
    // 有效属性区间 + H0/H1 格内候选数。回答「真值在格外（成长重分配/非满星）」还是
    // 「模型缺乘区」，替代只有一句「无候选」。B2b（假设维/表现）待跨厂商复审。
    let effective_note = if candidates.is_empty() {
        use damage_core::cultivation::Cultivation;
        let increasing = direction == "attacker";
        let interval = damage_core::damage_reverse::stat_interval_from_damage(
            single,
            increasing,
            1,
            4000,
            |s| {
                let probe = match stat {
                    StatType::Attack => damage_core::PetStats::new(1, s, 1, 1, 1, 1),
                    StatType::MagicAttack => damage_core::PetStats::new(1, 1, s, 1, 1, 1),
                    StatType::Defense => damage_core::PetStats::new(1, 1, 1, s, 1, 1),
                    _ => damage_core::PetStats::new(1, 1, 1, 1, s, 1),
                };
                if increasing {
                    damage_core::calculate_damage_with_formula(engine.rules().damage_formula(), &probe, &def_stats, &dc_skill, &context).damage
                } else {
                    damage_core::calculate_damage_with_formula(engine.rules().damage_formula(), &att_stats, &probe, &dc_skill, &context).damage
                }
            },
        );
        let h0 = Cultivation { level: enemy_level, ..Cultivation::pvp() };
        let h1 = Cultivation::with_growth_level(enemy_level, 5, 40);
        let counts: Vec<usize> = [h0, h1]
            .iter()
            .map(|&cult| {
                if increasing {
                    damage_core::damage_reverse::reverse_attacker_stat_from_damage_at(
                        &enemy_base, &def_stats, &dc_skill, &context, single, iv_max, cult,
                    )
                    .len()
                } else {
                    damage_core::damage_reverse::reverse_defender_stat_from_damage_at(
                        &att_stats, &enemy_base, &dc_skill, &context, single, iv_max, cult,
                    )
                    .len()
                }
            })
            .collect();
        match interval {
            Some((lo, hi)) => format!(
                "｜有效{stat:?}区间 {lo}~{hi}（区间内无合法格点）｜格内候选 H0={} H1={}",
                counts[0], counts[1]
            ),
            None => format!(
                "｜有效{stat:?}区间不可达（无整数属性解）｜格内候选 H0={} H1={}",
                counts[0], counts[1]
            ),
        }
    } else {
        String::new()
    };
    // 2026-12-02（实机「19 vs 模型 182~273」定因用）：原始伤害行 + 敌方能力等级进文案。
    // 只有「观测值/模型」看不出是 90 减伤、能力等级还是归属问题；把行锚点与等级一起带出，
    // 一局日志即可对回协议行（不改判定，仅呈现）。
    let raw_note = {
        let f = |k: &str| {
            v.get(k)
                .map(|x| x.to_string())
                .unwrap_or_else(|| "-".to_string())
        };
        format!(
            "｜行 skill_id={} actor={} target={} row={}",
            f("skill_id"),
            f("actor_slot"),
            f("target_cluster"),
            f("row_key")
        )
    };
    let stage_note = v
        .get("enemy_stages")
        .map(|x| format!("｜敌能力等级 {x}"))
        .unwrap_or_default();
    // 2026-12-02：攻/守两侧未映射效果（协议有、引擎没实现）随行留痕——19 vs 182~273
    // 这类矛盾可直接看到「90减伤」是否在场；不改判定。
    let unmapped_note = v
        .get("unmapped_effects")
        .map(|x| format!("｜未映射效果 {x}"))
        .unwrap_or_default();
    // 2026-10-20（F-138④ 自解释）：空候选时把「模型可达区间 + 关键输入」带出去，
    // 实机一局即可判定是量级/上下文接错，还是存在未建模的增益（不再只有一句「无候选」）。
    // ADR-404：应对通道生效时标注「应对成功」——日志里可直接对账「应对版观测是否按
    // 应对威力建模」（旧实现的应对观测按基础威力给区间，是「敌方无推断」第二道关卡）。
    let counter_tag = if counter_effect.is_some() { "｜应对成功" } else { "" };
    let defense_tag = defense_skill_note
        .as_ref()
        .map(|(name, multiplier)| format!("｜防御技·{name}×{multiplier:.2}"))
        .unwrap_or_default();
    let diag = if candidates.is_empty() {
        format!(
            "{stat:?} 正向模型无候选（观测 {single}，模型可达 {}~{}；威力 {}{counter_tag}{defense_tag} 本系×{same_type} 克制×{type_modifier} 敌等级 {enemy_stage:+} 特性+{cond_rate:.2} 减伤×{incoming_damage_modifier:.2} 等级 L{}）{effective_note}{stage_note}{unmapped_note}{raw_note}",
            range.0, range.1, dc_skill.base_power, attacker_level
        )
    } else {
        String::new()
    };
    // ADR-401 批A（乘区证据）：候选为空 = 观测无法被任何合法配置复现 ⇒ 携模型区间
    // 作证据载体（候选非空 = 观测已被解释，不构成乘区证据）。
    let observation = DamageObservation {
        observed: single,
        model_range: if candidates.is_empty() && range.0 > 0 && range.1 > 0 {
            Some(range)
        } else {
            None
        },
    };
    Ok(DamageCandidates { stat, candidates, diag, observation, not_comparable: None })
}

/// 受击方**同回合防御技**的减伤倍率（事后观测专用，ADR-404 A5）。
///
/// 引擎里防御技把 `incoming_damage_multiplier_this_turn` 覆盖写、回合末清除——实战结算读得到，
/// 事后喂入的信念观测读到的永远是空（实机 R2：我方铠甲虫先放【风墙】再被「应对！闪燃」
/// 击杀 681 点；模型「减伤×1.00」）。观测随带「受击方本回合被击前最后一次防御技施放」
/// （协议行事实），这里在一份**状态副本**上执行引擎自己的防御技效果
/// （[`SkillEffectHandler::handle_status_effect`]：注册表优先、内联兜底——与结算期同一入口），
/// 再读回倍率。**不新增任何减伤数值表**：引擎怎么做，模型就算什么（L1-018）。
///
/// 边界：未注册 / 非防御技 ⇒ 引擎不置倍率 ⇒ `None`（调用方按 1.0，如实不猜，L1-019）。
/// 副本用完即弃，副作用（状态 / 能力等级 / 事件）不会泄漏回会话。
fn post_hoc_defense_skill_multiplier(
    state: &BattleState,
    engine: &BattleEngine,
    defender_side: usize,
    defender_slot: usize,
    skill_name: &str,
) -> Option<f64> {
    let mut scratch = state.clone();
    let side = scratch.sides.get_mut(defender_side)?;
    let pet = side.pets.get_mut(defender_slot)?;
    // 只保留「这一次防御技」的读数：先清副本上的现值，避免把回合内残留读进来。
    pet.incoming_damage_multiplier_this_turn = None;
    let prev_idx = side.current_idx;
    // 引擎效果作用于 `current_pet`；受击方在事后可能已不是当前出战位 ⇒ 副本内临时对位。
    side.current_idx = defender_slot;
    let skill = BattleSkillSpec {
        name: skill_name.to_string(),
        category: "defense".to_string(),
        ..Default::default()
    };
    SkillEffectHandler::handle_status_effect(
        &mut scratch,
        &engine.skill_effect_registry,
        defender_side,
        &skill,
    );
    scratch.sides[defender_side].current_idx = prev_idx;
    scratch.sides[defender_side].pets[defender_slot].incoming_damage_multiplier_this_turn
}

/// 观测名里的愿力系别后缀「（X系）」→ 引擎属性键（如 `愿力冲击（武系）` / `应对！愿力冲击（武系）` ⇒ `fighting`）。
///
/// 系别中文名的**单源 = `damage_core::ElementType::label()`**（反向查表，不另抄一份）。
/// 不是规范写法 / 未知系别 ⇒ `None`（调用方回落精灵血脉；仍不成立则如实拒收）。
fn observed_wish_element(skill_name: &str) -> Option<&'static str> {
    const CLOSE: &str = "系）";
    if !skill_name.ends_with(CLOSE) {
        return None;
    }
    let open = skill_name.rfind('（')?;
    let label = &skill_name[open + '（'.len_utf8()..skill_name.len() - CLOSE.len()];
    if label.is_empty() || label.contains('（') || label.contains('）') {
        return None;
    }
    damage_core::ElementType::all()
        .iter()
        .find(|e| e.label() == label)
        .map(|e| e.name())
}

/// 按名字在引擎侧宠物列表定位槽位（先精确、再唯一包含；多个包含命中 ⇒ None 不猜）。
fn resolve_pet_slot_by_name(pets: &[PetBattleState], name: &str) -> Option<usize> {
    if name.is_empty() {
        return None;
    }
    if let Some(i) = pets.iter().position(|p| p.spec.name == name) {
        return Some(i);
    }
    let mut found: Option<usize> = None;
    for (i, p) in pets.iter().enumerate() {
        let pn = p.spec.name.as_str();
        if !pn.is_empty() && !name.is_empty() && (pn.contains(name) || name.contains(pn)) {
            if found.is_some() {
                return None;
            }
            found = Some(i);
        }
    }
    found
}

/// 采集层随观测冻结的攻方效果 → 威力百分比增量（仅纳入有协议名/实证的已知效果族）。
///
/// - `21080110..=21080114`（仅精灵威力+10/+80/+50/+100 族）：每层 +10%；
///   2026-12-25 实机：下注明分支施加 `21080114 stack=10` ⇒ 威力 +100%（观测 336 对基础
///   威力模型 177~262 判矛盾，补入后命中）。
/// - `20231140`（威力提升50%）：+50%/层（实机「应对！地刺」前施加）。
/// - 其余效果不在此处猜语义（留待引擎 buff 表/专项建模；L1-019 不猜）。
#[cfg(test)]
fn observed_effect_power_percent(v: &serde_json::Value) -> f64 {
    observed_power_with_rules(v, &crate::balance::BattleRules::UPSTREAM, "")
}

fn observed_power_with_rules(v: &serde_json::Value, rules: &crate::balance::BattleRules, element: &str) -> f64 {
    let Some(arr) = v.get("attacker_effects").and_then(|x| x.as_array()) else {
        return 0.0;
    };
    let mut pct = 0.0;
    for e in arr {
        let id = e.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
        let stacks = e.get("stacks").and_then(|x| x.as_i64()).unwrap_or(1).max(1) as f64;
        if !rules.has_parameters() {
            match id {
                21080110..=21080114 => pct += 0.1 * stacks,
                20231140 => pct += 0.5 * stacks,
                _ => {}
            }
        } else if let Some((amount, required)) = crate::protocol_effects::power_effect_with_rules(rules, id) {
            if required.is_none() || required == Some(element) {
                pct += f64::from(amount) * stacks / 100.0;
            }
        }
    }
    pct
}

/// 2026-12-25（DoT 观测通道）：敌方身上的中毒/灼烧/寄生 tick 伤害 → HP 维候选。
///
/// 公式单点 = `turn_end_phase_resolver::{poison,burn,parasite}_tick_damage`（与引擎结算
/// 同一份，L1-018）：tick 伤害只依赖**受方 maxHp** × 层数 × 属性克制 × 受方减免，
/// 而 maxHp = 引擎公式(种族 HP, HP 个体, 性格 HP 方向, 等级/星级)。故按合法个体域
/// `{0,42,48,54,60}` × 三档 HP 性格方向正向外推 maxHp 再算 tick，与观测相等者即
/// `StatType::Hp` 的合法候选——直接收窄性格 HP 方向与 HP 个体（攻/防/速度维由直伤/先手覆盖）。
///
/// 事件形状：`{ type:"dot", side, pet_slot, pet_name, kind:"poison"|"poison_mark"|"burn"|"parasite",
///   stacks, observed_damage }`；层数/伤害缺失或 ≤0 ⇒ Err（调用方记 rejected，不猜）。
pub fn observe_dot_candidates(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    pet_slot: usize,
    v: &serde_json::Value,
    iv_max: i32,
) -> Result<Vec<(StatType, Vec<StatCandidate>)>, String> {
    let kind = v.get("kind").and_then(|x| x.as_str()).unwrap_or("");
    let stacks = v.get("stacks").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
    let observed = v
        .get("observed_damage")
        .and_then(|x| x.as_i64())
        .unwrap_or(0) as i32;
    if stacks <= 0 {
        return Err("dot: non-positive stacks".into());
    }
    if observed <= 0 {
        return Err("dot: non-positive observed_damage".into());
    }
    let Some(pet) = state.sides.get(side).and_then(|s| s.pets.get(pet_slot)) else {
        return Err(format!("dot: pet not found side {side} slot {pet_slot}"));
    };
    let base = PetBaseStats::new(
        pet.spec.base_stats.hp,
        pet.spec.base_stats.attack,
        pet.spec.base_stats.magic_attack,
        pet.spec.base_stats.defense,
        pet.spec.base_stats.magic_defense,
        pet.spec.base_stats.speed,
    );
    if base.hp <= 0 {
        return Err("dot: pet has no base hp（快照未注入种族值）".into());
    }
    let level = pet.battle_level().max(1);
    let cultivation = Cultivation {
        level,
        ..Cultivation::pvp()
    };
    let elem = match kind {
        "poison" | "poison_mark" => "poison",
        "burn" => "fire",
        "parasite" => "grass",
        other => return Err(format!("dot: unknown kind {other}")),
    };
    let type_modifier = if kind == "parasite" {
        1.0
    } else {
        engine.type_multiplier(elem, &pet.spec.types)
    };
    let incoming = engine.ability_hooks.get_incoming_damage_modifier(
        state,
        side,
        elem,
        DamageSource::StatusTick,
        0,
    );
    let domain =
        damage_core::cultivation::effective_iv_domain(cultivation.breakthrough_stage, iv_max);
    let mut candidates: Vec<StatCandidate> = Vec::new();
    for direction in [
        NatureDirection::Up,
        NatureDirection::Neutral,
        NatureDirection::Down,
    ] {
        let nature = match direction {
            NatureDirection::Up => NatureModifier::new(Some(StatType::Hp), None),
            NatureDirection::Down => NatureModifier::new(None, Some(StatType::Hp)),
            NatureDirection::Neutral => NatureModifier::new(None, None),
        };
        for &iv in &domain {
            let ivs = IndividualValues::new(iv, 0, 0, 0, 0, 0);
            let stats = calculate_pet_stats_at(
                &base,
                &ivs,
                &nature,
                cultivation,
                RoundingMode::Normal,
            );
            let max_hp = stats.hp;
            let tick = match kind {
                "poison" | "poison_mark" => {
                    poison_tick_damage(engine.rules(), max_hp, stacks, type_modifier, incoming)
                }
                "burn" => burn_tick_damage(engine.rules(), max_hp, stacks, type_modifier, incoming),
                "parasite" => parasite_tick_damage(engine.rules(), max_hp, stacks, incoming),
                _ => 0,
            };
            if tick == observed {
                candidates.push(StatCandidate { iv, direction });
            }
        }
    }
    Ok(vec![(StatType::Hp, candidates)])
}

/// 六维 total 观测通道（0x0102 素材）→ 逐维候选序列。
///
/// `side` / `pet_slot` = 被观测精灵；`event.totals` = `{hp?, attack?, magic_attack?,
/// defense?, magic_defense?, speed?}`（面板总值）。**部分字段合法**——只反解给出且 >0 的维
/// （如 roster hpMax 单维 `{hp}` → HP 个体/性格收窄）；一个都没有才拒收（ADR-112 批，
/// 2026-10-14：旧「六维必须全给」堵死了单维 totals 通道）。
pub fn observe_totals_candidates(
    state: &BattleState,
    side: usize,
    pet_slot: usize,
    v: &serde_json::Value,
    iv_max: i32,
) -> Result<Vec<(StatType, Vec<StatCandidate>)>, String> {
    let pet = &state.sides[side].pets[pet_slot];
    let t = v.get("totals").ok_or("missing totals".to_string())?;
    let read = |key: &str| -> Option<i32> {
        t.get(key).and_then(|x| x.as_i64()).map(|x| x as i32)
    };
    let pairs: [(StatType, i32, i32); 6] = [
        (StatType::Hp, pet.spec.base_stats.hp, read("hp").unwrap_or(0)),
        (StatType::Attack, pet.spec.base_stats.attack, read("attack").unwrap_or(0)),
        (
            StatType::MagicAttack,
            pet.spec.base_stats.magic_attack,
            read("magic_attack").unwrap_or(0),
        ),
        (StatType::Defense, pet.spec.base_stats.defense, read("defense").unwrap_or(0)),
        (
            StatType::MagicDefense,
            pet.spec.base_stats.magic_defense,
            read("magic_defense").unwrap_or(0),
        ),
        (StatType::Speed, pet.spec.base_stats.speed, read("speed").unwrap_or(0)),
    ];
    let active: Vec<(StatType, i32, i32)> = pairs.into_iter().filter(|(_, _, total)| *total > 0).collect();
    if active.is_empty() {
        return Err("totals must carry at least one positive stat".into());
    }
    Ok(active
        .into_iter()
        .map(|(stat, base, total)| {
            let cands = damage_core::stat_reverse::reverse_single_stat(
                stat,
                base,
                total,
                damage_core::RoundingMode::Normal,
                iv_max,
            );
            (stat, cands)
        })
        .collect())
}

/// 先手观测通道（闭区间语义）→ 敌方速度维候选。
///
/// `event = { ordering: "enemy_first"|"our_first", our_speed?, our_pet_slot?,
/// enemy_stages?: { speed? } }`。
/// `our_speed` **可省略**（≤0/缺省）⇒ 由会话推导：我方出战精灵 `effective_stats`
/// （含特性条件加成）的速度——L1-018：有效速度口径归引擎，调用方（手动确认链 / 自动推导）
/// 只传「谁先动」，不自行算速度。
/// `enemy_stages.speed` = 采集时刻敌方速度能力等级净层数（ADR-588 §3：折进比较基准，
/// 与引擎 `speed_stage_flat` 同源）；键缺失（历史台账回放旧观测）保持旧行为不折算。
pub fn observe_speed_candidates(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    pet_slot: usize,
    v: &serde_json::Value,
    iv_max: i32,
) -> Result<(StatType, Vec<StatCandidate>), String> {
    let pet = &state.sides[side].pets[pet_slot];
    let ordering = v.get("ordering").and_then(|x| x.as_str()).unwrap_or("");
    let ordering = match ordering {
        "enemy_first" => damage_core::stat_reverse::SpeedOrdering::EnemyFirst,
        "our_first" => damage_core::stat_reverse::SpeedOrdering::OurFirst,
        other => return Err(format!("unknown ordering: {other}")),
    };
    // E5（ADR-206 D6 · P0 bug）：霞光梦境下引擎只在 `resolve_skill_order` 的
    // 速度层反转（慢者先动），而 `ordering` 事件描述的是**实际出手顺序**——
    // 反解公式期望的是**速度序**。不翻转就会把「慢的先动了」解成「速度更高」，
    // 反向收窄敌方速度区间并污染信念（L1-019）。priority/应对分支不受梦境
    // 影响，故此处只按天气翻一次速度序。
    let ordering = if state.weather == Weather::Dreamland {
        match ordering {
            damage_core::stat_reverse::SpeedOrdering::EnemyFirst => {
                damage_core::stat_reverse::SpeedOrdering::OurFirst
            }
            damage_core::stat_reverse::SpeedOrdering::OurFirst => {
                damage_core::stat_reverse::SpeedOrdering::EnemyFirst
            }
        }
    } else {
        ordering
    };
    let our_side = state.opponent_index(side);
    let our_slot = v
        .get("our_pet_slot")
        .and_then(|x| x.as_u64())
        .map(|x| x as usize)
        .unwrap_or(state.sides[our_side].current_idx);
    let explicit = v.get("our_speed").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
    let our_speed = if explicit > 0 {
        explicit
    } else {
        let Some(our_pet) = state.sides.get(our_side).and_then(|s| s.pets.get(our_slot)) else {
            return Err(format!("our pet slot {our_slot} not found"));
        };
        let hooks = &engine.ability_hooks;
        let cond = |sidx: usize, stat: &str| -> f64 {
            hooks.get_conditional_stat_bonus(state, sidx, stat)
        };
        our_pet.effective_stats(&|s: &str| cond(our_side, s)).speed
    };
    if our_speed <= 0 {
        return Err(format!("non-positive our_speed (derived): {our_speed}"));
    }
    // 2026-10-20（F-149）：未知侧（敌方）**速度类特性加成**同样入先手反解——
    // 如迪莫「最好的伙伴」+20%/层速。比较等价式：敌速×(1+cond) vs 我速
    // ⇔ 敌速 vs 我速/(1+cond)，故把比较基准折掉该倍率。
    let cond_speed = engine
        .ability_hooks
        .get_conditional_stat_bonus(state, side, "speed")
        .max(0.0);
    // ADR-588 §3：敌方速度能力等级折算——与引擎 `effective_stats` 的
    // `speed_stage_flat` 同源单点（`speed_stage_flat_delta`，±10/层，含 halved 语义）。
    // 不折算时 `reverse_speed_from_ordering` 反解出的 base 面板会吸收等级效应，信念世界
    // `materialize_world_state` 覆盖 `spec.stats` 又保留种子 Typed Speed ⇒ 速度双计。
    // 事件缺 `enemy_stages.speed`（历史台账回放旧观测）⇒ 保持旧行为不折算；残留风险：
    // 这类旧观测仍可能把等级效应吸收进反解面板（仅旧事件；新事件已随行带 speed 层）。
    let enemy_speed_stage = v
        .get("enemy_stages")
        .and_then(|s| s.get("speed"))
        .and_then(|x| x.as_i64())
        .map(|layers| layers.clamp(-99, 99) as i32);
    let stage_flat = enemy_speed_stage
        .map(|stacks| crate::models::buff::speed_stage_flat_delta(stacks, false))
        .unwrap_or(0);
    // 比较等价式：敌有效速度 = 敌base面板×(1+cond) + stage_flat
    // ⇔ 敌base面板 vs (我方有效速度 - stage_flat)/(1+cond)。
    let our_speed_adjusted = our_speed as i64 - stage_flat;
    let compare_speed = if cond_speed > 0.0 {
        ((our_speed_adjusted as f64) / (1.0 + cond_speed)).round() as i32
    } else {
        our_speed_adjusted.clamp(i32::MIN as i64, i32::MAX as i64) as i32
    };
    let reverse = |threshold: i32| {
        damage_core::stat_reverse::reverse_speed_from_ordering(
            pet.spec.base_stats.speed,
            threshold,
            ordering,
            damage_core::RoundingMode::Normal,
            iv_max,
        )
    };
    let candidates = if compare_speed <= 0 {
        // 极端层数把阈值压到非正：EnemyFirst 任何正面板都满足（取 1 走同一反解枚举），
        // OurFirst 无正面板解 ⇒ 空候选（不触发 reverse 断言 panic）。
        match ordering {
            damage_core::stat_reverse::SpeedOrdering::EnemyFirst => reverse(1),
            damage_core::stat_reverse::SpeedOrdering::OurFirst => Vec::new(),
        }
    } else {
        reverse(compare_speed)
    };
    Ok((StatType::Speed, candidates))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    /// 最小对局：我方（side 0）一只受击靶，敌方（side 1）一只携带指定技能的攻击手。
    fn state_with_enemy_skills(skills: Vec<BattleSkillSpec>) -> BattleState {
        let stats = |hp: i32, atk: i32, def: i32, mdef: i32, spd: i32| crate::models::battle_pet_spec::PetStatsSpec {
            hp,
            attack: atk,
            magic_attack: 100,
            defense: def,
            magic_defense: mdef,
            speed: spd,
        };
        let side = |idx: usize, name: &str, types: &[&str], skills: Vec<BattleSkillSpec>| BattleSide {
            pets: vec![PetBattleState {
                spec: BattlePetSpec {
                    id: format!("pet_{idx}"),
                    name: name.to_string(),
                    types: types.iter().map(|t| t.to_string()).collect(),
                    level: 60,
                    skills,
                    base_stats: stats(100, 120, 100, 100, 100),
                    // 面板属性（`effective_stats` 的来源）：不设则受击方防御为 0，伤害被除法放大
                    // 到万级——比值断言虽仍成立，但不真实的夹具会掩盖取整相关的边界。
                    stats: stats(400, 160, 130, 120, 180),
                    ..Default::default()
                },
                instance_id: idx as i32,
                max_hp: 400,
                current_hp: 400,
                ..Default::default()
            }],
            current_idx: 0,
            lives: 3,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                side(0, "我方靶", &["grass"], vec![BattleSkillSpec::default()]),
                side(1, "敌方手", &["fire"], skills),
            ],
            turn: 1,
            ..Default::default()
        }
    }

    fn engine() -> BattleEngine {
        // 克制恒 1.0：区间比对只反映威力通道，不混克制因素。
        BattleEngine::new(None, None, |_a, _d| 1.0)
    }

    fn skill(name: &str, power: i32, element: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id_{name}"),
            name: name.to_string(),
            power,
            r#type: element.to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        }
    }

    /// ADR-445 B2a：矛盾文案带「可辨识量」——有效属性区间 + H0/H1 格内候选数。
    #[test]
    fn contradiction_diag_carries_effective_range_and_hypothesis_counts() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let ev = serde_json::json!({
            "direction": "attacker", "skill_name": "闪燃", "observed_damage": 1,
            "skill_id": 7040390, "actor_slot": 403, "target_cluster": 3,
            "row_key": "dmg:test:7040390:1:-",
            "enemy_stages": {"attack": -2},
            "unmapped_effects": [{"id": 20110230, "name": "90减伤", "side": "my"}]
        });
        let out = observe_damage_candidates(&state, &engine(), 1, 0, &ev, 60).expect("不应拒收");
        assert!(out.candidates.is_empty());
        assert!(out.diag.contains("有效Attack区间"), "{}", out.diag);
        assert!(out.diag.contains("格内候选 H0="), "{}", out.diag);
        assert!(out.diag.contains("H1="), "{}", out.diag);
        // 2026-12-02：原始行锚点与敌方能力等级进文案（19 vs 182~273 那类观测可对回协议行）。
        assert!(out.diag.contains("｜行 skill_id=7040390 actor=403 target=3"), "{}", out.diag);
        assert!(out.diag.contains("｜敌能力等级"), "{}", out.diag);
        assert!(out.diag.contains("｜未映射效果"), "{}", out.diag);
        assert!(out.diag.contains("90减伤"), "{}", out.diag);
        assert!(
            out.diag.contains("（区间内无合法格点）") || out.diag.contains("（无整数属性解）"),
            "{}",
            out.diag
        );
    }

    /// DBT-ENGINE-050：敌方能力等级不再被 `clamp(-10, 10)` 截断——层数可合法到两位数
    /// （双视角语料攻方 +10~+40 / −10~−18 层都出现过）。+12 层的模型上沿必须高于 +10 层。
    #[test]
    fn enemy_stage_above_ten_is_not_clamped() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let range_at = |stage: i64| {
            let mut ev = attacker_event("闪燃", None);
            ev["enemy_stages"] = serde_json::json!({ "attack": stage });
            model_range(&state, &ev).0
        };
        let r0 = range_at(0);
        let r10 = range_at(10);
        let r12 = range_at(12);
        assert!(r10.1 > r0.1, "+10 层应抬高模型上沿：{r0:?} → {r10:?}");
        assert!(r12.1 > r10.1, "+12 层不得被截成 +10 层：{r10:?} vs {r12:?}");
    }

    /// 用一个必然低于模型下沿的观测值（1 点）逼出「模型可达区间」，从自解释文案里取回。
    fn model_range(state: &BattleState, event: &serde_json::Value) -> ((i32, i32), String) {
        let out = observe_damage_candidates(state, &engine(), 1, 0, event, 60).expect("不应拒收");
        assert!(out.candidates.is_empty(), "观测 1 点不应有候选");
        let text = out.diag.as_str();
        let (_, tail) = text.split_once("模型可达 ").expect("文案含区间");
        let (lo, rest) = tail.split_once('~').expect("区间下沿");
        let hi: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        assert_eq!(out.observation.model_range, Some((lo.parse().unwrap(), hi.parse().unwrap())));
        ((lo.parse().unwrap(), hi.parse().unwrap()), text.to_string())
    }

    fn attacker_event(skill_name: &str, extra: Option<(&str, bool)>) -> serde_json::Value {
        let mut v = serde_json::json!({ "direction": "attacker", "skill_name": skill_name, "observed_damage": 1 });
        if let Some((k, val)) = extra {
            v[k] = serde_json::Value::Bool(val);
        }
        v
    }

    /// 区间比值断言：伤害对乘区近似线性，但公式含加法取整（`+2` 与截断）⇒ 小数值下绝对容差
    /// 不够用（实测：61×4 = 244 而实际 247）。取「6% 相对 + 4 绝对」容差。
    fn assert_scaled(base: (i32, i32), scaled: (i32, i32), num: i32, den: i32, label: &str) {
        for (b, s) in [(base.0, scaled.0), (base.1, scaled.1)] {
            let expect = f64::from(b) * f64::from(num) / f64::from(den);
            assert!(
                (f64::from(s) - expect).abs() <= 4.0 + expect * 0.06,
                "{label}：期望 {expect:.1}（{num}/{den} × {b}），实际 {s}（{base:?} → {scaled:?}）"
            );
        }
    }

    /// 实机向量（2026-11-24，敌方音速犬）：应对版闪燃 = 4 倍威力（注册表 +3.0）。
    /// 旧判据只认瞬时相位 ⇒ 事后观测按基础威力给区间（246~361 对 681 判矛盾）。
    #[test]
    fn counter_channel_by_name_prefix_expands_model_range() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let (plain, plain_diag) = model_range(&state, &attacker_event("闪燃", None));
        let (counter, counter_diag) = model_range(&state, &attacker_event("应对！闪燃", None));
        assert!(!plain_diag.contains("应对成功"), "基础施放不带应对标记：{plain_diag}");
        assert!(counter_diag.contains("｜应对成功"), "应对版观测必须标注：{counter_diag}");
        // 伤害对威力线性 ⇒ 应对区间 = 基础区间 × 4。
        assert_scaled(plain, counter, 4, 1, "应对区间应为 4 倍");
        assert!(plain.0 > 1 && counter.0 > plain.1, "前提：观测 1 点确实低于两个下沿");
    }

    /// 显式 `counter_success` 标记与名字前缀等价（调用方已归一掉前缀的通道）。
    #[test]
    fn counter_channel_by_explicit_flag_matches_prefix() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let (by_flag, flag_diag) =
            model_range(&state, &attacker_event("闪燃", Some(("counter_success", true))));
        let (by_name, _) = model_range(&state, &attacker_event("应对！闪燃", None));
        assert_eq!(by_flag, by_name);
        assert!(flag_diag.contains("｜应对成功"));
        // 显式否定 + 无前缀 ⇒ 不走应对分支。
        let ((plain_lo, _), plain_diag) =
            model_range(&state, &attacker_event("闪燃", Some(("counter_success", false))));
        assert!(!plain_diag.contains("应对成功"));
        assert!(plain_lo < by_flag.0, "基础区间下沿应低于应对区间下沿（前提自证）");
    }

    /// 愿力冲击（共鸣授予技，敌方面里没有）：带系别后缀的原始名必须能解析，且应对版走 2.5 倍。
    #[test]
    fn wish_strike_variant_resolves_and_applies_counter() {
        let mut state = state_with_enemy_skills(vec![skill("撞击", 40, "normal")]);
        {
            let enemy = state.sides[1].current_pet_mut();
            enemy.spec.bloodline_type = Some("type".to_string());
            enemy.spec.bloodline_element = Some("fighting".to_string());
        }
        let (base, base_diag) = model_range(&state, &attacker_event("愿力冲击（武系）", None));
        assert!(base_diag.contains("威力 80"), "按共鸣路径同一构造（威力 80）：{base_diag}");
        let (counter, counter_diag) =
            model_range(&state, &attacker_event("应对！愿力冲击（武系）", None));
        assert!(counter_diag.contains("威力 80｜应对成功"), "{counter_diag}");
        assert_scaled(base, counter, 5, 2, "愿力应对区间应为 2.5 倍");
    }

    /// ★ 2026-11-25 修正的实机形态：敌方精灵在引擎里**没有血脉**（个体配置，对局中恒空），
    /// 观测名带系别后缀。旧实现只认血脉 ⇒ 仍拒收（候选车 `WIN-cand-98a3627` 的漏洞）。
    #[test]
    fn wish_strike_resolves_from_observed_element_without_bloodline() {
        let state = state_with_enemy_skills(vec![skill("撞击", 40, "normal")]);
        // 前提自证：敌方无血脉。
        assert!(state.sides[1].current_pet().spec.bloodline_type.is_none());
        assert!(observed_willpower_strike(&state, 1, 0).is_none());

        let (base, base_diag) = model_range(&state, &attacker_event("愿力冲击（武系）", None));
        assert!(base_diag.contains("威力 80"), "按观测系别构造：{base_diag}");
        let (counter, counter_diag) =
            model_range(&state, &attacker_event("应对！愿力冲击（武系）", None));
        assert!(counter_diag.contains("威力 80｜应对成功"), "{counter_diag}");
        assert_scaled(base, counter, 5, 2, "愿力应对区间应为 2.5 倍");

        // 裸名 + 无血脉 ⇒ 无从确定伤害类型，如实拒收（不猜）。
        let err = observe_damage_candidates(&state, &engine(), 1, 0, &attacker_event("愿力冲击", None), 60)
            .expect_err("裸名且血脉未知必须拒收");
        assert!(err.contains("skill not carried by attacker"), "{err}");
    }

    /// 系别后缀解析单点：与 `ElementType::label()` 同源，覆盖 1~2 字系别名与非规范写法。
    #[test]
    fn observed_wish_element_follows_element_labels() {
        assert_eq!(observed_wish_element("愿力冲击（武系）"), Some("fighting"));
        assert_eq!(observed_wish_element("应对！愿力冲击（机械系）"), Some("machine"));
        assert_eq!(observed_wish_element("愿力冲击（普通系）"), Some("normal"));
        assert_eq!(observed_wish_element("愿力冲击（幻系）"), Some("phantom"));
        // 非规范 / 未知。
        assert_eq!(observed_wish_element("愿力冲击"), None);
        assert_eq!(observed_wish_element("愿力冲击（系）"), None);
        assert_eq!(observed_wish_element("愿力冲击（不存在系）"), None);
        assert_eq!(observed_wish_element("愿力冲击（武系）·强化"), None);
    }

    /// 未携带的技能仍如实拒收（不因归一而放宽）。
    #[test]
    fn un_carried_skill_is_rejected() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let err = observe_damage_candidates(
            &state,
            &engine(),
            1,
            0,
            &attacker_event("应对！虫击", None),
            60,
        )
        .expect_err("未携带技能必须拒收");
        assert!(err.contains("skill not carried by attacker"), "{err}");
    }

    /// 六维通道：部分字段合法，只反解给出的维。
    #[test]
    fn totals_channel_accepts_partial_stats() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        // 合法格点（ADR-327：个体值域 {0,42,48,54,60}）算出的真值 HP 总——反解是精确命中，
        // 随手写的总数会落在格点之外。
        let base = PetBaseStats::new(100, 120, 100, 100, 100, 100);
        let ivs = damage_core::IndividualValues::new(60, 60, 48, 60, 48, 60);
        let nature = damage_core::NatureModifier::new(Some(StatType::Attack), Some(StatType::Defense));
        let true_hp =
            damage_core::calculate_pet_stats(&base, &ivs, &nature, damage_core::RoundingMode::Normal).hp;
        let out = observe_totals_candidates(
            &state,
            1,
            0,
            &serde_json::json!({ "totals": { "hp": true_hp } }),
            60,
        )
        .expect("单维 totals 合法");
        assert_eq!(out.len(), 1, "只反解给出的那一维");
        assert_eq!(out[0].0, StatType::Hp);
        assert!(!out[0].1.is_empty());
        let err = observe_totals_candidates(&state, 1, 0, &serde_json::json!({ "totals": {} }), 60)
            .expect_err("空 totals 拒收");
        assert!(err.contains("at least one positive stat"), "{err}");
    }

    /// 先手通道：霞光梦境下出手顺序与速度序相反，必须翻一次。
    #[test]
    fn speed_channel_inverts_ordering_under_dreamland() {
        let mut state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let eng = engine();
        // 我方速度取敌方速度可达区间的中点 ⇒ 两种速度序都有候选。
        let base = PetBaseStats::new(100, 120, 100, 100, 100, 100);
        let nature = damage_core::NatureModifier::new(None, None);
        let slow = damage_core::calculate_pet_stats(
            &base,
            &damage_core::IndividualValues::new(0, 0, 0, 0, 0, 0),
            &nature,
            damage_core::RoundingMode::Normal,
        )
        .speed;
        let fast = damage_core::calculate_pet_stats(
            &base,
            &damage_core::IndividualValues::new(60, 60, 60, 60, 60, 60),
            &nature,
            damage_core::RoundingMode::Normal,
        )
        .speed;
        let our_speed = (slow + fast) / 2;
        let run = |s: &BattleState, ordering: &str| {
            let (_, cands) = observe_speed_candidates(
                s,
                &eng,
                1,
                0,
                &serde_json::json!({ "ordering": ordering, "our_speed": our_speed }),
                60,
            )
            .expect("先手观测");
            cands.len()
        };
        let normal = run(&state, "enemy_first");
        let normal_ours = run(&state, "our_first");
        assert!(normal > 0 && normal_ours > 0, "前提：两种顺序都有候选（{normal}/{normal_ours}）");
        state.weather = Weather::Dreamland;
        assert_eq!(
            run(&state, "enemy_first"),
            normal_ours,
            "梦境下「敌先动」= 速度序的「我方更快」"
        );
        assert_eq!(
            run(&state, "our_first"),
            normal,
            "梦境下「我方先动」= 速度序的「敌方更快」"
        );
    }

    /// ADR-588 §3 回归：敌方速度等级 +1 层 + 先手观测——
    /// ① `observe_speed_candidates` 把速度等级折进比较基准（与引擎 `speed_stage_flat`
    ///    同源 ±10/层），反解出的 base 面板去等级化（不再吸收等级效应）；
    /// ② 信念世界 `materialize_world_state` 覆盖 `spec.stats` 后种子 Typed Speed，
    ///    有效速度 = 去等级化面板 + 10 恰好一次（不再面板 + 10 再叠加 = +20 双计）。
    #[test]
    fn speed_ordering_observation_folds_enemy_speed_stage_once() {
        use crate::calibration::{EnemyStatStageLedger, StatStageStash};
        use crate::protocol_effects::seed_enemy_stat_stages;
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let eng = engine();
        let base = PetBaseStats::new(100, 120, 100, 100, 100, 100);
        let neutral = damage_core::NatureModifier::new(None, None);
        let true_iv = 48;
        let true_panel = damage_core::calculate_pet_stats(
            &base,
            &damage_core::IndividualValues::new(0, 0, 0, 0, 0, true_iv),
            &neutral,
            damage_core::RoundingMode::Normal,
        )
        .speed;
        let observe = |ev: &serde_json::Value| {
            let (_, cands) = observe_speed_candidates(&state, &eng, 1, 0, ev, 60)
                .expect("先手观测");
            cands
        };
        let true_candidate = damage_core::stat_reverse::StatCandidate {
            iv: true_iv,
            direction: damage_core::stat_reverse::NatureDirection::Neutral,
        };
        // 去等级化基准：无 speed 等级键、阈值 = 面板 P - 5。
        let de_leveled = observe(&serde_json::json!({
            "ordering": "enemy_first",
            "our_speed": true_panel - 5
        }));
        assert!(de_leveled.contains(&true_candidate), "前提：去等级化基准含真解");
        // 带 enemy_stages.speed = +1（固定 +10）：敌有效速度 = 面板 + 10；
        // 我方速度给定 P + 5 ⇒ 折回阈值 = P + 5 - 10 = P - 5，解集必须与去等级化基准逐项相等。
        let staged = observe(&serde_json::json!({
            "ordering": "enemy_first",
            "our_speed": true_panel + 5,
            "enemy_stages": { "speed": 1 }
        }));
        assert_eq!(
            staged, de_leveled,
            "速度等级应折进比较基准（去等级化面板），不得吸收进反解面板"
        );
        // 对照：同一观测但不折算（旧行为/缺 speed 键）阈值 P + 5 ⇒ 真解被排除。
        let without_fold = observe(&serde_json::json!({
            "ordering": "enemy_first",
            "our_speed": true_panel + 5
        }));
        assert!(
            !without_fold.contains(&true_candidate),
            "未折算时阈值抬高会排除真解（证明 speed 折算是生效的）"
        );
        // 键缺失不猜（历史台账回放旧观测）：enemy_stages 无 speed 键 ⇒ 保持旧行为。
        let missing_speed_key = observe(&serde_json::json!({
            "ordering": "enemy_first",
            "our_speed": true_panel + 5,
            "enemy_stages": { "attack": 3 }
        }));
        assert_eq!(
            missing_speed_key, without_fold,
            "enemy_stages 缺 speed 键不折算（保持旧行为）"
        );

        // ② 种子克隆：世界覆盖面板 = 去等级化面板 P，种子 Typed Speed +1 层 ⇒ 有效速度 P + 10 一次。
        let mut world_state = state.clone();
        world_state.sides[1].pets[0].spec.stats.speed = true_panel;
        let eff_before = world_state.sides[1].pets[0]
            .effective_stats(&|_| 0.0)
            .speed;
        assert_eq!(eff_before, true_panel, "信念世界覆盖面板 = 去等级化 base 面板");
        let mut ledger = EnemyStatStageLedger::default();
        ledger.record_pet(
            1,
            0,
            StatStageStash {
                speed: 1,
                ..Default::default()
            },
        );
        seed_enemy_stat_stages(&mut world_state, &ledger);
        let eff_after = world_state.sides[1].pets[0]
            .effective_stats(&|_| 0.0)
            .speed;
        assert_eq!(
            eff_after,
            true_panel + 10,
            "种子后有效速度 = 面板 + 10 恰好一次"
        );
        assert_ne!(
            eff_after,
            true_panel + 20,
            "不得面板吸收等级后再叠加种子（×2 双计）"
        );
    }

    fn event_with_defense(skill: &str, defense: &str) -> serde_json::Value {
        let mut v = attacker_event(skill, None);
        v["defender_defense_skill"] = serde_json::Value::String(defense.to_string());
        v
    }

    /// ADR-404 A5 · 实机向量（2026-11-24 R2）：我方铠甲虫先放【风墙】（官方「减伤50%」），再被
    /// 「应对！闪燃」击杀 681 点。旧模型两个乘区都没进——减伤读回合内现值（事后已清）⇒ ×1.00，
    /// 应对按基础威力 ⇒ 681 对 246~361 判矛盾。修复后：基础 340.5 × 应对 4 × 风墙 0.5 = 681。
    #[test]
    fn defender_defense_skill_replays_engine_reduction() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let (plain, plain_diag) = model_range(&state, &attacker_event("闪燃", None));
        assert!(plain_diag.contains("减伤×1.00"), "无防御技 ⇒ 减伤 1.0：{plain_diag}");

        // 风墙：倍率取自引擎效果注册表（FengQiangSkillEffect），本模块没有任何减伤字面表。
        let (walled, walled_diag) = model_range(&state, &event_with_defense("闪燃", "风墙"));
        assert!(walled_diag.contains("｜防御技·风墙×0.50"), "{walled_diag}");
        assert!(walled_diag.contains("减伤×0.50"), "{walled_diag}");
        assert_scaled(plain, walled, 1, 2, "风墙后区间 = 基础 × 0.5");

        // 实机组合：应对 4 倍 × 风墙 0.5 = 基础 × 2（681 落在 246~361 × 2 = 492~722 之内）。
        let both_event = event_with_defense("应对！闪燃", "风墙");
        let (both, both_diag) = model_range(&state, &both_event);
        assert!(both_diag.contains("｜应对成功｜防御技·风墙×0.50"), "{both_diag}");
        assert_scaled(plain, both, 2, 1, "应对 × 风墙 = 基础 × 2");
    }

    /// 倍率跟引擎注册表走，不是写死的 0.5：不动如山官方「减伤90%」⇒ 引擎给 0.10。
    #[test]
    fn defense_skill_multiplier_follows_engine_registry() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let (plain, _) = model_range(&state, &attacker_event("闪燃", None));
        let (mountain, diag) = model_range(&state, &event_with_defense("闪燃", "不动如山"));
        assert!(diag.contains("｜防御技·不动如山×0.10"), "{diag}");
        assert_scaled(plain, mountain, 1, 10, "不动如山后区间 = 基础 × 0.1");
    }

    /// 未注册 / 非防御技名 ⇒ 引擎不置倍率 ⇒ 按 1.0 且不标注（如实不猜，L1-019）。
    #[test]
    fn unknown_defense_skill_is_not_comparable() {
        let state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        // ADR-444 D4.3：防御技已观测但取不回减伤倍率 ⇒ 不可比（不再按 1.0 冒充已知）。
        let out = observe_damage_candidates(
            &state,
            &engine(),
            1,
            0,
            &event_with_defense("闪燃", "不存在的防御技"),
            60,
        )
        .expect("不应拒收");
        assert!(out.candidates.is_empty());
        assert_eq!(out.not_comparable, Some("defense_unknown"));
        assert!(out.diag.contains("not_comparable(defense_unknown)"), "{}", out.diag);
        // 攻击技名同样取不回减伤 ⇒ 条件不可判（数据不一致，同样不可比）。
        let out2 = observe_damage_candidates(
            &state,
            &engine(),
            1,
            0,
            &event_with_defense("闪燃", "闪燃"),
            60,
        )
        .expect("不应拒收");
        assert_eq!(out2.not_comparable, Some("defense_unknown"));
    }

    /// ADR-444 D4.3：白名单四档（条件机制/连击/等级不可信/亡宠）各自给出原因码，
    /// 全部**不以矛盾收场**（0 静默）。
    #[test]
    fn comparability_gate_reasons_cover_known_non_clean_cases() {
        let conditional = state_with_enemy_skills(vec![skill("吹火", 40, "fire")]);
        let out = observe_damage_candidates(
            &conditional,
            &engine(),
            1,
            0,
            &attacker_event("吹火", None),
            60,
        )
        .expect("不应拒收");
        assert_eq!(out.not_comparable, Some("volatile_power"));

        let multi = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        let ev = serde_json::json!({
            "direction": "attacker", "skill_name": "闪燃", "observed_damage": 3, "hit_count": 3
        });
        let out = observe_damage_candidates(&multi, &engine(), 1, 0, &ev, 60).expect("不应拒收");
        assert_eq!(out.not_comparable, Some("multi_hit"));

        // ADR-445 D2：f91 存在且无等级改变机制 ⇒ 正常可比（不再 blanket unverified）。
        let mut level = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        level.sides[1].pets[0].level_truth = Some(60);
        let out = observe_damage_candidates(
            &level,
            &engine(),
            1,
            0,
            &attacker_event("闪燃", None),
            60,
        )
        .expect("不应拒收");
        assert_eq!(out.not_comparable, None, "f91 直取不双扣，应进入候选计算");

        // 等级改变机制在场且无施放冻结值 ⇒ Evidence(level_stale)。
        let mut stale = level.clone();
        stale.sides[1].pets[0].level_down_stacks = 1;
        let out = observe_damage_candidates(
            &stale,
            &engine(),
            1,
            0,
            &attacker_event("闪燃", None),
            60,
        )
        .expect("不应拒收");
        assert_eq!(out.not_comparable, Some("level_stale"));

        // 携带施放时刻冻结值 ⇒ 放行（B3 由采集层填）。
        let ev_cast = serde_json::json!({
            "direction": "attacker", "skill_name": "闪燃", "observed_damage": 100,
            "level_at_cast": 60
        });
        let out = observe_damage_candidates(&stale, &engine(), 1, 0, &ev_cast, 60)
            .expect("不应拒收");
        assert_eq!(out.not_comparable, None, "level_at_cast 优先于引擎现值");

        // 影子入口：放宽等级门后 stale 观测可算候选（结果只计数不落账）。
        let shadow = observe_damage_candidates_ignoring_level_gate(
            &stale,
            &engine(),
            1,
            0,
            &attacker_event("闪燃", None),
            60,
        )
        .expect("不应拒收");
        assert_eq!(shadow.not_comparable, None, "影子入口只放宽等级门");

        let mut dead = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        dead.sides[0].pets[0].fainted = true;
        let out = observe_damage_candidates(
            &dead,
            &engine(),
            1,
            0,
            &attacker_event("闪燃", None),
            60,
        )
        .expect("不应拒收");
        assert_eq!(out.not_comparable, Some("dead_target"));
    }

    /// 重放在副本上执行，会话状态（减伤现值 / 出战位 / 事件流 / 精灵状态）零改动。
    #[test]
    fn defense_replay_does_not_mutate_session_state() {
        let mut state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        state.sides[0].current_idx = 0;
        let snapshot = state.clone();
        let out = observe_damage_candidates(
            &state,
            &engine(),
            1,
            0,
            &event_with_defense("应对！闪燃", "风墙"),
            60,
        )
        .expect("不应拒收");
        assert!(out.diag.contains("防御技·风墙"));
        assert_eq!(format!("{:?}", state), format!("{:?}", snapshot), "会话状态不得被重放改动");
    }

    /// 把反解候选 `(iv, 性格方向)` 还原为该维面板值（与反解器正向枚举同式）。
    fn candidate_stat(
        base: &crate::models::battle_pet_spec::PetStatsSpec,
        stat: StatType,
        c: &damage_core::stat_reverse::StatCandidate,
    ) -> i32 {
        let base = damage_core::PetBaseStats::new(
            base.hp,
            base.attack,
            base.magic_attack,
            base.defense,
            base.magic_defense,
            base.speed,
        );
        let iv = |s: StatType| if s == stat { c.iv } else { 0 };
        let ivs = damage_core::IndividualValues::new(
            iv(StatType::Hp),
            iv(StatType::Attack),
            iv(StatType::MagicAttack),
            iv(StatType::Defense),
            iv(StatType::MagicDefense),
            iv(StatType::Speed),
        );
        let nature = match c.direction {
            damage_core::stat_reverse::NatureDirection::Up => {
                damage_core::NatureModifier::new(Some(stat), None)
            }
            damage_core::stat_reverse::NatureDirection::Neutral => {
                damage_core::NatureModifier::neutral()
            }
            damage_core::stat_reverse::NatureDirection::Down => {
                damage_core::NatureModifier::new(None, Some(stat))
            }
        };
        let cultivation = damage_core::Cultivation {
            level: 60,
            ..damage_core::Cultivation::pvp()
        };
        let stats = damage_core::calculate_pet_stats_at(
            &base,
            &ivs,
            &nature,
            cultivation,
            damage_core::RoundingMode::Normal,
        );
        match stat {
            StatType::Attack => stats.attack,
            StatType::Defense => stats.defense,
            _ => 0,
        }
    }

    /// DBT-ENGINE-052：信念观测把**我方**（已知侧）通道倍率以不取整口径折进
    /// `rank_modifier`（与引擎 `calculate_skill_damage` 同口径）。两个方向各取一组
    /// 「取整成整数面板会差 1 点伤害」的夹具，断言真值候选仍在解集中。
    #[test]
    fn our_side_stage_multiplier_folds_unrounded_into_rank_modifier() {
        use crate::models::buff::{BuffEntry, BuffKey, BuffType};

        // ① direction = attacker（敌攻我，约束敌攻击）：我方防 81 ×+1 档 = 89.1
        // （不取整；取整 89）。敌 attack 基 120 可达 215（iv 42 中性）。60 级 40 威力本系 1.25：
        // 不取整 ⇒ 108；取整 89 防 ⇒ 109（候选集不含 215）。
        let mut state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        state.sides[0].pets[0].spec.stats.defense = 81;
        state.sides[0].pets[0].buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Defense,
                halved: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::positive(1),
        );
        state.sides[1].pets[0].spec.stats.attack = 215;
        let ev = serde_json::json!({
            "direction": "attacker", "skill_name": "闪燃", "observed_damage": 108
        });
        let out = observe_damage_candidates(&state, &engine(), 1, 0, &ev, 60)
            .expect("不应拒收");
        assert_eq!(out.not_comparable, None, "{}", out.diag);
        let has_215 = out.candidates.iter().any(|c| {
            candidate_stat(&state.sides[1].pets[0].spec.base_stats, StatType::Attack, c) == 215
        });
        assert!(
            has_215,
            "不取整 89.1 防应让 215 攻留在候选集（取整 89 口径会得 109）：{}",
            out.diag
        );

        // ② direction = defender（我攻敌，约束敌防御）：我方攻 104 ×+1 档 = 114.4
        // （不取整；取整 114）。敌 defense 基 100 可达 179（iv 42 降）。40 威力 非本系：
        // 不取整 ⇒ 23；取整 114 攻 ⇒ 22（候选集不含 179）。
        let mut state = state_with_enemy_skills(vec![skill("闪燃", 40, "fire")]);
        state.sides[0].pets[0].spec.skills = vec![skill("闪燃", 40, "fire")];
        state.sides[0].pets[0].spec.stats.attack = 104;
        state.sides[0].pets[0].buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::positive(1),
        );
        let ev = serde_json::json!({
            "direction": "defender", "skill_name": "闪燃", "observed_damage": 23
        });
        let out = observe_damage_candidates(&state, &engine(), 1, 0, &ev, 60)
            .expect("不应拒收");
        assert_eq!(out.not_comparable, None, "{}", out.diag);
        let has_179 = out.candidates.iter().any(|c| {
            candidate_stat(&state.sides[1].pets[0].spec.base_stats, StatType::Defense, c) == 179
        });
        assert!(
            has_179,
            "不取整 114.4 攻应让 179 防留在候选集（取整 114 口径会得 22）：{}",
            out.diag
        );
    }

    #[test]
    fn versioned_observation_limits_light_power_to_light_skills() {
        let (mut ints, rates) = crate::parameters::tests::inputs();
        ints[935].1 = 25;
        ints[936].1 = 5;
        ints[937].1 = 15;
        let p = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
        let rules = crate::balance::sample("obs", 3, "", 0.0, 0).with_parameters(p).unwrap();
        let obs = serde_json::json!({"attacker_effects":[
            {"id":20231140}, {"id":21080110, "stacks":2}, {"id":20230900}
        ]});
        let legacy = observed_effect_power_percent(&obs);
        assert_eq!(observed_power_with_rules(&obs, &crate::balance::BattleRules::UPSTREAM, "light"), legacy);
        assert!((observed_power_with_rules(&obs, &rules, "light") - 0.50).abs() < 1e-9);
        assert!((observed_power_with_rules(&obs, &rules, "water") - 0.35).abs() < 1e-9);
    }

    #[test]
    fn observed_effect_power_percent_reads_known_families() {
        let v = serde_json::json!({
            "attacker_effects": [
                {"id": 21080114, "stacks": 10},
                {"id": 20231140, "stacks": 1},
                {"id": 99999999, "stacks": 3}
            ]
        });
        let pct = observed_effect_power_percent(&v);
        assert!((pct - 1.5).abs() < 1e-9, "21080114×10=+100% + 20231140×1=+50% ⇒ 1.5， got {pct}");
        assert_eq!(observed_effect_power_percent(&serde_json::json!({})), 0.0);
    }

    #[test]
    fn dot_candidates_recover_hp_dimension_from_poison_tick() {
        let state = state_with_enemy_skills(vec![skill("撞击", 40, "normal")]);
        let pet = &state.sides[1].pets[0];
        let base = PetBaseStats::new(
            pet.spec.base_stats.hp,
            pet.spec.base_stats.attack,
            pet.spec.base_stats.magic_attack,
            pet.spec.base_stats.defense,
            pet.spec.base_stats.magic_defense,
            pet.spec.base_stats.speed,
        );
        let cultivation = Cultivation {
            level: pet.battle_level().max(1),
            ..Cultivation::pvp()
        };
        // 目标真值：HP+ / HP 个体 60（用户刻度 10）→ 用引擎公式求 maxHp 再算毒 tick。
        let hp_up = NatureModifier::new(Some(StatType::Hp), None);
        let max_hp = calculate_pet_stats_at(
            &base,
            &IndividualValues::new(60, 0, 0, 0, 0, 0),
            &hp_up,
            cultivation,
            RoundingMode::Normal,
        )
        .hp;
        let stacks = 3;
        let tick = poison_tick_damage(engine().rules(), max_hp, stacks, 1.0, 1.0);
        let ev = serde_json::json!({
            "type": "dot",
            "kind": "poison",
            "stacks": stacks,
            "observed_damage": tick
        });
        let out = observe_dot_candidates(&state, &engine(), 1, 0, &ev, 60)
            .expect("dot 观测应可解");
        assert_eq!(out.len(), 1);
        let (stat, cands) = &out[0];
        assert_eq!(*stat, StatType::Hp);
        assert!(
            cands
                .iter()
                .any(|c| c.iv == 60 && c.direction == NatureDirection::Up),
            "应命中 HP+ / IV60 候选：{cands:?}"
        );
    }
}
