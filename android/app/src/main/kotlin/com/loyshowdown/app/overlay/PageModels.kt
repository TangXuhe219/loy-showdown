package com.loyshowdown.app.overlay

/**
 * ADR-206 页模型契约（v1 冻结）——三页纯 Composable 的唯一数据入口。
 *
 * 规则（ADR-206 §3 / D7）：
 * - 字段名与桌面侧 `desktop/web/packages/desktop-app/src/overlay/pageModel.ts` 逐字一致
 *   （Kotlin 属性 = TS 字段同名，本模块不参与 JSON 序列化——数据由引擎装配层直接构造）；
 * - 数据由 FloatingBattleEngineManager 装配（映射 FFI），UI 只渲染（L1-003）；
 * - 模型按页切分，回合账本不进 Inference/Speed/Advisor 模型（进验证面，另批）；
 * - 无外部依赖：与 SharedLineup.kt 同为纯 data class（项目未启用 kotlinx-serialization）。
 */

/** 状态 JSON `first_move_rule`（E5 导出）；客户端禁止自判天气反转（L1-018）。 */
enum class FirstMoveRule { NORMAL, REVERSED }

enum class WeatherKey { NONE, SNOW, SANDSTORM, RAIN, THUNDER, DREAMLAND }

/** 证据分级：已观测（协议/视觉）> 本服统计 > BWIKI 先验 > 学习面。 */
enum class SkillEvidence { OBSERVED, SERVER, PRIOR, LEARNSET }

/** 技能格角标（图标化）：✓ 已确认 / ? 未观测 / ! 威胁 / ↻ 随机 / ＋ 额外。 */
enum class SkillMarker { CONFIRMED, UNKNOWN, THREAT, RANDOM, EXTRA }

/**
 * ★ ADR-404 B：应对成功时的伤害（与普通值同构）。
 * TS 页模型 `SkillCellCounterDamage` 同名同义（ADR-206 §3 契约）。
 */
data class SkillCellCounterDamage(
    /** 应对成功时的最可能伤害（含连击总数）。 */
    val typical: Int,
    /** 应对成功伤害占受击方当前 HP 的百分比。 */
    val pct: Int,
    val pctMin: Int? = null,
    val pctMax: Int? = null,
)

data class SkillCellDamage(
    /** 最可能伤害（含连击总数）。 */
    val typical: Int,
    /** 占受击方当前 HP 的百分比（主值统一口径）。 */
    val pct: Int,
    val min: Int,
    val max: Int,
    /**
     * ★ ADR-404 B（用户口径 2026-11-24 调整）：应对成功伤害。有它 ⇒ 技能格**默认呈现应对值**
     *（威胁按保守算），未应对值悬停 / 点击才呈现。null = 无应对形态或应对值不更高。
     * 契约先行：TS 侧（Windows 浮窗）已落；**Android 推断页的装配与呈现未接**，
     * 登记见 `docs/规划_Android对齐欠账清单_v1.md`。
     */
    val counter: SkillCellCounterDamage? = null,
)

data class SkillCellDefense(
    /** 减伤比例 0~1（E1 after_defense 场景落到引擎）。 */
    val reduction: Double,
)

/**
 * ★ ADR-423 D1：协议观测的实际伤害（本局该技能最近一次施放；`et=4` 直读）。
 *
 * 与 `SkillCellDamage`（引擎预估）严格区分：本类 = **已发生**的真值（连击已合计、未截断），
 * 预估缺失时技能格以它兜底并标注「实际·已发生」。数据源 = Rust `damage_ledger`（双端同源）。
 * 契约先行：TS 侧 `pageModel.ts::SkillCell.observedDamage` 已落；Android 呈现批次见
 * `docs/规划_Android对齐欠账清单_v1.md` B67。
 */
data class SkillCellObservedDamage(
    val damage: Int,
    val hpAfter: Int? = null,
    val round: Int? = null,
    val atMs: Long? = null,
    val hits: Int = 1,
)

