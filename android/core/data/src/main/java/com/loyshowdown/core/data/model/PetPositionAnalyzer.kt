package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  精灵定位分析器（PetPositionAnalyzer）— 纯函数 object，无 UI/IO 依赖
//
//  对齐 Flutter lib/models/pet_position_analyzer.dart。
//
//  从携带技能 + 形态种族值 + 属性 + 特性，推导该精灵的 4 类定位标签：
//  主定位 top2 / 联攻联防 / 扩展标签 / 倾泻独立标签。
//
//  设计原则（Flutter 规则 4.3 可测试）：核心逻辑与 UI/IO 解耦，可单测。
//  状态关键词严格匹配既有 buff.dart 的 BuffType 定义的异常状态
//  （中毒/灼烧/寄生/冻结/眩晕，共 5 种），不猜测（用户确认 2026-07-29）。
//  洛克王国**不存在** 麻痹/睡眠/混乱。
//
//  克制/抵抗面计算复用 TypeChartAnalyzer（chart 由调用方从 Rust damage-core
//  `getFullTypeChart()` UniFFI JSON 解析后传入；3 色模型 Weak/Resist/Normal）。
//
//  与 Flutter 端的差异说明：
//  - Flutter PetBuild → 本文件 PositionAnalysisInput（轻量输入模型，字段仅为
//    分析器所需子集：种族值/属性/技能/特性/咕噜球/血脉）
//  - Flutter Skill.power（FixedPower/VariablePower）→ SkillInfo.power 已提取为 Int?
//  - Flutter PetForm.types（ElementType 列表）→ PositionAnalysisInput.types（属性英文名）
//  - Flutter fullTypeChart → TypeChartAnalyzer.Relation 矩阵（Weak/Resist/Normal）
// ═════════════════════════════════════════════════════════════════════

// ──────────────────────────────────────────────
// 输入模型（分析器专用轻量结构）
// ──────────────────────────────────────────────

/** 精灵六维种族值（对齐 damage_core PetBaseStats）。 */
data class PetBaseStats(
    val hp: Int,
    val attack: Int,
    val magicAttack: Int,
    val defense: Int,
    val magicDefense: Int,
    val speed: Int,
)

/** 技能分类（对齐 Flutter SkillCategory，含防御/状态）。 */
enum class SkillCategory(val label: String) {
    Physical("物攻"),
    Magical("魔攻"),
    Defense("防御"),
    Status("状态");

    /** 是否为攻击类（物攻或魔攻）。 */
    val isAttack: Boolean get() = this == Physical || this == Magical
}

/** 应对类型（对齐 Flutter CounterType）。 */
enum class CounterType(val label: String) {
    None("无"),
    /** 应对防御技能（仅状态技能可拥有）。 */
    CounterDefense("应对防御"),
    /** 应对状态技能（仅攻击技能可拥有）。 */
    CounterStatus("应对状态"),
}

/** 咕噜球类型（对齐 battle_core BallType，含中文 label 用于"契约的形状"效果匹配）。 */
enum class BallType(val label: String) {
    None("未指定"),
    Normal("普通球"),
    Advanced("高级球"),
    King("国王球"),
    Beautiful("美妙球"),
    Thermo("调温球"),
    Photo("光合球"),
    Net("网兜球"),
    Insulated("绝缘球"),
    SandWashing("淘沙球"),
    Transform("变幻球"),
    DarkStar("暗星球"),
    Bellicose("好战球"),
    LightCatching("捕光球"),
    Prism("棱镜球");

    /**
     * 跨端持久化键（与 Rust `BallType::key` / Web `BallTypeSelect` 同词表）。
     *
     * **禁止**再用 `name`（PascalCase）落库：Web/Rust 只认小写 camelCase；
     * Android 旧数据 `Insulated` 在 Web 显示「未指定」、Rust 解析成 None（速度 +50 丢失）。
     */
    val key: String
        get() = when (this) {
            None -> "none"
            Normal -> "normal"
            Advanced -> "advanced"
            King -> "king"
            Beautiful -> "beautiful"
            Thermo -> "thermo"
            Photo -> "photo"
            Net -> "net"
            Insulated -> "insulated"
            SandWashing -> "sandWashing"
            Transform -> "transform"
            DarkStar -> "darkStar"
            Bellicose -> "bellicose"
            LightCatching -> "lightCatching"
            Prism -> "prism"
        }

    companion object {
        /** 解析持久化键：canonical key 优先；兼容旧数据 PascalCase `name`；非法 → None。 */
        fun fromKey(value: String?): BallType {
            val v = value?.trim().orEmpty()
            if (v.isEmpty()) return None
            return entries.firstOrNull {
                it.key.equals(v, ignoreCase = true) || it.name.equals(v, ignoreCase = true)
            } ?: None
        }
    }

    /**
     * 咕噜球入场效果描述（对齐 battle_core BallType.effectDescription）。
     *
     * 供"契约的形状"特性选择器等 UI 展示，格式组合为"$label：$effectDescription"
     * （如"普通球：攻防速 +5%"）。描述与战斗日志（QiYueDeXingZhuangTrait）共用
     * 单一数据源：新增球种只需在本枚举修改一处。
     *
     * 注意：[Prism] 描述的是规则而非具体效果（入场时从其他 13 种球效果随机选一种，数值减半）。
     */
    val effectDescription: String
        get() = when (this) {
            None -> "无效果"
            Normal -> "攻防速 +5%"
            Advanced -> "攻防速 +10%"
            King -> "攻防速 +15%"
            Beautiful -> "降低对手 30% 双攻，自身技能威力提升 20 点"
            Thermo -> "对手获得 4 层灼烧 + 1 层冻结"
            Photo -> "入场恢复 10% 生命 + 增加 40% 魔攻"
            Net -> "能耗 -1，连击数 +1"
            Insulated -> "入场提升 50 点速度，对手获得 1 层中毒"
            SandWashing -> "对手速度 -40，物防降低 40%，连击数 -2"
            Transform -> "增加自身 30% 双防，对手获得 1 层星陨"
            DarkStar -> "获得 30% 吸血，扣除对面 1 点能量"
            Bellicose -> "降低对手 40% 魔防，增加自身 40% 物攻"
            LightCatching -> "无效果"
            Prism -> "从其他 13 种球效果中随机选一种，所有数值减半"
        }
}

/** 分析器输入的单个技能（对齐 Flutter Skill 的分析器所需字段子集）。 */
data class SkillInfo(
    /** 技能名称。 */
    val name: String,
    /** 技能效果描述（关键词匹配目标）。 */
    val description: String = "",
    /** 技能分类（物攻/魔攻/防御/状态）。 */
    val category: SkillCategory = SkillCategory.Status,
    /** 技能属性（英文枚举名，如 "fire"，攻击技能用于打击面计算）。 */
    val type: String = "normal",
    /** 威力（FixedPower.value / VariablePower.base 提取后的数值；无威力为 null）。 */
    val power: Int? = null,
    /** 先手等级（>0 为先手技能）。 */
    val priority: Int = 0,
    /** 应对类型。 */
    val counterType: CounterType = CounterType.None,
    /** 是否打断技能。 */
    val isInterrupt: Boolean = false,
)

/** 多效果容器特性的单条效果（对齐 Flutter TraitEffect）。 */
data class TraitEffectInfo(
    /** 条目标签（如"变幻球"/"电"/"普通球"，来自特性描述冒号前前缀）。 */
    val effectLabel: String,
    /** 完整条目文本（关键词匹配目标）。 */
    val effectText: String,
    /** 效果类型（buff/debuff/mark/other，可多选）。 */
    val effectTypes: List<String> = emptyList(),
)

/** 分析器输入的特性（对齐 Flutter PetTrait）。 */
data class PositionTraitInfo(
    /** 特性名称。 */
    val name: String,
    /** 特性效果描述（普通特性的关键词匹配目标）。 */
    val description: String = "",
    /** 是否多效果容器特性（true 时按 effects 单条效果推导，不聚合全部）。 */
    val isEffectContainer: Boolean = false,
    /** 拆分后的独立效果条目（仅 isEffectContainer=true 时非空）。 */
    val effects: List<TraitEffectInfo> = emptyList(),
)

/**
 * 定位分析输入（对齐 Flutter PetBuild 的分析器所需字段子集）。
 *
 * @param petName 精灵名称（终端物种名单硬匹配用）
 * @param formName 形态名称（仅展示用，队伍级标签显示名）
 * @param baseStats 六维种族值
 * @param types 主/副属性英文名（如 ["fire","water"]，用于克制/抵抗面计算）
 * @param skills 携带的有效技能（已过滤空槽位，对应 Flutter effectiveSkills）
 * @param trait 形态特性（可空）
 * @param ballType 咕噜球类型（仅"契约的形状"特性持有者有效）
 * @param bloodlineType 系别血脉属性英文名（仅"稀兽花宝"特性按血脉选效果时使用；null=无血脉/非系别血脉）
 */
