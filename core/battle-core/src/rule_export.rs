//! 引擎规则导出（总纲 §12 方案 E-2 · CORR-BATTLE-005 实现口径权威素材）。
//!
//! ## 实际实现效果
//! - **规则词汇表**：把 [`crate::engine::effect_context::EffectContext`] 的 60+ 效果方法
//!   归类为 11 个能力域（压缩注入形态），AI 据此理解「规则语法」——机制分析时对应真实
//!   引擎能力而非自由发挥。
//! - **流程事实**：回合阶段序列（1.5~1.9 / 2.1~2.6，`battle_engine.rs` 头注与 resolver 链）、
//!   行动顺序规则（priority → speed → 同速真实随机〔对局级 rng_seed〕，CORR-BATTLE-001
//!   + 016 修订）、回合动作互斥与迅捷例外、共鸣魔法限次、回合末结算顺序
//!   （先手方→后手方：回合末特性 → 状态 tick → 天气 tick → 眩晕清除）、状态 / 天气语义。
//! - **属性克制表**（ADR-076 P1）：18 攻击属性 × 全关系静态文本（攻击视角）；
//!   与 `damage_core::type_chart::full_type_chart()` 的**对拍锁定测试**防漂移——
//!   引擎表变化时测试红 → 强制同步本静态表。
//! - **机制细则**（ADR-076 P1）：伤害公式结构 / 克制倍率合成 / 攻防等级系数 / 能量机制 /
//!   技能耗能 / 冷却事实——逐条对照引擎实现转述（`damage_core.rs` / `ability_hooks.rs` /
//!   `legal_action_generator.rs`），禁止臆造（冷却叠加公式未定 = DBT-ENGINE-001 只登记事实）。
//! - **纯静态数据**（零运行时依赖，F12）：全部内容为 `&'static str` 常量聚合；带**锁定
//!   测试**（域数 / 条目数）——引擎能力域或流程阶段变化时测试红 → 强制同步本表（防漂移）。
//! - **口径（CORR-BATTLE-005）**：本表内容 = 引擎实现口径的结构化转述，是描述不全处的
//!   事实真源；消费方（T7/T10 block、FFI/WASM 客户端）须原样注入，禁止转述时臆造条目。
//! - 维护纪律：**修改 `EffectContext` 方法集 / `battle_engine` 阶段链 / `StatusType` /
//!   `Weather` 枚举 / `damage-core` 克制表或伤害公式时，必须同步更新本文件并让锁定测试
//!   通过**（同 PR 纪律）。

use serde::Serialize;

/// 规则词汇条目：一个能力域 + 该域的引擎能力清单（可读转述）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct EffectVocabDomain {
    /// 能力域名（中文）。
    pub domain: &'static str,
    /// 该域内的引擎能力（对应 `EffectContext` 方法组，分号分隔的可读条目）。
    pub abilities: &'static str,
}

/// 流程事实条目：回合流程 / 结算顺序的一条权威描述。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FlowFact {
    /// 主题（回合骨架 / 行动顺序 / 回合末结算 / 暂停恢复…）。
    pub topic: &'static str,
    /// 事实内容（可读转述，含阶段编号对齐引擎注释）。
    pub fact: &'static str,
}

/// 规则素材聚合（FFI / WASM / T7 block 的统一导出形态）。
#[derive(Debug, Clone, Serialize)]
pub struct RuleFacts {
    /// 效果词汇域（锁定 11 域）。
    pub vocabulary: Vec<EffectVocabDomain>,
    /// 流程事实（锁定 11 条）。
    pub flow: Vec<FlowFact>,
    /// 状态类型（引擎 `StatusType` 全变体 + 语义）。
    pub statuses: Vec<&'static str>,
    /// 天气（引擎 `Weather` 全变体 + 效果语义）。
    pub weathers: Vec<&'static str>,
    /// 属性克制表（ADR-076 P1；锁定 18 行 = `ElementType` 全属性，攻击视角；
    /// 对拍锁定测试与 `full_type_chart()` 逐条一致）。
    pub type_chart: Vec<&'static str>,
    /// 机制细则（ADR-076 P1；锁定 7 条：伤害公式 / 属性公式 / 克制合成 / 攻防等级系数 /
    /// 能量机制 / 技能耗能 / 冷却事实——逐条对照引擎实现转述）。
    pub mechanics: Vec<FlowFact>,
}

