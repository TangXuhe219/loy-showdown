//! 精灵六维评级评分公式（ADR-111 §三/§四，2026-10-13）。
//!
//! 纯函数、零依赖（damage-core 内部位：伤害公式/种族值计算/属性表）。
//! 输入由生成器（data-pipeline bin）从种子数据装配；效果原子由 battle-core
//! 探针产出（经生成器中转为本模块的 [`EffectAtoms`]，避免 damage-core
//! 反向依赖 battle-core——L1-001 依赖方向单向）。
//!
//! 全维统一输出**百分位 0~100**（自校准：基准对象取当次输入的全体中位数，
//! 无跨版本魔法常数漂移）。公式常数表见 ADR-111 §3.3/§4.2/§4.4，改动须回写 ADR。
//! **属性维参照系例外（ADR-131，2026-10-16）**：属性分 = 组合原始分在
//! **171 属性组合宇宙**（[`type_combo_universe`]）内的百分位——组合空间封闭可
//! 预算，与形态池构成无关，新形态入池不挪动既有分；其余各维仍为全形态池百分位。
//!
//! 近似债（ADR-111 §七，L1-019）：
//! - DBT-RATING-001 公式分=强度近似（不含实战博弈），收敛=实战数据校准；
//! - DBT-RATING-002 连击期望=max_hits 声明值（概率分布未入公式）；
//! - DBT-RATING-003 探针场景假设（三场景差分极值并集）。
//!
//! 综合评价引擎化重建（2026-10-14）：本模块同时导出**评价五维**（速度 / 物攻轴 /
//! 魔攻轴 / 物防耐久 / 魔防耐久）的池内百分位与原始值（[`PetDimensionScores`] 新字段），
//! 供生成器产 `evaluation_engine_ranking.json`（替换退役 Dart 快照 evaluation_results.json）；
//! 常驻最高阶判定见 [`compute_highest_stage_flags`]。口径来源 = ADR-111 §4.2。
//!
//! ✅ 符合 L1-016（评分单实现）/ L1-018（公式数值 Rust Core 单源）。

use std::collections::HashMap;

use crate::damage_core::{
    BattleContext, IndividualValues, NatureModifier, PetBaseStats, PetStats, RoundingMode,
    Skill, SkillCategory, TypeEffectiveness, calculate_damage, calculate_pet_stats,
};
use crate::element_type::ElementType;
use crate::type_chart::{full_type_chart, stab_best_multiplier};

// ───────────────────────── 常数表（ADR-111 §3.3/§4.2，改动须回写） ─────────────────────────

/// 攻击技场景修正（求和制）。
const MOD_PRIORITY_FIRST: f64 = 0.10;
const MOD_SWIFT: f64 = 0.08;
const MOD_BURST: f64 = 0.12;
const MOD_CHARGE: f64 = -0.05;
const MOD_INTERRUPT: f64 = 0.03;
/// 应对/条件威力修正的期望权重（触发是条件性的，按折扣计入）。
const W_COUNTER: f64 = 0.45;
const W_CONDITIONAL: f64 = 0.7;
/// 成本折算（能耗超过 2 的部分与冷却）。
const COST_PER_EXCESS_ENERGY: f64 = 0.12;
const COST_PER_COOLDOWN: f64 = 0.05;
/// 异常状态每层伤害当量（控制类高于 DOT 类）。
const STATUS_VALUE_CONTROL: f64 = 30.0;
const STATUS_VALUE_DOT: f64 = 15.0;
const STATUS_VALUE_PARASITE: f64 = 12.0;
/// 增减益每层伤害当量（敌方减益最有价值，我方自伤折半）。
const BUFF_VALUE_SELF_BUFF: f64 = 8.0;
const BUFF_VALUE_SELF_DEBUFF: f64 = -6.0;
const BUFF_VALUE_ENEMY_BUFF: f64 = -8.0;
const BUFF_VALUE_ENEMY_DEBUFF: f64 = 10.0;
/// 能量收支当量。
const ENERGY_VALUE_SELF_GAIN: f64 = 3.3;
const ENERGY_VALUE_SELF_LOSS: f64 = -2.0;
const ENERGY_VALUE_ENEMY_LOSS: f64 = 2.0;
/// 位置锁定（承诺成本）与先手修正当量。
const POSITION_LOCK_VALUE: f64 = -10.0;
const PRIORITY_DELTA_VALUE: f64 = 4.0;
/// 防御技减伤率当量（每 10% 减伤 ≈ 8 点）。
const DEFENSE_REDUCTION_VALUE: f64 = 72.0;
/// 满血回复的伤害当量（HP 比例原子换算基准；2026-10-22 初值 = 250。
/// 校准依据：满血 ≈ 2.5-3 发基准技的等价承伤，兼顾「回復 20%」与「固定伤害」
/// 两类效果的共同尺度）。
const HP_FRAC_VALUE: f64 = 250.0;
/// 敌方 HP 比例原子的伤害当量（固定/额外伤害 1:1——探针按 500 参考血池归一，
/// 30 点附加伤害即 30 当量；% 型换血最多按满血一条计）。
const HP_DAMAGE_FRAC_VALUE: f64 = 500.0;
/// 防御技「应对成功」期望概率（2026-10-22 用户口径：应对成功/失败风险收益完全不同，
/// 失败时只损失能耗；期望值 = p × 收益，风险 = 能耗照付。社区模板算法同口径
/// 「概率当 1/2」）。防御技整体（减伤 + 应对原子）按该概率折期望。
const DEFENSE_TRIGGER_PROB: f64 = 0.5;
/// 永久威力成长每点当量（初值 1.0，按一次生效折算）。
const PERMANENT_POWER_VALUE: f64 = 1.0;
/// 永久能耗变化每点当量（初值 20 = 能耗锚边际汇率，减能得正收益）。
const PERMANENT_COST_VALUE: f64 = 20.0;
/// 奉献「连击」类每层当量（Combo/Swarm = 受奉献影响技能 +1 连击；按典型 40 威力
/// 单发折算，一次兑现）。威力类奉献（Power/FlyCut +20/层）复用 permanent_power_value×20。
const DEVOTION_HIT_VALUE: f64 = 40.0;
/// 奉献「虫茧」每层当量（10% 吸血 ≈ 一次 40 威力命中的 10% ≈ 4；不按命中次数放大——
/// 探针无队伍技能池，按单次兑现保守计）。
const DEVOTION_MISC_VALUE: f64 = 4.0;
/// 天气设置当量（2026-10-25 用户口径：按**效果折算**，不是统一档位——天气是
/// 「一次投入、后续 8 回合持续生效」的高收益技能）。折算依据：
/// - 雨天（Rain）＝ 水系技能威力 +75%：8 回合 ×（+75% × 典型水系威力 80 ≈ 60/回合
///   × 水系出手频率 0.5 × 双侧对称折半 0.5）≈ 120；
/// - 沙暴（Sandstorm）＝ 地系技能能耗减半：8 回合 × 省 ~1.5 能量/回合 × 能量汇率 ≈ 40；
/// - 雷鸣（Thunder）＝ 双方每回合 1 层引电：8 回合 × 引电协同 ~12.5/回合 ≈ 100；
/// - 雪天（Snow）＝ 双方每回合 2 层冻结：8 回合 × 控制价值 ~7.5/回合 ≈ 60。
/// 类型级初值均可在敏感性扫描里调；对称天气按「我方队伍收益」而非双方全收益计。
const WEATHER_SNOW_VALUE: f64 = 60.0;
const WEATHER_SANDSTORM_VALUE: f64 = 40.0;
const WEATHER_RAIN_VALUE: f64 = 120.0;
const WEATHER_THUNDER_VALUE: f64 = 100.0;
/// 队伍印记每层当量（星陨/暗涌等；不分正负类型，按 10/层计；类型级登记 DBT-RATING-011）。
const MARK_VALUE: f64 = 10.0;
/// 强制换人当量：使敌方脱场 = 节奏控制收益 30；自身脱场 = 脱离收益 20。
const FORCED_SWITCH_ENEMY_VALUE: f64 = 30.0;
const FORCED_SWITCH_SELF_VALUE: f64 = 20.0;
/// 延迟能耗收益的下一技能能耗封顶（蓄水 -6 只在下一技能实际能耗内兑现；
/// 按典型 2~3 费取 3，2026-10-25 用户口径「本回合几乎无收益、亏回合」）。
const DEFERRED_COST_SAVED_CAP: f64 = 3.0;
/// 使敌方返场当量（近似「晒太阳」驱散敌方全部增益 30；返场同时清除敌方
/// 临时减益，净收益大体抵消，只保留节奏价值。用户 2026-10-25 口径）。
const FORCE_RETURN_VALUE: f64 = 30.0;
/// 技能池聚合权重（top4 携带口径 vs 打击面覆盖）。
const POOL_TOP4_WEIGHT: f64 = 0.7;
const POOL_COVERAGE_WEIGHT: f64 = 0.3;
/// 输出维轴内取分技能数（用户 2026-10-13 三批拍板：top-K 均值稀释全民单技垄断；
/// 3 ≈ 实战攻击位装载，可调 5）。
const OUTPUT_TOP_K: usize = 3;
/// 耐久基准技威力（中性、无本系）。
const BENCH_SKILL_POWER: i32 = 90;

/// 耐久偏科角标阈值：两侧生存回合差 ≥ 该倍数 → 标薄弱侧（2026-10-14
/// 用户拍板：主分两侧均值 + 偏科角标补方差信息）。全池 621 形态中约 1.4~
/// 1.65 倍偏科（迪迪/鼓象族）是角标主要受众，>2 倍仅 1 例。
const DURABILITY_ASYMMETRY_RATIO: f64 = 1.4;
/// 评级标准配置：60 级（PVP 平衡口径）、个体值全 60（对齐速度线 IV 口径）、中性性格。
const RATING_LEVEL: i32 = 60;
const RATING_IV: i32 = 60;
/// 本系加成（洛克王国 1.25）。
const SAME_TYPE_MODIFIER: f64 = 1.25;

/// 综合总分权重（ADR-111 §4.4，2026-10-14 用户拍板起点值；UP 主原系 0.15×4+0.3+0.1
/// 的修订版——特性共识分方差小、实际排序贡献低于名义权重，防御面属性维与耐久维
/// 部分共线故降权，先手权提速；**收敛 = 实战数据回归校准**，见 ADR-111 §七 /
/// DBT-RATING-001）。产物经 `composite_weights` 分发，目标端禁止硬编码（L1-018）。
pub const COMPOSITE_W_OUTPUT: f64 = 0.20;
pub const COMPOSITE_W_DURABILITY: f64 = 0.15;
pub const COMPOSITE_W_SPEED: f64 = 0.20;
pub const COMPOSITE_W_TYPE: f64 = 0.10;
pub const COMPOSITE_W_SKILL: f64 = 0.10;
pub const COMPOSITE_W_TRAIT: f64 = 0.25;

// ───────────────────────── 输入模型（生成器装配） ─────────────────────────

/// 技能评分输入（结构化原子；effects 由探针产出）。
#[derive(Debug, Clone, Default)]
pub struct SkillRatingInput {
    pub id: i64,
    pub name: String,
    /// physical / magical / status / defense。
    pub category: String,
    pub power: Option<i32>,
    pub max_hits: Option<i32>,
    pub priority: i32,
    pub energy_cost: i32,
    pub self_cooldown: i32,
    pub is_swift: bool,
    pub has_burst: bool,
    pub is_charge_skill: bool,
    pub is_interrupt: bool,
    /// 技能属性英文名（normal/fire/…）。
    pub element: String,
    /// 应对参数（结构化原子）。
    pub counter_power_bonus: i32,
    pub counter_hit_multiplier: f64,
    /// 防御技减伤率（0~1）。
    pub defense_damage_reduction: f64,
    /// 该技应对成功的触发概率（2026-10-25：按**全库技能类别分布**推算——
    /// 应对攻击 = 攻击技占比 / 应对状态 = 状态技占比 / 应对防御 = 防御技占比；
    /// 0 = 无应对或未提供 → 回退 `w_counter` / `defense_trigger_prob`）。
    pub counter_trigger_prob: f64,
    /// 效果原子（探针差分 + 查询面；未注册 = 全零）。
    pub effects: EffectAtoms,
}