data class PositionAnalysisInput(
    val petName: String,
    val formName: String = "",
    val baseStats: PetBaseStats,
    val types: List<String> = emptyList(),
    val skills: List<SkillInfo> = emptyList(),
    val trait: PositionTraitInfo? = null,
    val ballType: BallType = BallType.None,
    val bloodlineType: String? = null,
)

/**
 * 全精灵种群统计基准（前 30% 百分位，对齐 Flutter PetPopulationStats）。
 *
 * 用于将定位归一化参考值替换为「全精灵前 30%」基准线，使判定随版本数据自适应。
 * 数据源：版本更新时由 tools/compute_pet_baselines.dart 预计算产出
 * kPetPopulationStats；App 运行期只读，零实时统计。FALLBACK 保留旧固定常数
 * （140/140/360/70），供单测与未预计算时安全降级。
 */
data class PetPopulationStats(
    /** 速度前 30% 基准：speed ≥ 此值视为高速档满分。 */
    val speedP70: Double,
    /** 攻击前 30% 基准：max(物攻, 魔攻) ≥ 此值视为高攻档满分。 */
    val offenseP70: Double,
    /** 耐久前 30% 基准：HP + 物防 + 魔防 ≥ 此值视为高耐久档满分。 */
    val bulkP70: Double,
    /** 技能威力前 30% 基准：power ≥ 此值视为「高威力」。 */
    val powerP70: Double,
) {
    /** 速度归一化分数（0~1）。 */
    fun speedScore(speed: Int): Double = (speed / speedP70).coerceIn(0.0, 1.0)

    /** 攻击（物攻/魔攻较高者）归一化分数（0~1）。 */
    fun offenseScore(stats: PetBaseStats): Double =
        (maxOf(stats.attack, stats.magicAttack) / offenseP70).coerceIn(0.0, 1.0)

    /** 耐久（HP + 物防 + 魔防）归一化分数（0~1）。 */
    fun bulkScore(stats: PetBaseStats): Double =
        ((stats.hp + stats.defense + stats.magicDefense) / bulkP70).coerceIn(0.0, 1.0)

    /** 是否「高威力」技能：power ≥ 前 30% 威力基准。 */
    fun isHighPower(power: Int?): Boolean = power != null && power >= powerP70

    companion object {
        /** 安全降级：旧固定常数（140 / 140 / 360 / 70）。 */
        val FALLBACK = PetPopulationStats(140.0, 140.0, 360.0, 70.0)
    }
}

// ──────────────────────────────────────────────
// 技能功能标签（内部用）
// ──────────────────────────────────────────────

/**
 * 技能功能标签（分析器内部用，由技能字段 + 关键词推导）。
 *
 * 不直接展示给用户，仅作为主定位打分与扩展标签判定的中间产物。
 */
enum class SkillFunctionTag {
    /** 输出（物攻/魔攻类技能）。 */
    Output,
    /** 防御（防御类技能）。 */
    Defense,
    /** 清印记（倾泻/焚烧烙印/食腐/翅刃/焚尽/焚毁/特殊清洁）。 */
    MarkClear,
    /** 退场/中转（脱离/迅捷/泡沫幻影/遁地/掩护/闪击折返/高温回火/风隐）。 */
    SwitchOut,
    /** 慢强化（山火/过曝/光能聚集/水波术）。 */
    SetupSlow,
    /** 撒钉（棘刺印记/荆棘印记）。 */
    Spiker,
    /** 抓核心（石锁/流沙）。 */
    Trap,
    /** 自爆（黑猫彗星/卡瓦重死切/自爆）。 */
    SelfDestruct,
    /** 强化消除（晒太阳/吹散/飞羽/消毒法/吓退/强消/强化消除）。 */
    StatClear,
    /** 己方增益（上增益/增益传递/开天气/加固/鼓劲）。 */
    Buff,
    /** 状态类技能附加的增益（status category + buff 关键词）。 */
    BuffFromStatus,
    /** 防御类技能附加的增益（defense category + buff 关键词）。 */
    BuffFromDefense,
    /** 敌方减益（弱化/减速/减防）。 */
    Debuff,
    /** 回复/回能（回复/回血/充电/加大功率）。 */
    Heal,
    /** 天气（天气关键词）。 */
    Weather,
    /** 控场-异常状态（中毒/灼烧/寄生/冻结/眩晕，严格匹配 BuffType）。 */
    ControlStatus,
    /** 控场-减速（速度阶段降低）。 */
    ControlSpeed,
    /** 施加正面印记（自己获得印记）。 */
    MarkApplyPositive,
    /** 施加负面印记（敌方获得印记）。 */
    MarkApplyNegative,
    /** 控能（偷取敌方能量/使敌方失去能量，如勾魂/恶作剧）。 */
    ControlEnergy,
    /** 吸血（如贪婪 100% 吸血/撕咬应对状态吸血 100%）。 */
    LifeSteal,
    /** 打断（skill.isInterrupt）。 */
    Interrupt,
    /** 应对（skill.counterType != none，含应对防御/应对状态）。 */
    Counter,
    /** 应对状态（skill.counterType == CounterType.counterStatus）。 */
    CounterStatus,
    /** 先手（skill.priority > 0）。 */
    Priority,
}

/** 关键词 → 功能标签映射规则（数据驱动，可扩展；对齐 Flutter _KeywordRule）。 */
private data class KeywordRule(
    val tag: SkillFunctionTag,
    val keywords: List<String>,
    /** false（默认）：任一命中即打标（OR）；true：全部命中才打标（AND）。 */
    val requireAll: Boolean = false,
)

/** 关键词映射表（严格基于定位文档 + 既有 buff/status 定义，对齐 Flutter _keywordRules）。 */
private val KEYWORD_RULES = listOf(
    KeywordRule(SkillFunctionTag.MarkClear, listOf("倾泻", "焚烧烙印", "食腐", "翅刃", "焚尽", "焚毁", "特殊清洁")),
    KeywordRule(SkillFunctionTag.SwitchOut, listOf("脱离", "迅捷", "泡沫幻影", "遁地", "掩护", "闪击折返", "高温回火", "风隐")),
    KeywordRule(SkillFunctionTag.SetupSlow, listOf("山火", "过曝", "光能聚集", "水波术")),
    KeywordRule(SkillFunctionTag.Spiker, listOf("棘刺印记", "荆棘印记")),
    KeywordRule(SkillFunctionTag.Trap, listOf("石锁", "流沙")),
    KeywordRule(SkillFunctionTag.SelfDestruct, listOf("黑猫彗星", "卡瓦重死切", "自爆")),
    KeywordRule(SkillFunctionTag.StatClear, listOf("晒太阳", "吹散", "飞羽", "消毒法", "吓退", "强消", "强化消除", "驱散")),
    KeywordRule(SkillFunctionTag.Buff, listOf("上增益", "增益传递", "开天气", "加固", "鼓劲")),
    KeywordRule(SkillFunctionTag.Debuff, listOf("弱化", "减速", "减防")),
    KeywordRule(SkillFunctionTag.Heal, listOf("回复", "回血", "充电", "加大功率")),
    KeywordRule(SkillFunctionTag.Weather, listOf("天气")),
    // 异常状态关键词严格匹配既有定义（buff.dart BuffType）：中毒/灼烧/寄生/冻结/眩晕。
    // 禁止使用不存在的状态词（麻痹/睡眠/混乱等，用户确认 2026-07-29）。
    KeywordRule(SkillFunctionTag.ControlStatus, listOf("中毒", "灼烧", "寄生", "冻结", "眩晕")),
    // 控场-减速：与 debuff 的"减速"重叠，命中后同时打 debuff + controlSpeed 标签。
    KeywordRule(SkillFunctionTag.ControlSpeed, listOf("减速")),
    // 印记类（双关键词 AND 组合，避免误命中含"印记"但非施加的描述）
    KeywordRule(SkillFunctionTag.MarkApplyPositive, listOf("自己", "印记"), requireAll = true),
    KeywordRule(SkillFunctionTag.MarkApplyNegative, listOf("敌方", "印记"), requireAll = true),
    // 控能（偷取/失去能量，与控场并列）："偷取" OR；"失去"+"能量" AND（数字夹在中间）
    KeywordRule(SkillFunctionTag.ControlEnergy, listOf("偷取")),
    KeywordRule(SkillFunctionTag.ControlEnergy, listOf("失去", "能量"), requireAll = true),
    // 吸血（含"吸血"关键词即命中）：归入 heal 打分通道 + teamRole 判定
    KeywordRule(SkillFunctionTag.LifeSteal, listOf("吸血")),
    // buff 通用属性增益模式（「自己获得」+ 属性名 + 「+」= 自己属性增益）
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "物攻+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "魔攻+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "双攻+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "物防+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "魔防+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "双防+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "速度+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "速度永久"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "连击数+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "威力+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "能耗-"), requireAll = true),
    // 「自己获得」+「物攻和」/「魔攻和」… 覆盖"自己获得物攻和魔攻+140%"多属性并列增益
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "物攻和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "魔攻和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "双攻和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "双防和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "物防和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Buff, listOf("自己获得", "魔防和"), requireAll = true),
    // debuff 通用属性减益模式（「敌方获得」+ 属性名 + 「-」= 敌方属性减益）
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "物攻-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "魔攻-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "双攻-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "物防-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "魔防-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "双防-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "速度-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "威力-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "能耗+"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "连击数-"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "物防和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "魔防和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "双防和"), requireAll = true),
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方获得", "双攻和"), requireAll = true),
    // 覆盖"敌方...技能能耗+..."模式（非"敌方获得"前缀，如激怒/操控/瞬间零度）
    KeywordRule(SkillFunctionTag.Debuff, listOf("敌方", "能耗+"), requireAll = true),
)