/// 效果词汇表（11 域；源自 `EffectContext` 方法组的归类转述）。
pub static EFFECT_VOCABULARY: &[EffectVocabDomain] = &[
    EffectVocabDomain {
        domain: "增益操控",
        abilities: "施加属性增益（指定方向+层数）；移除正面增益（单个/多个/仅保留正面）；负面增益翻倍；正面增益转为中毒层数；复制/镜像指定增益；离场时把全部增益/减益转移给换入精灵；放大敌方已有减益层数",
    },
    EffectVocabDomain {
        domain: "状态层",
        abilities: "施加状态层数（中毒/灼烧/冻结/寄生/眩晕/麻痹）；灼烧层数翻倍；扣减状态层数（消耗型转化）；查询中毒/灼烧/冻结层数",
    },
    EffectVocabDomain {
        domain: "能量操控",
        abilities: "获得能量；失去能量；能量预存（备用池）；设置下回合能量回复增减；设置登场继承能量回复",
    },
    EffectVocabDomain {
        domain: "伤害修正",
        abilities: "设置本回合伤害倍率；设置下次攻击威力加成（固定值）；设置下次攻击威力倍率；直接设置 HP 至比例；特性授予技能迸发并在迸发时附加威力/敌方能耗修正",
    },
    EffectVocabDomain {
        domain: "行动顺序",
        abilities: "设置先手度增减（影响本回合技能阶段先后手排序）；打乱技能槽位顺序",
    },
    EffectVocabDomain {
        domain: "行动限制",
        abilities: "强制换出（switch_out）；换人锁定 N 回合（switch_lock）；下个技能免蓄力（no_charge）",
    },
    EffectVocabDomain {
        domain: "天气",
        abilities: "设置天气并指定持续回合（雪天/沙暴/雨天/雷鸣，效果见天气表）",
    },
    EffectVocabDomain {
        domain: "印记与萌系",
        abilities: "添加萌系层数（moe_stacks，含指定精灵）；添加/扣减/清除印记；添加特性增益层（trait_buff）；获得随机奉献",
    },
    EffectVocabDomain {
        domain: "继承",
        abilities: "正面增益快照到继承池（切换下场时）；登场继承能量回复设置；离场继承全量增益/减益；换入精灵获得萌化；交换两只精灵的生命百分比",
    },
    EffectVocabDomain {
        domain: "回复与保留",
        abilities: "治疗（heal，走吸血回复钩子链）；治疗指定场下精灵；保留 1 血（retain_hp，致死伤害钳至 1）",
    },
    EffectVocabDomain {
        domain: "战场查询",
        abilities: "能量；当前/最大 HP；各状态层数；必杀技（choice）使用次数与重置；完整选择技能次数；零耗技能计数；球类型；精灵名；对手索引；被击败者中毒层数；双方不同增益/印记种类；本回合双方最后使用技能",
    },
];

/// 流程事实（11 条；源自 `battle_engine.rs` 阶段链 / `turn_end_phase_resolver.rs` /
/// `sort_by_speed` / `skill_phase_resolver.rs` 迅捷判断 / `resonance_phase_resolver.rs`）。
pub static FLOW_FACTS: &[FlowFact] = &[
    FlowFact {
        topic: "回合骨架",
        fact: "1.5~1.9 准备阶段（回合日志/入场/回合开始变形/传动前特性/传动/伤害预计算+回合开始特性）→ 2.1 共鸣魔法+首领化 → 2.3 换人阶段 → 2.4 技能阶段 → 2.5 回合末效果 → 2.6 回合数+1 循环；最大回合数 200（防死循环）",
    },
    FlowFact {
        topic: "行动顺序",
        fact: "技能阶段按技能 priority（先手度）优先、再按速度排序；同速时真实随机决定先后（对局级 rng_seed 播种、实战不可预测；官方 2026-09 公告第 4 条 + CORR-BATTLE-016 修订；旧「回合号+实例ID」伪随机为可推算错误实现已废弃）",
    },
    FlowFact {
        topic: "回合末结算顺序",
        fact: "按本轮先手方→后手方依次结算，各自顺序：① 回合末特性 → ② 状态效果 tick（光合印记 → 中毒 → 寄生 → 灼烧）→ ③ 天气效果 tick（雪天+2 冻结 → 冻毙检查）→ 眩晕清除 → 脱离返场",
    },
    FlowFact {
        topic: "技能阶段内部",
        fact: "技能结算含蓄力（charge）与打断（interrupt）判定、反击（counter）段、多段命中（max_hits）；阶段内以 turn_resume_step 记录步骤级恢复点（6/7/8），暂停后从步骤继续",
    },
    FlowFact {
        topic: "状态语义",
        fact: "状态为层数制：中毒/灼烧/冻结/寄生/眩晕/麻痹；冻结叠加受天气影响；眩晕在回合末清除；寄生记录来源精灵",
    },
    FlowFact {
        topic: "天气语义",
        fact: "雪天=场上精灵每回合获得 2 层冻结；沙暴=地系技能能耗减半；雨天=水系技能威力 +75%；雷鸣=双方每回合结束获得 1 层引电（2 层即爆发 25% 生命电伤）",
    },
    FlowFact {
        topic: "暂停恢复",
        fact: "阵亡换人 / 强制换人 / 分支进化方向选择会暂停回合（pending_switch / pending_evolution_direction），驱动层补 choice 后按 current_turn_phase 从对应阶段继续，已执行阶段不重跑",
    },
    FlowFact {
        topic: "传动与共鸣",
        fact: "传动（transmission）在准备阶段 1.8 结算并触发传动后特性；共鸣魔法在 2.1 结算并触发首领化（on_leader_transform，如地脉馈赠+10 能量）",
    },
    FlowFact {
        topic: "生命格胜负",
        fact: "一方 4 点生命格全部扣至 0 判负；阵亡触发公共流程（faint_handler）：阵亡换人不触发 onSwitchOut，强制换人触发并携带完整入场字段",
    },
    FlowFact {
        topic: "回合动作互斥与迅捷",
        fact: "每方每回合单动作：换人与常规技能二选一（共鸣可附着于二者或独立 ResonanceOnly）；唯一例外=主动换入当回合新上场精灵的迅捷技自动释放（需迅捷技能能量足够，每次入场至多一次；首发与阵亡补位不享有）",
    },
    FlowFact {
        topic: "共鸣魔法限次",
        fact: "共鸣魔法每场限次：进化之力 1 次（首领化，算作上场触发入场）/ 光合治愈 1 次（即时回 15% 上限血 + 3 回合每回合末各 15%，换下即失效）/ 愿力强化 2 次、冷却 3 回合（首技能替换为愿力冲击）——次数/冷却以 resonance_max_uses / resonance_cooldown_rounds 为唯一数值源",
    },
];