/// 效果原子（battle-core 探针输出的镜像；生成器中转装配）。
#[derive(Debug, Clone, Default)]
pub struct EffectAtoms {
    pub registered: bool,
    pub attacker_hp_delta: i32,
    pub defender_hp_delta: i32,
    pub attacker_energy_delta: i32,
    pub defender_energy_delta: i32,
    /// 键 = BuffKey Debug 串，值 = 层数（正=增益，负=减益）。
    pub attacker_buffs: HashMap<String, i32>,
    pub defender_buffs: HashMap<String, i32>,
    /// 键 = StatusType Debug 串（Poison/Burn/Freeze/…），值 = 层数。
    pub attacker_statuses: HashMap<String, i32>,
    pub defender_statuses: HashMap<String, i32>,
    /// 我方 HP 变化占最大生命比例（评分用；正=回复、负=自伤）。
    pub attacker_heal_frac: f64,
    /// 敌方 HP 变化占其最大生命比例（负=掉血）。
    pub defender_hp_shift_frac: f64,
    /// 永久威力成长（换人存续面）。
    pub permanent_power_delta: i32,
    /// 永久连击成长。
    pub permanent_hit_delta: i32,
    /// 永久能耗变化（负=更便宜）。
    pub permanent_cost_delta: i32,
    /// 敌方永久威力成长（敌方变强 = 我方损失）。
    pub defender_permanent_power_delta: i32,
    /// 敌方永久连击成长。
    pub defender_permanent_hit_delta: i32,
    /// 敌方永久能耗变化（正=敌方变贵 = 我方收益）。
    pub defender_permanent_cost_delta: i32,
    /// 应对成功分支原子（评分侧按触发概率折扣：优先 `SkillRatingInput::counter_trigger_prob`，
    /// 未提供时回退攻击/状态 ×w_counter、防御 ×defense_trigger_prob）。
    pub counter_attacker_energy_delta: i32,
    pub counter_defender_energy_delta: i32,
    pub counter_attacker_buffs: HashMap<String, i32>,
    pub counter_defender_buffs: HashMap<String, i32>,
    pub counter_attacker_statuses: HashMap<String, i32>,
    pub counter_defender_statuses: HashMap<String, i32>,
    pub counter_attacker_devotions: HashMap<String, i32>,
    pub counter_defender_devotions: HashMap<String, i32>,
    pub counter_permanent_power_delta: i32,
    pub counter_permanent_hit_delta: i32,
    pub counter_permanent_cost_delta: i32,
    /// 应对成功分支的 HP 比例（回血/换血类应对收益）。
    pub counter_attacker_heal_frac: f64,
    pub counter_defender_hp_shift_frac: f64,
    /// 天气编码（1=Snow/2=Sandstorm/3=Rain/4=Thunder）+ 回合变化（D5 第二批）。
    pub weather_code: i32,
    pub weather_turns_delta: i32,
    /// 队伍印记总层数（我方/敌方）。
    pub attacker_marks: i32,
    pub defender_marks: i32,
    /// 强制换人（自身脱场 / 使敌方脱场；主分支与应对成功分支分列）。
    pub forced_switch_self: bool,
    pub forced_switch_enemy: bool,
    pub counter_forced_switch_self: bool,
    pub counter_forced_switch_enemy: bool,
    /// 技能生效后的减伤比例（含号位条件；与种子基础减伤取增量计）。
    pub damage_reduction: f64,
    /// 下一次技能能耗修正（蓄水 -6；延迟收益按下一技能典型能耗封顶）。
    pub next_skill_cost_delta: i32,
    /// 使敌方返场（远程访问；按「近似晒太阳」固定当量）。
    pub forces_enemy_return: bool,
    /// 我方获得的奉献层数（键 = DevotionType Debug 串，队伍级永久生效）。
    pub attacker_devotions: HashMap<String, i32>,
    /// 敌方获得的奉献层数（敌方受益 = 我方损失）。
    pub defender_devotions: HashMap<String, i32>,
    pub lifesteal_rate: f64,
    pub counter_power_percent_delta: f64,
    pub counter_power_bonus: i32,
    pub counter_interrupts: bool,
    pub counter_ignores_resistance: bool,
    pub conditional_power_percent_delta: f64,
    pub conditional_power_bonus: i32,
    pub conditional_hit_count_delta: i32,
    pub conditional_cost_delta: i32,
    pub conditional_priority_delta: i32,
    pub position_locked: bool,
}

/// 形态评级输入。
#[derive(Debug, Clone)]
pub struct PetRatingInput {
    pub form_uid: String,
    pub pet_name: String,
    pub form_name: String,
    pub base_stats: PetBaseStats,
    pub primary_type: String,
    pub secondary_type: Option<String>,
    /// 学习面攻击技（power>0 的 physical/magical）。
    pub attack_skills: Vec<AttackSkillEntry>,
    /// 技能池全量技能 id（技能维聚合）。
    pub pool_skill_ids: Vec<i64>,
}

/// 学习面攻击技条目。
#[derive(Debug, Clone, Default)]
pub struct AttackSkillEntry {
    pub id: i64,
    pub name: String,
    pub power: i32,
    /// physical / magical。
    pub category: String,
    pub element: String,
    pub max_hits: Option<i32>,
}

// ───────────────────────── 输出模型 ─────────────────────────

/// 单技能评分结果。
#[derive(Debug, Clone, Default)]
pub struct SkillScore {
    pub id: i64,
    pub name: String,
    /// 百分位 0~100。
    pub score: i32,
    /// 原始效用值（伤害当量；调试/对账用）。
    pub utility: f64,
}

/// 形态五维公式分。
#[derive(Debug, Clone, Default)]
pub struct PetDimensionScores {
    pub form_uid: String,
    pub pet_name: String,
    pub form_name: String,
    pub output: i32,
    pub durability: i32,
    pub speed: i32,
    /// 属性维 = **组合宇宙百分位**（171 组合固定参照系，ADR-131）；
    /// 其余各维 = 全形态池百分位。
    pub type_score: i32,
    pub skill: i32,
    /// 综合总分（公式五维加权归一，特性维 None；ADR-111 §4.4）。
    /// 完整六维综合 = 消费端以产物 `composite_weights` 叠加特性社区分（同公式镜像）。
    pub composite: f64,
    /// 明细（前端展示与对账）。
    pub output_physical: i32,
    pub output_magical: i32,
    pub durability_phys_turns: f64,
    pub durability_magic_turns: f64,
    pub type_weaknesses: Vec<String>,
    pub type_resists: Vec<String>,
    pub skill_top4: Vec<(i64, String, i32)>,
    pub skill_coverage: i32,
    /// 评价五维导出（综合评价引擎化重建，2026-10-14；产物
    /// `evaluation_engine_ranking.json` 消费，公式口径 = ADR-111 §4.2 双轴分池）。
    ///
    /// 与上方合并字段的差异：这里保留**未取整**百分位（产物 pct 一位小数直出），
    /// 且输出维拆回两轴独立百分位（合并 output 仅存两轴较高者，丢失对侧信息）。
    pub physical_axis_damage: f64,
    pub magic_axis_damage: f64,
    /// 轴内百分位（池 = 该轴伤害 > 0 的形态；该轴伤害 = 0 → None，序列化 null）。
    pub physical_axis_pct: Option<f64>,
    pub magic_axis_pct: Option<f64>,
    /// 全形态速度池百分位（与 [`Self::speed`] 同口径，未取整版）。
    pub speed_pct: f64,
    /// 标准配置速度值（60 级 / IV60 / 中性；百分位的原始值，产物 speed.value 消费）。
    pub speed_value: i32,
    /// 两侧耐久全形态池百分位（值 = 生存回合，越高越耐；与合并 durability
    /// 的差异：合并口径取两侧均值（2026-10-14 由短板 min 改均值），这里两侧
    /// 各自对全形态池计分——雷达旁两端备注分列消费）。
    pub physical_durability_pct: f64,
    pub magic_durability_pct: f64,
    /// 耐久薄弱侧（两侧生存回合差 ≥ [`DURABILITY_ASYMMETRY_RATIO`] 倍时
    /// Some；"physical" / "magic"，序列化进产物 detail，雷达偏科角标消费；
    /// None = 两侧均衡不角标）。
    pub durability_weak_side: Option<String>,
}

// ───────────────────────── 常驻最高阶判定（评价产物 is_highest_stage） ─────────────────────────

/// 进化链判定输入节点（生成器从 pets.json 装配）。
#[derive(Debug, Clone)]
pub struct FormChainNode {
    /// 形态 id（packet id 空间，与 `evolves_from_id` 同空间）。
    pub id: i64,
    /// 链级键（pets.json `family_id`，跨家族共享 = 同一进化链；缺失时调用方自造唯一键）。
    pub chain_key: String,
    /// 形态类型（default / variant / leader / variant_leader）。
    pub form_type: String,
    /// 进化阶段（缺失按 1）。
    pub evolution_stage: i32,
    /// 本形态来源形态 id（无 = 链根）。
    pub evolves_from_id: Option<i64>,
}

/// 常驻最高阶形态判定（综合评价 `is_highest_stage`，2026-10-14）。
///
/// 口径对齐 Web `petCatalog` 的 `isChainFinal` / `normalMaxStage` 语义：
/// - **排除首领形态**（form_type 以 `leader` 结尾）——首领化为战斗内临时进化，不可携带；
/// - 链 = `chain_key`（family_id）分组；链内常驻最高阶 = 非首领形态的最大 `evolution_stage`；
/// - 本形态为最高阶 ⟺ 非首领 ∧ 自身阶段 = 链内最大阶段 ∧ 无**非首领**形态从它进化而来
///   （`evolves_from_id` 反查；后半为数据异常防御，正常数据下与「阶段=最大」等价）。
///
/// 返回与 `nodes` 等长的布尔序列（全形态逐条判定，含首领形态恒 false）。
pub fn compute_highest_stage_flags(nodes: &[FormChainNode]) -> Vec<bool> {
    use std::collections::{HashMap, HashSet};

    let is_leader = |t: &str| t.ends_with("leader");
    // 链内最大常驻阶段 + 「被谁进化」集合（仅非首领子形态参与——首领从它进化不取消其常驻顶点资格）。
    let mut max_stage: HashMap<&str, i32> = HashMap::new();
    let mut has_child: HashSet<i64> = HashSet::new();
    for n in nodes {
        if is_leader(&n.form_type) {
            continue;
        }
        let stage = n.evolution_stage.max(1);
        let entry = max_stage.entry(n.chain_key.as_str()).or_insert(1);
        *entry = (*entry).max(stage);
        if let Some(parent) = n.evolves_from_id {
            has_child.insert(parent);
        }
    }
    nodes
        .iter()
        .map(|n| {
            if is_leader(&n.form_type) {
                return false;
            }
            n.evolution_stage.max(1) == max_stage[n.chain_key.as_str()] && !has_child.contains(&n.id)
        })
        .collect()
}

// ───────────────────────── 综合总分（ADR-111 §4.4，2026-10-14） ─────────────────────────

/// 六维综合总分（百分位加权，权重按**非空维归一**）。
///
/// - `trait_score` = 特性社区共识分（0~100）；`None`（无票 / 置信度 low，ADR-111 §2.2
///   「禁止以 0 顶替」同一逻辑）→ 公式五维按 0.75 权重和归一，不补 0 不补中位；
/// - 入参全为百分位分（同尺），返回未取整加权均值（产物 round1 / 消费端一位小数）；
/// - 权重 = 本文件头常数表（实战回归校准收敛，ADR-111 §七）。
pub fn composite_score(
    output: f64,
    durability: f64,
    speed: f64,
    type_score: f64,
    skill: f64,
    trait_score: Option<f64>,
) -> f64 {
    let mut sum = COMPOSITE_W_OUTPUT * output
        + COMPOSITE_W_DURABILITY * durability
        + COMPOSITE_W_SPEED * speed
        + COMPOSITE_W_TYPE * type_score
        + COMPOSITE_W_SKILL * skill;
    let mut weight = COMPOSITE_W_OUTPUT
        + COMPOSITE_W_DURABILITY
        + COMPOSITE_W_SPEED
        + COMPOSITE_W_TYPE
        + COMPOSITE_W_SKILL;
    if let Some(t) = trait_score {
        sum += COMPOSITE_W_TRAIT * t;
        weight += COMPOSITE_W_TRAIT;
    }
    sum / weight
}

// ───────────────────────── 工具 ─────────────────────────

/// 单值在池内的百分位（并列取平均名次；0~100 **未取整**，产物 pct 一位小数直出）。
///
/// 口径与 [`percentile_of`] 同源（同一公式，此处不取整）：`less + 0.5×(equal−1)` 归一到
/// `n−1`；池 ≤1 时返回 100（单成员池顶格）。`x` 必须是池内成员（调用方保证）。
pub(crate) fn percentile_rank(pool: &[f64], x: f64) -> f64 {
    let n = pool.len();
    if n <= 1 {
        return 100.0;
    }
    let less = pool.iter().filter(|v| **v < x).count() as f64;
    let equal = pool.iter().filter(|v| **v == x).count() as f64;
    100.0 * (less + 0.5 * (equal - 1.0)) / (n - 1) as f64
}

/// 百分位分（并列取平均名次；0~100 整数）。
fn percentile_of(values: &[f64]) -> Vec<i32> {
    values
        .iter()
        .map(|v| percentile_rank(values, *v).round() as i32)
        .collect()
}

/// 全池百分位（并列取平均名次；0~100 未取整，评价产物消费）。
fn percentile_all_f64(values: &[f64]) -> Vec<f64> {
    values.iter().map(|v| percentile_rank(values, *v)).collect()
}

/// 评级标准配置的实绩六维（IV60 / 中性 / 60 级）。
fn standard_stats(base: &PetBaseStats) -> PetStats {
    let ivs = IndividualValues::new(RATING_IV, RATING_IV, RATING_IV, RATING_IV, RATING_IV, RATING_IV);
    calculate_pet_stats(base, &ivs, &NatureModifier::neutral(), RoundingMode::Normal)
}