data class SkillCell(
    val key: String,
    val name: String,
    val iconKey: String,
    val type: String,
    /**
     * 技能威力（0 = 变化技 / 未知）。
     *
     * 2026-11-03 新增：`skillCellOf` 一直收着 `power` 却因契约缺字段被丢弃，面板只能显示
     * 伤害值——「技能格像 demo」的直接成因之一。Web 侧 `pageModel.ts` 同名同义补 `power`。
     */
    val power: Int = 0,
    /** attack | defense | status。 */
    val category: String,
    val energyCost: Int,
    val marker: SkillMarker,
    val evidence: SkillEvidence,
    /** 使用率展示串，未达阈值时为 null（ADR-206 D6）。 */
    val shareText: String? = null,
    val sourceText: String? = null,
    val damage: SkillCellDamage? = null,
    val defense: SkillCellDefense? = null,
    /** ★ ADR-423 D1：协议实际伤害（与 TS `SkillCell.observedDamage` 同名同义）。 */
    val observedDamage: SkillCellObservedDamage? = null,
    val statusEffectText: String? = null,
)

data class InferencePet(
    val slot: Int,
    val name: String,
    val formUid: String? = null,
    val types: List<String> = emptyList(),
    val onField: Boolean,
    val fainted: Boolean,
    /** 敌方未揭示槽时为 null（显示 ?）。 */
    val traitName: String? = null,
    val natureKnown: Boolean,
    val natureText: String? = null,
    val ivText: String? = null,
    val speedKnown: Boolean,
    val speed: Int? = null,
    /** 敌方特有：按形态补全的特性名（E9）与观测依据（如「R2 先手观测」）。 */
    val traitNameByForm: String? = null,
    val obsBasis: String? = null,
    /**
     * 形态名 / 形态类型（2026-11-03）：头像图按「名|形态类型|形态名」三维查表用。
     * 空 = 未知（查表自动回退 default 形态，再退立绘，最后灰爪——不猜）。
     */
    val formName: String? = null,
    val formType: String? = null,
    /**
     * 技能面来源（`PanelSnapshot.skillsKind`）：`carried|pool|engine|assumed|none`。
     * 展示层只用于「推测面」标注；null = 本帧无快照，按既有证据链展示（不猜）。
     */
    val skillsKind: String? = null,
)

data class InferencePageModel(
    val turn: Int,
    val weather: WeatherKey,
    val firstMoveRule: FirstMoveRule,
    val mySide: Side,
    val enemySide: Side,
    /** 双方 7 格：我方 4 携带 + 3 额外；敌方 已观测k + 随机(≤3) + 威胁(≥1) + 常见回填。 */
    val mySkills: List<SkillCell>,
    val enemySkills: List<SkillCell>,
    val randomInfo: RandomInfo,
    /** 交互格数量固定为 2（ADR-206 D2）。 */
    val interactionReserved: Int = 2,
    /**
     * 出战身份未判定（ADR-258 / P2.3c）：该侧协议未给 `on_field` 证据。
     *
     * 真值来源 = `PanelSnapshot.<side>.activeSlot`（Rust），**不是**引擎 currentIdx。
     * 为 true 时该侧技能面/伤害不得按「场上」展示（错误身份会污染全链）。
     */
    val myActiveUnconfirmed: Boolean = false,
    val enemyActiveUnconfirmed: Boolean = false,
    /**
     * 受击威胁条（ADR-316 D3，2026-11-08 新增；与 `pageModel.ts` 同名字段）。
     *
     * **Rust 单点直出**：`boundary_common::panel_content::threat_ko_rows`
     * （FFI `threatKoRowsJson` / wasm `battle_threat_ko_rows`），已按最可能伤害降序截断前 4。
     * 渲染层**禁止**再排序 / 截断 / 换单位（L1-016）。缺省或空 ⇒ 不渲染整条（不补 0、不猜）。
     */
    val threatRows: List<ThreatKoRow> = emptyList(),
    /**
     * 号位/传动板（ADR-316 D4，2026-11-08 新增）——**按侧分组**，内层键 = 槽位号（`"0"`..`"5"`）。
     *
     * 挂在**头像**二级窗（点技能格 = 三场景伤害，点头像 = 号位板）。数据 = FFI `skillBoardJson`
     * 直出，渲染层禁止重算号位顺序 / 传动预览。缺省 ⇒ 该头像点开不出现号位段。
     */
    val skillBoards: SkillBoards = SkillBoards(),
    /**
     * 替补入场预估（ADR-383，2026-11-22 新增）——**按侧分组**，内层键 = 槽位号（`"0"`..`"5"`）。
     *
     * 数据 = FFI `benchEntryPreview`（引擎内部克隆状态 → 入场特性 → 可选进化之力），只读；
     * 仅场下且 `changed=true`（入场有等级/形态/特性变化）的槽位会出现。缺省/空 ⇒ 不画预估卡。
     */
    val benchEntryPreviews: BenchEntryPreviews = BenchEntryPreviews(),
) {
    data class Side(val pets: List<InferencePet>)

    data class RandomInfo(
        /** 是否观测到随机/变形类技能（决定 2 交互格是否启用）。 */
        val observed: Boolean,
        /** 18 属性键；空数组 = 纯随机不限属性。 */
        val scopeTypes: List<String> = emptyList(),
        val currentRoll: String? = null,
    )
}