/// 状态类型表（`StatusType` 全变体）。
pub static STATUS_TYPES: &[&str] = &["中毒", "灼烧", "冻结", "寄生", "眩晕", "麻痹"];

/// 天气表（`Weather` 全变体 + 效果）。
pub static WEATHERS: &[&str] = &[
    "雪天：场上精灵每回合获得 2 层冻结",
    "沙暴：地系技能能耗减半",
    "雨天：水系技能威力 +75%",
    "雷鸣：双方每回合结束获得 1 层引电",
];

/// 属性克制表（ADR-076 P1）：18 行 = `ElementType` 全属性（枚举序），**攻击视角**。
///
/// 行格式：`"X系技能：克 A/B/C；打 D/E 减半"`——「克」= 攻击方打该属性 ×2（表 `Weak`），
/// 「减半」= 攻击被该属性抵抗 ×0.5（表 `Resist`）；两段均为空外组合 ×1。
/// 属性段内按 `ElementType` 枚举序列举（对拍测试同序，保证确定性）。
/// 数据与 `damage_core::type_chart::full_type_chart()` 逐条对拍（锁定测试防漂移）：
/// **修改引擎克制表时必须同步本静态表**（对拍测试红 = 未同步）。
pub static TYPE_CHART_FACTS: &[&str] = &[
    "普通系技能：克（无）；打 地/幽/机械 减半",
    "草系技能：克 水/光/地；打 火/龙/毒/虫/翼/机械 减半",
    "火系技能：克 草/冰/虫/机械；打 水/地/龙 减半",
    "水系技能：克 火/地/机械；打 草/冰/龙 减半",
    "光系技能：克 幽/恶；打 草/冰 减半",
    "地系技能：克 火/冰/电/毒；打 草/武 减半",
    "冰系技能：克 草/地/龙/翼；打 火/冰/机械 减半",
    "龙系技能：克 龙；打 机械 减半",
    "电系技能：克 水/翼；打 草/地/龙/电 减半",
    "毒系技能：克 草/萌；打 地/毒/幽/机械 减半",
    "虫系技能：克 草/恶/幻；打 火/毒/武/翼/萌/幽/机械 减半",
    "武系技能：克 普通/地/冰/恶/机械；打 毒/虫/翼/萌/幽/幻 减半",
    "翼系技能：克 草/虫/武；打 地/龙/电/机械 减半",
    "萌系技能：克 龙/武/恶；打 火/毒/机械 减半",
    "幽系技能：克 光/幽/幻；打 普通/恶 减半",
    "恶系技能：克 毒/萌/幽；打 光/武/恶 减半",
    "机械系技能：克 地/冰/萌；打 火/水/电/机械 减半",
    "幻系技能：克 毒/武；打 光/机械/幻 减半",
];