/// 中位数（输入非空保证由调用方；偶数取中间两均值）。
fn median(sorted: &mut [i32]) -> i32 {
    sorted.sort_unstable();
    let n = sorted.len();
    if n % 2 == 1 {
        sorted[n / 2]
    } else {
        (sorted[n / 2 - 1] + sorted[n / 2]) / 2
    }
}

fn is_attack_category(category: &str) -> bool {
    category == "physical" || category == "magical"
}

fn skill_category(category: &str) -> SkillCategory {
    if category == "magical" {
        SkillCategory::Magical
    } else {
        SkillCategory::Physical
    }
}

// ───────────────────────── 技能评分（ADR-111 §3.3） ─────────────────────────

/// 技能评分定价常数（上方常数表的参数化形态；ADR-115 P2 常数敏感性扫描用）。
///
/// 默认值 = 上方手工标定先验原值，`rate_skills` 走默认即与历史行为逐位一致；
/// 校准报告只经 `with_field` 派生扰动副本做只读扫描，**修订仍走人工拍板**
/// （ADR-115 §七③：禁全自动回写）。
#[derive(Debug, Clone, PartialEq)]
pub struct RatingConstants {
    pub mod_priority_first: f64,
    pub mod_swift: f64,
    pub mod_burst: f64,
    pub mod_charge: f64,
    pub mod_interrupt: f64,
    pub w_counter: f64,
    pub w_conditional: f64,
    pub cost_per_excess_energy: f64,
    pub cost_per_cooldown: f64,
    pub status_value_control: f64,
    pub status_value_dot: f64,
    pub status_value_parasite: f64,
    pub buff_value_self_buff: f64,
    pub buff_value_self_debuff: f64,
    pub buff_value_enemy_buff: f64,
    pub buff_value_enemy_debuff: f64,
    pub energy_value_self_gain: f64,
    pub energy_value_self_loss: f64,
    pub energy_value_enemy_loss: f64,
    pub position_lock_value: f64,
    pub priority_delta_value: f64,
    pub defense_reduction_value: f64,
    /// 满血回复的伤害当量（HP 比例原子的换算基准；初值 = 150 ≈ 基准技 2 发）。
    pub hp_frac_value: f64,
    /// 永久威力成长每点当量（初值 1.0 = 按一次生效折算；永久多次生效的期望折扣）。
    pub permanent_power_value: f64,
    /// 永久能耗变化每点当量（初值 20 = 能耗锚边际汇率，负 delta 得正收益）。
    pub permanent_cost_value: f64,
    /// 防御技应对成功期望概率（初值 0.5；失败分支仅有能耗损失）。
    pub defense_trigger_prob: f64,
    /// 奉献「连击」类每层当量（Combo/Swarm +1 连击）。
    pub devotion_hit_value: f64,
    /// 奉献「虫茧」类每层当量（10% 吸血单次兑现）。
    pub devotion_misc_value: f64,
    /// 天气设置当量（按类型分档：1=雪天 / 2=沙暴 / 3=雨天 / 4=雷鸣）。
    pub weather_snow_value: f64,
    pub weather_sandstorm_value: f64,
    pub weather_rain_value: f64,
    pub weather_thunder_value: f64,
    /// 队伍印记每层当量。
    pub mark_value: f64,
    /// 使敌方脱场当量。
    pub forced_switch_enemy_value: f64,
    /// 自身脱场当量。
    pub forced_switch_self_value: f64,
    /// 延迟能耗收益的下一技能能耗封顶。
    pub deferred_cost_saved_cap: f64,
    /// 使敌方返场当量（近似晒太阳）。
    pub force_return_value: f64,
}

impl Default for RatingConstants {
    fn default() -> Self {
        Self {
            mod_priority_first: MOD_PRIORITY_FIRST,
            mod_swift: MOD_SWIFT,
            mod_burst: MOD_BURST,
            mod_charge: MOD_CHARGE,
            mod_interrupt: MOD_INTERRUPT,
            w_counter: W_COUNTER,
            w_conditional: W_CONDITIONAL,
            cost_per_excess_energy: COST_PER_EXCESS_ENERGY,
            cost_per_cooldown: COST_PER_COOLDOWN,
            status_value_control: STATUS_VALUE_CONTROL,
            status_value_dot: STATUS_VALUE_DOT,
            status_value_parasite: STATUS_VALUE_PARASITE,
            buff_value_self_buff: BUFF_VALUE_SELF_BUFF,
            buff_value_self_debuff: BUFF_VALUE_SELF_DEBUFF,
            buff_value_enemy_buff: BUFF_VALUE_ENEMY_BUFF,
            buff_value_enemy_debuff: BUFF_VALUE_ENEMY_DEBUFF,
            energy_value_self_gain: ENERGY_VALUE_SELF_GAIN,
            energy_value_self_loss: ENERGY_VALUE_SELF_LOSS,
            energy_value_enemy_loss: ENERGY_VALUE_ENEMY_LOSS,
            position_lock_value: POSITION_LOCK_VALUE,
            priority_delta_value: PRIORITY_DELTA_VALUE,
            defense_reduction_value: DEFENSE_REDUCTION_VALUE,
            hp_frac_value: HP_FRAC_VALUE,
            permanent_power_value: PERMANENT_POWER_VALUE,
            permanent_cost_value: PERMANENT_COST_VALUE,
            defense_trigger_prob: DEFENSE_TRIGGER_PROB,
            devotion_hit_value: DEVOTION_HIT_VALUE,
            devotion_misc_value: DEVOTION_MISC_VALUE,
            weather_snow_value: WEATHER_SNOW_VALUE,
            weather_sandstorm_value: WEATHER_SANDSTORM_VALUE,
            weather_rain_value: WEATHER_RAIN_VALUE,
            weather_thunder_value: WEATHER_THUNDER_VALUE,
            mark_value: MARK_VALUE,
            forced_switch_enemy_value: FORCED_SWITCH_ENEMY_VALUE,
            forced_switch_self_value: FORCED_SWITCH_SELF_VALUE,
            deferred_cost_saved_cap: DEFERRED_COST_SAVED_CAP,
            force_return_value: FORCE_RETURN_VALUE,
        }
    }
}

impl RatingConstants {
    /// 可扫描字段名全集（报告逐字段出敏感性行；顺序 = 报告展示序）。
    pub const FIELD_NAMES: &'static [&'static str] = &[
        "cost_per_excess_energy",
        "cost_per_cooldown",
        "status_value_control",
        "status_value_dot",
        "status_value_parasite",
        "buff_value_self_buff",
        "buff_value_self_debuff",
        "buff_value_enemy_buff",
        "buff_value_enemy_debuff",
        "energy_value_self_gain",
        "energy_value_self_loss",
        "energy_value_enemy_loss",
        "w_counter",
        "w_conditional",
        "mod_priority_first",
        "mod_swift",
        "mod_burst",
        "mod_charge",
        "mod_interrupt",
        "position_lock_value",
        "priority_delta_value",
        "defense_reduction_value",
        "hp_frac_value",
        "permanent_power_value",
        "permanent_cost_value",
        "defense_trigger_prob",
        "devotion_hit_value",
        "devotion_misc_value",
        "weather_snow_value",
        "weather_sandstorm_value",
        "weather_rain_value",
        "weather_thunder_value",
        "mark_value",
        "forced_switch_enemy_value",
        "forced_switch_self_value",
        "deferred_cost_saved_cap",
        "force_return_value",
    ];

    /// 取单字段现值（未知字段名 → None，调用方负责报错）。
    pub fn field(&self, name: &str) -> Option<f64> {
        Some(match name {
            "mod_priority_first" => self.mod_priority_first,
            "mod_swift" => self.mod_swift,
            "mod_burst" => self.mod_burst,
            "mod_charge" => self.mod_charge,
            "mod_interrupt" => self.mod_interrupt,
            "w_counter" => self.w_counter,
            "w_conditional" => self.w_conditional,
            "cost_per_excess_energy" => self.cost_per_excess_energy,
            "cost_per_cooldown" => self.cost_per_cooldown,
            "status_value_control" => self.status_value_control,
            "status_value_dot" => self.status_value_dot,
            "status_value_parasite" => self.status_value_parasite,
            "buff_value_self_buff" => self.buff_value_self_buff,
            "buff_value_self_debuff" => self.buff_value_self_debuff,
            "buff_value_enemy_buff" => self.buff_value_enemy_buff,
            "buff_value_enemy_debuff" => self.buff_value_enemy_debuff,
            "energy_value_self_gain" => self.energy_value_self_gain,
            "energy_value_self_loss" => self.energy_value_self_loss,
            "energy_value_enemy_loss" => self.energy_value_enemy_loss,
            "position_lock_value" => self.position_lock_value,
            "priority_delta_value" => self.priority_delta_value,
            "defense_reduction_value" => self.defense_reduction_value,
            "hp_frac_value" => self.hp_frac_value,
            "permanent_power_value" => self.permanent_power_value,
            "permanent_cost_value" => self.permanent_cost_value,
            "defense_trigger_prob" => self.defense_trigger_prob,
            "devotion_hit_value" => self.devotion_hit_value,
            "devotion_misc_value" => self.devotion_misc_value,
            "weather_snow_value" => self.weather_snow_value,
            "weather_sandstorm_value" => self.weather_sandstorm_value,
            "weather_rain_value" => self.weather_rain_value,
            "weather_thunder_value" => self.weather_thunder_value,
            "mark_value" => self.mark_value,
            "forced_switch_enemy_value" => self.forced_switch_enemy_value,
            "forced_switch_self_value" => self.forced_switch_self_value,
            "deferred_cost_saved_cap" => self.deferred_cost_saved_cap,
            "force_return_value" => self.force_return_value,
            _ => return None,
        })
    }

    /// 派生单字段扰动副本（其余字段原值不动）。
    pub fn with_field(&self, name: &str, value: f64) -> Option<RatingConstants> {
        let mut c = self.clone();
        match name {
            "mod_priority_first" => c.mod_priority_first = value,
            "mod_swift" => c.mod_swift = value,
            "mod_burst" => c.mod_burst = value,
            "mod_charge" => c.mod_charge = value,
            "mod_interrupt" => c.mod_interrupt = value,
            "w_counter" => c.w_counter = value,
            "w_conditional" => c.w_conditional = value,
            "cost_per_excess_energy" => c.cost_per_excess_energy = value,
            "cost_per_cooldown" => c.cost_per_cooldown = value,
            "status_value_control" => c.status_value_control = value,
            "status_value_dot" => c.status_value_dot = value,
            "status_value_parasite" => c.status_value_parasite = value,
            "buff_value_self_buff" => c.buff_value_self_buff = value,
            "buff_value_self_debuff" => c.buff_value_self_debuff = value,
            "buff_value_enemy_buff" => c.buff_value_enemy_buff = value,
            "buff_value_enemy_debuff" => c.buff_value_enemy_debuff = value,
            "energy_value_self_gain" => c.energy_value_self_gain = value,
            "energy_value_self_loss" => c.energy_value_self_loss = value,
            "energy_value_enemy_loss" => c.energy_value_enemy_loss = value,
            "position_lock_value" => c.position_lock_value = value,
            "priority_delta_value" => c.priority_delta_value = value,
            "defense_reduction_value" => c.defense_reduction_value = value,
            "hp_frac_value" => c.hp_frac_value = value,
            "permanent_power_value" => c.permanent_power_value = value,
            "permanent_cost_value" => c.permanent_cost_value = value,
            "defense_trigger_prob" => c.defense_trigger_prob = value,
            "devotion_hit_value" => c.devotion_hit_value = value,
            "devotion_misc_value" => c.devotion_misc_value = value,
            "weather_snow_value" => c.weather_snow_value = value,
            "weather_sandstorm_value" => c.weather_sandstorm_value = value,
            "weather_rain_value" => c.weather_rain_value = value,
            "weather_thunder_value" => c.weather_thunder_value = value,
            "mark_value" => c.mark_value = value,
            "forced_switch_enemy_value" => c.forced_switch_enemy_value = value,
            "forced_switch_self_value" => c.forced_switch_self_value = value,
            "deferred_cost_saved_cap" => c.deferred_cost_saved_cap = value,
            "force_return_value" => c.force_return_value = value,
            _ => return None,
        }
        Some(c)
    }
}

/// 全技能评分（伤害当量效用 → 全量百分位；默认定价常数）。
pub fn rate_skills(skills: &[SkillRatingInput]) -> Vec<SkillScore> {
    let utilities: Vec<f64> = skills.iter().map(skill_utility).collect();
    finalize_scores(skills, &utilities)
}

/// 全技能评分（指定定价常数；校准敏感性扫描用）。
pub fn rate_skills_with(skills: &[SkillRatingInput], c: &RatingConstants) -> Vec<SkillScore> {
    let utilities: Vec<f64> = skills.iter().map(|s| skill_utility_with(s, c)).collect();
    finalize_scores(skills, &utilities)
}

/// 效用向量 → 0~100 百分位（生成器算分支双分用，口径与 `rate_skills` 完全一致）。
pub fn skill_percentiles(utilities: &[f64]) -> Vec<i32> {
    percentile_of(utilities)
}