/** 号位板容器：按侧分组（两侧槽位号相同，不能平铺一个 Map）。 */
data class SkillBoards(
    val my: Map<String, SkillBoardView> = emptyMap(),
    val enemy: Map<String, SkillBoardView> = emptyMap(),
)

/** 替补入场预估容器：按侧分组（键 = 槽位号 `"0"`..`"5"`）。 */
data class BenchEntryPreviews(
    val my: Map<String, BenchEntryPreviewView> = emptyMap(),
    val enemy: Map<String, BenchEntryPreviewView> = emptyMap(),
)

/** 替补入场预估的单技能行（Rust `bench_entry_preview` 直出；UI 只渲染）。 */
data class BenchEntrySkillView(
    val index: Int,
    val name: String,
    val power: Int,
    val type: String,
    val category: String,
    val energyCost: Int,
    val damage: Int,
    val hpPercent: Double,
    val hitCount: Int,
)

/**
 * 替补入场预估（ADR-383；引擎克隆状态演算，**只读**，不写真实对局）。
 *
 * `changed=false` = 入场没有等级/形态/特性变化 ⇒ 不画预估卡；
 * `branchPending=true` = 分支进化需选方向，当前按未进化形态预估。
 */
data class BenchEntryPreviewView(
    val supported: Boolean,
    val reason: String? = null,
    val projectedLevel: Int = 0,
    val baseLevel: Int = 0,
    val traitName: String? = null,
    val originalTraitName: String? = null,
    val changed: Boolean = false,
    val assumedEvolution: Boolean = false,
    val branchPending: Boolean = false,
    val incomingMultiplier: Double = 1.0,
    val rows: List<BenchEntrySkillView> = emptyList(),
)

/** 受击威胁条一行（Rust `panel_content::threat_ko_rows` 直出，字段一一对应）。 */
data class ThreatKoRow(
    val name: String,
    /** 最可能伤害（整数）。 */
    val damage: Int,
    /** 绝对伤害区间（HP 未知时两端回落 `damage`，不发明区间）。 */
    val min: Int,
    val max: Int,
    /** 占受击方当前 HP 百分比区间（保留 1 位小数）。 */
    val hpPctMin: Double,
    val hpPctMax: Double,
    /** 按最可能伤害估的击杀回合数；HP 未知或伤害 0 ⇒ null（显示 `?`）。 */
    val koTurns: Int? = null,
)

/** 号位板单个号位上的技能（Rust `battle_skill_board` 直出）。 */
data class SkillBoardSkillView(
    val slot: Int,
    val skillIndex: Int,
    val name: String,
    val type: String,
    val category: String,
    val power: Int,
    val energyCost: Int,
    val transmission: Int,
    val positionPowerBonus: Int,
    val permanentPowerDelta: Int,
    val effectivePower: Int,
    val positionCostDelta: Int,
    val permanentCostDelta: Int,
    val effectiveEnergyCost: Int,
)