// ──────────────────────────────────────────────
// 队伍打击面（克制/覆盖）
// ──────────────────────────────────────────────

/** 队伍打击面分析结果（对齐 Flutter TeamCoverage）。 */
data class TeamCoverage(
    /** 全队攻击技能能造成 ≥1x 伤害的防守属性集合（1x 覆盖 + 2x 克制）。 */
    val covered: Set<String>,
    /** 仅 2x 克制的属性集合（"克制面"语义，是 [covered] 的子集）。 */
    val superEffective: Set<String>,
)

// ──────────────────────────────────────────────
// 分析器
// ──────────────────────────────────────────────

/** 精灵定位分析器（纯静态方法，可独立单测）。 */
object PetPositionAnalyzer {

    /** 主定位分数展示阈值：低于此值的主定位不进入 top2。 */
    const val POSITION_SCORE_THRESHOLD = 0.3

    private const val BALL_TYPE_TRAIT_NAME = "契约的形状"
    private const val XISHOUHUABAO_TRAIT_NAME = "稀兽花宝"

    /** 终端硬匹配物种名单（特性需靠队友建立优势，仅按物种名精确匹配，不加权）。 */
    private val CARRY_SPECIES_NAMES = setOf(
        "恶魔狼", "烈火守护", "彩蝶鲨", "月牙雪熊", "花魁蜂后", "海豹船长",
        "波多西", "棋绮后", "仪式巨像", "饮雪狂兽", "厉毒修萝", "寒音蛇", "夜枭",
    )

    /** 上 buff 所需的特性名（增益技能 + 其中之一特性，方为起点/辅助的 buff 通道）。 */
    private val BUFF_TRAIT_NAMES = setOf("击鼓传花", "洁癖")

    /** ElementType → 稀兽花宝 effect_label 映射（均为"XX血脉"；normal→"普通血脉"、machine→"机械血脉"为例外）。
     *
     * 2026-09-15：effect_label 已按 Bwiki nrc 原文重建（"电血脉"/"草血脉"…），
     * 旧单字标签（"电"/"草"）不再存在，故此处同步加"血脉"后缀。
     */
    private val XISHOUHUABAO_LABELS = mapOf(
        "electric" to "电血脉", "light" to "光血脉", "ice" to "冰血脉", "normal" to "普通血脉",
        "bug" to "虫血脉", "flying" to "翼血脉", "ghost" to "幽血脉", "grass" to "草血脉",
        "water" to "水血脉", "cute" to "萌血脉", "dragon" to "龙血脉", "poison" to "毒血脉",
        "ground" to "地血脉", "phantom" to "幻血脉", "dark" to "恶血脉", "machine" to "机械血脉",
        "fire" to "火血脉", "fighting" to "武血脉",
    )

    // ── 技能 → 功能标签 ──

    /**
     * 单技能 → 功能标签集合（对齐 Flutter skillFunctionTags）。
     *
     * 判定优先级：
     * 1. 按 category 基础分类（物攻/魔攻→Output，防御→Defense）；
     * 2. 按 name + description 子串匹配关键词叠加标签（大小写不敏感）：
     *    - requireAll=false（OR）：任一关键词命中即打标
     *    - requireAll=true（AND）：所有关键词必须同时命中才打标
     * 3. 按 isInterrupt / counterType / priority 字段直接判定。
     * 4. buff 标签按 category 细分来源（status→BuffFromStatus，defense→BuffFromDefense）。
     */
    fun skillFunctionTags(skill: SkillInfo): Set<SkillFunctionTag> {
        val tags = mutableSetOf<SkillFunctionTag>()

        // 1. 基础分类
        if (skill.category.isAttack) tags.add(SkillFunctionTag.Output)
        if (skill.category == SkillCategory.Defense) tags.add(SkillFunctionTag.Defense)

        // 2. 关键词匹配（name + description 拼接后子串包含，大小写不敏感）
        val haystack = (skill.name + skill.description).lowercase()
        for (rule in KEYWORD_RULES) {
            if (rule.requireAll) {
                // AND 语义：所有关键词必须同时命中
                if (rule.keywords.all { haystack.contains(it.lowercase()) }) {
                    tags.add(rule.tag)
                }
            } else {
                // OR 语义：任一关键词命中即打标
                for (kw in rule.keywords) {
                    if (haystack.contains(kw.lowercase())) {
                        tags.add(rule.tag)
                        break
                    }
                }
            }
        }

        // 3. 字段直接判定
        if (skill.isInterrupt) tags.add(SkillFunctionTag.Interrupt)
        if (skill.counterType != CounterType.None) tags.add(SkillFunctionTag.Counter)
        if (skill.counterType == CounterType.CounterStatus) tags.add(SkillFunctionTag.CounterStatus)
        if (skill.priority > 0) tags.add(SkillFunctionTag.Priority)

        // 4. 增益来源区分（仅当技能已命中 buff 标签时按 category 细分来源）
        if (tags.contains(SkillFunctionTag.Buff)) {
            when (skill.category) {
                SkillCategory.Status -> tags.add(SkillFunctionTag.BuffFromStatus)
                SkillCategory.Defense -> tags.add(SkillFunctionTag.BuffFromDefense)
                else -> Unit
            }
        }

        return tags
    }

    /** 聚合一只精灵所有有效技能的功能标签（并集）。 */
    private fun aggregateTags(input: PositionAnalysisInput): Set<SkillFunctionTag> {
        val all = mutableSetOf<SkillFunctionTag>()
        for (skill in input.skills) {
            all.addAll(skillFunctionTags(skill))
        }
        return all
    }

    // ── 特性 → 功能标签 ──

    /**
     * 特性 → 功能标签集合（对齐 Flutter traitFunctionTags）。
     *
     * 1. **容器特性**（isEffectContainer=true）：按实际精灵配置生效的效果算：
     *    - "契约的形状"：按 ballType 选择对应效果条目
     *    - "稀兽花宝"：按 bloodlineType 选择对应血脉效果条目
     *    - 仅用选中条目的 effectTypes + effectText 推导标签（不聚合所有效果）
     * 2. **普通特性**：复用 KEYWORD_RULES 对 traitName + description 子串匹配
     *
     * 特性提供的 buff 按"状态附加"处理，同时打 BuffFromStatus 标签。
     */
    fun traitFunctionTags(input: PositionAnalysisInput): Set<SkillFunctionTag> {
        val trait = input.trait ?: return emptySet()

        // 1. 容器特性：按实际配置生效的效果算
        if (trait.isEffectContainer && trait.effects.isNotEmpty()) {
            return containerTraitTags(input, trait)
        }

        // 2. 普通特性：复用 KEYWORD_RULES 对 traitName + description 匹配
        val haystack = (trait.name + trait.description).lowercase()
        val tags = mutableSetOf<SkillFunctionTag>()
        for (rule in KEYWORD_RULES) {
            if (rule.requireAll) {
                if (rule.keywords.all { haystack.contains(it.lowercase()) }) {
                    tags.add(rule.tag)
                }
            } else {
                for (kw in rule.keywords) {
                    if (haystack.contains(kw.lowercase())) {
                        tags.add(rule.tag)
                        break
                    }
                }
            }
        }

        // 特性提供的 buff 按"状态附加"处理（特性是被动效果，与状态类技能语义一致）
        if (tags.contains(SkillFunctionTag.Buff)) {
            tags.add(SkillFunctionTag.BuffFromStatus)
        }

        return tags
    }

    /** 容器特性功能标签推导（按实际配置生效的效果算，对齐 Flutter _containerTraitTags）。 */
    private fun containerTraitTags(input: PositionAnalysisInput, trait: PositionTraitInfo): Set<SkillFunctionTag> {
        // "契约的形状"：按 ballType 选择效果
        if (trait.name == BALL_TYPE_TRAIT_NAME) {
            val eff = findEffectForBall(trait, input.ballType)
                ?: return emptySet() // none/未匹配，无效果
            return containerEffectTags(eff)
        }

        // "稀兽花宝"：按 bloodlineType 选择效果
        if (trait.name == XISHOUHUABAO_TRAIT_NAME) {
            val bloodlineType = input.bloodlineType ?: return emptySet()
            val label = XISHOUHUABAO_LABELS[bloodlineType] ?: return emptySet() // 无映射，安全降级
            for (eff in trait.effects) {
                if (eff.effectLabel == label) {
                    return containerEffectTags(eff)
                }
            }
            return emptySet() // 血脉未匹配，无效果
        }

        // 其他容器特性（未来扩展）：暂按聚合所有效果处理
        val allTags = mutableSetOf<SkillFunctionTag>()
        for (eff in trait.effects) {
            allTags.addAll(containerEffectTags(eff))
        }
        return allTags
    }