/// 效用向量 → 百分位分（两条评分链共用的收口段）。
fn finalize_scores(skills: &[SkillRatingInput], utilities: &[f64]) -> Vec<SkillScore> {
    let percentiles = percentile_of(utilities);
    skills
        .iter()
        .zip(utilities.iter().zip(percentiles.iter()))
        .map(|(s, (u, p))| SkillScore {
            id: s.id,
            name: s.name.clone(),
            score: *p,
            utility: *u,
        })
        .collect()
}

/// 单技能伤害当量效用（公式见 ADR-111 §3.3 常数表）。
fn skill_utility(s: &SkillRatingInput) -> f64 {
    skill_utility_with(s, &RatingConstants::default())
}

/// 分支定价口径（2026-10-25 双分展示）：
/// - `Expected`：现状——应对收益按触发概率折扣、防御技整体乘 p；
/// - `CounterFail`：应对**失败**分支——只有基础效果（减伤/伤害），无应对收益；
/// - `CounterSuccess`：应对**成功**分支——基础效果 + 应对收益全额。
///
/// 失败/成功两分支都按「对手确实出了对应类别技能」计（不再乘触发概率），
/// 因此两分支能耗成本都照付，差异只在收益面——对用户呈现更直观。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BranchMode {
    Expected,
    CounterFail,
    CounterSuccess,
}

/// 单技能伤害当量效用（指定定价常数；校准敏感性扫描用）。
pub fn skill_utility_with(s: &SkillRatingInput, c: &RatingConstants) -> f64 {
    skill_utility_branch(s, c, BranchMode::Expected)
}

/// 单技能伤害当量效用（指定分支口径）。
pub fn skill_utility_branch(s: &SkillRatingInput, c: &RatingConstants, mode: BranchMode) -> f64 {
    let e = &s.effects;
    let expected = mode == BranchMode::Expected;
    let hits = s.max_hits.unwrap_or(1).max(1) as f64;
    let base = s.power.unwrap_or(0).max(0) as f64 * hits;

    // 成本折算（攻击技除法折减；状态技同样口径保证可比）。
    // **条件能耗修正计入实际成本**（2026-10-22，社区模板口径）：齿轮切开 1/3 号位
    // 能耗-2、龙守望 本次能耗-1 等，探针已按号位期望平均出 conditional_cost_delta
    // （传动技 -2×2/4=-1），此处折算进成本分母——「超模 4 费模板」即 5 费 130 威力
    // 按预期 4 费计。
    let effective_cost = (s.energy_cost + e.conditional_cost_delta).max(0);
    let cost_div = 1.0
        + c.cost_per_excess_energy * (effective_cost - 2).max(0) as f64
        + c.cost_per_cooldown * s.self_cooldown as f64;
    // 应对触发概率（2026-10-25 用户口径「按全库类型算」）：生成器按全库技能类别
    // 分布给每技算好（应对攻击=攻击技占比 / 应对状态=状态技占比 / 应对防御=防御技
    // 占比），未提供时回退常数（攻击/状态 w_counter、防御 defense_trigger_prob）。
    let counter_prob = if s.counter_trigger_prob > 0.0 {
        s.counter_trigger_prob
    } else if s.category == "defense" {
        c.defense_trigger_prob
    } else {
        c.w_counter
    };

    let mut utility = 0.0;
    if is_attack_category(&s.category) {
        let mut modifier = 1.0;
        if s.priority > 0 {
            modifier += c.mod_priority_first;
        }
        if s.is_swift {
            modifier += c.mod_swift;
        }
        if s.has_burst {
            modifier += c.mod_burst;
        }
        if s.is_charge_skill {
            modifier += c.mod_charge;
        }
        if s.is_interrupt {
            modifier += c.mod_interrupt;
        }
        let damage_core = base * modifier;
        utility = damage_core / cost_div;
        // 应对固定威力（结构化；条件触发折扣）。
        utility += counter_prob * (s.counter_power_bonus as f64 + e.counter_power_bonus as f64) / cost_div;
        // 吸血按伤害比例换算。
        utility += utility * e.lifesteal_rate;
        // 应对/条件威力百分比修正（触发条件性折扣）。
        utility += base * modifier
            * (counter_prob * e.counter_power_percent_delta + c.w_conditional * e.conditional_power_percent_delta)
            / cost_div;
        utility += c.w_conditional * e.conditional_power_bonus as f64 / cost_div;
        // 条件连击增量：按单发威力折扣计入。
        utility += 0.5 * s.power.unwrap_or(0).max(0) as f64 * e.conditional_hit_count_delta as f64 / cost_div;
    } else {
        // 状态/防御技：无伤害基数，效用 = 效果原子 + 防御减伤。
        utility += s.defense_damage_reduction * c.defense_reduction_value;
        utility /= cost_div;
    }

    // ── 效果原子（探针差分；两类技能同口径） ──
    // HP/能量收支（HP 走比例口径：探针血池大小是工程设定，绝对值随血池漂移——
    // 2026-10-22 修复：此前 1:1 计价把「回复 20% 生命」按 1000 血池算成 200 当量，
    // 酶浓度调整 4.59×、恶念交换 49.6× 基准的失真即源于此。比例×满血当量
    // `hp_frac_value` 后与血量绝对值脱钩；原子簇统一在 AtomBundle 内计价）。
    // 原子簇（增减益/异常/奉献/能量/永久成长/HP）统一计价——主分支与应对成功分支
    // 共用同一套常数（L1-016 单一实现）。
    utility += AtomBundle {
        attacker_buffs: &e.attacker_buffs,
        defender_buffs: &e.defender_buffs,
        attacker_statuses: &e.attacker_statuses,
        defender_statuses: &e.defender_statuses,
        attacker_devotions: &e.attacker_devotions,
        defender_devotions: &e.defender_devotions,
        attacker_energy_delta: e.attacker_energy_delta,
        defender_energy_delta: e.defender_energy_delta,
        permanent_power_delta: e.permanent_power_delta,
        permanent_hit_delta: e.permanent_hit_delta,
        permanent_cost_delta: e.permanent_cost_delta,
        skill_power: s.power.unwrap_or(0).max(0) as f64,
        energy_gain_dedup: e.conditional_cost_delta,
        attacker_heal_frac: e.attacker_heal_frac,
        defender_hp_shift_frac: e.defender_hp_shift_frac,
    }
    .price(c);
    // 敌方永久成长（联动装置/冰晶坠等双侧效果）：敌方变强 = 我方损失；敌方变贵 = 我方收益。
    utility -= c.permanent_power_value * e.defender_permanent_power_delta as f64;
    utility -= 0.5 * 40.0 * e.defender_permanent_hit_delta as f64;
    utility += c.permanent_cost_value * e.defender_permanent_cost_delta as f64;
    // 天气（2026-10-25 用户口径：按效果折算，不分统一档位；见 WEATHER_* 注释）。
    utility += match e.weather_code {
        1 => c.weather_snow_value,
        2 => c.weather_sandstorm_value,
        3 => c.weather_rain_value,
        4 => c.weather_thunder_value,
        _ => 0.0,
    };
    utility += c.mark_value * e.defender_marks.max(0) as f64;
    if e.forced_switch_enemy {
        utility += c.forced_switch_enemy_value;
    }
    if e.forced_switch_self {
        utility += c.forced_switch_self_value;
    }
    // 号位条件减伤（相位移动 1/3 号位额外减伤 40%）：引擎实际减伤比例已按号位
    // 期望平均（传动技四号位）——只对超出种子基础减伤的部分计价，避免双计。
    let extra_reduction = (e.damage_reduction - s.defense_damage_reduction).max(0.0);
    utility += extra_reduction * c.defense_reduction_value;
    // 延迟能耗收益（蓄水「下次能耗-6」）：本回合几乎无收益、且只在下一次技能实际
    // 能耗内兑现（亏一个回合），按下一技能典型能耗封顶 + 能量正向汇率计价。
    let deferred_saved =
        (e.next_skill_cost_delta.unsigned_abs() as f64).min(c.deferred_cost_saved_cap);
    utility += deferred_saved * c.energy_value_self_gain;
    // 敌方返场（远程访问）：近似「晒太阳」——清增益的收益与清减益的损失大体抵消，
    // 保留节奏价值（用户 2026-10-25 口径）。
    if e.forces_enemy_return {
        utility += c.force_return_value;
    }
    // 应对成功分支（2026-10-25 用户口径：应对成功/失败的收益完全不同——失败分支
    // 只有能耗损失、收益为零）。探针直跑 `apply_on_counter_success` 采集收益原子；
    // 期望口径按**该技应对概率**折扣（按全库类型分布，见 counter_prob），
    // 失败分支直接不取、成功分支按全额取（双分展示，见 BranchMode）。
    let counter_gain = if mode == BranchMode::CounterFail {
        0.0
    } else {
        let bundle = AtomBundle {
            attacker_buffs: &e.counter_attacker_buffs,
            defender_buffs: &e.counter_defender_buffs,
            attacker_statuses: &e.counter_attacker_statuses,
            defender_statuses: &e.counter_defender_statuses,
            attacker_devotions: &e.counter_attacker_devotions,
            defender_devotions: &e.counter_defender_devotions,
            attacker_energy_delta: e.counter_attacker_energy_delta,
            defender_energy_delta: e.counter_defender_energy_delta,
            permanent_power_delta: e.counter_permanent_power_delta,
            permanent_hit_delta: e.counter_permanent_hit_delta,
            permanent_cost_delta: e.counter_permanent_cost_delta,
            skill_power: s.power.unwrap_or(0).max(0) as f64,
            energy_gain_dedup: 0,
            attacker_heal_frac: e.counter_attacker_heal_frac,
            defender_hp_shift_frac: e.counter_defender_hp_shift_frac,
        }
        .price(c);
        bundle
            + if e.counter_forced_switch_enemy { c.forced_switch_enemy_value } else { 0.0 }
            + if e.counter_forced_switch_self { c.forced_switch_self_value } else { 0.0 }
    };
    if !expected {
        utility += counter_gain; // 分支口径：成败两分支都按全额计
    } else if s.category == "defense" {
        utility += counter_gain; // 末尾统一 × counter_prob
    } else {
        utility += counter_prob * counter_gain;
    }
    // 结构化/查询面杂项。
    if e.counter_interrupts {
        utility += c.status_value_control;
    }
    if e.position_locked {
        utility += c.position_lock_value;
    }
    utility += c.priority_delta_value * e.conditional_priority_delta as f64;
    // 防御技期望值折减（2026-10-22 用户口径：应对成功/失败的风险收益完全不同——
    // 失败分支只有能耗损失、收益为零；期望 = p × 收益）。减伤与应对原子都只在
    // 对手出攻击技时才兑现，p 取该技应对概率（全库攻击技占比）。
    // 分支口径（失败/成功）表示「对手确实出招」的条件值，不再乘 p。
    if expected && s.category == "defense" {
        utility *= counter_prob;
    }
    utility
}

/// 一组效果原子（自视角）→ 伤害当量。主战局分支与应对成功分支共用，保证同一
/// 效果在两条通道上定价一致（L1-016 单一实现；2026-10-25 从 `skill_utility_with`
/// 内联块抽出）。
struct AtomBundle<'a> {
    attacker_buffs: &'a HashMap<String, i32>,
    defender_buffs: &'a HashMap<String, i32>,
    attacker_statuses: &'a HashMap<String, i32>,
    defender_statuses: &'a HashMap<String, i32>,
    attacker_devotions: &'a HashMap<String, i32>,
    defender_devotions: &'a HashMap<String, i32>,
    attacker_energy_delta: i32,
    defender_energy_delta: i32,
    permanent_power_delta: i32,
    permanent_hit_delta: i32,
    permanent_cost_delta: i32,
    /// 本技能单发威力（永久连击按 0.5 × 单发计）。
    skill_power: f64,
    /// 条件能耗修正已进 cost_div，能量原子里的同一笔返还扣除，防双计。
    energy_gain_dedup: i32,
    /// HP 比例（我方回复 / 敌方掉血），主分支与应对分支同口径折算。
    attacker_heal_frac: f64,
    defender_hp_shift_frac: f64,
}