/// 机制细则（ADR-076 P1，锁定 6 条）：伤害公式 / 克制倍率合成 / 攻防等级系数 /
/// 能量机制 / 技能耗能 / 冷却事实。
///
/// 每条为引擎实现的文字化转述（锚点见各条），**禁止臆造**——冷却叠加公式未定
/// （DBT-ENGINE-001）只登记事实本身。
pub static MECHANICS: &[FlowFact] = &[
    FlowFact {
        topic: "伤害公式",
        fact: "伤害 = 攻击值 × 显示威力 × 等级系数 ÷ 防御值 × 最终倍率，向下取整；\
显示威力 = 有效威力 × 本系修正 × 克制倍率 × 攻防等级系数；\
有效威力 =（基础威力 + 固定威力增量）×（1 + 威力增幅%）×（1 + 特性威力增幅%），逐级取整；\
基础威力区 ≤ 0 或有效威力 ≤ 0 时伤害为 0；\
物理技取攻击/防御，魔法技取魔攻/魔防；等级系数 =（等级 × 45 / 100 + 10）/ 41\
（仅 60 级实证锚定，非 60 级形态待下赛季实测收敛，DBT-ENGINE 登记）；\
取整（normal）= UE4 float32 模型：数学值恰为 N+0.5 时取 N，其余四舍五入\
（external-source stat-f32 金标准 846/846 验证，2026-10-25 公式 v2）",
    },
    FlowFact {
        topic: "属性公式（培养参数化）",
        fact: "HP =（2×种族值 + 公式个体）×（等级+25）/100 + 等级 + 10，取整后 ×（1+性格），再取整，+20×突破星级；\
非HP =（2×种族值 + 公式个体）×（等级+50）/200 + 10，取整后 ×（1+性格），再取整，+10×突破星级；\
公式个体 = 原始个体(0~10) ×（突破星级+1）；突破等级带：0星 L1-20、1星 L20-30、\
2星 L30-40、3星 L40-50、4星 L50-60、5星 L60；取整同伤害公式（UE4 恰 .5 向下）；\
60级/5星特化与旧口径（HP 1.7·种族+0.85·个体+70 后+100 / 非HP 1.1·种族+0.55·个体+10 后+50）\
逐项恒等（external-source 846/846 全量对拍，2026-10-25 公式 v2）",
    },
    FlowFact {
        topic: "克制倍率合成",
        fact: "防守方按双属性逐条查表后合成：被克一次 ×2、被克两次 ×3（加法：1 + 被克次数）；\
被抵抗一次 ×0.5（乘法叠加）；克与抗并存（如一克一抗）= ×1；表外组合 ×1",
    },
    FlowFact {
        topic: "攻防等级系数",
        fact: "（1 + 我方攻击提升率 + 敌方防御降低率）÷（1 + 我方攻击降低率 + 敌方防御提升率）",
    },
    FlowFact {
        topic: "能量机制",
        fact: "初始能量默认 10、能量上限默认 10（特性可覆盖两者，如导魂灵/地脉初始 0）；\
获得能量时钳制在上限内；进化时能量回满至上限；无每回合自然回复，能量来源 = 技能效果 / 特性 / 聚能",
    },
    FlowFact {
        topic: "技能耗能",
        fact: "技能释放需当前能量 ≥ 能耗（「聚能」始终可用，不受能量检查）；\
明暗选择技的暗形态需额外能量（dark_cost_delta）",
    },
    FlowFact {
        topic: "技能冷却",
        fact: "技能冷却按回合数计；多冷却效果统一叠加（官方 2026-09 公告第 3 条），\
叠加公式未定（DBT-ENGINE-001 临时债，禁止臆造公式）",
    },
];

/// 聚合导出入口（T7 注入 / FFI / WASM 共用）。
pub fn rule_facts() -> RuleFacts {
    RuleFacts {
        vocabulary: EFFECT_VOCABULARY.to_vec(),
        flow: FLOW_FACTS.to_vec(),
        statuses: STATUS_TYPES.to_vec(),
        weathers: WEATHERS.to_vec(),
        type_chart: TYPE_CHART_FACTS.to_vec(),
        mechanics: MECHANICS.to_vec(),
    }
}

/// 无生效行为的特性名（审计基线，2026-10-23）。
///
/// 判定口径：
/// - 用户明示裁定为白板：天通地明（CORR-BATTLE-010）/ 秋收（DBT-ENGINE-002）；
/// - **不包含**引擎侧按名集中实现的特性（吟游之弦 / 无忧无虑）。
///
/// 2026-10-23 复扫：原 42 条无生效行为中，40 条已按官方文本补实（空壳 27 +
/// 语义空壳 13）；本表只剩两条白板。维护约定：新增白板/空壳必须登记在此，
/// 补实后移除；本表是 [`implemented_trait_names`] 的唯一过滤源。
pub const UNIMPLEMENTED_TRAIT_NAMES: &[&str] = &[
    // 白板裁定
    "天通地明",
    "秋收",
    // 「游戏的本质」已于 2026-11-07 按社区实测效果表落码（ADR-303，
    // DBT-ENGINE-028-⑥ 解除阻塞）移出白板；效果数值为社区二手口径
    // （DBT-DATA-072），待 pak 数据提取/协议帧收敛。
];

/// 已实现特性名单（方案 E-3 首期 · CORR-BATTLE-005）：引擎特性注册表**运行时枚举**
/// （`TraitRegistry::registered_names`）减去 [`UNIMPLEMENTED_TRAIT_NAMES`]。
///
/// 2026-10-23 修订：原实现「注册即实现」，把 42 条无生效行为（27 全空 +
/// 13 语义空壳 + 2 白板）一并导出为已实现；当日已按官方文本补实 40 条，
/// 剩余 2 条白板由 [`UNIMPLEMENTED_TRAIT_NAMES`] 过滤，AI/客户端不再误判。
/// 消费方（T7 实现状态标注 / 客户端）据此区分「描述有但引擎不生效」的特性，
/// 防止 AI 断言空壳机制。排序输出保证确定性。
pub fn implemented_trait_names() -> Vec<String> {
    let mut names: Vec<String> = crate::abilities::trait_registry::TraitRegistry::default_registry()
        .registered_names()
        .into_iter()
        .filter(|name| !UNIMPLEMENTED_TRAIT_NAMES.contains(name))
        .map(str::to_string)
        .collect();
    names.sort();
    names
}

/// 无生效行为的特性名单（审计基线，排序输出保证确定性）。
///
/// 与 [`implemented_trait_names`] 互补：两者并集 = 注册表全量。
pub fn unimplemented_trait_names() -> Vec<String> {
    let mut names: Vec<String> = UNIMPLEMENTED_TRAIT_NAMES
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    names.sort();
    names
}

