package com.loyshowdown.feature.tools.viewmodel

import android.app.Application
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.constants.PetTypeNames
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.data.model.TraitPowerQuery
import com.loyshowdown.core.data.model.TypeEffectiveness
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PveSampleRepository
import com.loyshowdown.core.data.repository.PetBuildRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import uniffi.loy_showdown_ffi.FfiBattleContext
import uniffi.loy_showdown_ffi.FfiIndividualValues
import uniffi.loy_showdown_ffi.FfiPetBaseStats
import uniffi.loy_showdown_ffi.FfiPetStats
import uniffi.loy_showdown_ffi.FfiRoundingMode
import uniffi.loy_showdown_ffi.FfiSkill
import uniffi.loy_showdown_ffi.FfiSkillCategory
import uniffi.loy_showdown_ffi.calculateDamage
import uniffi.loy_showdown_ffi.calculatePetStats
import uniffi.loy_showdown_ffi.calculatePetStatsAt
import uniffi.loy_showdown_ffi.calculatePetStatsWithGrowth
import uniffi.loy_showdown_ffi.calculateStarfallMarkExplosion
import uniffi.loy_showdown_ffi.cultivationRulesJson
import uniffi.loy_showdown_ffi.getTypeEffectiveness
import uniffi.loy_showdown_ffi.inferShellNature
import uniffi.loy_showdown_ffi.inferWildNature
import uniffi.loy_showdown_ffi.wishGuardianPreview