    /** 根据 BallType 在容器特性的效果列表中查找实际生效的条目。
     *
     * 2026-09-15：effect_label 按 Bwiki nrc 原文命名后与 [BallType.label] 不再完全一致，
     * 故匹配前做两级归一：
     * 1. 剔除标签中的"咕噜"（nrc 的"普通咕噜球"/"高级咕噜球" → 枚举的"普通球"/"高级球"）；
     * 2. 组合标签按 "/" 拆段后逐段精确比较——避免"棱镜球"被"捕光球/织梦棱镜球"
     *    这类包含关系的条目抢先命中（子串匹配会命中错误条目）。
     */
    private fun findEffectForBall(trait: PositionTraitInfo, ballType: BallType): TraitEffectInfo? {
        if (ballType == BallType.None) return null // 未指定球，无效果
        val target = normalizeBallLabel(ballType.label)
        for (eff in trait.effects) {
            val matched = eff.effectLabel
                .split('/')
                .any { normalizeBallLabel(it) == target }
            if (matched) {
                return eff
            }
        }
        return null
    }

    /** 咕噜球标签归一：剔除 nrc 原文的"咕噜"（"普通咕噜球" → "普通球"）并去空白。 */
    private fun normalizeBallLabel(label: String): String = label.trim().replace("咕噜", "")

    /** 将容器特性单条效果的 effectTypes + effectText 映射为功能标签（对齐 Flutter _containerEffectTags）。 */
    private fun containerEffectTags(eff: TraitEffectInfo): Set<SkillFunctionTag> {
        val tags = mutableSetOf<SkillFunctionTag>()
        val text = eff.effectText.lowercase()

        for (et in eff.effectTypes) {
            when (et) {
                "buff" -> {
                    tags.add(SkillFunctionTag.Buff)
                    tags.add(SkillFunctionTag.BuffFromStatus) // 特性按状态附加处理
                }
                "debuff" -> {
                    // 细分：异常状态 vs 属性减益 vs 负面印记
                    if (text.contains("中毒") || text.contains("灼烧") || text.contains("寄生") ||
                        text.contains("冻结") || text.contains("眩晕")
                    ) {
                        tags.add(SkillFunctionTag.ControlStatus)
                    } else if (text.contains("星陨") || text.contains("印记")) {
                        tags.add(SkillFunctionTag.MarkApplyNegative)
                    } else {
                        tags.add(SkillFunctionTag.Debuff)
                    }
                }
                "mark" -> tags.add(SkillFunctionTag.MarkApplyNegative)
                "other" -> Unit // 棱镜球等无明确功能标签
            }
        }

        // 补充关键词匹配（覆盖 effectTypes 未标注的场景）
        if (text.contains("吸血")) tags.add(SkillFunctionTag.LifeSteal)
        if (text.contains("能量")) tags.add(SkillFunctionTag.ControlEnergy)
        if (text.contains("恢复") || text.contains("回血")) tags.add(SkillFunctionTag.Heal)

        return tags
    }

    // ── 攻向 ──

    /** 精灵攻向判定（统计有效技能中物攻/魔攻技能数，对齐 Flutter attackDirectionOf）。 */
    fun attackDirectionOf(input: PositionAnalysisInput): AttackDirection {
        var physCount = 0
        var magCount = 0
        for (skill in input.skills) {
            when (skill.category) {
                SkillCategory.Physical -> physCount++
                SkillCategory.Magical -> magCount++
                else -> Unit
            }
        }
        return when {
            physCount > 0 && magCount > 0 -> AttackDirection.Mixed
            physCount > 0 -> AttackDirection.Physical
            magCount > 0 -> AttackDirection.Magical
            else -> AttackDirection.None
        }
    }

    // ── 起点/终端/辅助 布尔判定（ADR-015，2026-08-12 用户确认） ──

    /** 是否携带指定名称特性（普通特性直接比对 name；容器特性暂仅比对 name）。 */
    private fun hasNamedTrait(input: PositionAnalysisInput, names: Set<String>): Boolean {
        val trait = input.trait ?: return false
        return names.contains(trait.name)
    }

    /** 上 buff 通道：同时具备增益技能（Buff）与 击鼓传花/洁癖 特性。 */
    private fun hasBuffWithTrait(input: PositionAnalysisInput, tags: Set<SkillFunctionTag>): Boolean =
        tags.contains(SkillFunctionTag.Buff) && hasNamedTrait(input, BUFF_TRAIT_NAMES)

    /** 携带应对状态技能（CounterType.CounterStatus，非应对防御）。 */
    private fun hasCounterStatus(input: PositionAnalysisInput): Boolean =
        input.skills.any { it.counterType == CounterType.CounterStatus }

    /**
     * 起点布尔判定（ADR-015）：信号之间为 OR 关系，高攻门槛非硬门槛。
     * - 高攻种族值（物攻/魔攻较高者 ≥ 全精灵前 30%）
     * - 携带应对状态技能
     * - 上印记（正面/负面印记）
     * - 开天气
     * - 上 buff（增益技能 + 击鼓传花/洁癖 特性）
     */
    private fun isStarter(
        input: PositionAnalysisInput,
        tags: Set<SkillFunctionTag>,
        pop: PetPopulationStats,
    ): Boolean {
        val highAttack = pop.offenseScore(input.baseStats) >= 1.0
        val mark = tags.contains(SkillFunctionTag.MarkApplyPositive) ||
            tags.contains(SkillFunctionTag.MarkApplyNegative)
        return highAttack ||
            hasCounterStatus(input) ||
            mark ||
            tags.contains(SkillFunctionTag.Weather) ||
            hasBuffWithTrait(input, tags)
    }

    /** 终端布尔判定（ADR-015）：仅按物种名单硬匹配。 */
    private fun isCarry(input: PositionAnalysisInput): Boolean =
        CARRY_SPECIES_NAMES.contains(input.petName)

    /** 是否携带「加大功率」类回能技能（ADR-015 辅助判定 D 信号，仅认此一项）。 */
    private fun hasEnergyRestoreSkill(input: PositionAnalysisInput): Boolean =
        input.skills.any { it.name == "加大功率" }

    /**
     * 辅助布尔判定（ADR-015，仅 4 类信号，OR 关系）：
     * - A. 增益技能（buff） + 携带技能「击鼓传花」（技能，非特性）
     * - B. 增益技能（buff） + 特性「洁癖」
     * - C. 物种「春花兔」（特性给队友回血）
     * - D. 技能携带「加大功率」（回能）
     */
    private fun isSupport(input: PositionAnalysisInput, tags: Set<SkillFunctionTag>): Boolean {
        val hasBuff = tags.contains(SkillFunctionTag.Buff)
        // A: buff + 击鼓传花（携带技能，非特性）
        val buffWithDrumSkill = hasBuff && input.skills.any { it.name == "击鼓传花" }
        // B: buff + 洁癖（特性）
        val buffWithCleanTrait = hasBuff && input.trait?.name == "洁癖"
        return buffWithDrumSkill || // A
            buffWithCleanTrait || // B
            input.petName == "春花兔" || // C: 春花兔
            hasEnergyRestoreSkill(input) // D: 加大功率 回能
    }

    // ── 主定位打分 ──

    /**
     * 主定位打分（0.0~1.0）。
     *
     * 起点/终端/辅助：布尔硬判定（ADR-015），命中=1.0 / 未命中=0.0。
     * 拦截/中转：保留加权打分，归一化参考值取自 PetPopulationStats 的 p70 百分位。
     */
    private fun scorePositions(
        input: PositionAnalysisInput,
        tags: Set<SkillFunctionTag>,
        pop: PetPopulationStats,
    ): Map<PetPosition, Double> {
        val scores = mutableMapOf<PetPosition, Double>()

        // 起点/终端/辅助：布尔（ADR-015，2026-08-12 用户确认）
        scores[PetPosition.Starter] = if (isStarter(input, tags, pop)) 1.0 else 0.0
        scores[PetPosition.Carry] = if (isCarry(input)) 1.0 else 0.0
        scores[PetPosition.Support] = if (isSupport(input, tags)) 1.0 else 0.0

        // 拦截：强化消除 + 防御技能 + 高耐久（归一化）
        // 注意：if 表达式需加括号，否则 else 分支会吞并后续加法（优先级陷阱）。
        scores[PetPosition.Interceptor] =
            0.4 * (if (tags.contains(SkillFunctionTag.StatClear)) 1.0 else 0.0) +
                0.3 * (if (tags.contains(SkillFunctionTag.Defense)) 1.0 else 0.0) +
                0.3 * pop.bulkScore(input.baseStats)

        // 中转：退场技能 + 先手
        scores[PetPosition.Transit] =
            0.7 * (if (tags.contains(SkillFunctionTag.SwitchOut)) 1.0 else 0.0) +
                0.3 * (if (tags.contains(SkillFunctionTag.Priority)) 1.0 else 0.0)

        return scores
    }