impl AtomBundle<'_> {
    fn price(&self, c: &RatingConstants) -> f64 {
        let mut v = 0.0;
        // HP 比例（回复按满血当量、自伤折半；敌方掉血按参考血池 1:1）。
        if self.attacker_heal_frac > 0.0 {
            v += c.hp_frac_value * self.attacker_heal_frac;
        } else {
            v += 0.5 * c.hp_frac_value * self.attacker_heal_frac;
        }
        v += HP_DAMAGE_FRAC_VALUE * (-self.defender_hp_shift_frac).max(0.0);
        // 敌方异常：控制类 > DOT 类。
        for (status, stacks) in self.defender_statuses {
            let per = match status.as_str() {
                s if s.contains("Stun") || s.contains("Freeze") => c.status_value_control,
                s if s.contains("Parasite") => c.status_value_parasite,
                _ => c.status_value_dot,
            };
            v += per * *stacks as f64;
        }
        // 我方自挂异常（自伤型）。
        for (status, stacks) in self.attacker_statuses {
            let per = match status.as_str() {
                s if s.contains("Stun") || s.contains("Freeze") => -c.status_value_control,
                _ => -c.status_value_dot,
            };
            v += per * *stacks as f64;
        }
        // 增减益（层数带符号：正=增益/负=减益）。**减益分支取 |层数|**——常数本身已带
        // 方向（self_debuff=-6 我方吃亏 / enemy_debuff=+10 敌方吃亏是我方收益）。
        // 2026-10-22 修复：此前直接乘带符号层数 ⇒ 负×负=正、正×负=负，方向全反
        //（锐利眼神「敌方双防-120%」被算成 -240 utility，力量吞噬 +20 威力/敌方-20
        // 被算成 2 分——用户反馈「怎么可能就给 2 分」即此）。
        for (_, stacks) in self.attacker_buffs {
            v += if *stacks > 0 {
                c.buff_value_self_buff * *stacks as f64
            } else {
                c.buff_value_self_debuff * (*stacks as f64).abs()
            };
        }
        for (_, stacks) in self.defender_buffs {
            v += if *stacks > 0 {
                c.buff_value_enemy_buff * *stacks as f64
            } else {
                c.buff_value_enemy_debuff * (*stacks as f64).abs()
            };
        }
        // 能量收支。
        v += if self.attacker_energy_delta > 0 {
            let net_gain = (self.attacker_energy_delta + self.energy_gain_dedup).max(0);
            c.energy_value_self_gain * net_gain as f64
        } else {
            c.energy_value_self_loss * self.attacker_energy_delta as f64
        };
        v += c.energy_value_enemy_loss * self.defender_energy_delta.min(0).abs() as f64;
        // 永久成长（换人存续面）。威力按 1:1、连击按单发威力 0.5 折（对齐
        // conditional_hit）、永久减能按能耗→威力汇率（20/点）正向计。
        v += c.permanent_power_value * self.permanent_power_delta as f64;
        v += 0.5 * self.skill_power * self.permanent_hit_delta as f64;
        v += c.permanent_cost_value * (-self.permanent_cost_delta) as f64;
        // 奉献（明暗选择技的主产出通道）：队伍级永久层数，按引擎语义定价
        // —— Power/FlyCut = 威力+20/层；Combo/Swarm = 连击+1/层；
        // Doze = 能耗-2/层；Cocoon = 10% 吸血/层；Bind = 敌方中毒+2/层。
        for (kind, stacks) in self.attacker_devotions {
            v += devotion_value(kind, *stacks, c);
        }
        for (kind, stacks) in self.defender_devotions {
            v -= devotion_value(kind, *stacks, c);
        }
        v
    }
}

/// 单种奉献每层当量（引擎语义见 DevotionType 注释与 devotion_fixed_power_bonus 等消费点）。
fn devotion_value(kind: &str, stacks: i32, c: &RatingConstants) -> f64 {
    let per = match kind {
        "Power" | "FlyCut" => 20.0 * c.permanent_power_value,
        "Combo" | "Swarm" => c.devotion_hit_value,
        "Doze" => 2.0 * c.energy_value_self_gain,
        "Bind" => 2.0 * c.status_value_dot,
        _ => c.devotion_misc_value,
    };
    per * stacks as f64
}

/// 属性防守面画像（原始分 + 弱点/抵抗清单；ADR-111 §4.2 v2，2026-10-14）。
///
/// 原始分 = **负的平均承伤倍率**：18 攻击属性对复合防守面倍率求和 ÷ 18 取负——
/// 倍率精确（4 倍弱 = +4 承伤，替代旧 −3/−1.5/+1/+2 手工记分），天然是「弱抗均衡数」：
/// 无量纲零除（弱 0 项安全）、保留量级（多抵抗同比值优于少抵抗）、越高防守面越好。
/// 清单为受 18 攻击属性中倍率偏离 1.0 的英文名（阈值仅用于清单分类，不参与记分）。
pub fn type_defense_profile(
    primary: &str,
    secondary: Option<&str>,
) -> (f64, Vec<String>, Vec<String>) {
    let chart = full_type_chart();
    let form_types: Vec<ElementType> = [Some(primary), secondary]
        .into_iter()
        .flatten()
        .filter_map(|t| ElementType::from_name(t))
        .collect();
    let mut sum_mult = 0.0;
    let mut weaknesses: Vec<String> = Vec::new();
    let mut resists: Vec<String> = Vec::new();
    for attack in ElementType::ALL {
        let m = chart.multiplier_against(attack, &form_types);
        let name = format!("{attack:?}");
        if m > 1.0 {
            weaknesses.push(name);
        } else if m < 1.0 {
            resists.push(name);
        }
        sum_mult += m;
    }
    (
        -sum_mult / ElementType::ALL.len() as f64,
        weaknesses,
        resists,
    )
}

// ───────────────────────── 属性组合宇宙（ADR-131） ─────────────────────────

/// 属性组合宇宙行（18 单属性 + C(18,2) = 153 双属性 = 171 行固定参照系）。
#[derive(Debug, Clone)]
pub struct TypeComboRow {
    /// 归一组合键：各属性规范英文名按字典序升序以 `+` 连接（`fire` / `fire+water`）。
    pub key: String,
    /// 组成属性（字典序升序，1~2 个）。
    pub types: Vec<String>,
    /// 负平均承伤倍率（与 [`type_defense_profile`] 原始分同口径）。
    pub raw: f64,
    /// 组合宇宙百分位 0~100（并列取平均名次，与各维百分位同公式）。
    pub score: i32,
    /// 防守面名次（1 = 最好；同 raw 并列共享最优名次）。
    pub rank: i32,
    pub weaknesses: Vec<String>,
    pub resists: Vec<String>,
    // ── STAB 打击面画像（ADR-133 P1，2026-10-16）：纯克制表函数可预算。
    // 清单用规范英文名**小写键**（`fire`；图标/查表口径），与 weaknesses/resists
    // 的 Debug 名（`Fire`，历史产物兼容）并存——新字段不沿用旧命名。──
    /// 超效覆盖：对 18 单属性防守方中 STAB 择优倍率 > 1 的防守属性集合。
    pub stab_se_coverage: Vec<String>,
    /// 双抗缺口：择优倍率 ≤ 0.5 的防守属性集合（两个 STAB 都打不动的死角）。
    pub stab_walled: Vec<String>,
    /// 对 18 单属性均匀分布的期望 STAB 择优倍率（静态参考值）。
    pub stab_even_expected: f64,
}

/// 预算属性组合宇宙全表（171 行；确定性：只依赖 [`full_type_chart`]）。
///
/// 属性维的**固定参照系**（ADR-131）：形态属性分 = 其组合原始分在本表 raw 池内
/// 的百分位（见 [`rate_forms`]），与形态池构成无关——新形态 / 新属性组合入池
/// 不挪动既有分数。生成器将本表产为 `type_combo_scores.json` 分发各端查表
/// （属性克制计算器「模拟属性」呈现同源分数），端侧禁止再造公式（L1-016/L1-018）。
pub fn type_combo_universe() -> Vec<TypeComboRow> {
    let all = ElementType::all();
    // 18 单 + 153 无序双（i<j，防守面倍率乘积交换律 → 无序对）。
    let mut combos: Vec<Vec<ElementType>> = Vec::with_capacity(171);
    for (i, a) in all.iter().enumerate() {
        combos.push(vec![*a]);
        for b in &all[i + 1..] {
            combos.push(vec![*a, *b]);
        }
    }
    let mut rows: Vec<TypeComboRow> = combos
        .iter()
        .map(|types| {
            // key/types 规范形 = 规范英文名字典序升序（与枚举遍历序无关）。
            let mut names: Vec<&'static str> = types.iter().map(|e| e.name()).collect();
            names.sort_unstable();
            let (raw, weaknesses, resists) =
                type_defense_profile(names[0], names.get(1).copied());
            // STAB 打击面画像（ADR-133 P1）：对 18 单属性防守方的择优倍率派生。
            let mut stab_se_coverage: Vec<String> = Vec::new();
            let mut stab_walled: Vec<String> = Vec::new();
            let mut stab_sum = 0.0;
            for d in ElementType::all() {
                let m = stab_best_multiplier(types, &[*d]);
                stab_sum += m;
                if m > 1.0 {
                    stab_se_coverage.push(d.name().to_string());
                } else if m <= 0.5 {
                    stab_walled.push(d.name().to_string());
                }
            }
            TypeComboRow {
                key: names.join("+"),
                types: names.iter().map(|s| s.to_string()).collect(),
                raw,
                score: 0,
                rank: 0,
                weaknesses,
                resists,
                stab_se_coverage,
                stab_walled,
                stab_even_expected: stab_sum / ElementType::all().len() as f64,
            }
        })
        .collect();
    let pool: Vec<f64> = rows.iter().map(|r| r.raw).collect();
    for row in rows.iter_mut() {
        row.score = percentile_rank(&pool, row.raw).round() as i32;
        row.rank = 1 + pool.iter().filter(|v| **v > row.raw).count() as i32;
    }
    rows
}

// ───────────────────────── 形态五维（ADR-111 §四） ─────────────────────────