/// 奉献相关名单（ADR-404 D）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DevotionRelatedNames {
    /// 授予奉献的技能名（引擎技能名 = 官方名），排序输出。
    pub skills: Vec<String>,
    /// 授予奉献的特性名，排序输出。
    pub traits: Vec<String>,
    /// **受奉献加成**的技能（消费方）及其每层规则值（ADR-404 R10；用户 2026-11-25 定范围：
    /// 啃咬、虫群）。界面据「每层规则值 × 当前层数」标注技能格「已含奉献加成」。
    pub consumers: Vec<DevotionConsumerRule>,
}

/// 受奉献加成技能的每层规则值（单源 = 技能效果实现里的常量，经能力声明带出）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DevotionConsumerRule {
    pub name: String,
    /// 威力奉献每层 +N 威力。
    pub power_per_stack: i32,
    /// 连击奉献每层 +N 段。
    pub hits_per_stack: i32,
    /// 能耗奉献每层 −N 能耗。
    pub cost_per_stack: i32,
}

/// **结构化**规则查询：与奉献相关的技能 / 特性名单（L1-018：目标端禁止自备名单）。
///
/// 用户口径（2026-11-24）：「只有队伍里的精灵有奉献相关的特性或技能（观测或可能携带都算），
/// 才会呈现奉献的层数统计面板」——「是否奉献相关」的判定必须取引擎事实。
///
/// 唯一真源 = 引擎注册表里**声明了 [`RuleCapability::Devotion`] 的技能 / 特性效果实现**
/// （ADR-368 规则能力：来自实现自身，不是描述文本）。新增奉献技能/特性时只需在其效果实现里
/// 声明能力，本查询自动收录；漏声明会被 `devotion_related_names_are_declared_for_every_grant`
/// 测试拦下。
pub fn devotion_related_names() -> DevotionRelatedNames {
    devotion_related_names_with_rules(&std::sync::Arc::new(crate::balance::BattleRules::UPSTREAM))
}

pub fn devotion_related_names_with_rules(
    rules: &std::sync::Arc<crate::balance::BattleRules>,
) -> DevotionRelatedNames {
    use crate::abilities::rule_capability::RuleCapability;
    use crate::abilities::skill_effect_registry::SkillEffectRegistry;
    use crate::abilities::trait_registry::TraitRegistry;
    let is_devotion = |caps: &[RuleCapability]| {
        caps.iter().any(|c| matches!(c, RuleCapability::Devotion { .. }))
    };
    let skill_registry = SkillEffectRegistry::for_rules(rules);
    let mut skills: Vec<String> = skill_registry
        .registered_names()
        .into_iter()
        .filter(|name| is_devotion(&skill_registry.rule_capabilities(name)))
        .map(str::to_string)
        .collect();
    let mut trait_registry = TraitRegistry::default_registry();
    trait_registry.bind_parameters(rules.clone());
    let mut traits: Vec<String> = trait_registry
        .registered_names()
        .into_iter()
        .filter(|name| is_devotion(&trait_registry.rule_capabilities(name)))
        .map(str::to_string)
        .collect();
    skills.sort();
    traits.sort();
    // 消费方（受奉献加成的技能）：从 `DevotionConsumed` 能力声明取每层规则值，按名排序。
    let mut consumers: Vec<DevotionConsumerRule> = skill_registry
        .registered_names()
        .into_iter()
        .filter_map(|name| {
            skill_registry.rule_capabilities(name).into_iter().find_map(|cap| match cap {
                RuleCapability::DevotionConsumed {
                    power_per_stack,
                    hits_per_stack,
                    cost_per_stack,
                } => Some(DevotionConsumerRule {
                    name: name.to_string(),
                    power_per_stack,
                    hits_per_stack,
                    cost_per_stack,
                }),
                _ => None,
            })
        })
        .collect();
    consumers.sort_by(|a, b| a.name.cmp(&b.name));
    DevotionRelatedNames { skills, traits, consumers }
}

/// 奉献能力声明的协议键是否全部合法（`DevotionType::from_protocol_key` 可解析）。
/// 非法键 = 声明手滑；导出方若照抄会把无法识别的类型下发到客户端。
pub fn devotion_capability_keys_are_valid() -> Result<(), String> {
    use crate::abilities::rule_capability::RuleCapability;
    use crate::abilities::skill_effect_registry::SkillEffectRegistry;
    use crate::abilities::trait_registry::TraitRegistry;
    use crate::models::devotion_type::DevotionType;
    let check = |owner: &str, caps: &[RuleCapability]| -> Result<(), String> {
        for cap in caps {
            if let RuleCapability::Devotion { types, .. } = cap {
                for key in types {
                    if DevotionType::from_protocol_key(key).is_none() {
                        return Err(format!("{owner} 声明了未知奉献类型键「{key}」"));
                    }
                }
            }
        }
        Ok(())
    };
    let skill_registry = SkillEffectRegistry::default_registry();
    for name in devotion_related_names().skills {
        check(&name, &skill_registry.rule_capabilities(&name))?;
    }
    let trait_registry = TraitRegistry::default_registry();
    for name in devotion_related_names().traits {
        check(&name, &trait_registry.rule_capabilities(&name))?;
    }
    Ok(())
}