    /** 取 top2 主定位（分数 < POSITION_SCORE_THRESHOLD 过滤）。 */
    private fun topPositions(scores: Map<PetPosition, Double>): List<PetPosition> =
        scores.entries
            .sortedByDescending { it.value }
            .filter { it.value >= POSITION_SCORE_THRESHOLD }
            .take(2)
            .map { it.key }

    // ── 扩展标签 ──

    /** 推导扩展标签集合。 */
    private fun extensionTags(
        input: PositionAnalysisInput,
        tags: Set<SkillFunctionTag>,
        pop: PetPopulationStats,
    ): Set<ExtensionTag> {
        val ext = mutableSetOf<ExtensionTag>()

        // 控场：异常状态 / 减速 / 撒钉 / 抓核心 / 负面印记 / 控能
        if (tags.contains(SkillFunctionTag.ControlStatus) ||
            tags.contains(SkillFunctionTag.ControlSpeed) ||
            tags.contains(SkillFunctionTag.Spiker) ||
            tags.contains(SkillFunctionTag.Trap) ||
            tags.contains(SkillFunctionTag.MarkApplyNegative) ||
            tags.contains(SkillFunctionTag.ControlEnergy)
        ) {
            ext.add(ExtensionTag.Control)
        }
        // 收割：高速度 + 高威力先手技能（速度/威力归一化取自 pop 前 30% 基准）
        if (pop.speedScore(input.baseStats.speed) > 0.8 && hasHighPowerPriority(input, pop)) {
            ext.add(ExtensionTag.Sweeper)
        }
        // 慢强化手
        if (tags.contains(SkillFunctionTag.SetupSlow)) {
            ext.add(ExtensionTag.SlowSetup)
        }
        // 撒钉
        if (tags.contains(SkillFunctionTag.Spiker)) {
            ext.add(ExtensionTag.Spiker)
        }
        // 赖场：加固/鼓劲 + 高耐久（归一化取自 pop 前 30% 基准）
        if (tags.contains(SkillFunctionTag.Buff) && pop.bulkScore(input.baseStats) > 0.7) {
            ext.add(ExtensionTag.Staller)
        }
        // 捕获
        if (tags.contains(SkillFunctionTag.Trap)) {
            ext.add(ExtensionTag.Trapper)
        }
        // 打断
        if (tags.contains(SkillFunctionTag.Interrupt)) {
            ext.add(ExtensionTag.Interrupter)
        }

        return ext
    }

    /** 是否携带高威力先手技能（priority>0 且 power ≥ 全精灵前 30% 威力基准）。 */
    private fun hasHighPowerPriority(input: PositionAnalysisInput, pop: PetPopulationStats): Boolean {
        for (skill in input.skills) {
            if (skill.priority <= 0) continue
            if (!skill.category.isAttack) continue
            val power = skill.power
            if (power != null && pop.isHighPower(power)) return true
        }
        return false
    }

    // ── 克制面 / 抵抗面（复用 TypeChartAnalyzer 的 3 色矩阵） ──

    /**
     * 队伍打击面：遍历全队攻击技能，收集能造成 ≥1x 伤害的防守属性。
     * 1x（Normal）→ covered；2x（Weak）→ covered + superEffective；0.5x（Resist）→ 不计入。
     */
    fun teamCoverage(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        members: List<PositionAnalysisInput>,
    ): TeamCoverage {
        val covered = mutableSetOf<String>()
        val se = mutableSetOf<String>()
        for (build in members) {
            for (skill in build.skills) {
                if (!skill.category.isAttack) continue
                for (defend in TypeChartAnalyzer.ALL_TYPES) {
                    when (TypeChartAnalyzer.relation(chart, skill.type, defend)) {
                        TypeChartAnalyzer.Relation.WEAK -> {
                            covered.add(defend)
                            se.add(defend)
                        }
                        TypeChartAnalyzer.Relation.NORMAL -> covered.add(defend)
                        else -> Unit
                    }
                }
            }
        }
        return TeamCoverage(covered = covered, superEffective = se)
    }

    /**
     * 队伍弱点计数：每个攻击属性下「复合克制倍率 ≥2x」的队伍精灵数（按精灵计数）。
     *
     * 双属性口径 = 引擎复合公式（[TypeChartAnalyzer.multiplier]，DBT-ENGINE-011 拍板）：
     * 克制加法叠加 + 抵抗乘法叠加，**一克一抗 = 1.0 自然抵消不计伪弱点**（旧「任一被克
     * 即计」已废弃）；双克 3x 也计（≥2 阈值覆盖 2x/3x 两档）。
     */
    fun teamWeaknessCounts(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        members: List<PositionAnalysisInput>,
    ): Map<String, Int> {
        val counts = mutableMapOf<String, Int>()
        for (attack in TypeChartAnalyzer.ALL_TYPES) {
            val c = members.count { m ->
                TypeChartAnalyzer.multiplier(chart, attack, m.types) >= 2.0 - 0.001
            }
            if (c > 0) counts[attack] = c
        }
        return counts
    }

    /**
     * 队伍抵抗面计数：每个攻击属性下「复合克制倍率 ≤0.5x」的队伍精灵数（按精灵计数）。
     *
     * 与 [teamWeaknessCounts] 同一复合口径（DBT-ENGINE-011）：一克一抗 = 1.0 不计抵抗，
     * 双抗 0.25x 计入（≤0.5 阈值覆盖 0.5x/0.25x 两档）。
     */
    fun teamResistanceCounts(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        members: List<PositionAnalysisInput>,
    ): Map<String, Int> {
        val counts = mutableMapOf<String, Int>()
        for (attack in TypeChartAnalyzer.ALL_TYPES) {
            val c = members.count { m ->
                TypeChartAnalyzer.multiplier(chart, attack, m.types) <= 0.5 + 0.001
            }
            if (c > 0) counts[attack] = c
        }
        return counts
    }

    /** 单只精灵能 2x 克制的防守属性集合（联攻判定用）。 */
    fun petSuperEffectiveTypes(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
    ): Set<String> {
        val se = mutableSetOf<String>()
        for (skill in input.skills) {
            if (!skill.category.isAttack) continue
            for (defend in TypeChartAnalyzer.ALL_TYPES) {
                if (TypeChartAnalyzer.relation(chart, skill.type, defend) == TypeChartAnalyzer.Relation.WEAK) {
                    se.add(defend)
                }
            }
        }
        return se
    }

    /** 单只精灵抵抗（复合倍率 ≤0.5x）的攻击属性集合（联防判定用）。
     *
     * 与 [teamResistanceCounts] 同一复合口径（DBT-ENGINE-011）：一克一抗 = 1.0 不算抵抗。 */
    fun petResistedTypes(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
    ): Set<String> {
        val resisted = mutableSetOf<String>()
        for (attack in TypeChartAnalyzer.ALL_TYPES) {
            if (TypeChartAnalyzer.multiplier(chart, attack, input.types) <= 0.5 + 0.001) {
                resisted.add(attack)
            }
        }
        return resisted
    }

    // ── 联攻 / 联防（精灵级，需队伍上下文） ──

    /** 单只精灵贡献的"克制属性增量"：该精灵能 2x 克制、但终端未覆盖的属性数。 */
    private fun offenseIncrement(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
        terminal: PositionAnalysisInput?,
    ): Int {
        val terminalSe = terminal?.let { petSuperEffectiveTypes(chart, it) } ?: emptySet()
        return petSuperEffectiveTypes(chart, input).minus(terminalSe).size
    }

    /** 单只精灵贡献的"抵抗属性增量"：该精灵抵抗、但拦截未抵抗的属性数。 */
    private fun defenseIncrement(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
        interceptor: PositionAnalysisInput?,
    ): Int {
        val interceptorResist = interceptor?.let { petResistedTypes(chart, it) } ?: emptySet()
        return petResistedTypes(chart, input).minus(interceptorResist).size
    }

    // ── 公开 API ──