/// 全形态五维评分（基准对象 = 输入全体中位数，自校准；**属性维例外**——
/// 组合宇宙百分位，见 [`type_combo_universe`] / ADR-131）。
///
/// `skill_scores` = [`rate_skills`] 产出的全量技能评分（按 id 索引）。
pub fn rate_forms(
    forms: &[PetRatingInput],
    skill_scores: &HashMap<i64, SkillScore>,
) -> Vec<PetDimensionScores> {
    if forms.is_empty() {
        return Vec::new();
    }

    // 基准对象：全体形态种族值中位数 → 标准配置实绩。
    let mut hp = Vec::new();
    let mut atk = Vec::new();
    let mut matk = Vec::new();
    let mut def = Vec::new();
    let mut mdef = Vec::new();
    let mut spd = Vec::new();
    for f in forms {
        hp.push(f.base_stats.hp);
        atk.push(f.base_stats.attack);
        matk.push(f.base_stats.magic_attack);
        def.push(f.base_stats.defense);
        mdef.push(f.base_stats.magic_defense);
        spd.push(f.base_stats.speed);
    }
    let bench_base = PetBaseStats::new(
        median(&mut hp),
        median(&mut atk),
        median(&mut matk),
        median(&mut def),
        median(&mut mdef),
        median(&mut spd),
    );
    let bench = standard_stats(&bench_base);

    // 各维原始值。
    // 输出维双轴原始值（轴内 top-K 均值；百分位在轴池内计算，见下方输出段）。
    let mut phys_axis_raw: Vec<f64> = Vec::with_capacity(forms.len());
    let mut mag_axis_raw: Vec<f64> = Vec::with_capacity(forms.len());
    let mut out_phys: Vec<i32> = Vec::new();
    let mut out_mag: Vec<i32> = Vec::new();
    let mut durability_raw: Vec<f64> = Vec::new();
    let mut dur_phys: Vec<f64> = Vec::new();
    let mut dur_mag: Vec<f64> = Vec::new();
    let mut speed_raw: Vec<f64> = Vec::new();
    let mut type_raw: Vec<f64> = Vec::new();
    let mut type_weak: Vec<Vec<String>> = Vec::new();
    let mut type_resist: Vec<Vec<String>> = Vec::new();
    let mut skill_raw: Vec<f64> = Vec::new();
    let mut top4_detail: Vec<Vec<(i64, String, i32)>> = Vec::new();
    let mut coverage_detail: Vec<i32> = Vec::new();

    let chart = full_type_chart();

    for f in forms {
        let stats = standard_stats(&f.base_stats);
        let form_types: Vec<ElementType> = [Some(&f.primary_type), f.secondary_type.as_ref()]
            .into_iter()
            .flatten()
            .filter_map(|t| ElementType::from_name(t))
            .collect();

        // ── 输出（用户 2026-10-13 三批拍板）：物攻/魔攻两个独立池子，各取
        // 「top-K 技能引擎伤害均值」（稀释升龙咆哮级全民单技的垄断，更代表
        // 持续输出）；百分位**在各自轴池内计算**（池 = 该轴伤害 > 0 的形态），
        // 最终取两轴百分位的较高者——单攻向精灵按主轴在同类攻击手中的档次
        // 计分，不与另一轴的全民大招天花板混排（升龙咆哮 200 威力血脉技
        // 614/621 形态可学，混合池会把物攻向整体压到垫底档）。──
        let mut phys_damages: Vec<f64> = Vec::new();
        let mut mag_damages: Vec<f64> = Vec::new();
        let mut covered: Vec<ElementType> = Vec::new();
        for sk in &f.attack_skills {
            let category = skill_category(&sk.category);
            let dmg_ctx = BattleContext {
                attacker_level: RATING_LEVEL,
                same_type_modifier: if ElementType::from_name(&sk.element)
                    .map(|e| form_types.contains(&e))
                    .unwrap_or(false)
                {
                    SAME_TYPE_MODIFIER
                } else {
                    1.0
                },
                type_modifier: 1.0,
                ..BattleContext::default()
            };
            let skill = Skill::new(&sk.name, sk.power, category);
            let per_hit =
                calculate_damage(&stats, &bench, &skill, &dmg_ctx).damage.max(0) as f64;
            let total = per_hit * sk.max_hits.unwrap_or(1).max(1) as f64;
            match category {
                SkillCategory::Magical => mag_damages.push(total),
                SkillCategory::Physical => phys_damages.push(total),
            }
            // 超效覆盖：该技属性对某单属性防守方 ≥2 倍。
            if let Some(elem) = ElementType::from_name(&sk.element) {
                for defend in ElementType::ALL {
                    if chart.effectiveness_of(elem, defend) == TypeEffectiveness::Weak
                        && !covered.contains(&defend)
                    {
                        covered.push(defend);
                    }
                }
            }
        }
        phys_damages.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
        mag_damages.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
        let top_mean = |v: &[f64]| -> f64 {
            if v.is_empty() {
                0.0
            } else {
                let k = v.len().min(OUTPUT_TOP_K);
                v.iter().take(k).sum::<f64>() / k as f64
            }
        };
        let best_phys = top_mean(&phys_damages);
        let best_mag = top_mean(&mag_damages);
        phys_axis_raw.push(best_phys);
        mag_axis_raw.push(best_mag);
        out_phys.push(best_phys as i32);
        out_mag.push(best_mag as i32);
        coverage_detail.push(covered.len() as i32);

        // ── 耐久：基准攻击者（中性 90 威力、无本系）两侧生存回合 ──
        let bench_skill = Skill::new("评级基准技", BENCH_SKILL_POWER, SkillCategory::Physical);
        let bench_skill_mag = Skill::new("评级基准技", BENCH_SKILL_POWER, SkillCategory::Magical);
        let neutral_ctx = BattleContext {
            attacker_level: RATING_LEVEL,
            ..BattleContext::default()
        };
        let dmg_phys =
            calculate_damage(&bench, &stats, &bench_skill, &neutral_ctx).damage.max(1) as f64;
        let dmg_mag =
            calculate_damage(&bench, &stats, &bench_skill_mag, &neutral_ctx).damage.max(1) as f64;
        let survive_phys = stats.hp as f64 / dmg_phys;
        let survive_mag = stats.hp as f64 / dmg_mag;
        // 合并口径（2026-10-14 用户拍板，群友反馈驱动）：两侧生存回合先取均值再入池
        // 百分位——旧口径取短板 min 把 1.4~1.65 倍偏科精灵（炫光迪迪 18 分）压成
        // 脆皮反直觉；「对手专打短板」的最坏情况语义归对战工具（伤害计算/悬浮助手），
        // 评级展示用直觉均值。方差信息由 durability_weak_side 角标 + 两侧独立百分位补足。
        durability_raw.push((survive_phys + survive_mag) / 2.0);
        dur_phys.push(survive_phys);
        dur_mag.push(survive_mag);

        // ── 速度 ──
        speed_raw.push(stats.speed as f64);

        // ── 属性：复合防守面记分 ──
        let (t_score, weaknesses, resists) =
            type_defense_profile(&f.primary_type, f.secondary_type.as_deref());
        type_raw.push(t_score);
        type_weak.push(weaknesses);
        type_resist.push(resists);

        // ── 技能池聚合（top4 携带口径 + 超效覆盖） ──
        let mut pool: Vec<&SkillScore> =
            f.pool_skill_ids.iter().filter_map(|id| skill_scores.get(id)).collect();
        pool.sort_by(|a, b| b.score.cmp(&a.score).then(a.id.cmp(&b.id)));
        let top4: Vec<(i64, String, i32)> = pool
            .iter()
            .take(4)
            .map(|s| (s.id, s.name.clone(), s.score))
            .collect();
        let top4_mean = if top4.is_empty() {
            0.0
        } else {
            top4.iter().map(|(_, _, s)| *s as f64).sum::<f64>() / top4.len() as f64
        };
        let coverage_score = covered.len() as f64 / 18.0 * 100.0;
        skill_raw.push(POOL_TOP4_WEIGHT * top4_mean + POOL_COVERAGE_WEIGHT * coverage_score);
        top4_detail.push(top4);
    }

    // 输出维（三批口径）：轴池 = 该轴伤害 > 0 的形态；百分位在池内算（并列取
    // 平均名次），取两轴百分位的较高者；两轴皆无攻击技 → 0。
    // 评价五维导出（2026-10-14）：同时保留两轴各自的池内百分位（未取整），
    // 该轴伤害 = 0 → None（产物序列化 null，消费端排序垫底语义见 evaluationCatalog）。
    let axis_rank = |values: &[f64], x: f64| -> Option<f64> {
        if x <= 0.0 {
            return None;
        }
        let pool: Vec<f64> = values.iter().copied().filter(|v| *v > 0.0).collect();
        Some(percentile_rank(&pool, x))
    };
    let phys_axis_pct: Vec<Option<f64>> = phys_axis_raw.iter().map(|x| axis_rank(&phys_axis_raw, *x)).collect();
    let mag_axis_pct: Vec<Option<f64>> = mag_axis_raw.iter().map(|x| axis_rank(&mag_axis_raw, *x)).collect();
    let out_pct: Vec<i32> = (0..forms.len())
        .map(|i| match (phys_axis_pct[i], mag_axis_pct[i]) {
            (Some(a), Some(b)) => a.max(b).round() as i32,
            (Some(a), None) | (None, Some(a)) => a.round() as i32,
            (None, None) => 0,
        })
        .collect();
    let dur_pct = percentile_of(&durability_raw);
    let spd_pct = percentile_of(&speed_raw);
    // 属性维参照系 = 属性组合宇宙（ADR-131）：原始分在 171 组合 raw 池内取百分位，
    // 与形态池构成无关（新形态入池不挪动既有分）；同组合恒同分。脏属性名形态的
    // raw（空防守面 −1.0）同样走「raw 在宇宙池内的百分位」通用路径，无特殊分支。
    let type_pct: Vec<i32> = {
        let universe_raw: Vec<f64> = type_combo_universe().iter().map(|r| r.raw).collect();
        type_raw
            .iter()
            .map(|v| percentile_rank(&universe_raw, *v).round() as i32)
            .collect()
    };
    let skill_pct = percentile_of(&skill_raw);
    // 评价五维导出：两侧耐久各自对全形态池计分（值 = 生存回合）+ 速度未取整百分位。
    let dur_phys_pct_all = percentile_all_f64(&dur_phys);
    let dur_mag_pct_all = percentile_all_f64(&dur_mag);
    let spd_pct_all = percentile_all_f64(&speed_raw);

    forms
        .iter()
        .enumerate()
        .map(|(i, f)| PetDimensionScores {
            form_uid: f.form_uid.clone(),
            pet_name: f.pet_name.clone(),
            form_name: f.form_name.clone(),
            output: out_pct[i],
            durability: dur_pct[i],
            speed: spd_pct[i],
            type_score: type_pct[i],
            skill: skill_pct[i],
            composite: composite_score(
                out_pct[i] as f64,
                dur_pct[i] as f64,
                spd_pct[i] as f64,
                type_pct[i] as f64,
                skill_pct[i] as f64,
                None,
            ),
            output_physical: out_phys[i],
            output_magical: out_mag[i],
            durability_phys_turns: dur_phys[i],
            durability_magic_turns: dur_mag[i],
            type_weaknesses: type_weak[i].clone(),
            type_resists: type_resist[i].clone(),
            skill_top4: top4_detail[i].clone(),
            skill_coverage: coverage_detail[i],
            physical_axis_damage: phys_axis_raw[i],
            magic_axis_damage: mag_axis_raw[i],
            physical_axis_pct: phys_axis_pct[i],
            magic_axis_pct: mag_axis_pct[i],
            speed_pct: spd_pct_all[i],
            speed_value: speed_raw[i] as i32,
            physical_durability_pct: dur_phys_pct_all[i],
            magic_durability_pct: dur_mag_pct_all[i],
            durability_weak_side: {
                let (p, m) = (dur_phys[i], dur_mag[i]);
                if p >= m * DURABILITY_ASYMMETRY_RATIO {
                    Some("magic".to_string())
                } else if m >= p * DURABILITY_ASYMMETRY_RATIO {
                    Some("physical".to_string())
                } else {
                    None
                }
            },
        })
        .collect()
}