/// 初始生命格（命格）**结构化**规则查询（L1-018：目标端禁止硬编码规则值）。
///
/// 唯一真源 = [`crate::models::battle_state::BattleSide::INITIAL_LIVES`]（引擎
/// `BattleSide::new` 初始化同源）；FFI / WASM / 前端展示（悬浮助手命格卡）一律
/// 消费本查询，禁止在目标端复制字面量。与 [`FLOW_FACTS`] 中「一方 4 点生命格」
/// 的散文转述互为印证（散文面向 LLM，本函数面向程序消费）。
pub fn initial_lives() -> i32 {
    crate::models::battle_state::BattleSide::INITIAL_LIVES
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 锁定测试（NC-2 同款纪律）：引擎能力域 / 流程条目 / 状态 / 天气 / 克制表 / 机制细则
    /// 数量变化时本测试红 → 强制同步本表（防词汇表与 EffectContext / 阶段链漂移）。
    #[test]
    fn rule_facts_counts_are_locked() {
        let facts = rule_facts();
        assert_eq!(facts.vocabulary.len(), 11, "效果词汇域数变化 → 同步 EFFECT_VOCABULARY 与 EffectContext");
        assert_eq!(facts.flow.len(), 11, "流程事实条数变化 → 同步 FLOW_FACTS 与阶段链");
        assert_eq!(facts.statuses.len(), 6, "StatusType 变体数变化 → 同步 STATUS_TYPES");
        assert_eq!(facts.weathers.len(), 4, "Weather 有效变体数变化 → 同步 WEATHERS");
        assert_eq!(facts.type_chart.len(), 18, "属性数变化 → 同步 TYPE_CHART_FACTS 与 ElementType");
        assert_eq!(facts.mechanics.len(), 7, "机制细则条数变化 → 同步 MECHANICS");
        assert_eq!(facts.vocabulary[0].domain, "增益操控");
        assert!(facts.flow[1].fact.contains("真实随机") && facts.flow[1].fact.contains("rng_seed"),
            "同速规则口径（CORR-BATTLE-016 修订：真实随机 rng_seed）必须保留");
        assert!(!facts.flow[1].fact.contains("伪随机决定先后"),
            "旧「回合号+实例ID」伪随机口径已废弃（CORR-BATTLE-016），禁止复辟");
        assert!(facts.mechanics[6].fact.contains("DBT-ENGINE-001"), "冷却叠加公式未定事实（CORR-BATTLE-002）必须保留（索引随 2026-10-25 属性公式条插入后移）");
    }

    /// 共鸣限次事实与引擎数值表对拍（L1-018 单源防漂移）：FLOW_FACTS 散文里的次数/冷却
    /// 必须与 `resonance_max_uses` / `resonance_cooldown_rounds` 一致。
    #[test]
    fn flow_facts_resonance_limits_match_engine() {
        use crate::engine::resonance_phase_resolver::resonance_cooldown_rounds;
        use crate::engine::resonance_max_uses;
        assert_eq!(resonance_max_uses(Some("willpower_enhance")), 2);
        assert_eq!(resonance_max_uses(Some("愿力强化")), 2);
        assert_eq!(resonance_max_uses(Some("evolution_power")), 1);
        assert_eq!(resonance_max_uses(Some("photosynthesis_heal")), 1);
        assert_eq!(resonance_cooldown_rounds("willpower_enhance"), 3);
        assert_eq!(resonance_cooldown_rounds("进化之力"), 0);
        let f = &FLOW_FACTS[10];
        assert_eq!(f.topic, "共鸣魔法限次");
        assert!(f.fact.contains("愿力强化 2 次、冷却 3 回合"), "散文数值须与引擎表一致：{}", f.fact);
        assert!(f.fact.contains("光合治愈 1 次") && f.fact.contains("进化之力 1 次"));
    }

    /// 克制表对拍锁定（ADR-076 P1）：从 `full_type_chart()` 逐条重构期望行，
    /// 与静态 `TYPE_CHART_FACTS` 逐行一致——引擎克制表变化时红 → 强制同步静态表。
    /// 格式：`"X系技能：克 A/B/C；打 D/E 减半"`（克 = Weak ×2，减半 = Resist ×0.5）。
    #[test]
    fn type_chart_facts_match_engine_chart() {
        use damage_core::element_type::ElementType;
        use damage_core::type_chart::full_type_chart;
        use damage_core::TypeEffectiveness;

        let all = [
            ElementType::Normal, ElementType::Grass, ElementType::Fire, ElementType::Water,
            ElementType::Light, ElementType::Ground, ElementType::Ice, ElementType::Dragon,
            ElementType::Electric, ElementType::Poison, ElementType::Bug, ElementType::Fighting,
            ElementType::Flying, ElementType::Cute, ElementType::Ghost, ElementType::Dark,
            ElementType::Machine, ElementType::Phantom,
        ];
        let chart = full_type_chart();
        for (i, atk) in all.iter().enumerate() {
            let mut weak = vec![];
            let mut resist = vec![];
            for def in &all {
                match chart.effectiveness_of(*atk, *def) {
                    TypeEffectiveness::Weak => weak.push(def.label()),
                    TypeEffectiveness::Resist => resist.push(def.label()),
                    TypeEffectiveness::Normal => {}
                }
            }
            let expected = format!(
                "{}系技能：克{}；打 {} 减半",
                atk.label(),
                if weak.is_empty() { "（无）".to_string() } else { format!(" {}", weak.join("/")) },
                resist.join("/"),
            );
            assert_eq!(
                TYPE_CHART_FACTS[i], expected,
                "第 {} 行（{}）与引擎克制表不一致 → 引擎表改动须同步 TYPE_CHART_FACTS",
                i,
                atk.label()
            );
        }
    }

    /// 词汇条目必须为非空能力描述（防占位空壳混入素材）。
    #[test]
    fn every_vocab_domain_has_abilities() {
        for d in EFFECT_VOCABULARY {
            assert!(!d.abilities.trim().is_empty(), "域 {} 能力描述为空", d.domain);
        }
        for f in FLOW_FACTS {
            assert!(!f.fact.trim().is_empty(), "流程条目 {} 为空", f.topic);
        }
        for m in MECHANICS {
            assert!(!m.fact.trim().is_empty(), "机制细则 {} 为空", m.topic);
        }
        for line in TYPE_CHART_FACTS {
            assert!(line.contains("系技能：克"), "克制表行格式异常: {line}");
        }
    }

    /// serde 往返（FFI JSON 契约依赖）。
    #[test]
    fn rule_facts_serializes() {
        let json = serde_json::to_string(&rule_facts()).expect("应可序列化");
        assert!(json.contains("vocabulary") && json.contains("flow"));
    }

    /// 已实现特性名单（E-3 首期）：非空、无重复、含已知实现样例（演进性名单不锁总数，
    /// 只锁「存在且确定」——注册数随特性补全合法增长）。
    #[test]
    fn implemented_trait_names_is_populated_and_deterministic() {
        let names = implemented_trait_names();
        assert!(names.len() >= 100, "特性注册表应已大规模填充（S4 完成态），实际 {}", names.len());
        let sorted = names.clone();
        assert_eq!(names, sorted, "输出须排序（确定性契约）");
        assert_eq!(
            names.iter().collect::<std::collections::HashSet<_>>().len(),
            names.len(),
            "不得重复注册"
        );
        assert!(names.iter().any(|n| n == "铭记于月亮"), "已知实现样例（CORR-BATTLE-004）应在名单");
        // 2026-10-23 审计：空壳/白板不得再计入已实现。
        for stub in UNIMPLEMENTED_TRAIT_NAMES {
            assert!(
                !names.iter().any(|n| n == stub),
                "空壳特性「{stub}」不得出现在已实现名单"
            );
        }
        // 引擎集中实现（无 Trait 钩子）必须保留在已实现名单。
        assert!(names.iter().any(|n| n == "吟游之弦"), "引擎中心化实现不得被误剔");
        assert!(names.iter().any(|n| n == "无忧无虑"), "引擎中心化实现不得被误剔");
    }

    /// 无生效行为名单：全部必须真实注册，且与已实现名单互补（并集 = 注册表全量）。
    #[test]
    fn unimplemented_trait_names_are_registered_and_complement_implemented() {
        let registry = crate::abilities::trait_registry::TraitRegistry::default_registry();
        let registered: std::collections::HashSet<String> = registry
            .registered_names()
            .into_iter()
            .map(str::to_string)
            .collect();
        let unimplemented = unimplemented_trait_names();
        let sorted = unimplemented.clone();
        assert_eq!(unimplemented, sorted, "输出须排序（确定性契约）");
        assert_eq!(
            unimplemented.iter().collect::<std::collections::HashSet<_>>().len(),
            unimplemented.len(),
            "名单不得重复"
        );
        for name in &unimplemented {
            assert!(registered.contains(name), "审计名单里的「{name}」未在注册表");
        }
        let implemented: std::collections::HashSet<String> =
            implemented_trait_names().into_iter().collect();
        for name in &registered {
            assert!(
                implemented.contains(name) || unimplemented.contains(name),
                "注册特性「{name}」必须落在已实现或未实现之一"
            );
        }
        // 本次修复的三条毒系特性已补实，不得留在空壳名单。
        for fixed in ["扩散侵蚀", "蚀刻", "侵蚀"] {
            assert!(!unimplemented.contains(&fixed.to_string()), "「{fixed}」已实现");
        }
    }

    /// ADR-404 D：奉献相关名单 = 引擎里声明了 Devotion 能力的实现（锁定测试）。
    /// 新增 / 移除奉献技能或特性时本测试红 ⇒ 名单变化是规则事实变化，须同步本表并过 ADR。
    #[test]
    fn devotion_related_names_are_locked() {
        let names = devotion_related_names();
        let skill_set: std::collections::BTreeSet<String> = names.skills.iter().cloned().collect();
        let expect: std::collections::BTreeSet<String> = [
            "捆缚", "振翅", "夏蛰", "假寐", "虫茧", "虫群过境", "飞断", "虫结阵", "虫群智慧", "信息素", "迁飞扩散",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(skill_set, expect);
        let trait_set: std::collections::BTreeSet<String> = names.traits.iter().cloned().collect();
        let expect_traits: std::collections::BTreeSet<String> =
            ["振奋虫心", "虫草多糖", "花精灵", "扫拖一体", "坚韧铠甲"].iter().map(|s| s.to_string()).collect();
        assert_eq!(trait_set, expect_traits);
        assert!(names.skills.is_sorted() && names.traits.is_sorted(), "排序输出保证确定性");
        // 消费方（用户 2026-11-25：「主要是啃咬和虫群这两个攻击技能」）。
        assert_eq!(
            names.consumers.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            vec!["啃咬", "虫群"],
            "受奉献加成的技能名单变化 = 规则事实变化，须同步本表并过 ADR"
        );
        for consumer in &names.consumers {
            assert!(
                consumer.power_per_stack == 20
                    && consumer.hits_per_stack == 1
                    && consumer.cost_per_stack == 2,
                "{} 的每层规则值变化须过 ADR：{:?}",
                consumer.name,
                consumer
            );
        }
        assert_eq!(devotion_capability_keys_are_valid(), Ok(()), "声明的奉献类型键必须可解析");
    }

    /// 源码级一致性：每个调用了奉献授予（`add_devotion` / `grant_random_devotion`）的
    /// 技能 / 特性效果实现，其注册名都必须出现在名单里。漏声明 ⇒ 推断页在该队有奉献技时
    /// 仍不显示奉献面板——本测试在提交前拦下，不靠人记。
    #[test]
    fn every_devotion_granting_effect_declares_capability() {
        fn chunks(src: &str) -> Vec<(String, String)> {
            // 测试模块里的授予调用不算（夹具直接调 ctx）。
            let body = src.split("#[cfg(test)]").next().unwrap_or("");
            let mut out: Vec<(String, String)> = Vec::new();
            let mut current: Option<(String, String)> = None;
            for line in body.lines() {
                let t = line.trim_start();
                if t.starts_with("impl ") {
                    if let Some(done) = current.take() {
                        out.push(done);
                    }
                    let owner = t
                        .strip_prefix("impl SkillEffect for ")
                        .or_else(|| t.strip_prefix("impl Trait for "))
                        .and_then(|rest| rest.split_whitespace().next())
                        .map(str::to_string);
                    if let Some(owner) = owner {
                        current = Some((owner, String::new()));
                    }
                    continue;
                }
                if let Some((_, acc)) = current.as_mut() {
                    acc.push_str(line);
                    acc.push('\n');
                }
            }
            if let Some(done) = current {
                out.push(done);
            }
            out
        }
        fn registered_names(reg_src: &str, owner: &str) -> Vec<String> {
            let is_ident = |c: char| c.is_alphanumeric() || c == '_';
            reg_src
                .lines()
                // 标识符**边界**匹配：`BingKunFuSkillEffect` 不算 `KunFuSkillEffect`。
                .filter(|l| {
                    l.contains("register(\"")
                        && matches!(l.match_indices(owner).next(), Some((at, _))
                            if !l[..at].ends_with(is_ident) && !l[at + owner.len()..].starts_with(is_ident))
                })
                .filter_map(|l| {
                    let start = l.find("register(\"")? + "register(\"".len();
                    let rest = &l[start..];
                    let end = rest.find('"')?;
                    Some(rest[..end].to_string())
                })
                .collect()
        }
        fn collect_rs(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).expect("读 abilities 目录") {
                let path = entry.expect("目录项").path();
                if path.is_dir() {
                    collect_rs(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }

        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/abilities");
        let skill_reg = std::fs::read_to_string(root.join("skill_effect_registry.rs")).expect("技能注册表源码");
        let trait_reg = std::fs::read_to_string(root.join("trait_registry.rs")).expect("特性注册表源码");
        let names = devotion_related_names();
        let mut files = Vec::new();
        collect_rs(&root, &mut files);
        let mut missing: Vec<String> = Vec::new();
        let mut checked = 0usize;
        for path in files {
            let src = std::fs::read_to_string(&path).expect("读效果源码");
            for (owner, body) in chunks(&src) {
                if !body.contains("add_devotion(") && !body.contains("grant_random_devotion(") {
                    continue;
                }
                for (reg_src, listed) in [(&skill_reg, &names.skills), (&trait_reg, &names.traits)] {
                    for name in registered_names(reg_src, &owner) {
                        checked += 1;
                        if !listed.contains(&name) {
                            missing.push(format!("{owner}（「{name}」）授予奉献但未声明 Devotion 能力"));
                        }
                    }
                }
            }
        }
        // 前提自证：确实扫到了全部授予点（11 个技能 + 4 个特性；防扫描器失效后恒绿）。
        assert!(checked >= 15, "应至少扫到 15 个奉献授予点（11 技 + 4 特），实际 {checked}");
        assert!(missing.is_empty(), "{}", missing.join("；"));
    }
}