    /**
     * 分析单只精灵的定位（对齐 Flutter analyzePetPosition）。
     *
     * 综合考虑技能功能标签（skillFunctionTags）和特性功能标签（traitFunctionTags）的
     * 并集，用于主定位打分与扩展标签判定。
     *
     * @param chart 18×18 克制矩阵（parseChart 产物），联攻/联防的克制/抵抗面增量计算依赖它
     * @param input 精灵配置输入（种族值/技能/特性/属性等）
     * @param team 可选：队伍全部成员（判定联攻/联防需队伍上下文；不传入时 teamRole 为 null）。
     *             注意：team 列表中的成员需与 input 为同一对象实例（`===` 语义，同 Flutter identical）。
     * @param stats 全精灵种群基准（前 30% 百分位），默认 FALLBACK；UI/运行期应注入预计算常量。
     */
    fun analyzePetPosition(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
        team: List<PositionAnalysisInput>? = null,
        stats: PetPopulationStats = PetPopulationStats.FALLBACK,
    ): PetPositionResult {
        // 1. 聚合技能功能标签（既有逻辑）
        val skillTags = aggregateTags(input)
        // 2. 聚合特性功能标签（按实际配置生效的效果算）
        val traitTags = traitFunctionTags(input)
        // 3. 合并标签集（技能 + 特性，并集）
        val tags = skillTags + traitTags
        // 4. 用合并后的标签集计算主定位分数与扩展标签
        val scores = scorePositions(input, tags, stats)
        val top = topPositions(scores)
        val extensions = extensionTags(input, tags, stats)
        // 倾泻独立标签
        val hasMarkClear = tags.contains(SkillFunctionTag.MarkClear)
        // 联攻联防（需队伍上下文）
        var teamRole: TeamRole? = null
        if (team != null && team.size > 1) {
            teamRole = resolveTeamRole(chart, input, team, top, stats)
        }
        return PetPositionResult(
            topPositions = top,
            teamRole = teamRole,
            extensions = extensions,
            hasMarkClear = hasMarkClear,
            attackDirection = attackDirectionOf(input),
            scoreDetails = scores,
        )
    }

    /**
     * 判定精灵的联攻/联防标签（对齐 Flutter _resolveTeamRole）。
     *
     * 判定优先级（前者命中即返回）：
     * 1. 联攻（克制面增量）：非终端 + 克制属性增量 > 0
     * 2. 联防（抵抗面增量）：非拦截 + 抵抗属性增量 > 0
     * 3. 吸血归类：携带吸血技能 + 非终端/拦截 + 未触发上面两条时按攻向归联攻/联防
     * 4. 状态增益归类：buffFromStatus → 联攻
     * 5. 防御增益归类：buffFromDefense 按攻向区分
     *
     * @param chart 18×18 克制矩阵（parseChart 产物），克制/抵抗面增量计算依赖它
     */
    private fun resolveTeamRole(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
        team: List<PositionAnalysisInput>,
        top: List<PetPosition>,
        stats: PetPopulationStats,
    ): TeamRole? {
        // 找队伍中的终端与拦截（top1；标签聚合需同时纳入特性标签）
        var terminal: PositionAnalysisInput? = null
        var interceptor: PositionAnalysisInput? = null
        for (m in team) {
            if (m === input) continue
            val mTags = aggregateTags(m) + traitFunctionTags(m)
            val mTop = topPositions(scorePositions(m, mTags, stats))
            if (mTop.isNotEmpty()) {
                if (mTop.first() == PetPosition.Carry && terminal == null) terminal = m
                if (mTop.first() == PetPosition.Interceptor && interceptor == null) interceptor = m
            }
        }

        val isTerminal = top.isNotEmpty() && top.first() == PetPosition.Carry
        val isInterceptor = top.isNotEmpty() && top.first() == PetPosition.Interceptor

        // 1. 联攻：非终端 + 克制属性增量 > 0
        if (!isTerminal && offenseIncrement(chart, input, terminal) > 0) {
            return TeamRole.JointOffense
        }
        // 2. 联防：非拦截 + 抵抗属性增量 > 0
        if (!isInterceptor && defenseIncrement(chart, input, interceptor) > 0) {
            return TeamRole.JointDefense
        }

        // 3. 吸血归类（兜底判定）：携带吸血技能时按攻向归联攻/联防
        val buildTags = aggregateTags(input) + traitFunctionTags(input)
        if (buildTags.contains(SkillFunctionTag.LifeSteal)) {
            val direction = attackDirectionOf(input)
            if (direction != AttackDirection.None) {
                return TeamRole.JointOffense
            }
            // 防向精灵：无攻击技能 或 携带防御技能
            if (buildTags.contains(SkillFunctionTag.Defense) || direction == AttackDirection.None) {
                return TeamRole.JointDefense
            }
        }

        // 4. 状态增益归类：buffFromStatus → 联攻（提升输出续航）
        if (buildTags.contains(SkillFunctionTag.BuffFromStatus)) {
            return TeamRole.JointOffense
        }
        // 5. 防御增益归类：buffFromDefense 按攻向区分
        if (buildTags.contains(SkillFunctionTag.BuffFromDefense)) {
            val direction = attackDirectionOf(input)
            return if (direction != AttackDirection.None) TeamRole.JointOffense else TeamRole.JointDefense
        }
        return null
    }

    /**
     * 分析队伍级定位聚合（对齐 Flutter analyzeTeamPositions）。
     * 对每只精灵调用 [analyzePetPosition]（传入队伍上下文），聚合各标签的精灵数量。
     *
     * @param chart 18×18 克制矩阵（parseChart 产物）
     * @param members 队伍全部成员（注意：需为同一实例列表，`===` 语义）
     * @param stats 全精灵种群基准（前 30% 百分位），默认 FALLBACK
     */
    fun analyzeTeamPositions(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        members: List<PositionAnalysisInput>,
        stats: PetPopulationStats = PetPopulationStats.FALLBACK,
    ): TeamPositionSummary {
        val positionCounts = mutableMapOf<PetPosition, Int>()
        val teamRoleCounts = mutableMapOf<TeamRole, Int>()
        val extensionCounts = mutableMapOf<ExtensionTag, Int>()
        val attackDirectionCounts = mutableMapOf<AttackDirection, Int>()
        var markClearCount = 0

        for (member in members) {
            val r = analyzePetPosition(chart, member, members, stats)
            for (p in r.topPositions) {
                positionCounts[p] = (positionCounts[p] ?: 0) + 1
            }
            r.teamRole?.let { teamRoleCounts[it] = (teamRoleCounts[it] ?: 0) + 1 }
            for (e in r.extensions) {
                extensionCounts[e] = (extensionCounts[e] ?: 0) + 1
            }
            if (r.hasMarkClear) markClearCount++
            attackDirectionCounts[r.attackDirection] = (attackDirectionCounts[r.attackDirection] ?: 0) + 1
        }

        return TeamPositionSummary(
            positionCounts = positionCounts,
            teamRoleCounts = teamRoleCounts,
            extensionCounts = extensionCounts,
            markClearCount = markClearCount,
            attackDirectionCounts = attackDirectionCounts,
        )
    }

    // ── 定位标签判定规则解释（公开 API，供规则面板展示） ──

    private fun positionDescription(position: PetPosition): String = when (position) {
        PetPosition.Starter -> "抢节奏，上印记/开天气/上 buff，为队伍建立早期优势"
        PetPosition.Carry -> "把优势转化为击杀的输出核心，高攻速 + 高威力本系技能"
        PetPosition.Interceptor -> "阻止对面主 C 推队，消耗对手技能/能量"
        PetPosition.Transit -> "换人保节奏 + 保主 C 状态（脱离/迅捷/掩护）"
        PetPosition.Support -> "增益队友、控场把控战场走向"
    }

    private fun teamRoleDescription(role: TeamRole): String = when (role) {
        TeamRole.JointOffense -> "作为终端的补充，补充打击面或克制面"
        TeamRole.JointDefense -> "作为拦截的补充，补充抵抗面"
    }

    private fun extensionTagDescription(tag: ExtensionTag): String = when (tag) {
        ExtensionTag.Control -> "携带施加异常状态（中毒/灼烧/寄生/冻结/眩晕）或减速/抓核心/撒钉/负面印记/控能技能"
        ExtensionTag.Sweeper -> "高速度种族值 + 高威力先手技能（priority>0 且 power≥60）"
        ExtensionTag.SlowSetup -> "携带慢强化技能（山火/过曝/光能聚集/水波术）"
        ExtensionTag.Spiker -> "携带棘刺印记/荆棘印记"
        ExtensionTag.Staller -> "携带加固/鼓劲 + 高耐久种族值"
        ExtensionTag.Trapper -> "携带石锁/流沙（抓核心）"
        ExtensionTag.Interrupter -> "携带 isInterrupt==true 的打断技能"
    }

    /** 找出贡献了指定功能标签的技能名和特性名（去重；特性名以"特性: xxx"前缀标注）。 */
    private fun sourcesContributingToTag(input: PositionAnalysisInput, tag: SkillFunctionTag): List<String> {
        val names = mutableSetOf<String>()
        for (skill in input.skills) {
            if (skillFunctionTags(skill).contains(tag)) {
                names.add(skill.name)
            }
        }
        val traitTags = traitFunctionTags(input)
        if (traitTags.contains(tag)) {
            val trait = input.trait
            if (trait != null) names.add("特性: ${trait.name}")
        }
        return names.toList()
    }