// ───────────────────────── 单测（黄金向量 + 边界） ─────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn skill_input(id: i64, name: &str, category: &str, power: i32, cost: i32) -> SkillRatingInput {
        SkillRatingInput {
            id,
            name: name.to_string(),
            category: category.to_string(),
            power: Some(power),
            energy_cost: cost,
            element: "normal".to_string(),
            ..Default::default()
        }
    }

    /// 百分位：并列取平均名次；单调保序。
    #[test]
    fn percentile_ties_and_order() {
        let scores = percentile_of(&[10.0, 30.0, 30.0, 50.0]);
        assert_eq!(scores, vec![0, 50, 50, 100]);
        assert_eq!(percentile_of(&[7.0]), vec![100]);
    }

    /// 技能效用排序黄金向量：高威力低耗攻击 > 同威力高耗 > 无效果状态技；
    /// 吸血/异常原子抬升效用。
    #[test]
    fn skill_utility_ordering() {
        let strong = skill_input(1, "强攻", "physical", 120, 2);
        let costly = skill_input(2, "贵攻", "physical", 120, 5);
        let bland_status = skill_input(3, "白板状态", "status", 0, 2);
        assert!(skill_utility(&strong) > skill_utility(&costly), "能耗惩罚生效");
        // 白板状态技效用≈0（无注册效果原子）。
        assert!(skill_utility(&bland_status).abs() < 0.01);

        let mut drain = skill_input(4, "吸血强攻", "physical", 120, 2);
        drain.effects.lifesteal_rate = 0.5;
        assert!(skill_utility(&drain) > skill_utility(&strong) * 1.4, "吸血原子抬升");

        let mut burn = skill_input(5, "灼烧附加", "physical", 80, 2);
        burn.effects.defender_statuses.insert("Burn".to_string(), 4);
        assert!(
            skill_utility(&burn) > skill_utility(&skill_input(6, "同威力白板", "physical", 80, 2)),
            "敌方灼烧原子抬升"
        );
    }

    /// 常数参数化与默认链逐位一致（ADR-115 敏感性扫描的地基）：
    /// 默认 RatingConstants 复算 == 旧公式；with_field 扰动只动目标字段。
    #[test]
    fn rating_constants_default_matches_legacy_and_with_field_isolates() {
        let mut with_atoms = skill_input(7, "带原子", "physical", 80, 3);
        with_atoms.effects.defender_statuses.insert("Freeze".to_string(), 1);
        with_atoms.effects.lifesteal_rate = 0.2;
        for s in [
            skill_input(1, "强攻", "physical", 120, 2),
            skill_input(2, "贵攻", "physical", 120, 5),
            skill_input(3, "白板状态", "status", 0, 2),
            with_atoms,
        ] {
            let default = skill_utility_with(&s, &RatingConstants::default());
            assert!((default - skill_utility(&s)).abs() < 1e-9, "默认常数与旧公式一致");
        }
        // 扰动只影响目标字段：抬高控制技当量 → 带冻结的技能效用上升、白板不动。
        let c = RatingConstants::default()
            .with_field("status_value_control", 90.0)
            .unwrap();
        let mut frozen = skill_input(8, "冻结技", "status", 0, 2);
        frozen.effects.defender_statuses.insert("Freeze".to_string(), 1);
        let plain = skill_input(9, "白板", "status", 0, 2);
        assert!(skill_utility_with(&frozen, &c) > skill_utility(&frozen) + 50.0);
        assert!((skill_utility_with(&plain, &c) - skill_utility(&plain)).abs() < 1e-9);
        // 未知字段名不静默吞掉。
        assert!(RatingConstants::default().with_field("no_such", 1.0).is_none());
        assert!(RatingConstants::default().field("no_such").is_none());
    }

    /// 防御技减伤原子计分。
    #[test]
    fn defense_skill_scores_by_reduction() {
        let mut d = skill_input(7, "铁壁", "defense", 0, 2);
        d.defense_damage_reduction = 0.5;
        let mut weak = skill_input(8, "纸壁", "defense", 0, 2);
        weak.defense_damage_reduction = 0.1;
        assert!(skill_utility(&d) > skill_utility(&weak));
    }

    /// 减益方向符号回归（2026-10-22 修复）：敌方减益（负层数）= 我方收益为正、
    /// 我方减益 = 我方收益为负——此前带符号层数直乘导致「锐利眼神双防-120%」
    /// 被算成 -240 utility、力量吞噬被算成 2 分（用户反馈即此）。
    #[test]
    fn debuff_stacks_sign_is_value_positive_for_enemy_debuff() {
        let mut enemy_debuff = skill_input(9, "敌减速", "status", 0, 2);
        enemy_debuff
            .effects
            .defender_buffs
            .insert("Speed".to_string(), -9);
        assert!(
            skill_utility(&enemy_debuff) > 50.0,
            "敌方 -9 层减益应得正收益（9×10）：{}",
            skill_utility(&enemy_debuff)
        );
        let mut self_debuff = skill_input(10, "自减速", "status", 0, 2);
        self_debuff
            .effects
            .attacker_buffs
            .insert("Speed".to_string(), -9);
        assert!(
            skill_utility(&self_debuff) < -30.0,
            "我方 -9 层减益应得负收益（9×-6）：{}",
            skill_utility(&self_debuff)
        );
        // 我方增益/敌方增益方向不变。
        let mut self_buff = skill_input(11, "自加速", "status", 0, 2);
        self_buff
            .effects
            .attacker_buffs
            .insert("Speed".to_string(), 2);
        assert!(skill_utility(&self_buff) > 0.0);
        let mut enemy_buff = skill_input(12, "帮敌方加速", "status", 0, 2);
        enemy_buff
            .effects
            .defender_buffs
            .insert("Speed".to_string(), 2);
        assert!(skill_utility(&enemy_buff) < 0.0);
    }

    /// HP 比例口径回归：同比例回复不再随探针血池绝对值放大。
    #[test]
    fn hp_fraction_pricing_is_pool_independent() {
        let mut heal20 = skill_input(13, "回血20%", "status", 0, 2);
        heal20.effects.attacker_heal_frac = 0.2;
        // 满血回复基准 250 → 20% = 50；旧绝对值口径在 1000 血池下会是 200。
        assert!((skill_utility(&heal20) - 50.0).abs() < 1e-6);
        // 敌方 HP 比例（伤害）按 1:1 当量：0.1 满血 = 50 伤害当量。
        let mut dmg = skill_input(16, "固定伤害10%", "status", 0, 2);
        dmg.effects.defender_hp_shift_frac = -0.1;
        assert!((skill_utility(&dmg) - 50.0).abs() < 1e-6);
        // 永久威力/永久减能：正值/负值方向与量级。
        let mut grow = skill_input(14, "永久成长", "status", 0, 2);
        grow.effects.permanent_power_delta = 20;
        assert!((skill_utility(&grow) - 20.0).abs() < 1e-6);
        let mut cheaper = skill_input(15, "永久减能2", "status", 0, 2);
        cheaper.effects.permanent_cost_delta = -2;
        assert!((skill_utility(&cheaper) - 40.0).abs() < 1e-6);
    }

    fn form(uid: &str, hp: i32, atk: i32, matk: i32, def: i32, mdef: i32, spd: i32,
            primary: &str, secondary: Option<&str>) -> PetRatingInput {
        PetRatingInput {
            form_uid: uid.to_string(),
            pet_name: format!("宠物{uid}"),
            form_name: "默认".to_string(),
            base_stats: PetBaseStats::new(hp, atk, matk, def, mdef, spd),
            primary_type: primary.to_string(),
            secondary_type: secondary.map(|s| s.to_string()),
            attack_skills: vec![AttackSkillEntry {
                id: 1,
                name: "招牌技".to_string(),
                power: 100,
                category: "physical".to_string(),
                element: primary.to_string(),
                max_hits: None,
            }],
            pool_skill_ids: vec![1],
        }
    }

    /// 形态五维黄金向量：速度极值、耐久极值、输出极值分别到对应维顶部；
    /// 属性维多抵抗 > 多弱点；STAB 输出高于无本系。
    #[test]
    fn form_dimensions_ordering() {
        let mut scores = HashMap::new();
        scores.insert(
            1,
            SkillScore { id: 1, name: "招牌技".into(), score: 60, utility: 100.0 },
        );
        let glass = form("glass", 60, 200, 60, 40, 40, 40, "normal", None); // 极端输出向
        let wall = form("wall", 200, 40, 40, 200, 200, 30, "water", None);
        let fast = form("fast", 90, 90, 90, 90, 90, 200, "electric", None);
        let weak_type = form("weak", 90, 90, 90, 90, 90, 90, "grass", Some("bug"));
        let resist_type = form("resist", 90, 90, 90, 90, 90, 90, "water", Some("fire"));

        let out = rate_forms(&[glass.clone(), wall.clone(), fast.clone(), weak_type.clone(), resist_type.clone()], &scores);
        let by = |uid: &str| out.iter().find(|o| o.form_uid == uid).unwrap();

        // 速度：fast 顶格，wall 垫底。
        assert_eq!(by("fast").speed, 100);
        assert_eq!(by("wall").speed, 0);
        // 耐久：wall 顶格，glass 垫底。
        assert_eq!(by("wall").durability, 100);
        assert_eq!(by("glass").durability, 0);
        // 输出：glass 物攻 200 + 本系 → 顶格。
        assert_eq!(by("glass").output, 100);
        // 属性维清单：草/虫复合含火弱点；水/火复合对火有抵抗（图表实证对，
        // type_chart 单测锚定 Fire→Grass Weak / Fire→Water Resist）。
        assert!(
            by("weak").type_weaknesses.iter().any(|w| w.contains("Fire")),
            "草系弱面应含火：{:?}",
            by("weak").type_weaknesses
        );
        assert!(
            by("resist").type_resists.iter().any(|r| r.contains("Fire")),
            "水/火复合应抵抗火：{:?}",
            by("resist").type_resists
        );
        // STAB：同威力同攻时本系技能伤害高于无本系（glass 输出物攻轴 > 无本系对照）。
        assert!(by("glass").output_physical > 0);
    }

    /// 耐久均值口径 + 偏科薄弱侧（2026-10-14 用户拍板，群友反馈驱动）：
    /// 单侧偏防形态合并分介于双低/双高之间（旧 min 口径会压到接近双低——
    /// 炫光迪迪 18 分「脆皮」病灶），薄弱侧角标指向低防侧、双侧均衡不角标。
    #[test]
    fn durability_mean_merge_and_weak_side() {
        let mut scores = HashMap::new();
        scores.insert(
            1,
            SkillScore { id: 1, name: "招牌技".into(), score: 60, utility: 100.0 },
        );
        let glass = form("glass", 60, 200, 60, 40, 40, 40, "normal", None); // 双侧低
        let wall = form("wall", 200, 40, 40, 200, 200, 30, "water", None); // 双侧高
        // 物防 250 / 魔防 50：物侧生存远高于魔侧 → 均值介于双低与双高之间，薄弱侧=魔。
        let asym = form("asym", 100, 60, 60, 250, 50, 90, "normal", None);
        let out = rate_forms(&[glass, wall, asym], &scores);
        let by = |uid: &str| out.iter().find(|o| o.form_uid == uid).unwrap();
        assert!(
            by("asym").durability > by("glass").durability
                && by("asym").durability < by("wall").durability,
            "偏防形态均值分应介于双低与双高之间：asym={} glass={} wall={}",
            by("asym").durability,
            by("glass").durability,
            by("wall").durability
        );
        assert_eq!(by("asym").durability_weak_side.as_deref(), Some("magic"));
        assert_eq!(by("wall").durability_weak_side, None, "双侧均衡不角标");
    }

    /// 属性画像直测（v2 倍率精确均值）：多弱点净承伤 >1 → 负分；抵抗面优于弱点面；
    /// 未知属性名（数据脏值防御）：空属性面 → 全 1.0 倍率 → 恰为中性 −1.0。
    #[test]
    fn type_defense_profile_scoring() {
        let (weak_score, weak_list, _) = type_defense_profile("grass", None);
        assert!(weak_score < -1.0, "纯草防守面劣于全中性：{weak_score}");
        assert!(weak_list.iter().any(|w| w.contains("Fire")));
        let (water_score, _, resist_list) = type_defense_profile("water", None);
        assert!(resist_list.iter().any(|r| r.contains("Fire")));
        assert!(
            water_score > weak_score,
            "水系抵抗面应优于草系弱点面：水 {water_score} vs 草 {weak_score}"
        );
        // 未知属性名：空属性面 → 全 1.0 倍率 → 负平均承伤倍率 = −1.0（中性锚点）。
        let (unknown, uw, ur) = type_defense_profile("steel_like", None);
        assert!((unknown - (-1.0)).abs() < 1e-9, "空属性面应恰为中性 −1.0：{unknown}");
        assert!(uw.is_empty() && ur.is_empty());
    }

    /// 属性组合宇宙预算表（ADR-131）：171 行封闭组合空间（18 单 + 153 双）、
    /// key 归一（规范英文名字典序 + `+` 连接）全局唯一；rank 定义自洽。
    #[test]
    fn type_combo_universe_budget() {
        let rows = type_combo_universe();
        assert_eq!(rows.len(), 171, "18 单 + C(18,2)=153 双");
        assert_eq!(rows.iter().filter(|r| r.types.len() == 1).count(), 18);
        assert_eq!(rows.iter().filter(|r| r.types.len() == 2).count(), 153);
        let mut keys: Vec<&str> = Vec::with_capacity(rows.len());
        for r in &rows {
            let mut sorted = r.types.clone();
            sorted.sort_unstable();
            assert_eq!(sorted, r.types, "types 规范形 = 字典序升序：{}", r.key);
            assert_eq!(r.key, sorted.join("+"), "key = types.join(\"+\")：{}", r.key);
            let better = rows.iter().filter(|o| o.raw > r.raw).count() as i32;
            assert_eq!(r.rank, better + 1, "rank = 1 + 严格更优行数：{}", r.key);
            keys.push(r.key.as_str());
        }
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), 171, "组合键全局唯一");
    }

    /// 属性维参照系 = 组合宇宙（ADR-131）：表内 score 与「raw 在宇宙池内百分位」
    /// 计分路径同公式自洽；同组合恒同分（与形态池构成无关）；保序（raw 更高分不更低）。
    #[test]
    fn type_dim_scores_from_universe_not_form_pool() {
        let rows = type_combo_universe();
        let pool: Vec<f64> = rows.iter().map(|r| r.raw).collect();
        let mut prev_score = 0i32;
        let mut prev_raw = f64::NEG_INFINITY;
        for r in &rows {
            let via_rank = percentile_rank(&pool, r.raw).round() as i32;
            assert_eq!(via_rank, r.score, "表内 score 与计分路径自洽：{}", r.key);
        }
        // 保序：按 raw 升序遍历，score 单调不降。
        let mut by_raw: Vec<&TypeComboRow> = rows.iter().collect();
        by_raw.sort_by(|a, b| a.raw.partial_cmp(&b.raw).unwrap());
        for r in by_raw {
            if r.raw > prev_raw {
                assert!(r.score >= prev_score, "raw 更高 → score 不更低：{}", r.key);
                prev_raw = r.raw;
                prev_score = r.score;
            }
        }
        // 防守面常识锚点：水单属性（抵抗面）优于草单属性（弱点面）——与
        // type_defense_profile_scoring 同向，穿越百分位换算后仍成立。
        let get = |key: &str| rows.iter().find(|r| r.key == key).unwrap();
        assert!(
            get("water").score > get("grass").score,
            "水 {} > 草 {}",
            get("water").score,
            get("grass").score
        );
    }

    /// STAB 打击面画像（ADR-133 P1）：超效/缺口清单与择优倍率定义逐条自洽
    /// （通用重推导断言，不依赖具体克制表条目）；均匀期望 = 18 面均值。
    #[test]
    fn stab_profile_fields_consistent() {
        for row in type_combo_universe() {
            let attack: Vec<ElementType> = row
                .types
                .iter()
                .filter_map(|t| ElementType::from_name(t))
                .collect();
            let mut expect_se = Vec::new();
            let mut expect_walled = Vec::new();
            let mut sum = 0.0;
            for d in ElementType::all() {
                let m = stab_best_multiplier(&attack, &[*d]);
                sum += m;
                if m > 1.0 {
                    expect_se.push(d.name().to_string());
                } else if m <= 0.5 {
                    expect_walled.push(d.name().to_string());
                }
            }
            assert_eq!(row.stab_se_coverage, expect_se, "超效清单：{}", row.key);
            assert_eq!(row.stab_walled, expect_walled, "缺口清单：{}", row.key);
            assert!(
                (row.stab_even_expected - sum / 18.0).abs() < 1e-9,
                "均匀期望：{}",
                row.key
            );
            // 超效与缺口互斥。
            assert!(row.stab_se_coverage.iter().all(|s| !row.stab_walled.contains(s)));
        }
    }

    /// 综合总分（ADR-111 §4.4）：权重按非空维归一（特性 None → 五维 / 0.75）；
    /// 全维同分 → 总分恒等该分（归一不变量）；维度保序。
    #[test]
    fn composite_score_weight_renormalization() {
        // 五维归一：(0.20×100 + 0.15×50 + 0.20×50 + 0.10×50 + 0.10×50) / 0.75 = 63.33…
        let five = composite_score(100.0, 50.0, 50.0, 50.0, 50.0, None);
        assert!((five - 47.5 / 0.75).abs() < 1e-9, "五维归一：{five}");
        // 六维全量：(47.5 + 0.25×50) / 1.0 = 60.0
        let six = composite_score(100.0, 50.0, 50.0, 50.0, 50.0, Some(50.0));
        assert!((six - 60.0).abs() < 1e-9, "六维全量：{six}");
        // 归一不变量：全维同分（含特性缺席）→ 总分恒等。
        assert!((composite_score(50.0, 50.0, 50.0, 50.0, 50.0, None) - 50.0).abs() < 1e-9);
        assert!(
            (composite_score(80.0, 80.0, 80.0, 80.0, 80.0, Some(80.0)) - 80.0).abs() < 1e-9
        );
        // 保序：仅输出维更高的形态，综合分无论特性有无都更高。
        let (a, b) = (
            composite_score(90.0, 40.0, 50.0, 50.0, 50.0, None),
            composite_score(60.0, 40.0, 50.0, 50.0, 50.0, None),
        );
        assert!(a > b);
        let (a6, b6) = (
            composite_score(90.0, 40.0, 50.0, 50.0, 50.0, Some(30.0)),
            composite_score(60.0, 40.0, 50.0, 50.0, 50.0, Some(30.0)),
        );
        assert!(a6 > b6);
    }

    /// 技能池聚合：top4 与覆盖的加权（多超效覆盖形态技能维更高）。
    #[test]
    fn pool_aggregation_prefers_coverage() {
        let mut scores = HashMap::new();
        scores.insert(1, SkillScore { id: 1, name: "技一".into(), score: 50, utility: 1.0 });
        scores.insert(2, SkillScore { id: 2, name: "技二".into(), score: 50, utility: 1.0 });

        let mut narrow = form("narrow", 100, 100, 100, 100, 100, 100, "fire", None);
        narrow.pool_skill_ids = vec![1];
        // 全属性打点（超效覆盖更多）的对照：18 属性不可一次造全，用 4 元素对照验证方向。
        let mut wide = narrow.clone();
        wide.form_uid = "wide".to_string();
        wide.attack_skills = vec![
            AttackSkillEntry { id: 1, name: "火".into(), power: 100, category: "physical".into(), element: "fire".into(), max_hits: None },
            AttackSkillEntry { id: 2, name: "水".into(), power: 100, category: "magical".into(), element: "water".into(), max_hits: None },
            AttackSkillEntry { id: 1, name: "草".into(), power: 100, category: "physical".into(), element: "grass".into(), max_hits: None },
            AttackSkillEntry { id: 1, name: "电".into(), power: 100, category: "physical".into(), element: "electric".into(), max_hits: None },
        ];
        wide.pool_skill_ids = vec![1, 2];
        let out = rate_forms(&[narrow, wide], &scores);
        assert_eq!(out.len(), 2);
        let wide_row = out.iter().find(|o| o.form_uid == "wide").unwrap();
        assert!(wide_row.skill_coverage >= 3, "四元素池超效覆盖应 ≥3：{}", wide_row.skill_coverage);
        assert_eq!(out.iter().find(|o| o.form_uid == "wide").unwrap().skill, 100);
        assert_eq!(out.iter().find(|o| o.form_uid == "narrow").unwrap().skill, 0);
    }

    /// 输出维双轴分池（用户 2026-10-13 三批拍板）：物攻向只与物攻池比、魔攻向
    /// 只与魔攻池比，取两轴百分位较高者——对侧的更强原始伤害不压制本轴档次。
    #[test]
    fn output_axis_pools_separated() {
        let mut scores = HashMap::new();
        scores.insert(
            1,
            SkillScore { id: 1, name: "技".into(), score: 60, utility: 1.0 },
        );
        // 物攻特化：atk 200 / matk 10，仅物理技；魔攻特化反之（原始伤害可能更高）。
        let mut phys = form("phys", 100, 200, 10, 100, 100, 100, "fire", None);
        phys.attack_skills = vec![AttackSkillEntry {
            id: 1,
            name: "物理技".into(),
            power: 100,
            category: "physical".into(),
            element: "fire".into(),
            max_hits: None,
        }];
        let mut mag = form("mag", 100, 10, 200, 100, 100, 100, "water", None);
        mag.attack_skills = vec![AttackSkillEntry {
            id: 1,
            name: "魔法技".into(),
            power: 150,
            category: "magical".into(),
            element: "water".into(),
            max_hits: None,
        }];
        // 弱物攻对照（同轴内垫底）。
        let mut weak = form("weak", 100, 50, 10, 100, 100, 100, "fire", None);
        weak.attack_skills = phys.attack_skills.clone();
        let out = rate_forms(&[phys, mag, weak], &scores);
        let by = |uid: &str| out.iter().find(|o| o.form_uid == uid).unwrap();
        // 两轴各自独占池 → 各自 100（尽管魔法轴原始伤害更高，不压制物攻向档次）。
        assert_eq!(by("phys").output, 100, "物攻向按物攻池计分");
        assert_eq!(by("mag").output, 100, "魔攻向按魔攻池计分");
        // 弱物攻在物攻池垫底。
        assert_eq!(by("weak").output, 0);
        // 双轴明细仍透出原始伤害（对账用）。
        assert!(by("mag").output_magical > by("phys").output_physical);
    }

    /// 无攻击技形态：输出垫底不 panic；空输入安全。
    #[test]
    fn no_attack_skill_form_safe() {
        let mut scores = HashMap::new();
        scores.insert(1, SkillScore { id: 1, name: "技".into(), score: 50, utility: 1.0 });
        let mut caster = form("caster", 100, 60, 100, 80, 80, 90, "normal", None);
        caster.attack_skills = vec![];
        let mut attacker = form("attacker", 100, 100, 60, 80, 80, 90, "normal", None);
        attacker.pool_skill_ids = vec![];
        let out = rate_forms(&[caster, attacker], &scores);
        assert_eq!(out[0].output, 0, "无攻击技形态输出垫底");
        assert_eq!(out[0].output_physical, 0);
        assert!(rate_forms(&[], &scores).is_empty());
    }

    /// 评价五维导出（综合评价引擎化重建）：两轴百分位独立导出（该轴伤害 0 → None）、
    /// 速度/两侧耐久全形态池百分位直出（未取整，产物 pct 消费）。
    #[test]
    fn evaluation_dims_export_axes_and_durability() {
        let mut scores = HashMap::new();
        scores.insert(1, SkillScore { id: 1, name: "技".into(), score: 60, utility: 1.0 });
        // 物攻特化 / 魔攻特化 / 只有物攻技的弱手（魔攻轴 pct 必须为 None）。
        let mut phys = form("phys", 100, 200, 10, 100, 100, 100, "fire", None);
        phys.attack_skills = vec![AttackSkillEntry {
            id: 1, name: "物理技".into(), power: 100, category: "physical".into(),
            element: "fire".into(), max_hits: None,
        }];
        let mut mag = form("mag", 100, 10, 200, 100, 100, 100, "water", None);
        mag.attack_skills = vec![AttackSkillEntry {
            id: 1, name: "魔法技".into(), power: 150, category: "magical".into(),
            element: "water".into(), max_hits: None,
        }];
        let mut phys_only = form("phys_only", 100, 50, 10, 100, 100, 100, "fire", None);
        phys_only.attack_skills = phys.attack_skills.clone();

        let out = rate_forms(&[phys, mag, phys_only], &scores);
        let by = |uid: &str| out.iter().find(|o| o.form_uid == uid).unwrap();

        // 物攻轴池 = {phys, phys_only}：phys 顶格 100，phys_only 垫底 0。
        assert_eq!(by("phys").physical_axis_pct, Some(100.0));
        assert_eq!(by("phys_only").physical_axis_pct, Some(0.0));
        // 魔攻轴池 = {mag} 单成员 → 顶格；无魔攻技的两形态为 None（产物序列化 null）。
        assert_eq!(by("mag").magic_axis_pct, Some(100.0));
        assert_eq!(by("phys").magic_axis_pct, None);
        assert_eq!(by("phys_only").magic_axis_pct, None);
        // 轴伤害原始值直出（top-K 均值）。
        assert!(by("mag").magic_axis_damage > 0.0);
        assert_eq!(by("phys").magic_axis_damage, 0.0);
        // 速度 / 两侧耐久全形态池百分位：wall 两侧耐久都最高 → 两侧均 100。
        let mut wall = form("wall", 300, 40, 40, 300, 300, 30, "water", None);
        wall.attack_skills = vec![];
        let out2 = rate_forms(&[wall.clone(), form("glass", 60, 200, 60, 40, 40, 40, "normal", None)], &scores);
        let wall_row = out2.iter().find(|o| o.form_uid == "wall").unwrap();
        let glass_row = out2.iter().find(|o| o.form_uid == "glass").unwrap();
        assert_eq!(wall_row.physical_durability_pct, 100.0);
        assert_eq!(wall_row.magic_durability_pct, 100.0);
        assert_eq!(glass_row.physical_durability_pct, 0.0);
        assert!(wall_row.speed_pct < glass_row.speed_pct, "wall 速度低 → 速度百分位更低");
    }

    /// 常驻最高阶判定（对齐 web petCatalog isChainFinal/normalMaxStage）：
    /// 首领形态排除、链内最大阶段取顶点、链跨家族共享 chain_key、被非首领进化则让位。
    #[test]
    fn highest_stage_flags_chain_semantics() {
        let node = |id: i64, chain: &str, form_type: &str, stage: i32, from: Option<i64>| FormChainNode {
            id,
            chain_key: chain.to_string(),
            form_type: form_type.to_string(),
            evolution_stage: stage,
            evolves_from_id: from,
        };
        // 链 family_148：炫光迪迪(1) → 霹雳迪迪(2)；另有首领形态从霹雳迪迪来。
        // 链 family_41（跨两个条目共享）：小草虫(1) → 草衣虫(2) → 花衣蝶(3)。
        let nodes = vec![
            node(524, "family_148", "default", 1, None),
            node(525, "family_148", "default", 2, Some(524)),
            node(900, "family_148", "leader", 3, Some(525)),
            node(10, "family_41", "default", 1, None),
            node(11, "family_41", "default", 2, Some(10)),
            node(12, "family_41", "variant", 3, Some(11)),
            node(13, "family_41", "leader", 4, Some(12)),
        ];
        let flags = compute_highest_stage_flags(&nodes);
        assert_eq!(
            flags,
            vec![false, true, false, false, false, true, false],
            "炫光迪迪低阶 false / 霹雳迪迪链顶点 true / 首领全 false / 花衣蝶(跨家族链顶点) true"
        );
    }

    /// 空技能评分集安全（生成器异常输入防御）。
    #[test]
    fn rate_skills_empty() {
        assert!(rate_skills(&[]).is_empty());
    }

    /// 分支双分：应对失败 < 期望 < 应对成功（2026-10-25 用户拍板口径）。
    #[test]
    fn branch_modes_split_counter_gain() {
        let mut s = skill_input(1, "裂石型", "physical", 95, 3);
        s.effects
            .counter_defender_buffs
            .insert("Typed { buff_type: Defense }".to_string(), -8);
        let c = RatingConstants::default();
        let fail = skill_utility_branch(&s, &c, BranchMode::CounterFail);
        let expected = skill_utility_branch(&s, &c, BranchMode::Expected);
        let success = skill_utility_branch(&s, &c, BranchMode::CounterSuccess);
        assert!(fail < expected, "失败分支不应含应对收益：{fail} vs {expected}");
        assert!(expected < success, "成功分支应含全额应对收益：{expected} vs {success}");
        assert!((success - fail - 80.0).abs() < 1e-6, "8 层敌方减益 = 80 当量");
    }

    /// 天气/印记/换人控制原子计价（D5 第二批）。
    #[test]
    fn weather_mark_switch_atoms_priced() {
        let mut rain = skill_input(1, "雨天型", "status", 0, 5);
        rain.effects.weather_code = 3;
        rain.effects.weather_turns_delta = 8;
        let mut thunder = skill_input(2, "雷鸣型", "status", 0, 5);
        thunder.effects.weather_code = 4;
        thunder.effects.weather_turns_delta = 8;
        let mut sandstorm = skill_input(3, "沙暴型", "status", 0, 5);
        sandstorm.effects.weather_code = 2;
        sandstorm.effects.weather_turns_delta = 8;
        assert!(skill_utility(&rain) > skill_utility(&thunder), "雨天按水系增伤折算更高");
        assert!(skill_utility(&thunder) > skill_utility(&sandstorm), "雷鸣 > 沙暴");
        assert!(skill_utility(&rain) > 100.0, "8 回合团队天气应显著抬分");

        let mut marks = skill_input(4, "奇点型", "magical", 60, 3);
        marks.effects.defender_marks = 4;
        let with_marks = skill_utility(&marks);
        assert!(with_marks > skill_utility(&skill_input(5, "无印记", "magical", 60, 3)) + 30.0);

        let mut force = skill_input(6, "远程访问型", "status", 0, 2);
        force.effects.forced_switch_enemy = true;
        assert!(skill_utility(&force) > 20.0, "使敌方脱场应计价");
    }

    /// 应对概率按全库类别分布：概率越低，应对收益折算越小。
    #[test]
    fn counter_probability_scales_counter_gain() {
        let mut low = skill_input(1, "低概率", "attack", 0, 2);
        low.category = "magical".to_string();
        low.effects
            .counter_defender_buffs
            .insert("Typed { buff_type: Defense }".to_string(), -8);
        low.counter_trigger_prob = 0.09;
        let mut high = low.clone();
        high.counter_trigger_prob = 0.62;
        assert!(skill_utility(&high) > skill_utility(&low) * 5.0);
    }
}