/**
 * 伤害计算 ViewModel（ADR-003 Phase 2 · 6v6 对齐 Flutter damage_calculator_page）。
 *
 * 数据流：Rust Core 引擎（damage-core，经 UniFFI）——种族值 → 实际六维
 * （`calculatePetStats`）→ 双向伤害（`calculateDamage`，含属性克制/本系加成）。
 *
 * 实际实现效果（2026-08-21，[TODO-6v6] 落地 + [TODO-技能池] 补齐）：
 * - 双方各 6 槽（mySlots/enemySlots），每槽精灵 + 手选技能（默认前 4 攻击技能）
 * - 技能池手选：页级浮层（SkillFilterBar 全部/基础/技能石/血脉），
 *   对齐 Flutter _onSkillPoolTapped（同名去重 / 血脉技能最多 1 个 / 选血脉技能自动切换血脉）
 * - 血脉承载进 FfiBattleContext（bloodline_type/bloodline_element，2026-08-22）：
 *   静态伤害公式不消费（对齐 Flutter 基准），仅供引擎层愿力冲击/血脉特性后续通道使用
 * - 攻防状态增减（双方各 5 维，对齐 Flutter FightStatusControllers）：
 *   物攻/魔攻增减% 作用于攻击项、物防/魔防增减% 作用于防御项，
 *   经 `attackDefenseRankModifier` 折入 FfiBattleContext（对齐 Flutter orchestrator）；
 *   速度增减不参与伤害公式（Flutter 基准确认：速度仅影响先手排序，[TODO-状态] 保留说明）
 * - 从阵容导入（TeamRepository 已保存队伍 → 我方 6 槽，含技能/性格/血脉/IV）
 * - 保存我方到队伍（我方 6 槽 → Team 落库）
 * - IV/性格/血脉下沉到槽位（对齐 Flutter DamageFighterSlot per-slot 模型），
 *   切换选中槽位时进阶区显示对应精灵的配置
 *
 * ✅ 符合 L2-015~018（Kotlin：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class DamageCalcViewModel @Inject constructor(
    private val application: Application,
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    private val petBuildRepository: PetBuildRepository,
    private val authRepository: AuthRepository,
    private val pveSampleRepository: PveSampleRepository,
) : ViewModel() {

    companion object {
        /** 状态增减输入范围（%），对齐 Flutter 输入提示「-100 ~ +300」。 */
        const val STATUS_MIN = -100
        const val STATUS_MAX = 300

        /**
         * ADR-383：计算器「战斗内状态」入口特性名（阿布家族非首领形态）。
         *
         * 首领化后特性切「圣龙的守护」，但计算器建模的是**未首领化形态 + 进化之力开关**，
         * 因此只认这个入口名（与 Web `battleSupported` 同口径）。
         */
        const val BATTLE_TRAIT_NAME = "圣龙的心愿"

        /** 简化版培养等级恒 60（与引擎 PVP 标准一致）。 */
        const val BATTLE_BASE_LEVEL = 60

        /** 野怪类型下拉首项 = 普通野怪（其余 4 值为奇遇壳子；ADR-311 · B49）。 */
        const val SHELL_KIND_PLAIN = "普通"

        /** 野怪类型下拉取值（与 Web `SHELL_KIND_OPTIONS` 同序同义）。 */
        val SHELL_KIND_OPTIONS = listOf("普通", "常规", "污染", "奇异", "异色")

        /** 引擎维键（wiki 天分 snake_case）→ 槽位 IV 下标（HP/物攻/魔攻/物防/魔防/速度）。 */
        private val STAT_INDEX_BY_ENGINE_KEY = mapOf(
            "hp" to 0,
            "attack" to 1,
            "magic_attack" to 2,
            "defense" to 3,
            "magic_defense" to 4,
            "speed" to 5,
        )
    }

    /** 单次伤害结果（UI 层展示模型）。 */
    data class DamageOutcome(
        val attackerName: String,
        val defenderName: String,
        val skillName: String,
        val damage: Int,
        val hpPercent: Double,
        val basePowerZone: Int,
        val effectivePower: Int,
        /** 显示威力：2026-10-29 起保留小数（引擎不再中间取整），故为 Double */
        val displayPower: Double,
        val attackValue: Int,
        val defenseValue: Int,
        val levelCoefficient: Double,
        val rawDamage: Double,
        // ── 特性威力通道（B50 · ADR-315：引擎逐技能判定，UI 亮/灰与状态文案消费）──
        /** 攻击方特性名（引擎查询键；null = 该形态无特性）。 */
        val traitName: String? = null,
        /** 特性威力实际计入（百分比；手动优先，0 = 未计入）。 */
        val traitAppliedPercent: Double = 0.0,
        /** 引擎是否收录该特性（false = 未收录，不代表「无加成」，L1-019）。 */
        val traitKnown: Boolean = false,
        /** 引擎判定上下文是否充分（false = 未知，禁止当作「不生效」，L1-019）。 */
        val traitDeterminate: Boolean = false,
        /** 引擎上报缺失的上下文字段（camelCase；含 lastTurnUsedSkillTypes 时 UI 出补条件 chips）。 */
        val traitMissing: List<String> = emptyList(),
    )

    /**
     * 星陨印记引爆结果（UI 层展示模型，对齐 Web StarfallCard）。
     *
     * 由 Rust damage-core `calculateStarfallMarkExplosion`（经 UniFFI）计算，
     * 触发类型取攻击方更高攻击项（物攻 >= 魔攻 → 物理，否则魔法）。
     */
    data class StarfallOutcome(
        val attackerName: String,
        val defenderName: String,
        /** 受击方身上星陨印记层数（引爆次数）。 */
        val stacks: Int,
        /** 印记威力（Power = X² + 24X - 24）。 */
        val power: Int,
        val damage: Int,
        val hpPercent: Double,
        val attackValue: Int,
        val defenseValue: Int,
        /** 攻防等级系数（攻防增减折入）。 */
        val attackDefenseRankModifier: Double,
        /** 等级系数（(0.45L+10)/41；60 级 = 37/41；CORR-BATTLE-072）。 */
        val levelCoefficient: Double,
        /** 本次引爆实际走的物/魔基准（true = 物伤口径 攻/物防；CORR-BATTLE-073）。 */
        val isPhysical: Boolean,
        /** 幻系对防守方属性集合的克制倍率。 */
        val typeModifier: Double,
        val rawDamage: Double,
    )

    /**
     * 攻防状态增减（每方一份，与精灵实例解耦，对齐 Flutter FightStatusControllers）。
     *
     * 物攻/魔攻增减作用于该方出招的攻击项；物防/魔防增减作用于该方受击的防御项；
     * 速度增减仅记录（Rust damage-core 无速度伤害参数，[TODO-状态]）；
     * 星陨印记层数作用于该方受击时被引爆（不能小于 0，对齐 Web SideStatus.starfallStacks）。
     * 单位：百分比整数（-100 ~ +300）；星陨印记层数：非负整数。
     */
    data class StatusModifiers(
        val physicalAttackChangePercent: Int = 0,
        val magicalAttackChangePercent: Int = 0,
        val physicalDefenseChangePercent: Int = 0,
        val magicalDefenseChangePercent: Int = 0,
        val speedChange: Int = 0,
        /** 固定威力增减（引擎 fixed_power_delta，作用于基础威力区）。 */
        val fixedPowerDelta: Int = 0,
        /** 技能威力增减（%，引擎 power_percent_delta；0 = 无加成）。 */
        val skillPowerPercent: Int = 0,
        /** 特性威力增减（%，引擎 trait_power_percent_delta，独立通道）。 */
        val traitPowerPercent: Int = 0,
        /** 克制关系覆盖：auto（按系别查表）/ resist ×0.5 / normal ×1 / weak ×2 / double ×4。 */
        val typeOverride: String = "auto",
        /** 最终乘区：增伤（%）。 */
        val damageBonusPercent: Int = 0,
        /** 最终乘区：减伤（%）。 */
        val damageReducePercent: Int = 0,
        /** 星陨印记层数（受击方身上被引爆；0 层不触发引爆）。 */
        val starfallStacks: Int = 0,
        /**
         * 上回合双方使用过的技能系别（B50 · ADR-315：热成像 / 冷光源等特性的判定条件；
         * 空 = 未知 → 查询省略该字段，引擎判「不可判定」转灰 + 手填，不猜）。
         */
        val lastTurnUsedSkillTypes: List<String> = emptyList(),
        /** 星陨引爆触发类型（本侧**作为攻击方**时）：auto / physical / magical。
         *  引擎按真实触发技能类别结算（CORR-BATTLE-073）；静态计算器没有触发技能上下文
         *  ⇒ `auto` = 按较高攻击项估算，用户可显式指定。 */
        val starfallTrigger: String = "auto",
    )

    /**
     * 战斗槽位（双方各 6，对齐 Flutter DamageFighterSlot）。
     *
     * IV/性格/血脉为槽位级配置（对齐 Flutter per-slot 模型），切换选中精灵时
     * 进阶编辑区展示该槽位自身的配置。
     */
    data class FighterSlot(
        val pet: PetForm? = null,
        /** 手选技能（默认取前 4 攻击技能；经技能池浮层替换，可含变化技能）。 */
        val skills: List<Skill> = emptyList(),
        /** 血脉（中文名，如「草系血脉」「首领血脉」；null = 未设置，显示按首个系别兜底）。 */
        val bloodline: String? = null,
        /** 性格（非空；游戏不存在「无性格」精灵，构造/重置时用 [GameConstants.randomNature] 随机兜底，
         * 格式与 Rust parse_nature_modifier 兼容）。 */
        val nature: String = GameConstants.randomNature(),
        /** 个体值（用户视角档位 0/7/8/9/10，6 项 HP/物攻/魔攻/物防/魔防/速度）。 */
        val ivs: List<Int> = List(6) { 0 },
    )

    /** UI 状态 */
    data class UiState(
        val isLoading: Boolean = true,
        val pets: List<PetForm> = emptyList(),
        val mySlots: List<FighterSlot> = List(6) { FighterSlot() },
        val enemySlots: List<FighterSlot> = List(6) { FighterSlot() },
        /** 当前选中的槽位索引（默认 0，对齐 Flutter mySelectedSlot/enemySelectedSlot）。 */
        val selectedMyIndex: Int = 0,
        val selectedEnemyIndex: Int = 0,
        /** 我方状态增减（用于「敌方技能 → 我方受击」计算）。 */
        val myStatus: StatusModifiers = StatusModifiers(),
        /** 敌方状态增减（用于「我方技能 → 敌方受击」计算）。 */
        val enemyStatus: StatusModifiers = StatusModifiers(),
        /** 我方 4 技能伤害结果（打敌方选中精灵；按槽位对齐，非攻击/空槽 = null）。
         * 对齐 Flutter DamageSkillSection.damageResults（长度恒为 4，顺序与技能槽一一对应）。 */
        val myResults: List<DamageOutcome?> = List(4) { null },
        /** 敌方 4 技能伤害结果（打我方选中精灵；按槽位对齐，非攻击/空槽 = null）。 */
        val enemyResults: List<DamageOutcome?> = List(4) { null },
        /** 我方选中精灵六维实际数值预览（HP/物攻/魔攻/物防/魔防/速度，含性格+IV 修正与速度增减）。
         * 对齐 Flutter _buildStatsPreview；速度 = 引擎实际速度 + 状态速度增减。 */
        val myStatsPreview: List<Pair<String, Int>> = emptyList(),
        /** 敌方选中精灵六维实际数值预览（同上）。 */
        val enemyStatsPreview: List<Pair<String, Int>> = emptyList(),
        /** 我方身上星陨印记被引爆（由敌方引爆；0 层 = null 不触发）。 */
        val myStarfall: StarfallOutcome? = null,
        /** 敌方身上星陨印记被引爆（由我方引爆；0 层 = null 不触发）。 */
        val enemyStarfall: StarfallOutcome? = null,
        val error: String? = null,
        /** 一次性提示消息（Snackbar 显示后调用 clearMessage 清空，对齐 TeamEditViewModel.blockMessage）。 */
        val message: String? = null,
        // ── 技能池浮层状态 ──
        /** 当前编辑方（0=我方，1=敌方）；null = 浮层关闭。目标为该方当前选中槽位。 */
        val skillPanelSide: Int? = null,
        /** 技能池候选技能（skillsForFormWithMethod 返回，含 learnMethod/learnLevel）。 */
        val skillPool: List<Skill> = emptyList(),
        /** 技能选择器分类方式（2026-10-04 用户设置；技能池浮层 SkillPoolSheet 消费）。 */
        val skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
        /** 技能详情浮窗当前展示的技能；null = 未展示。
         * 与技能池浮层**并存**（有意偏离 Flutter：参考端 `_openSkillPanel` 打开池时会清除详情）。 */
        val skillDetailSkill: Skill? = null,
        // ── 从阵容导入状态 ──
        /** 已保存队伍列表（导入弹窗数据源）。 */
        val savedTeams: List<Team> = emptyList(),
        /** 是否显示「从阵容导入」弹窗。 */
        val showTeamLoadDialog: Boolean = false,
        /** 队伍导入目标方（0=我方，1=敌方）；null = 未在导入中。对齐 Flutter 双方各自从阵容导入。 */
        val teamLoadSide: Int? = null,
        // ── 「选择已有精灵配置」弹层状态（对齐 Flutter PetBuildSelectionDialog 流程）──
        /** 已保存精灵配置列表（选择弹层数据源）。 */
        val savedBuilds: List<PetBuild> = emptyList(),
        /** 是否显示配置选择弹层（叠加在 PetSelectSheet 之上，关闭后回到精灵选择）。 */
        val showBuildPicker: Boolean = false,
        /** 配置加载目标方（0=我方，1=敌方）。 */
        val buildPickerSide: Int = 0,
        /** 配置加载目标槽位（0-5）。 */
        val buildPickerSlotIndex: Int = 0,
        // ── 档位与培养（2026-10-25 公式 v2）──
        /** 计算器档位：SIMPLE 简化版（60级/5星 PVP 口径）/ PROFESSIONAL 专业版。 */
        val calcMode: DamageCalcMode = DamageCalcMode.SIMPLE,
        /** 专业版我方培养参数（等级/突破星级；简化版忽略）。 */
        val myCultivation: CultivationParams = CultivationParams(),
        /** 专业版敌方培养参数。 */
        val enemyCultivation: CultivationParams = CultivationParams(),
        /** PVE 野怪性格推算结果（专业版；null = 未推算或 wasm/FFI 不可用）。 */
        val pveResult: PveNatureResult? = null,
        /** 已录 PVE 观测（序列化 JSON 串；B25 · ADR-238 波3 自 Section 本地态上收）。 */
        val pveObservations: List<String> = emptyList(),
        /**
         * 野怪类型（ADR-311 · B49）：`普通` = 普通野怪（走 inferWildNature）；
         * `常规/污染/奇异/异色` = 奇遇壳子（走 inferShellNature，生命由形态决定，无生命倍率）。
         */
        val pveShellKind: String = "普通",
        /**
         * 实机确认的真性格（ADR-311 §2.5 真值标签）：`null` = 盲样本。
         *
         * 只**记录**、绝不回灌推断（用户 2026-11-07 确认口径）；初始必为空——
         * 不从推算结果预填，否则用户直接接受建议值，标签会变成「永远正确」的假标签。
         */
        val pveActualNature: PveActualNature? = null,
        /** 标签是在看到推算结果之后才填的 ⇒ 可能被建议值锚定，下游须降权。 */
        val pveLabelAnchored: Boolean = false,
        /**
         * 专业版「直接威力」参数（2026-11-05 重构）：
         * 开启后不依赖已学技能，直接用威力 / 分类 / 系别 / 连击参与计算。
         */
        val directPower: DirectPowerSpec = DirectPowerSpec(),
        /** 星陨印记是否计入总伤与分享（false = 第 6 步整行移除）。 */
        val starfallIncluded: Boolean = true,
        // ── ADR-383：战斗内状态（我方选中「圣龙的心愿」形态时生效）──
        /**
         * 入场前己方 3 耗技能次数（计算器 what-if 输入）。
         *
         * 对局中由引擎/协议自动计数，**不**用这个字段；这里只是静态计算器的假设值。
         */
        val battleCost3: Int = 0,
        /** 是否已使用进化之力（首领化）；用户 2026-11-22 拍板计算器默认开。 */
        val battleTransformed: Boolean = true,
        /**
         * 引擎 `wish_guardian_preview` 直出（入场等级 / 守护升级 / 物攻乘区 / 封顶 / <80 警示）。
         *
         * `null` = 非阿布家族或核心未就绪 ⇒ 不展示 chip、不伪造数字（L1-019）。
         */
        val battlePreview: BattlePreviewState? = null,
    )

    /** 计算器档位（2026-10-25 公式 v2）。 */
    enum class DamageCalcMode { SIMPLE, PROFESSIONAL }

    /**
     * 战斗内状态派生值（ADR-383：Rust `wish_guardian_preview` 直出）。
     *
     * UI 只展示这些字段，**禁止**在 Kotlin 里重算公式（L1-018：规则常量唯一真相源 = 引擎）。
     */
    data class BattlePreviewState(
        /** 入场等级 = clamp(当前等级 + 2×3耗次数, 1, 99)。 */
        val entryLevel: Int,
        /** 守护升级数 = 入场等级 − 静态等级（首领化后才给物攻加成）。 */
        val gainedLevels: Int,
        /** 守护物攻乘区（1.0 = 无加成）。 */
        val attackMultiplier: Double,
        /** 已达战斗内等级上限 99（继续加次数不再增长）。 */
        val capped: Boolean,
        /** 入场 <80 ⇒ 受到伤害 +30%（心愿/守护同阈，首领化不解除）。 */
        val fragileBelow80: Boolean,
    )

    /** 专业版培养参数（等级 1~60 + 突破星级 0~8 + 成长等级 0~80；三轴互相独立，星级无等级门槛）。 */
    data class CultivationParams(
        val level: Int = 60,
        val stage: Int = 5,
        val growthLevel: Int = 50,
    )

    /**
     * 专业版「直接威力」参数。
     *
     * 语义：enabled=true 时不消费槽位已学技能，改用本结构合成一条 [Skill] 送入引擎
     * （引擎口径不变，仍走 calculateDamage；本类只负责描述玩家手填的威力/连击）。
     * hits 只影响展示（总伤 = 单段 × 段数），引擎单次调用即单段伤害。
     */
    data class DirectPowerSpec(
        val enabled: Boolean = false,
        val power: Int = 120,
        val hits: Int = 1,
        /** 系别英文名（fire / water / …，与 Rust ElementType 对齐）。 */
        val type: String = "fire",
        /** physical / magical。 */
        val category: String = "physical",
    ) {
        /** 合成技能（id = -1 表示非技能库条目；不参与技能池/持久化）。 */
        fun toSkill(): Skill = Skill(
            id = -1,
            name = "直接威力",
            power = power,
            type = type,
            category = category,
            priority = 0,
            cost = 0,
            maxHits = hits,
        )
    }

    /** PVE 野怪性格推算：单性格判定行。 */
    data class PveNatureVerdictRow(
        /** 增益维（snake_case；null = 中性兜底档，游戏内不存在）。 */
        val increased: String?,
        /** 减益维。 */
        val decreased: String?,
        val compatible: Boolean,
        /** 排除依据观测下标（兼容时 null）。 */
        val excludedBy: Int?,
    )

    /** PVE 野怪性格推算结果。 */
    data class PveNatureResult(
        val verdicts: List<PveNatureVerdictRow>,
        /** 矛盾观测自解释（空 = 无矛盾）。 */
        val diagnostics: List<String>,
        /** 尚未约束的维度（snake_case）。 */
        val unconstrained: List<String>,
        /**
         * 显式不支持项（壳子路径恒含速度维；ADR-311）。禁止当作「该维无约束」。
         */
        val unsupported: List<String> = emptyList(),
        /**
         * 输入非法原因（壳子路径；非空时 verdicts 为空，禁止解读为「全部性格被排除」）。
         */
        val inputError: String? = null,
    )

    /**
     * 实机确认的真性格（snake_case 维名，与 Rust DTO 同）。
     *
     * [source]：`in_game` = 游戏内真的看到（唯一可信档）/ `user_guess` = 用户判断（弱标签）。
     */
    data class PveActualNature(
        val increased: String?,
        val decreased: String?,
        val source: String = "in_game",
    )

    private val _uiState = MutableStateFlow(UiState())

    init {
        // ADR-311 · B49-b：进入计算器即补传本地积压的样本（未登录/未同意则自然不发）。
        flushPveSamples()
        // 技能选择器分类方式（2026-10-04 用户设置；DataStore 变化即时反映到技能池浮层）。
        viewModelScope.launch {
            SettingsDataStore.skillGroupModeFlow(application).collect { stored ->
                _uiState.value = _uiState.value.copy(skillGroupMode = SkillGroupMode.fromStored(stored))
            }
        }
        // 计算器档位（2026-10-25 公式 v2；DataStore 本地记忆 + 云同步批 3.5 接线）。
        viewModelScope.launch {
            SettingsDataStore.damageCalcModeFlow(application).collect { stored ->
                _uiState.value = _uiState.value.copy(
                    calcMode = if (stored == "professional") DamageCalcMode.PROFESSIONAL else DamageCalcMode.SIMPLE,
                )
            }
        }
        // 云拉取 + LWW 合并（一次性；未登录/离线静默跳过）
        viewModelScope.launch { syncDamageCalcModeOnce() }
        // 培养域规则常量（L1-018：星级上限/成长上限唯一真源 = Rust Core，禁止本地硬编码）。
        viewModelScope.launch(Dispatchers.Default) {
            try {
                val rules = org.json.JSONObject(cultivationRulesJson())
                maxBreakthroughStage = rules.getInt("max_breakthrough_stage")
                maxGrowthLevel = rules.getInt("max_growth_level")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[DamageCalcViewModel] cultivationRulesJson 解析失败，星级/成长上限回退 10 星 / 100", e)
            }
        }
    }

    // 回退值必须与 Rust 真源同值（core/damage-core/src/cultivation.rs: MAX_BREAKTHROUGH_STAGE=10 /
    // MAX_GROWTH_LEVEL=100）。这两个字段是普通 @Volatile var（非 Compose State），异步到达**不会**触发重组，
    // 若回退值落后于真源，规则到达前渲染的星级下拉会少项且不会自愈（检查表 D-11）。
    /** 突破星级上限（Rust 真源加载；加载完成前回退 10 = 真源默认值）。 */
    @Volatile
    var maxBreakthroughStage: Int = 10
        private set

    /** 成长等级上限（Rust 真源加载；加载完成前回退 100 = 真源默认值）。 */
    @Volatile
    var maxGrowthLevel: Int = 100
        private set

    /** PVE 面板：某精灵的技能池（去重；供野怪/我方技能选择，攻击技过滤在面板内）。 */
    suspend fun skillsForPet(petId: String): List<Skill> =
        petRepository.skillsForFormWithMethod(petId).distinctBy { it.id }

    // ── 档位与培养（2026-10-25 公式 v2）──

    /** 切换档位：DataStore 本地记忆（含时间戳）+ 云推送（fire-and-forget）+ 触发重算。 */
    fun setCalcMode(mode: DamageCalcMode) {
        if (_uiState.value.calcMode == mode) return
        val stored = if (mode == DamageCalcMode.PROFESSIONAL) "professional" else "simple"
        _uiState.value = _uiState.value.copy(calcMode = mode)
        viewModelScope.launch {
            SettingsDataStore.setDamageCalcMode(application, stored)
            pushDamageCalcMode(stored)
        }
        compute()
    }

    /** 云推送档位（fire-and-forget：失败静默——本地已是真相，下次 boot 拉取兜底对齐）。 */
    private suspend fun pushDamageCalcMode(stored: String) {
        try {
            val body = org.json.JSONObject().apply {
                put("preferences", org.json.JSONObject().put("damage_calc_mode", stored))
            }
            // ADR-386 D3：改走合并补丁（PATCH）——只覆盖 damage_calc_mode，不清其他偏好键。
            // 原实现是 POST，而服务端该端点只接受 GET/PUT/PATCH，实际一直 405 静默失败。
            authRepository.authedPatch(ServerConfig.UI_PREFERENCES, body.toString())
        } catch (e: Exception) {
            Log.d("LoyShowdown", "[DamageCalcViewModel.pushDamageCalcMode] 推送跳过（未登录/离线）: ${e.message}")
        }
    }

    /** boot 云拉取 + LWW 合并：远端较新 → 应用远端（时间戳取远端值）；本地较新 → 推送本地。 */
    private suspend fun syncDamageCalcModeOnce() {
        try {
            val remote = authRepository.authedGet(ServerConfig.UI_PREFERENCES)
            val prefs = remote.getAsJsonObject("preferences") ?: return
            val remoteMode = if (prefs.get("damage_calc_mode")?.asString == "professional") "professional" else "simple"
            val remoteTs = runCatching {
                java.time.Instant.parse(remote.get("updated_at").asString).toEpochMilli()
            }.getOrDefault(0L)
            val localTs = SettingsDataStore.damageCalcModeTsFlow(application).first()
            if (remoteTs > localTs) {
                SettingsDataStore.applyRemoteDamageCalcMode(application, remoteMode, remoteTs)
            } else if (localTs > remoteTs) {
                pushDamageCalcMode(
                    if (SettingsDataStore.damageCalcModeFlow(application).first() == "professional") "professional" else "simple",
                )
            }
        } catch (e: Exception) {
            Log.d("LoyShowdown", "[DamageCalcViewModel.syncDamageCalcModeOnce] 拉取跳过（未登录/离线）: ${e.message}")
        }
    }

    /** 专业版「直接威力」：整体替换参数并重算（UI 单入口，避免多次 setter 抖动）。 */
    fun setDirectPower(spec: DirectPowerSpec) {
        if (_uiState.value.directPower == spec) return
        _uiState.value = _uiState.value.copy(directPower = spec)
        compute()
    }

    /** 星陨是否计入总伤 / 分享（纯展示 gating；层数仍由 [setEnemyStarfallStacks] 驱动）。 */
    fun setStarfallIncluded(included: Boolean) {
        if (_uiState.value.starfallIncluded == included) return
        _uiState.value = _uiState.value.copy(starfallIncluded = included)
    }

    /** VS 换边：攻防互换（槽位 / 选中下标 / 状态增减 / 培养参数成对交换后重算）。 */
    fun swapSides() {
        val s = _uiState.value
        _uiState.value = s.copy(
            mySlots = s.enemySlots,
            enemySlots = s.mySlots,
            selectedMyIndex = s.selectedEnemyIndex,
            selectedEnemyIndex = s.selectedMyIndex,
            myStatus = s.enemyStatus,
            enemyStatus = s.myStatus,
            myCultivation = s.enemyCultivation,
            enemyCultivation = s.myCultivation,
        )
        compute()
    }

    /** 专业版：设置某侧等级（1~60；**不影响星级**——星级与等级完全解耦，1 级也能满星）。 */
    fun setSideLevel(side: Int, level: Int) {
        val clamped = level.coerceIn(1, 60)
        val cur = _uiState.value
        _uiState.value = cur.copy(
            myCultivation = if (side == 0) cur.myCultivation.copy(level = clamped) else cur.myCultivation,
            enemyCultivation = if (side == 1) cur.enemyCultivation.copy(level = clamped) else cur.enemyCultivation,
        )
        compute()
    }

    /**
     * ADR-383：计算器「战斗内状态」——入场前己方 3 耗技能次数（0~25）。
     *
     * 仅静态计算器的 what-if 输入；真实对局由引擎按协议自动计数，不经过本入口。
     */
    fun setBattleCost3(value: Int) {
        val clamped = value.coerceIn(0, 25)
        if (_uiState.value.battleCost3 == clamped) return
        _uiState.value = _uiState.value.copy(battleCost3 = clamped)
        compute()
    }

    /** ADR-383：是否已使用进化之力（首领化）——切换后重算物攻乘区。 */
    fun setBattleTransformed(value: Boolean) {
        if (_uiState.value.battleTransformed == value) return
        _uiState.value = _uiState.value.copy(battleTransformed = value)
        compute()
    }

    /** 专业版：设置某侧成长等级（下限 10×星级，上限 +20 微调并封顶 maxGrowthLevel）。 */
    fun setSideGrowth(side: Int, growthLevel: Int) {
        val cur = _uiState.value
        fun clamp(p: CultivationParams): CultivationParams =
            p.copy(growthLevel = growthLevel.coerceIn(10 * p.stage, minOf(10 * p.stage + 20, maxGrowthLevel)))
        _uiState.value = cur.copy(
            myCultivation = if (side == 0) clamp(cur.myCultivation) else cur.myCultivation,
            enemyCultivation = if (side == 1) clamp(cur.enemyCultivation) else cur.enemyCultivation,
        )
        compute()
    }

    /** 专业版：设置某侧突破星级（0~maxBreakthroughStage，与等级无关）。 */
    fun setSideStage(side: Int, stage: Int) {
        val cur = _uiState.value
        fun clamp(params: CultivationParams): CultivationParams {
            val st = stage.coerceIn(0, maxBreakthroughStage)
            return params.copy(stage = st, growthLevel = maxOf(params.growthLevel, 10 * st))
        }
        _uiState.value = cur.copy(
            myCultivation = if (side == 0) clamp(cur.myCultivation) else cur.myCultivation,
            enemyCultivation = if (side == 1) clamp(cur.enemyCultivation) else cur.enemyCultivation,
        )
        compute()
    }

    /**
     * PVE 野怪性格推算（专业版；逻辑真源 = Rust damage-core inferWildNature，
     * 本层只组 JSON 入参 + 解析出参，L1-003）。
     *
     * [inputJson] 与 wasm PveInferenceInputDto 同形：
     * `{wild_base:{…}, wild_level, observations:[{kind,…}]}`。
     *
     * B25 · ADR-238 波3 起 UI 不再直调本函数（观测录入走 [addPveObservation] +
     * [submitPveInference]）；保留 public 供诊断脚本/单测注入输入。
     */
    fun runPveInference(inputJson: String) {
        viewModelScope.launch {
            val result = withContext(Dispatchers.Default) {
                try {
                    val out = org.json.JSONObject(inferWildNature(inputJson))
                    if (out.has("error")) {
                        Log.w("LoyShowdown", "[DamageCalcViewModel.inferWildNature] FFI 错误: ${out.optString("error")}")
                        null
                    } else {
                        val verdicts = out.getJSONArray("verdicts").let { arr ->
                            (0 until arr.length()).map { i ->
                                val v = arr.getJSONObject(i)
                                val nature = v.getJSONObject("nature")
                                PveNatureVerdictRow(
                                    increased = if (nature.isNull("increased")) null else nature.optString("increased"),
                                    decreased = if (nature.isNull("decreased")) null else nature.optString("decreased"),
                                    compatible = v.getBoolean("compatible"),
                                    excludedBy = if (v.isNull("excluded_by")) null else v.getInt("excluded_by"),
                                )
                            }
                        }
                        PveNatureResult(
                            verdicts = verdicts,
                            diagnostics = out.getJSONArray("observation_diagnostics").let { arr ->
                                (0 until arr.length()).map { arr.getString(it) }
                            },
                            unconstrained = out.getJSONArray("unconstrained_stats").let { arr ->
                                (0 until arr.length()).map { arr.getString(it) }
                            },
                        )
                    }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[DamageCalcViewModel.inferWildNature] 解析失败", e)
                    null
                }
            }
            _uiState.value = _uiState.value.copy(pveResult = result)
        }
    }

    // ── PVE 观测录入（B25 · ADR-238 波3：FFI 直调与观测组装自 UI 下沉，L1-003）──
    // 原 PveNatureInferenceSection 在 Composable 内直调 uniffi getTypeEffectiveness 并组装
    // 观测 JSON；现下沉本层，UI 只传原始输入（表单草稿态仍留 UI，业务语义归 VM）。

    /** 已录观测（序列化 JSON 串，UI 只按 index 渲染 chips，不解析内容）。 */
    fun addPveObservation(observationJson: String) {
        _uiState.value = _uiState.value.copy(
            pveObservations = _uiState.value.pveObservations + observationJson,
        )
    }

    /** 移除观测并重推（UI chips 点击）。 */
    fun removePveObservation(index: Int, wild: PetForm?, wildLevel: Int) {
        val next = _uiState.value.pveObservations.filterIndexed { i, _ -> i != index }
        _uiState.value = _uiState.value.copy(pveObservations = next)
        if (wild != null) submitPveInference(wild, wildLevel)
    }

    /**
     * 组装观测输入并推算：`{wild_base:{…}, wild_level, observations:[…]}`（与 wasm
     * PveInferenceInputDto 同形）。观测空表也允许提交（清空观测后回到空态提示）。
     */
    fun submitPveInference(wild: PetForm, wildLevel: Int) {
        val base = org.json.JSONObject().apply {
            put("hp", wild.hp); put("attack", wild.attack); put("magic_attack", wild.magicAttack)
            put("defense", wild.defense); put("magic_defense", wild.magicDefense); put("speed", wild.speed)
        }
        val obs = org.json.JSONArray()
        _uiState.value.pveObservations.forEach { obs.put(org.json.JSONObject(it)) }
        val shellKind = _uiState.value.pveShellKind
        // ADR-311：点「推算」= 唯一采样触发点（此处即用户动作，观测已填完）
        recordPveSample(wild, wildLevel, _uiState.value.pveActualNature)
        if (shellKind != SHELL_KIND_PLAIN) {
            // ADR-311 / B49：奇遇壳子走独立入口（无个体/无成长/性格恒 ±10%，
            // 生命由形态决定 ⇒ 不传 wild_hp_multiplier）。
            val input = org.json.JSONObject().apply {
                put("wild_base", base)
                put("wild_level", wildLevel)
                put("shell_kind", shellKind)
                put("observations", obs)
            }.toString()
            runShellInference(input)
            return
        }
        val input = org.json.JSONObject().apply {
            put("wild_base", base)
            put("wild_level", wildLevel)
            put("observations", obs)
        }.toString()
        runPveInference(input)
    }

    /** 切换野怪类型；已有观测时立即按新口径重算（与 Web 一致：选择本身即是动作）。 */
    fun setPveShellKind(kind: String, wild: PetForm?, wildLevel: Int) {
        _uiState.value = _uiState.value.copy(pveShellKind = kind)
        if (wild != null) submitPveInference(wild, wildLevel)
    }

    /**
     * 设「实机确认的真性格」（ADR-311 §2.5 真值标签）。
     *
     * 三条不变量：
     * 1. **只记录，绝不回灌推断**——不进 observations、不触发重算；
     * 2. 已有推算结果时才标 `anchored`（看过建议值才填 ⇒ 下游降权）；
     * 3. 填/改后**另记一条样本**（`input_uid` 相同、`sample_uid` 不同），不覆盖盲样本。
     */
    fun setPveActualNature(nature: PveActualNature?, wild: PetForm?, wildLevel: Int) {
        val anchored = nature != null && _uiState.value.pveResult != null
        _uiState.value = _uiState.value.copy(
            pveActualNature = nature,
            pveLabelAnchored = _uiState.value.pveLabelAnchored || anchored,
        )
        if (nature != null && wild != null) {
            recordPveSample(wild, wildLevel, nature)
        }
    }

    /**
     * 记一条推算样本（ADR-311 · B49-b）：本地必存 + 后台上报。
     *
     * 只采**用户实测值**（观测 JSON 已由 UI 填好）；引擎预测的每回合伤害不写入
     * （Android 侧本来就不显示预测值——壳子 DTO 不含它）。
     * [label] 只记录、绝不回灌推断。
     */
    private fun recordPveSample(wild: PetForm, wildLevel: Int, label: PveActualNature?) {
        val shellKind = _uiState.value.pveShellKind
        val isShell = shellKind != SHELL_KIND_PLAIN
        val obs = org.json.JSONArray()
        _uiState.value.pveObservations.forEach { obs.put(org.json.JSONObject(it)) }
        val base = org.json.JSONObject().apply {
            put("hp", wild.hp); put("attack", wild.attack); put("magic_attack", wild.magicAttack)
            put("defense", wild.defense); put("magic_defense", wild.magicDefense); put("speed", wild.speed)
        }
        // 缺项显式登记：Android 的 PVE 表单把面板值留在 UI 草稿态，未上收到 VM。
        // 观测里已带 our_offensive_stat / our_defensive_stat，标定够用；这里如实登记缺口。
        val gaps = org.json.JSONArray()
        gaps.put("我方六维个体未在 Android 侧上报（面板值仅在 UI 草稿态）")
        gaps.put("蓄力类技能的威力口径未知")
        val payload = org.json.JSONObject().apply {
            put("schema", "pve_nature_sample/v1")
            put("source", if (isShell) "shell" else "wild")
            put("shell_kind", if (isShell) shellKind else "")
            put("wild", org.json.JSONObject().apply {
                put("base", base)
                put("level", wildLevel)
                put("hp_multiplier", 1)
            })
            put("my", org.json.JSONObject().apply {
                put("family_id", org.json.JSONObject.NULL)
                put("form_index", 0)
                put("level", 0)
                put("stage", 0)
                put("growth", 0)
                put("nature_name", org.json.JSONObject.NULL)
                put("raw_ivs", org.json.JSONObject())
                put("source", org.json.JSONObject.NULL)
            })
            put("observations", obs)
            put("gaps", gaps)
            if (label != null) {
                put("label", org.json.JSONObject().apply {
                    put("increased", label.increased ?: org.json.JSONObject.NULL)
                    put("decreased", label.decreased ?: org.json.JSONObject.NULL)
                    put("source", label.source)
                    put("filled_after_inference", _uiState.value.pveLabelAnchored)
                })
            } else {
                put("label", org.json.JSONObject.NULL)
            }
        }
        viewModelScope.launch {
            runCatching { pveSampleRepository.record(com.google.gson.JsonParser.parseString(payload.toString()).asJsonObject) }
                .onFailure { Log.w("LoyShowdown", "[PveSample] 记录失败", it) }
        }
    }

    /** 启动/进入计算器时补传队列（失败不阻断）。 */
    fun flushPveSamples() {
        viewModelScope.launch { runCatching { pveSampleRepository.flush() } }
    }

    /**
     * 奇遇壳子性格推算（ADR-311；逻辑真源 = Rust `damage_core::shell_inference`）。
     *
     * 与 [runPveInference] 的差异：
     * - 出参**没有** `per_stat_raw_ivs`（壳子无个体概念）；
     * - 多 `unsupported`（速度维等显式不支持）与 `input_error`（输入非法）；
     * - 🔴 **不含任何预测伤害**（Rust DTO 刻意不给）⇒ 本层也拿不到，无法显示。
     */
    fun runShellInference(inputJson: String) {
        viewModelScope.launch {
            val result = withContext(Dispatchers.Default) {
                try {
                    val out = org.json.JSONObject(inferShellNature(inputJson))
                    if (out.has("error")) {
                        Log.w("LoyShowdown", "[DamageCalcViewModel.inferShellNature] FFI 错误: ${out.optString("error")}")
                        null
                    } else {
                        val verdicts = out.getJSONArray("verdicts").let { arr ->
                            (0 until arr.length()).map { i ->
                                val v = arr.getJSONObject(i)
                                val nature = v.getJSONObject("nature")
                                PveNatureVerdictRow(
                                    increased = if (nature.isNull("increased")) null else nature.optString("increased"),
                                    decreased = if (nature.isNull("decreased")) null else nature.optString("decreased"),
                                    compatible = v.getBoolean("compatible"),
                                    excludedBy = if (v.isNull("excluded_by")) null else v.getInt("excluded_by"),
                                )
                            }
                        }
                        PveNatureResult(
                            verdicts = verdicts,
                            diagnostics = out.optJSONArray("observation_diagnostics")?.let { arr ->
                                (0 until arr.length()).map { arr.getString(it) }
                            } ?: emptyList(),
                            unconstrained = out.optJSONArray("unconstrained_stats")?.let { arr ->
                                (0 until arr.length()).map { arr.getString(it) }
                            } ?: emptyList(),
                            unsupported = out.optJSONArray("unsupported")?.let { arr ->
                                (0 until arr.length()).map { arr.getString(it) }
                            } ?: emptyList(),
                            inputError = if (out.isNull("input_error")) null else out.optString("input_error"),
                        )
                    }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[DamageCalcViewModel.inferShellNature] 解析失败", e)
                    null
                }
            }
            _uiState.value = _uiState.value.copy(pveResult = result)
        }
    }


    /** 观测①：我方打野怪（克制倍率经 FFI 在本层求取）。 */
    fun buildOurSkillDamageObservation(
        ourLevel: Int,
        offensiveStat: Int,
        skill: Skill,
        sameType: Boolean,
        defender: PetForm?,
        observedDamage: Int,
    ): String = org.json.JSONObject().apply {
        put("kind", "our_skill_damage")
        put("our_level", ourLevel)
        put("our_offensive_stat", offensiveStat)
        put("skill", skillJsonOf(skill, sameType, typeModOf(skill.type, defender)))
        put("observed_damage", observedDamage)
    }.toString()

    /** 观测②：野怪打我方。 */
    fun buildWildSkillDamageObservation(
        ourDefensiveStat: Int,
        skill: Skill,
        sameType: Boolean,
        defender: PetForm?,
        observedDamage: Int,
    ): String = org.json.JSONObject().apply {
        put("kind", "wild_skill_damage")
        put("our_defensive_stat", ourDefensiveStat)
        put("skill", skillJsonOf(skill, sameType, typeModOf(skill.type, defender)))
        put("observed_damage", observedDamage)
    }.toString()

    /** 观测③：先手序（ordering = enemy_first / our_first）。 */
    fun buildSpeedOrderingObservation(ourSpeed: Int, ordering: String): String =
        org.json.JSONObject().apply {
            put("kind", "speed_ordering")
            put("our_speed", ourSpeed)
            put("ordering", ordering)
        }.toString()

    /** 观测④：野怪总血量。 */
    fun buildWildHpObservation(observedHp: Int): String =
        org.json.JSONObject().apply {
            put("kind", "wild_hp_total")
            put("observed_hp", observedHp)
        }.toString()

    /** 技能观测子对象（威力/分类/同属性/克制倍率）。 */
    private fun skillJsonOf(skill: Skill, sameType: Boolean, typeModifier: Double): org.json.JSONObject =
        org.json.JSONObject().apply {
            put("name", skill.name)
            put("power", skill.power)
            put("category", if (skill.category == "magical") "magical" else "physical")
            put("same_type", sameType)
            put("type_modifier", typeModifier)
        }

    /**
     * 克制倍率（攻击技属性 vs 防守方属性组；克制加法 / 抵抗乘法，与主计算区同口径）。
     * FFI 单点取单对倍率（uniffi getTypeEffectiveness），合成语义收敛
     * [TypeEffectiveness.combine]（B50-4，对齐 boundary-common::type_multiplier）。
     */
    private fun typeModOf(skillType: String, def: PetForm?): Double {
        val types = listOfNotNull(def?.primaryType, def?.secondaryType)
        return TypeEffectiveness.combine(*types.map { getTypeEffectiveness(skillType, it) }.toDoubleArray())
    }

    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 重算任务守卫：连续输入/操作（敲数字、切精灵、改 IV）时取消旧任务，仅保留最新结果（防抖 + 防堆积）。 */
    private var computeJob: Job? = null

    /**
     * 常用血脉候选（对齐 Flutter TypeBloodline 系别血脉 + LeaderBloodline）。
     *
     * 数据源：数据层 [bloodIdToBloodlineName]（1..19 的合法中文名，单一真相源；
     * 1 = 普通系血脉，见 proto PBT_COMMON，含 6→「地系血脉」）。
     * 游戏不存在「无血脉」：空 = 未设置，按精灵首个系别兜底（2026-11-20 用户口径）。
     * [TODO-血脉计算] Rust damage-core 无血脉参数。
     */
    val bloodlineOptions: List<String> =
        (1..19).mapNotNull { bloodIdToBloodlineName(it) }

    /** 初始化：加载全部精灵、已保存队伍并填充双方 6 槽默认精灵。 */
    fun initialize() {
        Log.i("LoyShowdown", "[DamageCalcViewModel.initialize] 开始初始化")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)
            val t0 = System.currentTimeMillis()
            try {
                petRepository.initialize()
                Log.d("LoyShowdown", "[DamageCalcViewModel.initialize] petRepository 就绪: ${System.currentTimeMillis() - t0}ms")
                teamRepository.initialize()
                val pets = petRepository.getAllPets()
                val teams = teamRepository.loadAllTeams()
                Log.d("LoyShowdown", "[DamageCalcViewModel.initialize] 精灵加载完成: count=${pets.size}, teams=${teams.size}, 耗时=${System.currentTimeMillis() - t0}ms")
                if (pets.isEmpty()) {
                    Log.w("LoyShowdown", "[DamageCalcViewModel.initialize] 精灵列表为空（getAllPets 返回 0）")
                    _uiState.value = UiState(isLoading = false, savedTeams = teams)
                    return@launch
                }
                // 默认填充双方各 6 槽：早停收集，避免对全部 594 只逐一查技能导致加载慢。
                // 我方取攻击技能可用的前 6；敌方跳过我方已选再早停取 6 只。
                val myIds = mutableSetOf<String>()
                val myPets = mutableListOf<PetForm>()
                for (pet in pets) {
                    if (myPets.size >= 6) break
                    if (pet.attackSkillsCount(petRepository) > 0) {
                        myPets.add(pet)
                        myIds.add(pet.id)
                    }
                }
                val mySlots = buildSlots(myPets)
                val enemyPets = mutableListOf<PetForm>()
                for (pet in pets) {
                    if (enemyPets.size >= 6) break
                    if (pet.id !in myIds && pet.attackSkillsCount(petRepository) > 0) {
                        enemyPets.add(pet)
                    }
                }
                val enemySlots = buildSlots(enemyPets)
                Log.d("LoyShowdown", "[DamageCalcViewModel.initialize] 默认槽位: my=${mySlots.count { it.pet != null }}, enemy=${enemySlots.count { it.pet != null }}, 耗时=${System.currentTimeMillis() - t0}ms")
                _uiState.value = UiState(
                    isLoading = false,
                    pets = pets,
                    mySlots = mySlots,
                    enemySlots = enemySlots,
                    savedTeams = teams,
                )
                compute()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[DamageCalcViewModel.initialize] 初始化异常: ${e.message}", e)
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = "初始化失败：${e.message}",
                )
            }
        }
    }

    /** 构建槽位列表：每只精灵取前 4 攻击技能（默认配置，可经技能池手选手动替换）。 */
    private suspend fun buildSlots(pets: List<PetForm>): List<FighterSlot> {
        val slots = mutableListOf<FighterSlot>()
        pets.take(6).forEach { pet ->
            val skills = petRepository.skillsForForm(pet.id)
                .filter { it.isAttackSkill() }
                .distinctBy { it.name }
                .take(4)
            slots += FighterSlot(pet = pet, skills = skills, bloodline = defaultBloodlineName(pet))
        }
        while (slots.size < 6) slots += FighterSlot()
        return slots
    }

    /** 选择我方槽位精灵（新精灵出战：技能/血脉/性格/IV 重置为默认，该侧状态归零，对齐 Flutter loadFromPet + resetStatusChanges）。 */
    fun selectMySlot(index: Int, uid: String) {
        viewModelScope.launch {
            val pet = _uiState.value.pets.firstOrNull { it.id == uid } ?: return@launch
            val skills = petRepository.skillsForForm(pet.id)
                .filter { it.isAttackSkill() }
                .distinctBy { it.name }
                .take(4)
            val slots = _uiState.value.mySlots.toMutableList()
            slots[index] = FighterSlot(pet = pet, skills = skills, bloodline = defaultBloodlineName(pet))
            _uiState.value = _uiState.value.copy(
                mySlots = slots,
                selectedMyIndex = index,
                myStatus = StatusModifiers(),
            )
            compute()
        }
    }

    /** 选择敌方槽位精灵（同上，重置该槽配置与该侧状态）。 */
    fun selectEnemySlot(index: Int, uid: String) {
        viewModelScope.launch {
            val pet = _uiState.value.pets.firstOrNull { it.id == uid } ?: return@launch
            val skills = petRepository.skillsForForm(pet.id)
                .filter { it.isAttackSkill() }
                .distinctBy { it.name }
                .take(4)
            val slots = _uiState.value.enemySlots.toMutableList()
            slots[index] = FighterSlot(pet = pet, skills = skills, bloodline = defaultBloodlineName(pet))
            _uiState.value = _uiState.value.copy(
                enemySlots = slots,
                selectedEnemyIndex = index,
                enemyStatus = StatusModifiers(),
            )
            compute()
        }
    }

    /**
     * 切换选中槽位精灵形态（对齐 Flutter 形态下拉）。
     *
     * 仅替换 pet（种族值随形态变化），保留已选手牌技能/血脉/性格/IV
     * （技能为全局技能池对象，跨形态可用；Flutter 端切换形态同样保留技能槽）。
     */
    fun changeSlotForm(side: Int, formUid: String) {
        val state = _uiState.value
        val pet = state.pets.firstOrNull { it.id == formUid } ?: return
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(slotIndex) ?: return
        if (slot.pet?.id == formUid) return
        slots[slotIndex] = slot.copy(
            pet = pet,
            // 形态切换保留已配血脉；空血脉按新形态首个系别兜底（游戏不存在无血脉）
            bloodline = slot.bloodline ?: defaultBloodlineName(pet),
        )
        _uiState.value = if (side == 0) state.copy(mySlots = slots) else state.copy(enemySlots = slots)
        compute()
    }

    /**
     * 同一精灵的候选形态（同家族 + 同名 + 不同形态 id，对齐 Flutter Pet.forms）。
     *
     * 种子库无 alternateForms 字段，用 familyId + petName 推导；无候选返回空列表。
     */
    fun alternateForms(pet: PetForm): List<PetForm> =
        _uiState.value.pets.filter {
            it.id != pet.id && it.familyId == pet.familyId && it.petName == pet.petName
        }

    fun setSelectedMyIndex(index: Int) {
        _uiState.value = _uiState.value.copy(selectedMyIndex = index.coerceIn(0, 5))
        compute()
    }

    fun setSelectedEnemyIndex(index: Int) {
        _uiState.value = _uiState.value.copy(selectedEnemyIndex = index.coerceIn(0, 5))
        compute()
    }

    /** 我方选中精灵 IV（写入槽位，对齐 Flutter per-slot IV）。 */
    fun setAttackerIv(statIndex: Int, userView: Int) {
        applyIv(statIndex, userView, side = 0)
    }

    /** 敌方选中精灵 IV（写入槽位）。 */
    fun setDefenderIv(statIndex: Int, userView: Int) {
        applyIv(statIndex, userView, side = 1)
    }

    fun setAttackerNature(nature: String) {
        setSlotNature(side = 0, nature = nature)
    }

    fun setDefenderNature(nature: String) {
        setSlotNature(side = 1, nature = nature)
    }

    /** 我方选中槽位按常见配装填入（wiki 众数性格/天分/血脉；2026-10-14 用户口径）。 */
    fun fillAttackerCommonBuild() = fillCommonBuild(side = 0)

    /** 敌方选中槽位按常见配装填入。 */
    fun fillDefenderCommonBuild() = fillCommonBuild(side = 1)

    /**
     * 按常见配装填入（2026-10-14 用户口径「实战数据不足时 wiki 兜底」+「技能也应一并
     * 填入，默认按 PVP 场景」，对齐 Web DamageCalculatorPage handleFillCommonBuild）：
     * wiki 培养参考 PVP 众数——技能携带率 top-4（限当前形态可学面，不足 4 个如实少填，
     * 不威力序硬凑）+ 性格（存储串格式，与 parse_nature_modifier 兼容）+ 天分 top-3
     * （用户档 10 = 引擎 60，天然满足最多 3 项上限）+ 血脉众数（中文名契约；污染/奇异
     * 等下拉无选项的特殊血脉不动该项）。显式动作只填当前选中槽位、可改可撤销
     * （CORR-LINEUP-003 只禁编辑器预置，不禁显式填充入口）。
     */
    private fun fillCommonBuild(side: Int) {
        val state = _uiState.value
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slot = (if (side == 0) state.mySlots else state.enemySlots).getOrNull(slotIndex) ?: return
        val pet = slot.pet ?: return
        viewModelScope.launch {
            val (hints, bloodZh, usage) = withContext(Dispatchers.IO) {
                Triple(
                    TrainingReferenceIndex.buildHints(application, pet.id, pet.petName),
                    TrainingReferenceIndex.formDataFor(application, pet.id, pet.petName)
                        ?.pvp?.bloods?.firstOrNull()?.name,
                    TrainingReferenceIndex.skillUsage(application, pet.id, pet.petName),
                )
            }
            if (hints == null && bloodZh == null && usage == null) {
                _uiState.value = _uiState.value.copy(message = "该精灵暂无 wiki 培养参考数据")
                return@launch
            }
            val nature = hints?.natureName?.takeIf { it.isNotEmpty() }?.let {
                TrainingReferenceIndex.natureStorageString(it, hints.natureUp.orEmpty(), hints.natureDown.orEmpty())
            }
            val ivs = List(6) { 0 }.toMutableList()
            hints?.talentStats.orEmpty().forEach { key ->
                STAT_INDEX_BY_ENGINE_KEY[key]?.let { ivs[it] = 10 }
            }
            val bloodline = when (bloodZh) {
                null, "污染", "奇异" -> null
                "首领" -> "首领血脉"
                else -> "${bloodZh}系血脉"
            }
            val cur = _uiState.value
            val slots = (if (side == 0) cur.mySlots else cur.enemySlots).toMutableList()
            val target = slots.getOrNull(slotIndex) ?: return@launch
            // 技能：PVP 携带计数降序 → 限当前形态可学面（skillsForForm 同源）→ top-4；
            // wiki 技能 id 与图鉴同空间，未命中可学面的条目丢弃（不硬凑）。
            val poolSkills = withContext(Dispatchers.IO) { petRepository.skillsForForm(pet.id) }
            val poolById = poolSkills.associateBy { it.id }
            val skills = usage?.entries
                ?.sortedWith(compareByDescending<Map.Entry<Int, Int>> { it.value }.thenBy { it.key })
                ?.mapNotNull { poolById[it.key] }
                ?.take(4)
                .orEmpty()
            slots[slotIndex] = target.copy(
                nature = nature ?: target.nature,
                ivs = if (hints?.talentStats?.isNotEmpty() == true) ivs.toList() else target.ivs,
                bloodline = bloodline ?: target.bloodline,
                skills = skills.ifEmpty { target.skills },
            )
            _uiState.value = if (side == 0) cur.copy(mySlots = slots) else cur.copy(enemySlots = slots)
            compute()
        }
    }

    // ── 技能池浮层（对齐 Flutter _openSkillPanel / _onSkillPoolTapped） ──

    /** 打开技能池浮层：目标为该侧当前选中槽位，加载 skillsForFormWithMethod（含分组）。 */
    fun openSkillPool(side: Int) {
        val state = _uiState.value
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slot = (if (side == 0) state.mySlots else state.enemySlots).getOrNull(slotIndex) ?: return
        val pet = slot.pet ?: return
        viewModelScope.launch {
            val skills = petRepository.skillsForFormWithMethod(pet.id).distinctBy { it.id }
            Log.d("LoyShowdown", "[DamageCalcViewModel.openSkillPool] side=$side pet=${pet.petName} skills=${skills.size}")
            // 写入最新状态（协程返回期间可能有其他变更，避免覆盖过期快照）
            _uiState.value = _uiState.value.copy(skillPanelSide = side, skillPool = skills)
        }
    }

    /** 关闭技能池浮层（联动关闭技能详情浮窗，对齐 Flutter `_closeSkillPanel`）。 */
    fun closeSkillPool() {
        _uiState.value = _uiState.value.copy(
            skillPanelSide = null,
            skillPool = emptyList(),
            skillDetailSkill = null,
        )
    }

    /**
     * 展示技能详情浮窗。
     *
     * 两个入口：① 点击已填技能槽（同时打开技能池，对齐拍板「详情 + 技能池并存」）；
     * ② 技能池内点选技能（对齐 Flutter `_onSkillPoolTapped` 成功落槽后 `_skillDetailSkill = skill`）。
     */
    fun showSkillDetail(skill: Skill) {
        _uiState.value = _uiState.value.copy(skillDetailSkill = skill)
    }

    /** 关闭技能详情浮窗（浮窗右上角关闭按钮）。 */
    fun closeSkillDetail() {
        _uiState.value = _uiState.value.copy(skillDetailSkill = null)
    }

    /**
     * 技能槽换位（2×2 网格长按拖拽）。
     *
     * **有意增强**：Flutter 参考端伤害计算页明确不支持拖拽排序
     * （`damage_calculator_page.dart:1045`「不支持拖拽排序（用户确认 2026-08-05）」，
     * 原因见 `damage_skill_section.dart:105-108`：横向 ReorderableListView 需 4×80px≈320px
     * 超出半屏可用宽度，故参考端改 Wrap 2×2 网格并移除拖拽）——本次按用户拍板在 2×2 网格上
     * 补回长按拖拽，已登记为「有意偏离」（见留档检查表 §八）。
     *
     * 语义：槽位技能为**紧凑列表**（非定长 4 槽，无空位占位），故为「移动」而非「交换」——
     * 取出 [fromIndex] 处技能插入 [toIndex]；[toIndex] 越界收敛到列表末尾（拖到空槽区域 =
     * 保持原相对顺序，不会产生空洞）。
     *
     * @param side 0=我方，1=敌方（作用于该侧当前选中槽位）
     * @param fromIndex 被拖动技能的槽位索引（0..3）
     * @param toIndex 拖拽落点槽位索引（0..3）
     */
    fun reorderSlotSkill(side: Int, fromIndex: Int, toIndex: Int) {
        val state = _uiState.value
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(slotIndex) ?: return
        val current = slot.skills.toMutableList()
        if (fromIndex !in current.indices) return
        val target = toIndex.coerceIn(0, current.size - 1)
        if (target == fromIndex) return
        val moved = current.removeAt(fromIndex)
        current.add(target, moved)
        Log.d(
            "LoyShowdown",
            "[DamageCalcViewModel.reorderSlotSkill] side=$side from=$fromIndex to=$target skill=${moved.name}",
        )
        slots[slotIndex] = slot.copy(skills = current)
        _uiState.value = if (side == 0) state.copy(mySlots = slots) else state.copy(enemySlots = slots)
        compute()
    }

    /**
     * 技能结构化效果拉取（技能详情浮窗数据源，2026-09-14）。
     * 经 PetRepository → Rust FFI `skill_effects` 表按需查询；skill_uid 为空返回空列表。
     */
    suspend fun skillEffectsForSkill(skillUid: String?): List<SkillEffect> =
        skillUid?.let { petRepository.skillEffects(it) } ?: emptyList()

    /**
     * 技能池勾选/取消（对齐 Flutter _onSkillPoolTapped 语义）：
     * - 已选同名技能 → 取消选中；**魔偶家族（canDuplicateSkills）例外**：同名已存在
     *   不取消，继续追加一份（对齐 Flutter `existingIdx >= 0 && !canDuplicate` 才取消，
     *   damage_calculator_page.dart:514-530）
     * - 上限 4 个（已满再选仅提示，不写入）
     * - 血脉技能（learnMethod=bloodline）最多 1 个：选新血脉技能时替换旧血脉技能
     * - 选血脉技能且当前血脉非同属性 → 自动切换为对应属性系别血脉
     */
    fun toggleSkill(skillId: Int) {
        val state = _uiState.value
        val side = state.skillPanelSide ?: return
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(slotIndex) ?: return
        val skill = state.skillPool.firstOrNull { it.id == skillId } ?: return

        val current = slot.skills.toMutableList()
        // 1. 同名技能已存在且该精灵家族不可重复携带 → 取消选中（对齐 Flutter 同名去重）；
        //    魔偶家族（canDuplicateSkills）不取消，落入下方追加分支再带一份
        val exists = current.any { it.name == skill.name }
        val canDuplicate = slot.pet?.canDuplicateSkills == true
        if (exists && !canDuplicate) {
            current.removeAll { it.name == skill.name }
        } else {
            if (current.size >= 4) {
                // 满槽：仅提示 + 展示该技能详情（对齐 Flutter 满槽分支 AppMessage + _skillDetailSkill = skill）
                _uiState.value = state.copy(message = "技能槽已满，请先移除一个技能", skillDetailSkill = skill)
                return
            }
            // 3a. 血脉技能最多 1 个：清除其他血脉技能（含首领专属，按方法匹配）
            if (skill.learnMethod == "bloodline") {
                current.removeAll { it.learnMethod == "bloodline" }
            }
            current.add(skill)
        }

        // 3c. 选血脉技能且当前血脉非同属性 → 自动切换血脉（对齐 Flutter「已自动切换为XX血脉」）
        var bloodline = slot.bloodline
        if (skill.learnMethod == "bloodline") {
            // ADR-430：属性中文名单一真相源 = 数据层 PetTypeNames（原私有一份已删除）
            val prefix = PetTypeNames.zhName(skill.type).orEmpty()
            val target = bloodlineOptions.firstOrNull { it.startsWith(prefix) }
            if (target != null && bloodline != target) {
                bloodline = target
            }
        }

        slots[slotIndex] = slot.copy(skills = current, bloodline = bloodline)
        // 成功落槽 → 同步展示该技能详情浮窗（对齐参考端 `_onSkillPoolTapped` 尾部
        // `setState { slot.bloodline = ...; _skillDetailSkill = skill }`，L590-593）。
        // 注：同名取消分支（上方 return）不展示详情；技能池**保持打开**（对齐参考端全程不关池），
        // 因此详情浮窗与技能池浮层同屏并存，可连续筛选连选。
        _uiState.value = if (side == 0) {
            state.copy(mySlots = slots, message = null, skillDetailSkill = skill)
        } else {
            state.copy(enemySlots = slots, message = null, skillDetailSkill = skill)
        }
        compute()
    }

    /** 移除某侧某槽位的指定技能（技能槽卡片右上角关闭按钮）。 */
    fun removeSlotSkill(side: Int, skillId: Int) {
        val state = _uiState.value
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex) ?: return
        // 只移除一份同名实例（魔偶家族可重复携带同名技能，对齐 Flutter 单槽位清空语义）
        val next = slot.skills.toMutableList()
        val removeIdx = next.indexOfFirst { it.id == skillId }
        if (removeIdx >= 0) next.removeAt(removeIdx)
        slots[if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex] = slot.copy(skills = next)
        _uiState.value = if (side == 0) state.copy(mySlots = slots) else state.copy(enemySlots = slots)
        compute()
    }

    // ── 血脉 / 性格 / IV（槽位级） ──

    /** 设置某侧选中槽位血脉（对齐 Flutter onBloodlineChanged）。 */
    fun setSlotBloodline(side: Int, bloodline: String?) {
        val state = _uiState.value
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(slotIndex) ?: return
        slots[slotIndex] = slot.copy(bloodline = bloodline)
        _uiState.value = if (side == 0) state.copy(mySlots = slots) else state.copy(enemySlots = slots)
        compute()
    }

    /** 设置某侧选中槽位性格。 */
    private fun setSlotNature(side: Int, nature: String) {
        val state = _uiState.value
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(slotIndex) ?: return
        slots[slotIndex] = slot.copy(nature = nature)
        _uiState.value = if (side == 0) state.copy(mySlots = slots) else state.copy(enemySlots = slots)
        compute()
    }

    /** IV 档位切换的公共逻辑（含最多 3 项上限与点击取消，写入选中槽位）。 */
    private fun applyIv(statIndex: Int, userView: Int, side: Int) {
        if (statIndex !in 0..5) return
        val state = _uiState.value
        val slotIndex = if (side == 0) state.selectedMyIndex else state.selectedEnemyIndex
        val slots = (if (side == 0) state.mySlots else state.enemySlots).toMutableList()
        val slot = slots.getOrNull(slotIndex) ?: return
        val current = slot.ivs
        val target = if (current.getOrElse(statIndex) { 0 } == userView) 0 else userView
        if (current.getOrElse(statIndex) { 0 } == 0 && target != 0) {
            val selectedCount = current.count { it != 0 }
            if (selectedCount >= GameConstants.IV_MAX_SELECTED) {
                // 上限拦截提示（对齐 Flutter iv_selector.dart「个体值最多只能同时选中 3 项」，
                // 参考端 toast，Android 走既有 Snackbar 通道）
                _uiState.value = _uiState.value.copy(
                    message = "个体值最多只能同时选中 ${GameConstants.IV_MAX_SELECTED} 项",
                )
                return
            }
        }
        val next = current.toMutableList().apply { this[statIndex] = target }
        slots[slotIndex] = slot.copy(ivs = next)
        _uiState.value = if (side == 0) state.copy(mySlots = slots) else state.copy(enemySlots = slots)
        compute()
    }

    // ── 攻防状态增减（对齐 Flutter _buildSideStatusEditor） ──

    /** 更新我方状态增减（field：physicalAttack/magicalAttack/physicalDefense/magicalDefense/speed）。 */
    fun setMyStatus(field: String, value: Int) {
        _uiState.value = _uiState.value.copy(myStatus = applyStatus(_uiState.value.myStatus, field, value))
        compute()
    }

    /** 更新敌方状态增减（同上）。 */
    fun setEnemyStatus(field: String, value: Int) {
        _uiState.value = _uiState.value.copy(enemyStatus = applyStatus(_uiState.value.enemyStatus, field, value))
        compute()
    }

    /** 状态字段写入（clamp -100..300；速度维度为绝对值但同范围，[TODO-状态]）。 */
    private fun applyStatus(status: StatusModifiers, field: String, value: Int): StatusModifiers {
        val clamped = value.coerceIn(STATUS_MIN, STATUS_MAX)
        return when (field) {
            "physicalAttack" -> status.copy(physicalAttackChangePercent = clamped)
            "magicalAttack" -> status.copy(magicalAttackChangePercent = clamped)
            "physicalDefense" -> status.copy(physicalDefenseChangePercent = clamped)
            "magicalDefense" -> status.copy(magicalDefenseChangePercent = clamped)
            "speed" -> status.copy(speedChange = clamped)
            "fixedPower" -> status.copy(fixedPowerDelta = clamped)
            "skillPower" -> status.copy(skillPowerPercent = clamped)
            "traitPower" -> status.copy(traitPowerPercent = clamped)
            "bonus" -> status.copy(damageBonusPercent = clamped)
            "reduce" -> status.copy(damageReducePercent = clamped.coerceIn(0, 100))
            else -> status
        }
    }

    /** 克制关系覆盖（auto 恢复按系别查表；其余为手动指定倍率）。 */
    fun setTypeOverride(side: Int, value: String) {
        val cur = _uiState.value
        _uiState.value = cur.copy(
            myStatus = if (side == 0) cur.myStatus.copy(typeOverride = value) else cur.myStatus,
            enemyStatus = if (side == 1) cur.enemyStatus.copy(typeOverride = value) else cur.enemyStatus,
        )
        compute()
    }

    /** 更新我方身上星陨印记层数（不能小于 0，对齐 Web NumInput min=0）。 */
    fun setMyStarfallStacks(value: Int) {
        _uiState.value = _uiState.value.copy(
            myStatus = _uiState.value.myStatus.copy(starfallStacks = value.coerceAtLeast(0)),
        )
        compute()
    }

    /** 更新敌方身上星陨印记层数（同上）。 */
    fun setEnemyStarfallStacks(value: Int) {
        _uiState.value = _uiState.value.copy(
            enemyStatus = _uiState.value.enemyStatus.copy(starfallStacks = value.coerceAtLeast(0)),
        )
        compute()
    }

    /** 更新某方引爆触发类型（本侧**作为攻击方**）：auto / physical / magical。
     *  CORR-BATTLE-073：物/魔基准跟随触发伤害类型，静态计算器让用户显式指定。 */
    fun setStarfallTrigger(side: Int, trigger: String) {
        val normalized = if (trigger == "physical" || trigger == "magical") trigger else "auto"
        val cur = _uiState.value
        _uiState.value = cur.copy(
            myStatus = if (side == 0) cur.myStatus.copy(starfallTrigger = normalized) else cur.myStatus,
            enemyStatus = if (side == 1) cur.enemyStatus.copy(starfallTrigger = normalized) else cur.enemyStatus,
        )
        compute()
    }

    /**
     * 切换某侧「上回合用过哪些系别」（B50 · ADR-315 §四「上下文不足 → 补条件后变亮」）。
     * 仅热成像 / 冷光源等依赖该上下文的特性消费；改动即触发重算。
     */
    fun toggleLastTurnType(side: Int, element: String) {
        val cur = _uiState.value
        val status = if (side == 0) cur.myStatus else cur.enemyStatus
        val next = if (element in status.lastTurnUsedSkillTypes) {
            status.lastTurnUsedSkillTypes - element
        } else {
            status.lastTurnUsedSkillTypes + element
        }
        _uiState.value = cur.copy(
            myStatus = if (side == 0) cur.myStatus.copy(lastTurnUsedSkillTypes = next) else cur.myStatus,
            enemyStatus = if (side == 1) cur.enemyStatus.copy(lastTurnUsedSkillTypes = next) else cur.enemyStatus,
        )
        compute()
    }

    // ── 从阵容导入 / 保存我方到队伍 ──

    /**
     * 打开「从阵容导入」弹窗（加载已保存队伍）。
     *
     * 对齐 Flutter `_onLoadFromTeam` 加载态（damage_calculator_page.dart:288-319）：
     * 加载中先弹「阵容数据加载中，请稍候…」提示，失败弹「阵容数据加载失败，请稍后重试」且不弹层。
     */
    fun openTeamLoadDialog(side: Int) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(message = "阵容数据加载中，请稍候…")
            try {
                val teams = teamRepository.loadAllTeams()
                _uiState.value = _uiState.value.copy(
                    savedTeams = teams,
                    showTeamLoadDialog = true,
                    teamLoadSide = side,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[openTeamLoadDialog] 队伍加载失败: $e")
                _uiState.value = _uiState.value.copy(message = "阵容数据加载失败，请稍后重试")
            }
        }
    }

    fun closeTeamLoadDialog() {
        _uiState.value = _uiState.value.copy(showTeamLoadDialog = false, teamLoadSide = null)
    }

    // ── 「选择已有精灵配置」（对齐 Flutter _showExistingBuildDialog + loadFromBuild）──

    /**
     * 打开配置选择弹层（目标 = [side] 方 [slotIndex] 槽位）。
     *
     * 对齐 Flutter：加载中不弹层（Android 在 IO 协程内加载，完成后才置 true）；
     * 无已保存配置时不弹层、Snackbar 提示「暂无已保存的精灵配置」。
     */
    fun openBuildPicker(side: Int, slotIndex: Int) {
        viewModelScope.launch {
            try {
                petBuildRepository.initialize()
                val builds = petBuildRepository.getAll()
                if (builds.isEmpty()) {
                    _uiState.value = _uiState.value.copy(message = "暂无已保存的精灵配置")
                    return@launch
                }
                _uiState.value = _uiState.value.copy(
                    savedBuilds = builds,
                    showBuildPicker = true,
                    buildPickerSide = side.coerceIn(0, 1),
                    buildPickerSlotIndex = slotIndex.coerceIn(0, 5),
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[openBuildPicker] 配置加载失败: $e")
                _uiState.value = _uiState.value.copy(message = "精灵配置加载失败，请稍后重试")
            }
        }
    }

    fun closeBuildPicker() {
        _uiState.value = _uiState.value.copy(showBuildPicker = false)
    }

    /**
     * 将已保存配置整载入指定槽位（对齐 Flutter DamageFighterSlot.loadFromBuild）：
     * 精灵（按 petFormId 匹配）+ 技能 + 性格 + 血脉 + IV 一并写入；
     * 替换精灵视为新精灵出战，该侧攻防状态重置为默认；载入后选中该槽并重算。
     *
     * 「无修正」性格原样透传——damage-core `parse_nature_modifier` 对 null/空/"无修正"
     * 按中性处理（damage_core.rs:386），与配置保存时的用户选择一致。
     */
    fun loadBuildIntoSlot(side: Int, slotIndex: Int, build: PetBuild) {
        viewModelScope.launch {
            val pet = _uiState.value.pets.firstOrNull { it.id == build.petFormId }
            if (pet == null) {
                // 精灵形态在当前种子库缺失：不静默兜底（L1-019），提示后保留原槽位。
                Log.w("LoyShowdown", "[loadBuildIntoSlot] 配置精灵缺失 uid=${build.petFormId}")
                _uiState.value = _uiState.value.copy(
                    showBuildPicker = false,
                    message = "该配置的精灵数据缺失，无法加载",
                )
                return@launch
            }
            val skills = build.skillIds.mapNotNull { petRepository.getSkillById(it) }
            val slot = FighterSlot(
                pet = pet,
                skills = skills,
                bloodline = build.bloodline.ifEmpty { null },
                nature = build.nature.ifEmpty { GameConstants.randomNature() },
                ivs = listOf(
                    GameConstants.ivToUserView(build.ivHp),
                    GameConstants.ivToUserView(build.ivAttack),
                    GameConstants.ivToUserView(build.ivMagicAttack),
                    GameConstants.ivToUserView(build.ivDefense),
                    GameConstants.ivToUserView(build.ivMagicDefense),
                    GameConstants.ivToUserView(build.ivSpeed),
                ),
            )
            val isMy = side == 0
            _uiState.value = _uiState.value.copy(
                mySlots = if (isMy) _uiState.value.mySlots
                    .toMutableList().also { it[slotIndex] = slot } else _uiState.value.mySlots,
                enemySlots = if (!isMy) _uiState.value.enemySlots
                    .toMutableList().also { it[slotIndex] = slot } else _uiState.value.enemySlots,
                selectedMyIndex = if (isMy) slotIndex else _uiState.value.selectedMyIndex,
                selectedEnemyIndex = if (!isMy) slotIndex else _uiState.value.selectedEnemyIndex,
                myStatus = if (isMy) StatusModifiers() else _uiState.value.myStatus,
                enemyStatus = if (!isMy) StatusModifiers() else _uiState.value.enemyStatus,
                showBuildPicker = false,
                message = "已加载配置「${build.petName}（${build.formName.ifEmpty { "默认形态" }}）」",
            )
            compute()
        }
    }

    /**
     * 从队伍导入到指定方 6 槽（对齐 Flutter _onLoadFromTeam；[side] 0=我方，1=敌方）：
     * 前 6 只精灵填入槽位 0-5（petFormId + 技能 + 性格 + 血脉 + IV），
     * 队伍成员不足 6 只时剩余槽位重置为空；选中索引重置为 0。
     */
    fun loadTeamIntoSlots(side: Int, team: Team) {
        viewModelScope.launch {
            val pets = _uiState.value.pets
            val slots = List(6) { i ->
                val slot = team.slots.getOrNull(i) ?: TeamSlot()
                val uid = slot.petFormId ?: return@List FighterSlot()
                val pet = pets.firstOrNull { it.id == uid }
                if (pet == null) {
                    Log.w("LoyShowdown", "[loadTeamIntoSlots] 精灵缺失 uid=$uid，槽位 $i 置空")
                    return@List FighterSlot()
                }
                val skills = slot.skills.mapNotNull { id -> petRepository.getSkillById(id) }
                FighterSlot(
                    pet = pet,
                    skills = skills,
                    bloodline = slot.bloodline,
                    // 队伍槽位性格可空（存量数据），空则随机兜底（不存在「无性格」精灵）。
                    nature = slot.nature ?: GameConstants.randomNature(),
                    ivs = listOf(
                        GameConstants.ivToUserView(slot.ivHp),
                        GameConstants.ivToUserView(slot.ivAttack),
                        GameConstants.ivToUserView(slot.ivMagicAttack),
                        GameConstants.ivToUserView(slot.ivDefense),
                        GameConstants.ivToUserView(slot.ivMagicDefense),
                        GameConstants.ivToUserView(slot.ivSpeed),
                    ),
                )
            }
            // 阵容导入相当于整组精灵替换，双方攻防状态重置为默认（对齐 Flutter resetStatusChanges）
            val sideName = if (side == 0) "我方" else "敌方"
            _uiState.value = _uiState.value.copy(
                mySlots = if (side == 0) slots else _uiState.value.mySlots,
                enemySlots = if (side == 1) slots else _uiState.value.enemySlots,
                selectedMyIndex = if (side == 0) 0 else _uiState.value.selectedMyIndex,
                selectedEnemyIndex = if (side == 1) 0 else _uiState.value.selectedEnemyIndex,
                myStatus = StatusModifiers(),
                enemyStatus = StatusModifiers(),
                showTeamLoadDialog = false,
                teamLoadSide = null,
                message = "已导入队伍「${team.name}」到${sideName}",
            )
            compute()
        }
    }

    /**
     * 保存我方 6 槽到队伍（对齐 Flutter _onSaveMySideAsTeam）。
     * 仅保存我方非空槽位（敌方与战斗状态不保存）；IV 用户档位 ×6 → 引擎存储值。
     */
    fun saveMySideAsTeam(name: String) {
        val state = _uiState.value
        val filled = state.mySlots.count { it.pet != null }
        if (filled == 0) {
            _uiState.value = state.copy(message = "我方未配置任何精灵，无法保存")
            return
        }
        viewModelScope.launch {
            try {
                val team = Team(
                    id = System.currentTimeMillis().toString(),
                    name = name,
                    slots = state.mySlots.map { slot ->
                        val pet = slot.pet
                        if (pet == null) {
                            TeamSlot()
                        } else {
                            TeamSlot(
                                petFormId = pet.id,
                                skills = slot.skills.map { it.id },
                                nature = slot.nature,
                                bloodline = slot.bloodline,
                                ivHp = GameConstants.ivToStored(slot.ivs.getOrElse(0) { 0 }),
                                ivAttack = GameConstants.ivToStored(slot.ivs.getOrElse(1) { 0 }),
                                ivMagicAttack = GameConstants.ivToStored(slot.ivs.getOrElse(2) { 0 }),
                                ivDefense = GameConstants.ivToStored(slot.ivs.getOrElse(3) { 0 }),
                                ivMagicDefense = GameConstants.ivToStored(slot.ivs.getOrElse(4) { 0 }),
                                ivSpeed = GameConstants.ivToStored(slot.ivs.getOrElse(5) { 0 }),
                            )
                        }
                    },
                )
                teamRepository.saveTeam(team)
                _uiState.value = _uiState.value.copy(message = "已保存到队伍「$name」")
                Log.i("LoyShowdown", "[saveMySideAsTeam] 保存成功: $name")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[saveMySideAsTeam] 保存失败: $e")
                _uiState.value = _uiState.value.copy(message = "保存失败：${e.message}")
            }
        }
    }

    /** 清空一次性提示消息（Snackbar 显示后调用）。 */
    fun clearMessage() {
        _uiState.value = _uiState.value.copy(message = null)
    }

    // ── 计算 ──

    /** 六维实际数值预览（对齐 Flutter _buildStatsPreview：种族值 + IV + 性格修正后）；
     *  速度 = 引擎实际速度 + 状态速度增减（Flutter 端同样将 speedDelta 计入速度预览）。 */
    private fun buildStatsPreview(stats: FfiPetStats, speedDelta: Int): List<Pair<String, Int>> = listOf(
        "HP" to stats.hp,
        "物攻" to stats.attack,
        "魔攻" to stats.magicAttack,
        "物防" to stats.defense,
        "魔防" to stats.magicDefense,
        "速度" to (stats.speed + speedDelta),
    )

    /** 用户视角 IV 档位 → FFI 引擎存储值（×6）。 */
    private fun toFfiIvs(userView: List<Int>) = FfiIndividualValues(
        hp = GameConstants.ivToStored(userView.getOrElse(0) { 0 }),
        attack = GameConstants.ivToStored(userView.getOrElse(1) { 0 }),
        magicAttack = GameConstants.ivToStored(userView.getOrElse(2) { 0 }),
        defense = GameConstants.ivToStored(userView.getOrElse(3) { 0 }),
        magicDefense = GameConstants.ivToStored(userView.getOrElse(4) { 0 }),
        speed = GameConstants.ivToStored(userView.getOrElse(5) { 0 }),
    )

    /** 用户视角 IV 档位 → 原始个体（0~10；FighterSlot.ivs 本就是游戏个体条真源域，
     *  原样透传即可——×(星级+1) 的换算在 Rust calculatePetStatsAt 内完成）。 */
    private fun toRawFfiIvs(userView: List<Int>) = FfiIndividualValues(
        hp = userView.getOrElse(0) { 0 }.coerceIn(0, 10),
        attack = userView.getOrElse(1) { 0 }.coerceIn(0, 10),
        magicAttack = userView.getOrElse(2) { 0 }.coerceIn(0, 10),
        defense = userView.getOrElse(3) { 0 }.coerceIn(0, 10),
        magicDefense = userView.getOrElse(4) { 0 }.coerceIn(0, 10),
        speed = userView.getOrElse(5) { 0 }.coerceIn(0, 10),
    )

    /**
     * 槽位六维（2026-10-25 公式 v2 档位分支）：
     * - 简化版 = PVP 满培养（60级/5星；toFfiIvs ×6 公式个体口径，与 Web/旧口径一致）；
     * - 专业版 = 按侧培养参数 + 原始个体口径（calculatePetStatsAt）。
     * [side] 0=我方 1=敌方（专业版取对应侧培养参数）。
     *
     * ADR-383（2026-11-22）：[battleLevel] 非空 ⇒ **按战斗内等级全量重算六维**——
     * 个体值本身固定，但个体贡献在 `(等级+50)/(等级+25)` 项里随等级放大，
     * 只改伤害等级系数会低估高等级伤害（用户追问「等级提升后个体值也提升」）。
     *
     * DBT-ENGINE-052（2026-12-19）：守护物攻乘区（physicalAttack 条件通道）**不再 round 进
     * 攻击面板**（游戏对能力/条件倍率不取整，语料 66:0）；伤害路径折进
     * `attackDefenseRankModifier`（rankModifier 调用点 / computeStarfall），面板留裸值。
     */
    private fun statsForSlot(
        pet: PetForm,
        slot: FighterSlot,
        side: Int,
        battleLevel: Int? = null,
    ): FfiPetStats {
        val state = _uiState.value
        val professional = state.calcMode == DamageCalcMode.PROFESSIONAL
        val cultivation = if (side == 0) state.myCultivation else state.enemyCultivation
        val stats = if (battleLevel != null) {
            // 战斗内等级：简化版沿用 PVP 5 星/加点 50，专业版沿用该侧培养参数。
            calculatePetStatsWithGrowth(
                baseStats = pet.toBaseStats(),
                rawIndividualValues = toRawFfiIvs(slot.ivs),
                natureName = slot.nature,
                level = battleLevel,
                breakthroughStage = if (professional) cultivation.stage else 5,
                growthLevel = if (professional) cultivation.growthLevel else 50,
            )
        } else if (professional) {
            calculatePetStatsWithGrowth(
                baseStats = pet.toBaseStats(),
                rawIndividualValues = toRawFfiIvs(slot.ivs),
                natureName = slot.nature,
                level = cultivation.level,
                breakthroughStage = cultivation.stage,
                growthLevel = cultivation.growthLevel,
            )
        } else {
            calculatePetStats(pet.toBaseStats(), toFfiIvs(slot.ivs), slot.nature)
        }
        // 守护物攻乘区（DBT-ENGINE-052）：不再此处 round 乘进攻击面板——面板留裸值，
        // 由伤害入口折进 rank 乘区（见 rankModifier 调用与 computeStarfall）。
        return stats
    }

    /**
     * ADR-383：解析引擎 `wish_guardian_preview` 的 JSON（字段 snake_case 与 Rust 契约一致）。
     *
     * 解析失败 ⇒ null（不伪造数字；chip 不出现，计算按静态等级走）。
     */
    private fun parseWishGuardianPreview(json: String): BattlePreviewState? = try {
        val obj = org.json.JSONObject(json)
        BattlePreviewState(
            entryLevel = obj.getInt("entry_level"),
            gainedLevels = obj.getInt("gained_levels"),
            attackMultiplier = obj.getDouble("attack_multiplier"),
            capped = obj.getBoolean("capped"),
            fragileBelow80 = obj.getBoolean("fragile_below_80"),
        )
    } catch (e: Exception) {
        Log.w("LoyShowdown", "[DamageCalcViewModel] wish_guardian_preview 解析失败: ${e.message}")
        null
    }

    /**
     * 自动重算（对齐 Flutter：切换精灵/技能/性格/血脉/IV/状态后自动触发）。
     * 8 次伤害 = 我方选中精灵技能打敌方选中精灵 + 敌方技能打我方选中精灵；
     * 另算双方星陨印记引爆（二次伤害，层数 > 0 才触发）。
     * 技能经手选后可能含变化技能（power==0），计算前过滤（对齐 Flutter 非攻击技能返回 null）；
     * 无攻击技能时伤害列表为空但星陨引爆仍计算（与 Web 一致）。
     */
    fun compute() {
        val state = _uiState.value
        val mySlot = state.mySlots.getOrNull(state.selectedMyIndex) ?: return
        val enemySlot = state.enemySlots.getOrNull(state.selectedEnemyIndex) ?: return
        val myPet = mySlot.pet ?: return
        val enemyPet = enemySlot.pet ?: return
        val myAttackSkills = mySlot.skills.filter { it.isAttackSkill() }
        val enemyAttackSkills = enemySlot.skills.filter { it.isAttackSkill() }
        // 直接威力模式：不消费槽位已学技能，改用合成技能（单段伤害，连击在 UI 侧相乘）。
        val mySkillsForCalc: List<Skill> =
            if (state.directPower.enabled) listOf(state.directPower.toSkill()) else mySlot.skills.take(4)
        Log.d("LoyShowdown", "[DamageCalcViewModel.compute] 自动重算: my=${myPet.petName}(${myAttackSkills.size}技能) vs enemy=${enemyPet.petName}(${enemyAttackSkills.size}技能)")
        // 取消上一次未完成计算：连续触发（敲数字/切技能/改 IV/改状态）时仅最新一次生效。
        computeJob?.cancel()
        computeJob = viewModelScope.launch {
            // Rust FFI 计算（calculatePetStats/calculateDamage/星陨）为 CPU 密集同步调用，
            // 整体下沉 Dispatchers.Default，避免主线程掉帧（L1-009 / L2-017）。
            withContext(Dispatchers.Default) {
                try {
                    // ADR-383：战斗内状态（仅我方选中「圣龙的心愿」形态时生效）。
                    // 规则值全部来自引擎 `wish_guardian_preview`，Kotlin 不复制公式（L1-018）；
                    // 核心未就绪/解析失败 ⇒ null，不伪造数字（L1-019）。
                    val battlePreview = if (myPet.traitName == BATTLE_TRAIT_NAME) {
                        val baseLevel = if (state.calcMode == DamageCalcMode.PROFESSIONAL) {
                            state.myCultivation.level
                        } else {
                            BATTLE_BASE_LEVEL
                        }
                        parseWishGuardianPreview(
                            wishGuardianPreview(baseLevel, state.battleCost3, state.battleTransformed),
                        )
                    } else {
                        null
                    }
                    val battleLevel = battlePreview?.entryLevel
                    val battleMultiplier = battlePreview?.attackMultiplier ?: 1.0

                    val myStats = statsForSlot(
                        myPet,
                        mySlot,
                        side = 0,
                        battleLevel = battleLevel,
                    )
                    val enemyStats = statsForSlot(enemyPet, enemySlot, side = 1)

                    // 六维实际数值预览（对齐 Flutter _buildStatsPreview；速度 = 引擎速度 + 状态速度增减）
                    // 展示口径：物攻含守护乘区（取整）；伤害口径不取整（DBT-ENGINE-052）。
                    val myStatsForPreview = if (battleMultiplier != 1.0) {
                        FfiPetStats(
                            hp = myStats.hp,
                            attack = Math.round(myStats.attack * battleMultiplier).toInt(),
                            magicAttack = myStats.magicAttack,
                            defense = myStats.defense,
                            magicDefense = myStats.magicDefense,
                            speed = myStats.speed,
                        )
                    } else {
                        myStats
                    }
                    val myStatsPreview = buildStatsPreview(myStatsForPreview, state.myStatus.speedChange)
                    val enemyStatsPreview = buildStatsPreview(enemyStats, state.enemyStatus.speedChange)

                    // 星陨印记引爆（与攻击技能无关：0 层 → null 不触发；对齐 Web starfallFor）
                    // 等级系数口径与主伤害一致（专业版 = 该方培养等级，否则 60；CORR-BATTLE-072）
                    // 我方身上印记被引爆 = 敌方引爆我方（攻击视角=敌方，防守方=我方）
                    val myStarfall = computeStarfall(
                        attackerSlot = enemySlot,
                        defenderSlot = mySlot,
                        stacks = state.myStatus.starfallStacks,
                        attackerStatus = state.enemyStatus,
                        defenderStatus = state.myStatus,
                        attackerSide = 1,
                        attackerLevel = if (state.calcMode == DamageCalcMode.PROFESSIONAL) {
                            state.enemyCultivation.level
                        } else {
                            BATTLE_BASE_LEVEL
                        },
                        // 防守方（我方）若在战斗内等级则按其重算六维（ADR-383）。
                        battleLevel = battleLevel,
                        battleAttackMultiplier = battleMultiplier,
                    )
                    // 敌方身上印记被引爆 = 我方引爆敌方（攻击视角=我方，防守方=敌方）
                    val enemyStarfall = computeStarfall(
                        attackerSlot = mySlot,
                        defenderSlot = enemySlot,
                        stacks = state.enemyStatus.starfallStacks,
                        attackerStatus = state.myStatus,
                        defenderStatus = state.enemyStatus,
                        attackerSide = 0,
                        // 攻击方（我方）战斗内等级优先（ADR-383：等级系数 + 物攻乘区同源）。
                        attackerLevel = battleLevel
                            ?: if (state.calcMode == DamageCalcMode.PROFESSIONAL) {
                                state.myCultivation.level
                            } else {
                                BATTLE_BASE_LEVEL
                            },
                        battleLevel = battleLevel,
                        battleAttackMultiplier = battleMultiplier,
                    )

                    // 我方技能 → 敌方受击（攻击增减取我方状态，防御增减取敌方状态）。
                    // 按槽位对齐到 4 项（长度恒为 4，非攻击技能/空槽 = null，对齐 Flutter damageResults）
                    val myResults: List<DamageOutcome?> =
                        (mySkillsForCalc.mapIndexed { skillIdx, skill ->
                            if (!skill.isAttackSkill()) {
                                null
                            } else {
                                toOutcome(
                                    attacker = myPet,
                                    defender = enemyPet,
                                    attackerSlot = mySlot,
                                    defenderSlot = enemySlot,
                                    skill = skill,
                                    skillSlotIndex = skillIdx,
                                    aStats = myStats,
                                    dStats = enemyStats,
                                    attackerLevel = battleLevel
                                        ?: if (state.calcMode == DamageCalcMode.PROFESSIONAL) {
                                            state.myCultivation.level
                                        } else {
                                            BATTLE_BASE_LEVEL
                                        },
                                    rankModifier = rankModifier(
                                        attackerChangePercent = if (skill.category == "physical") {
                                            state.myStatus.physicalAttackChangePercent
                                        } else {
                                            state.myStatus.magicalAttackChangePercent
                                        },
                                        defenderChangePercent = if (skill.category == "physical") {
                                            state.enemyStatus.physicalDefenseChangePercent
                                        } else {
                                            state.enemyStatus.magicalDefenseChangePercent
                                        },
                                    ) *
                                        // DBT-ENGINE-052：守护物攻乘区（physicalAttack 条件通道，
                                        // 仅攻方、仅物攻）折进 rank 乘区（面板留裸值）。
                                        (if (skill.category == "physical") battleMultiplier else 1.0),
                                    bloodline = mySlot.bloodline,
                                    status = state.myStatus,
                                    defenderStatus = state.enemyStatus,
                                )
                            }
                        } + List(4) { null }).take(4)
                    // 敌方技能 → 我方受击（攻击增减取敌方状态，防御增减取我方状态）。
                    // 按槽位对齐到 4 项（长度恒为 4，非攻击技能/空槽 = null，对齐 Flutter damageResults）
                    val enemyResults: List<DamageOutcome?> =
                        (enemySlot.skills.take(4).mapIndexed { skillIdx, skill ->
                            if (!skill.isAttackSkill()) {
                                null
                            } else {
                                toOutcome(
                                    attacker = enemyPet,
                                    defender = myPet,
                                    attackerSlot = enemySlot,
                                    defenderSlot = mySlot,
                                    skill = skill,
                                    skillSlotIndex = skillIdx,
                                    aStats = enemyStats,
                                    dStats = myStats,
                                    attackerLevel = if (state.calcMode == DamageCalcMode.PROFESSIONAL) state.enemyCultivation.level else 60,
                                    rankModifier = rankModifier(
                                        attackerChangePercent = if (skill.category == "physical") {
                                            state.enemyStatus.physicalAttackChangePercent
                                        } else {
                                            state.enemyStatus.magicalAttackChangePercent
                                        },
                                        defenderChangePercent = if (skill.category == "physical") {
                                            state.myStatus.physicalDefenseChangePercent
                                        } else {
                                            state.myStatus.magicalDefenseChangePercent
                                        },
                                    ),
                                    bloodline = enemySlot.bloodline,
                                    status = state.enemyStatus,
                                    defenderStatus = state.myStatus,
                                )
                            }
                        } + List(4) { null }).take(4)
                    Log.i("LoyShowdown", "[DamageCalcViewModel.compute] 计算完成: my=${myResults.size}次, enemy=${enemyResults.size}次, myStarfall=${myStarfall?.stacks}, enemyStarfall=${enemyStarfall?.stacks}")
                    _uiState.value = state.copy(
                        myResults = myResults,
                        enemyResults = enemyResults,
                        myStatsPreview = myStatsPreview,
                        enemyStatsPreview = enemyStatsPreview,
                        myStarfall = myStarfall,
                        enemyStarfall = enemyStarfall,
                        battlePreview = battlePreview,
                        error = null,
                    )
                } catch (e: Exception) {
                    Log.e("LoyShowdown", "[DamageCalcViewModel.compute] 计算异常: $e")
                    _uiState.value = state.copy(error = e.message)
                }
            }
        }
    }

    /**
     * 攻防等级系数（对齐 Flutter orchestrator calculateAttackDefenseRankModifier）：
     * 增减拆分为正数后 (1 + 攻击提升 + 防御降低) ÷ (1 + 攻击降低 + 防御提升)。
     * 分母下限 0.05：防御增减 ≤ -100% 时避免 Rust assert(denominator > 0) 崩溃。
     */
    private fun rankModifier(attackerChangePercent: Int, defenderChangePercent: Int): Double {
        val a = attackerChangePercent / 100.0
        val d = defenderChangePercent / 100.0
        val attackIncrease = maxOf(a, 0.0)
        val attackDecrease = maxOf(-a, 0.0)
        val defenseIncrease = maxOf(d, 0.0)
        val defenseDecrease = maxOf(-d, 0.0)
        val numerator = 1.0 + attackIncrease + defenseDecrease
        val denominator = maxOf(1.0 + attackDecrease + defenseIncrease, 0.05)
        return numerator / denominator
    }

    /**
     * 计算星陨印记引爆（对齐 Web starfallFor → Rust calculate_starfall_mark_explosion）。
     *
     * - 触发类型取攻击方更高攻击项（物攻 >= 魔攻 → 物理，否则魔法）；
     * - [attackerLevel] 攻击方战斗内等级，供等级系数 (0.45L+10)/41（60 级 = 37/41；
     *   CORR-BATTLE-072 前 Rust 侧写死 0.9）；
     * - 攻击增减取攻击方对应攻击项、防御增减取防守方对应防御项，
     *   按正负拆分为 提升/降低 四比率（Rust 断言四比率非负）；
     * - 克制倍率为幻系（phantom）对防守方主/副属性的克制倍率
     *   （克制加法 +1 每个、抵抗乘法 ×0.5 每个，对齐 damage-core calculateTypeModifier）；
     * - 层数 <= 0 或任一方精灵缺失 → null（不触发引爆，对齐 Web stacks<=0 判定）。
     */
    private fun computeStarfall(
        attackerSlot: FighterSlot,
        defenderSlot: FighterSlot,
        stacks: Int,
        attackerStatus: StatusModifiers,
        defenderStatus: StatusModifiers,
        attackerSide: Int,
        attackerLevel: Int,
        /** ADR-383：我方战斗内状态（仅作用 side=0；敌方不消费）。 */
        battleLevel: Int? = null,
        battleAttackMultiplier: Double = 1.0,
    ): StarfallOutcome? {
        val attacker = attackerSlot.pet ?: return null
        val defender = defenderSlot.pet ?: return null
        if (stacks <= 0) return null

        val defenderSide = if (attackerSide == 0) 1 else 0
        val attackerStats = statsForSlot(
            attacker,
            attackerSlot,
            attackerSide,
            battleLevel = if (attackerSide == 0) battleLevel else null,
        )
        val defenderStats = statsForSlot(
            defender,
            defenderSlot,
            defenderSide,
            battleLevel = if (defenderSide == 0) battleLevel else null,
        )

        // 触发类型（CORR-BATTLE-073）：显式选择优先；auto = 较高攻击项估算
        // （引擎按真实触发技能类别结算，静态计算器没有触发技能上下文）。
        // 比较用有效物攻（含守护乘区——面板裸值，DBT-ENGINE-052）；统一 Double 比较。
        val effAttackForTrigger =
            if (attackerSide == 0) {
                attackerStats.attack.toDouble() * battleAttackMultiplier
            } else {
                attackerStats.attack.toDouble()
            }
        val isPhysical = when (attackerStatus.starfallTrigger) {
            "physical" -> true
            "magical" -> false
            else -> effAttackForTrigger >= attackerStats.magicAttack.toDouble()
        }
        val triggerCategory = if (isPhysical) FfiSkillCategory.PHYSICAL else FfiSkillCategory.MAGICAL
        val attackerChange = (if (isPhysical) {
            attackerStatus.physicalAttackChangePercent
        } else {
            attackerStatus.magicalAttackChangePercent
        }) / 100.0
        val defenderChange = (if (isPhysical) {
            defenderStatus.physicalDefenseChangePercent
        } else {
            defenderStatus.magicalDefenseChangePercent
        }) / 100.0

        // DBT-ENGINE-052：守护物攻乘区（physical 触发、攻方为我方）折进星陨分子：
        // attack_correction = 1 + attackIncreaseRate + defenseDecreaseRate 要等于
        // 原分子 (1 + attackInc + defenseDec) × 乘区，故重算 attackIncreaseRate；乘区 ≤1 不改。
        val guardMult = if (isPhysical && attackerSide == 0) battleAttackMultiplier else 1.0
        val attackIncreaseRaw = maxOf(attackerChange, 0.0)
        val defenseDecreaseRaw = maxOf(-defenderChange, 0.0)
        val attackIncreaseRate = if (guardMult > 1.0) {
            (1.0 + attackIncreaseRaw + defenseDecreaseRaw) * guardMult - 1.0 - defenseDecreaseRaw
        } else {
            attackIncreaseRaw
        }

        val result = calculateStarfallMarkExplosion(
            attacker = attackerStats,
            defender = defenderStats,
            triggerCategory = triggerCategory,
            stacks = stacks,
            attackerLevel = attackerLevel,
            attackIncreaseRate = attackIncreaseRate,
            defenseDecreaseRate = defenseDecreaseRaw,
            defenseIncreaseRate = maxOf(defenderChange, 0.0),
            attackDecreaseRate = maxOf(-attackerChange, 0.0),
            typeModifier = phantomTypeModifier(defender),
            // CORR-BATTLE-073（用户 2026-11-14）：引爆不是完全独立计算——受击方
            // 「减伤%」（防御技能/应对攻击）同样作用；此前恒传 0，开着减伤也按满伤显示。
            // 注：Android 计算器暂无特性受击通道（B55），与主伤害同口径只接手动减伤。
            damageReduce = (defenderStatus.damageReducePercent / 100.0).coerceIn(0.0, 1.0),
        )
        val bd = result.breakdown
        return StarfallOutcome(
            attackerName = attacker.petName,
            defenderName = defender.petName,
            stacks = stacks,
            power = bd.power,
            damage = result.damage,
            hpPercent = result.hpPercent,
            attackValue = bd.attackValue,
            defenseValue = bd.defenseValue,
            attackDefenseRankModifier = bd.attackDefenseRankModifier,
            levelCoefficient = bd.levelCoefficient,
            isPhysical = isPhysical,
            typeModifier = bd.typeModifier,
            rawDamage = bd.rawDamage,
        )
    }

    /**
     * 幻系对防守方属性集合的克制倍率（对齐 Web chart.phantom + calculateTypeModifier）：
     * 克制加法叠加（每克制一次 +100%）、抵抗乘法叠加（每抵抗一次 ×50%）。
     */
    private fun phantomTypeModifier(defender: PetForm): Double {
        var weakCount = 0
        var resistCount = 0
        val primary = getTypeEffectiveness("phantom", defender.primaryType)
        if (primary > 1.0) weakCount++ else if (primary < 1.0) resistCount++
        defender.secondaryType?.let {
            val m = getTypeEffectiveness("phantom", it)
            if (m > 1.0) weakCount++ else if (m < 1.0) resistCount++
        }
        return (1.0 + weakCount) * Math.pow(0.5, resistCount.toDouble())
    }

    /** 计算单方向伤害并构造展示模型。 */
    private fun toOutcome(
        attacker: PetForm,
        defender: PetForm,
        attackerSlot: FighterSlot,
        defenderSlot: FighterSlot,
        skill: Skill,
        skillSlotIndex: Int,
        aStats: FfiPetStats,
        dStats: FfiPetStats,
        rankModifier: Double,
        bloodline: String?,
        status: StatusModifiers,
        defenderStatus: StatusModifiers,
        attackerLevel: Int = 60,
    ): DamageOutcome {
        // 特性按技能分别判定（勇敢看能耗、向心力看槽位、热成像看系别…），禁止侧级一刀切
        // （B50 · ADR-315；引擎单点，本层只组上下文）。
        val traitResult = queryTraitPower(
            attacker = attacker,
            attackerSlot = attackerSlot,
            defender = defender,
            defenderSlot = defenderSlot,
            skill = skill,
            skillSlotIndex = skillSlotIndex,
            status = status,
            defenderStatus = defenderStatus,
            aStats = aStats,
            dStats = dStats,
        )
        val result = calculateDamage(
            attacker = aStats,
            defender = dStats,
            skill = FfiSkill(
                name = skill.name,
                basePower = skill.power,
                category = if (skill.category == "physical") {
                    FfiSkillCategory.PHYSICAL
                } else {
                    FfiSkillCategory.MAGICAL
                },
            ),
            context = buildContext(attacker, defender, skill, rankModifier, bloodline, status, attackerLevel, traitResult),
        )
        val bd = result.breakdown
        val merged = TraitPowerQuery.merge(status.traitPowerPercent, 0, 0, traitResult)
        return DamageOutcome(
            attackerName = attacker.petName,
            defenderName = defender.petName,
            skillName = skill.name,
            damage = result.damage,
            hpPercent = result.hpPercent,
            basePowerZone = bd.basePowerZone,
            effectivePower = bd.effectivePower,
            displayPower = bd.displayPower,
            attackValue = bd.attackValue,
            defenseValue = bd.defenseValue,
            levelCoefficient = bd.levelCoefficient,
            rawDamage = bd.rawDamage,
            traitName = effectiveTraitName(attacker),
            traitAppliedPercent = merged.traitPercent,
            traitKnown = traitResult?.known ?: false,
            traitDeterminate = traitResult?.determinate ?: false,
            traitMissing = traitResult?.missing ?: emptyList(),
        )
    }

    /** 形态生效特性名（普通形态取 traitName，首领形态回退 leaderTraitName，与图鉴展示同源）。 */
    private fun effectiveTraitName(pet: PetForm): String? = pet.traitName ?: pet.leaderTraitName

    /**
     * 特性威力查询（B50 · ADR-315：引擎单点 `trait_power_preview`，逐技能）。
     *
     * 条件上下文只传「调用方确实知道」的值：上回合系别为空 = 未知（省略该字段），
     * 否则 Rust 侧会当作「已知且为空」判为不生效（L1-019 禁止静默按 0，对齐 Web `traitPowerOf`）。
     * 已知缺口：Android `Skill` 模型未透传 `has_additional_effects`（seed 有列、模型没接），
     * 省略 → 引擎按 false 处理（仅影响「不移」类判定，与旧手填口径一致）。
     */
    private fun queryTraitPower(
        attacker: PetForm,
        attackerSlot: FighterSlot,
        defender: PetForm,
        defenderSlot: FighterSlot,
        skill: Skill,
        skillSlotIndex: Int,
        status: StatusModifiers,
        defenderStatus: StatusModifiers,
        aStats: FfiPetStats,
        dStats: FfiPetStats,
    ): TraitPowerQuery.Result? {
        val traitName = effectiveTraitName(attacker) ?: return null
        val request = org.json.JSONObject().apply {
            put("traitName", traitName)
            put("skillName", skill.name)
            put("skillType", skill.type)
            put("skillEnergyCost", skill.cost)
            put("skillIsAttack", skill.category == "physical" || skill.category == "magical")
            put("selfTypes", org.json.JSONArray(listOfNotNull(attacker.primaryType, attacker.secondaryType)))
            put("selfCarriedSkillTypes", org.json.JSONArray(attackerSlot.skills.map { it.type }))
            put("skillSlotIndex", skillSlotIndex)
            put("enemyCarriedEnergyCosts", org.json.JSONArray(defenderSlot.skills.map { it.cost }))
            put("enemyCarriedSkillTypes", org.json.JSONArray(defenderSlot.skills.map { it.type }))
            put("enemyHasLeaderForm", defender.formType == "leader")
            if (status.lastTurnUsedSkillTypes.isNotEmpty()) {
                put("lastTurnUsedSkillTypes", org.json.JSONArray(status.lastTurnUsedSkillTypes))
            }
            // 先手口径 = 双方当前有效速度（技能先手等级不建模，速度相等判攻击方先手，对齐 Web）
            put("selfMovesFirst", aStats.speed + status.speedChange >= dStats.speed + defenderStatus.speedChange)
            put("enemyMeteorStacks", defenderStatus.starfallStacks)
        }.toString()
        return TraitPowerQuery.query(request)
    }

    /**
     * 构造战斗上下文：本系加成 1.25（同系，对齐 Flutter orchestrator sameTypeModifier）+ 属性克制 + 攻防状态系数。
     *
     * 特性三通道合并（B50 · ADR-315）：手填 `traitPowerPercent` 非 0 优先 → 引擎
     * `determinate` 自动值（`powerPercentDelta` / `fixedPower` 通道与手填同通道相加）。
     *
     * 血脉（[bloodline] 中文名，如「草系血脉」「首领血脉」）仅作为语义字段承载进
     * FfiBattleContext（bloodline_type / bloodline_element），静态伤害公式不消费
     *（对齐 Flutter damage_core 基准：血脉只经引擎层愿力冲击/血脉特性间接影响伤害）。
     */
    private fun buildContext(
        attacker: PetForm,
        defender: PetForm,
        skill: Skill,
        rankModifier: Double,
        bloodline: String?,
        status: StatusModifiers,
        attackerLevel: Int = 60,
        traitResult: TraitPowerQuery.Result? = null,
    ): FfiBattleContext {
        // 系别查表克制（B50-4：克制加法 / 抵抗乘法，对齐 boundary-common::type_multiplier；
        // 旧 maxOf(主,副) 在双属性一克一抗时会差 2×）——手动覆盖时以此为准的替代值
        val chartModifier = typeModOf(skill.type, defender)
        val typeModifier = when (status.typeOverride) {
            "resist" -> 0.5
            "normal" -> 1.0
            "weak" -> 2.0
            "double" -> 4.0
            else -> chartModifier
        }
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = status.traitPowerPercent,
            manualSkillPercent = status.skillPowerPercent,
            manualFixedPower = status.fixedPowerDelta,
            result = traitResult,
        )
        return FfiBattleContext(
            attackerLevel = attackerLevel,
            fixedPowerDelta = merged.fixedPowerDelta,
            // 2026-11-05 修正：原实现传 1.0，而引擎语义是「+100% 威力」（effective = base × (1 + delta)），
            // 与 Web（powerPercentDelta: 0）不一致且使伤害翻倍。现按用户「技能威力%」取值。
            powerPercentDelta = merged.powerPercentDelta / 100.0,
            traitPowerPercentDelta = merged.traitPercent / 100.0,
            sameTypeModifier = if (sameType(attacker, skill.type)) 1.25 else 1.0,
            typeModifier = typeModifier,
            attackDefenseRankModifier = rankModifier,
            finalModifier = (1.0 + status.damageBonusPercent / 100.0) * (1.0 - status.damageReducePercent / 100.0),
            roundingMode = FfiRoundingMode.NORMAL,
            // 游戏不存在「无血脉」：空血脉按攻击方首个系别兜底（2026-11-20 用户口径），
            // 保证引擎的系别血脉判定（愿力冲击替换等）与游戏默认一致。
            bloodlineType = bloodlineSemantics(bloodline).first ?: "type",
            bloodlineElement = bloodlineSemantics(bloodline).second ?: attacker.primaryType,
        )
    }

    /**
     * 血脉中文名 → FFI 血脉语义（bloodline_type / bloodline_element）。
     *
     * 与本地对战快照共用 [BloodlineSemantics]（L2-011 单一真相源）：
     * - 「首领血脉」→ ('leader', null)：首领血脉无属性元素，元素回退由调用方
     *   取精灵主系（对齐 Flutter team_adapter 血脉兜底规则）。
     * - 「X系血脉」→ ('type', 英文元素名)：元素名对齐 damage-core 18 系枚举。
     */
    private fun bloodlineSemantics(name: String?): Pair<String?, String?> =
        BloodlineSemantics.resolve(name)

    /**
     * 形态默认血脉名 = 首个系别（游戏不存在「无血脉」，默认取主系；2026-11-20 用户口径）。
     * 单一真相源 = [BloodlineSemantics.nameOfElement]（Rust BLOOD_TABLE）。
     */
    private fun defaultBloodlineName(pet: PetForm): String? =
        BloodlineSemantics.nameOfElement(pet.primaryType)

    private fun sameType(pet: PetForm, skillType: String): Boolean =
        pet.primaryType == skillType || pet.secondaryType == skillType

    /** 判定是否参与伤害计算的攻击技能（物理/魔法且威力 > 0）。 */
    private fun Skill.isAttackSkill(): Boolean =
        this.power > 0 && (this.category == "physical" || this.category == "magical")

    /** 统计精灵可用的攻击技能数（槽位默认填充判定）。 */
    private suspend fun PetForm.attackSkillsCount(repo: PetRepository): Int =
        repo.skillsForForm(id).count { it.power > 0 && (it.category == "physical" || it.category == "magical") }

    /** PetForm 六维 → FFI 基础种族值。 */
    private fun PetForm.toBaseStats() = FfiPetBaseStats(
        hp = hp,
        attack = attack,
        magicAttack = magicAttack,
        defense = defense,
        magicDefense = magicDefense,
        speed = speed,
    )
}