    /**
     * 解释主定位标签的判定规则（对齐 Flutter explainMainPosition）。
     * 重建打分公式的命中项明细，仅包含贡献分 > 0 的项。
     */
    fun explainMainPosition(
        input: PositionAnalysisInput,
        position: PetPosition,
        score: Double,
        pop: PetPopulationStats = PetPopulationStats.FALLBACK,
    ): PositionRuleExplanation {
        val tags = aggregateTags(input) + traitFunctionTags(input)
        val has: (SkillFunctionTag) -> Boolean = { tags.contains(it) }

        val breakdown = mutableListOf<ScoreBreakdownItem>()
        val matchedSignals = mutableListOf<String>()
        val triggeringSkills = mutableSetOf<String>()

        when (position) {
            PetPosition.Starter -> {
                // 起点为布尔判定（ADR-015）：满足以下任一信号即命中（高攻门槛非硬门槛）。
                val highAttack = pop.offenseScore(input.baseStats) >= 1.0
                val counterStatus = hasCounterStatus(input)
                val mark = has(SkillFunctionTag.MarkApplyPositive) || has(SkillFunctionTag.MarkApplyNegative)
                val weather = has(SkillFunctionTag.Weather)
                val buffWithTrait = hasBuffWithTrait(input, tags)
                if (highAttack) matchedSignals.add("高攻种族值（物攻/魔攻较高者 ≥ 全精灵前30%）")
                if (counterStatus) {
                    matchedSignals.add("应对状态技能")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.CounterStatus))
                }
                if (mark) {
                    matchedSignals.add("上印记（正面/负面印记）")
                    if (has(SkillFunctionTag.MarkApplyPositive)) {
                        triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.MarkApplyPositive))
                    }
                    if (has(SkillFunctionTag.MarkApplyNegative)) {
                        triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.MarkApplyNegative))
                    }
                }
                if (weather) {
                    matchedSignals.add("开天气")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Weather))
                }
                if (buffWithTrait) {
                    matchedSignals.add("上buff（增益技能 + 击鼓传花/洁癖特性）")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Buff))
                    input.trait?.let { triggeringSkills.add("特性: ${it.name}") }
                }
                breakdown.add(ScoreBreakdownItem("布尔命中（满足任一信号）", 1.0, 1.0, 1.0))
            }

            PetPosition.Carry -> {
                // 终端为布尔判定（ADR-015）：仅按物种名单硬匹配（特性需靠队友建立优势）。
                breakdown.add(ScoreBreakdownItem("布尔命中（物种名单硬匹配）", 1.0, 1.0, 1.0))
                matchedSignals.add("物种「${input.petName}」在终端名单内")
            }

            PetPosition.Interceptor -> {
                // 强化消除（布尔）
                if (has(SkillFunctionTag.StatClear)) {
                    breakdown.add(ScoreBreakdownItem("强化消除", 0.4, 1.0, 0.4))
                    matchedSignals.add("强化消除")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.StatClear))
                }
                // 防御技能（布尔）
                if (has(SkillFunctionTag.Defense)) {
                    breakdown.add(ScoreBreakdownItem("防御技能", 0.3, 1.0, 0.3))
                    matchedSignals.add("防御技能")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Defense))
                }
                // 耐久种族值（连续值，归一化）
                val bulk = pop.bulkScore(input.baseStats)
                if (bulk > 0) {
                    breakdown.add(ScoreBreakdownItem("耐久种族值 (HP+物防+魔防)", 0.3, bulk, 0.3 * bulk))
                }
            }

            PetPosition.Transit -> {
                // 退场技能（布尔）
                if (has(SkillFunctionTag.SwitchOut)) {
                    breakdown.add(ScoreBreakdownItem("退场技能（脱离/迅捷/掩护等）", 0.7, 1.0, 0.7))
                    matchedSignals.add("退场技能")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.SwitchOut))
                }
                // 先手（布尔）
                if (has(SkillFunctionTag.Priority)) {
                    breakdown.add(ScoreBreakdownItem("先手 (priority>0)", 0.3, 1.0, 0.3))
                    matchedSignals.add("先手技能")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Priority))
                }
            }

            PetPosition.Support -> {
                // 辅助为布尔判定（ADR-015）：仅 4 类信号，命中即 1.0。
                val hasBuff = tags.contains(SkillFunctionTag.Buff)
                val buffWithDrumSkill = hasBuff && input.skills.any { it.name == "击鼓传花" }
                val buffWithCleanTrait = hasBuff && input.trait?.name == "洁癖"
                val energyRestore = hasEnergyRestoreSkill(input)
                val isChunhua = input.petName == "春花兔"
                if (buffWithDrumSkill) {
                    matchedSignals.add("上buff + 击鼓传花技能")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Buff))
                    input.skills.filter { it.name == "击鼓传花" }.forEach { triggeringSkills.add(it.name) }
                }
                if (buffWithCleanTrait) {
                    matchedSignals.add("上buff + 洁癖特性")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Buff))
                    input.trait?.let { triggeringSkills.add("特性: ${it.name}") }
                }
                if (energyRestore) {
                    matchedSignals.add("加大功率（回复能量）")
                    input.skills.filter { it.name == "加大功率" }.forEach { triggeringSkills.add(it.name) }
                }
                if (isChunhua) {
                    matchedSignals.add("春花兔（特性给队友回血）")
                }
                breakdown.add(ScoreBreakdownItem("布尔命中（满足任一信号）", 1.0, 1.0, 1.0))
            }
        }

        return PositionRuleExplanation(
            label = position.label,
            category = "主定位",
            description = positionDescription(position),
            actualScore = score,
            threshold = POSITION_SCORE_THRESHOLD,
            scoreBreakdown = breakdown,
            matchedConditions = matchedSignals,
            triggeringSkills = triggeringSkills.toList(),
        )
    }

    /**
     * 解释联攻/联防标签的判定规则（对齐 Flutter explainTeamRole）。
     * 复用 resolveTeamRole 的判定逻辑，确定命中的判定分支，仅展示命中的条件。
     *
     * @param chart 18×18 克制矩阵（parseChart 产物）
     */
    fun explainTeamRole(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        input: PositionAnalysisInput,
        role: TeamRole,
        team: List<PositionAnalysisInput>,
        stats: PetPopulationStats = PetPopulationStats.FALLBACK,
    ): PositionRuleExplanation {
        val tags = aggregateTags(input) + traitFunctionTags(input)
        val top = topPositions(scorePositions(input, tags, stats))
        val isTerminal = top.isNotEmpty() && top.first() == PetPosition.Carry
        val isInterceptor = top.isNotEmpty() && top.first() == PetPosition.Interceptor

        // 找队伍中的终端与拦截（与 resolveTeamRole 一致）
        var terminal: PositionAnalysisInput? = null
        var interceptor: PositionAnalysisInput? = null
        for (m in team) {
            if (m === input) continue
            val mTags = aggregateTags(m) + traitFunctionTags(m)
            val mTop = topPositions(scorePositions(m, mTags, stats))
            if (mTop.isNotEmpty()) {
                if (mTop.first() == PetPosition.Carry && terminal == null) terminal = m
                if (mTop.first() == PetPosition.Interceptor && interceptor == null) interceptor = m
            }
        }

        val matchedConditions = mutableListOf<String>()
        val triggeringSkills = mutableSetOf<String>()

        if (role == TeamRole.JointOffense) {
            // 联攻判定分支（按优先级检查）
            if (!isTerminal) {
                val increment = offenseIncrement(chart, input, terminal)
                if (increment > 0) {
                    matchedConditions.add("非终端 + 克制属性增量 > 0（增量: $increment）")
                }
            }
            // 吸血归类
            if (matchedConditions.isEmpty() && tags.contains(SkillFunctionTag.LifeSteal)) {
                val direction = attackDirectionOf(input)
                if (direction != AttackDirection.None) {
                    matchedConditions.add("吸血 + 攻向精灵 → 联攻")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.LifeSteal))
                }
            }
            // 状态增益归类
            if (matchedConditions.isEmpty() && tags.contains(SkillFunctionTag.BuffFromStatus)) {
                matchedConditions.add("状态增益 (buffFromStatus) → 联攻")
                triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.BuffFromStatus))
            }
            // 防御增益归类
            if (matchedConditions.isEmpty() && tags.contains(SkillFunctionTag.BuffFromDefense)) {
                val direction = attackDirectionOf(input)
                if (direction != AttackDirection.None) {
                    matchedConditions.add("防御增益 + 攻向精灵 → 联攻")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.BuffFromDefense))
                }
            }
        } else {
            // 联防判定分支
            if (!isInterceptor) {
                val increment = defenseIncrement(chart, input, interceptor)
                if (increment > 0) {
                    matchedConditions.add("非拦截 + 抵抗属性增量 > 0（增量: $increment）")
                }
            }
            // 吸血归类
            if (matchedConditions.isEmpty() && tags.contains(SkillFunctionTag.LifeSteal)) {
                val direction = attackDirectionOf(input)
                if (direction == AttackDirection.None || tags.contains(SkillFunctionTag.Defense)) {
                    matchedConditions.add("吸血 + 防向精灵 → 联防")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.LifeSteal))
                }
            }
            // 防御增益归类
            if (matchedConditions.isEmpty() && tags.contains(SkillFunctionTag.BuffFromDefense)) {
                val direction = attackDirectionOf(input)
                if (direction == AttackDirection.None) {
                    matchedConditions.add("防御增益 + 防向精灵 → 联防")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.BuffFromDefense))
                }
            }
        }

        return PositionRuleExplanation(
            label = role.label,
            category = "联攻联防",
            description = teamRoleDescription(role),
            matchedConditions = matchedConditions,
            triggeringSkills = triggeringSkills.toList(),
        )
    }

    /** 解释倾泻标签的判定规则（对齐 Flutter explainMarkClear）。 */
    fun explainMarkClear(input: PositionAnalysisInput): PositionRuleExplanation {
        val triggeringSkills = mutableSetOf<String>()
        val matchedKeywords = mutableListOf<String>()

        // 清印记关键词（与 KEYWORD_RULES 中 MarkClear 规则一致）
        val markClearKeywords = listOf("倾泻", "焚烧烙印", "食腐", "翅刃", "焚尽", "焚毁", "特殊清洁")

        for (skill in input.skills) {
            val haystack = (skill.name + skill.description).lowercase()
            for (kw in markClearKeywords) {
                if (haystack.contains(kw.lowercase())) {
                    matchedKeywords.add(kw)
                    triggeringSkills.add(skill.name)
                    break // 每个技能只需命中一个关键词
                }
            }
        }

        // 特性也可能提供清印记（虽罕见，保持一致性）
        val trait = input.trait
        if (trait != null) {
            val traitHaystack = (trait.name + trait.description).lowercase()
            for (kw in markClearKeywords) {
                if (traitHaystack.contains(kw.lowercase())) {
                    matchedKeywords.add(kw)
                    triggeringSkills.add("特性: ${trait.name}")
                    break
                }
            }
        }

        return PositionRuleExplanation(
            label = "倾泻",
            category = "倾泻",
            description = "携带清印记技能（倾泻/焚烧烙印/食腐/翅刃/焚尽/焚毁/特殊清洁）",
            matchedConditions = matchedKeywords.toSet().toList(),
            triggeringSkills = triggeringSkills.toList(),
        )
    }

    /** 解释扩展标签的判定规则（对齐 Flutter explainExtensionTag）。 */
    fun explainExtensionTag(
        input: PositionAnalysisInput,
        tag: ExtensionTag,
        pop: PetPopulationStats = PetPopulationStats.FALLBACK,
    ): PositionRuleExplanation {
        val tags = aggregateTags(input) + traitFunctionTags(input)
        val matchedConditions = mutableListOf<String>()
        val triggeringSkills = mutableSetOf<String>()

        when (tag) {
            ExtensionTag.Control -> {
                if (tags.contains(SkillFunctionTag.ControlStatus)) {
                    matchedConditions.add("异常状态（中毒/灼烧/寄生/冻结/眩晕）")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.ControlStatus))
                }
                if (tags.contains(SkillFunctionTag.ControlSpeed)) {
                    matchedConditions.add("减速")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.ControlSpeed))
                }
                if (tags.contains(SkillFunctionTag.Spiker)) {
                    matchedConditions.add("撒钉")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Spiker))
                }
                if (tags.contains(SkillFunctionTag.Trap)) {
                    matchedConditions.add("抓核心")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Trap))
                }
                if (tags.contains(SkillFunctionTag.MarkApplyNegative)) {
                    matchedConditions.add("负面印记")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.MarkApplyNegative))
                }
                if (tags.contains(SkillFunctionTag.ControlEnergy)) {
                    matchedConditions.add("控能")
                    triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.ControlEnergy))
                }
            }

            ExtensionTag.Sweeper -> {
                val speed = pop.speedScore(input.baseStats.speed)
                matchedConditions.add("速度种族值分数: ${"%.2f".format(speed)}（阈值 > 0.8）")
                if (hasHighPowerPriority(input, pop)) {
                    matchedConditions.add("携带高威力先手技能（priority>0 且 power≥前30%基准）")
                    for (skill in input.skills) {
                        if (skill.priority <= 0) continue
                        if (!skill.category.isAttack) continue
                        val power = skill.power
                        if (power != null && pop.isHighPower(power)) {
                            triggeringSkills.add(skill.name)
                        }
                    }
                }
            }

            ExtensionTag.SlowSetup -> {
                matchedConditions.add("携带慢强化技能（山火/过曝/光能聚集/水波术）")
                triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.SetupSlow))
            }

            ExtensionTag.Spiker -> {
                matchedConditions.add("携带棘刺印记/荆棘印记")
                triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Spiker))
            }

            ExtensionTag.Staller -> {
                val bulk = pop.bulkScore(input.baseStats)
                matchedConditions.add("携带加固/鼓劲 (buff) + 高耐久（分数: ${"%.2f".format(bulk)} > 0.7）")
                triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Buff))
            }

            ExtensionTag.Trapper -> {
                matchedConditions.add("携带石锁/流沙（抓核心）")
                triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Trap))
            }

            ExtensionTag.Interrupter -> {
                matchedConditions.add("携带打断技能 (isInterrupt==true)")
                triggeringSkills.addAll(sourcesContributingToTag(input, SkillFunctionTag.Interrupt))
            }
        }

        return PositionRuleExplanation(
            label = tag.label,
            category = "扩展标签",
            description = extensionTagDescription(tag),
            matchedConditions = matchedConditions,
            triggeringSkills = triggeringSkills.toList(),
        )
    }

    /**
     * 生成队伍级聚合标签的说明（对齐 Flutter explainTeamLevelLabel）。
     * 根据 [label] 字符串反查标签类型，遍历队伍成员找出拥有该标签的精灵。
     *
     * @param chart 18×18 克制矩阵（parseChart 产物）
     */
    fun explainTeamLevelLabel(
        chart: Map<String, Map<String, TypeChartAnalyzer.Relation>>,
        label: String,
        members: List<PositionAnalysisInput>,
        stats: PetPopulationStats = PetPopulationStats.FALLBACK,
    ): PositionRuleExplanation {
        // 尝试匹配主定位
        val position = PetPosition.entries.firstOrNull { it.label == label }
        if (position != null) {
            val teamMembers = mutableListOf<String>()
            for (m in members) {
                val r = analyzePetPosition(chart, m, members, stats)
                if (r.topPositions.contains(position)) {
                    teamMembers.add(memberDisplayName(m))
                }
            }
            return PositionRuleExplanation(
                label = label,
                category = "主定位",
                description = positionDescription(position),
                teamMembers = teamMembers,
            )
        }

        // 尝试匹配联攻联防
        val role = TeamRole.entries.firstOrNull { it.label == label }
        if (role != null) {
            val teamMembers = mutableListOf<String>()
            for (m in members) {
                val r = analyzePetPosition(chart, m, members, stats)
                if (r.teamRole == role) {
                    teamMembers.add(memberDisplayName(m))
                }
            }
            return PositionRuleExplanation(
                label = label,
                category = "联攻联防",
                description = teamRoleDescription(role),
                teamMembers = teamMembers,
            )
        }

        // 尝试匹配倾泻
        if (label == "倾泻") {
            val teamMembers = mutableListOf<String>()
            for (m in members) {
                val r = analyzePetPosition(chart, m, members, stats)
                if (r.hasMarkClear) {
                    teamMembers.add(memberDisplayName(m))
                }
            }
            return PositionRuleExplanation(
                label = "倾泻",
                category = "倾泻",
                description = "携带清印记技能（倾泻/焚烧烙印/食腐/翅刃/焚尽/焚毁/特殊清洁）",
                teamMembers = teamMembers,
            )
        }

        // 尝试匹配扩展标签
        val extTag = ExtensionTag.entries.firstOrNull { it.label == label }
        if (extTag != null) {
            val teamMembers = mutableListOf<String>()
            for (m in members) {
                val r = analyzePetPosition(chart, m, members, stats)
                if (r.extensions.contains(extTag)) {
                    teamMembers.add(memberDisplayName(m))
                }
            }
            return PositionRuleExplanation(
                label = label,
                category = "扩展标签",
                description = extensionTagDescription(extTag),
                teamMembers = teamMembers,
            )
        }

        // 兜底：未知标签
        return PositionRuleExplanation(
            label = label,
            category = "未知",
            description = "未识别的标签类型",
        )
    }

    /** 精灵配置的显示名（"精灵名 · 形态名"或仅"精灵名"）。 */
    private fun memberDisplayName(input: PositionAnalysisInput): String {
        if (input.formName.isEmpty()) return input.petName
        return "${input.petName} · ${input.formName}"
    }
}