/**
 * 号位/传动板（Rust `battle_skill_board` / FFI `skillBoardJson` 直出；含替补）。
 *
 * 语义见 `core/boundary-common/src/skill_board.rs`；渲染层禁止重算。
 */
data class SkillBoardView(
    val side: String,
    val petIndex: Int,
    val petName: String,
    val isActive: Boolean,
    val order: List<Int> = emptyList(),
    val skills: List<SkillBoardSkillView> = emptyList(),
    val previewOrders: List<List<Int>> = emptyList(),
    val previewNames: List<List<String>> = emptyList(),
    val turn: Int? = null,
    /** 场下号位冻结（引擎只对当前出战宠执行传动阶段）。 */
    val slotOrderFrozen: Boolean? = null,
    val lastTransmissionChanges: List<String> = emptyList(),
    val transmissionConsumed: Int? = null,
    val extraTransmissionThisTurn: Int? = null,
    val extraTransmissionPosition: Int? = null,
)

data class SpeedRow(
    val myIdx: Int,
    val enemyIdx: Int,
    val myName: String,
    val enemyName: String,
    /** 区间与对方速度重叠 ⇒ 先手不确定（默认排序置顶）。 */
    val uncertain: Boolean,
    val mySpeed: Int? = null,
    val enemyTheoryMin: Int,
    val enemyTheoryMax: Int,
    val enemyObsMin: Int? = null,
    val enemyObsMax: Int? = null,
    val obsBasis: String? = null,
    /**
     * 2026-12-23 速度线小修批（与 Windows 浮窗同口径）：该槽已阵亡（引擎 fainted）⇒
     * 头像置灰、二级窗提示；双侧都阵亡的行沉底（阵亡宠无法出手，参与先后手排序只会误导）。
     */
    val myFainted: Boolean = false,
    val enemyFainted: Boolean = false,
)

data class SpeedPageModel(
    val rows: List<SpeedRow>,
    val dreamland: Boolean,
    /** uncertain | speed。 */
    val sortMode: String,
)

data class AdvisorActionRow(
    /** 唯一主键（use_skill:i[:light|dark][+resonance] / switch_pet:i / resonance_only）。 */
    val actionId: String,
    val label: String,
    /** 我方胜率（两列同视角）；E4 未就位为 null。 */
    val winRate: Double? = null,
    val deltaVsBaseline: Double? = null,
    val visits: Int? = null,
    /** 敌方列 E4 未就位时：estimated=true，只给概率/威胁（禁止用我方动作表反推）。 */
    val estimated: Boolean = false,
    val probability: Double? = null,
    val threatLevel: Double? = null,
    /** E4：若敌方这么做，我方最优应对动作展示名（null = 无价值表或我方无动作）。 */
    val bestResponseLabel: String? = null,
)

data class AdvisorPageModel(
    val myActions: List<AdvisorActionRow>,
    val enemyActions: List<AdvisorActionRow>,
    val enemyEstimated: Boolean,
    val briefing: Briefing,
    /** analysis | command。 */
    val mode: String,
    /**
     * 讲解块可用性（ADR-316 D5，2026-11-08 新增；与 `pageModel.ts` 同名字段）。
     *
     * **端能力位，不是开关**：false/null ⇒ 军师页整块不渲染，**连按钮都不留**
     * （渲染禁用态按钮 = 假开关，L1-019）。true ⇒ 渲染折叠区「讲解（BYOK）」：
     * 折叠态不自动触发（省 token），展开态恢复每回合自动生成。
     */
    val explainAvailable: Boolean = false,
    /** ★ ADR-423 D2：能力矩阵降级结论句（null = 无降级；有值时军师页顶部显示）。 */
    val conclusion: String? = null,
) {
    data class Briefing(
        val conclusion: String,
        /** 每条倾向必须带本局证据锚点。 */
        val enemyTendencies: List<Tendency> = emptyList(),
        val risk: String? = null,
    )

    data class Tendency(val text: String, val evidence: List<String> = emptyList())
}
