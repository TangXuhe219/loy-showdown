package com.loyshowdown.feature.team.viewmodel

import android.app.Application
import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.TempLineupStore
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.ChainFinalForms
import com.loyshowdown.core.data.model.LineupRecognizerResult
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.RANDOM_SKILL_GAME_ID
import com.loyshowdown.core.data.model.PetBaseStats
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetPosition
import com.loyshowdown.core.data.model.PetPositionAnalyzer
import com.loyshowdown.core.data.model.PetPositionResult
import com.loyshowdown.core.data.model.PetSpeciesAnalyzer
import com.loyshowdown.core.data.model.PetUsageEntry
import com.loyshowdown.core.data.model.PositionAnalysisInput
import com.loyshowdown.core.data.model.PositionRuleExplanation
import com.loyshowdown.core.data.model.PositionTraitInfo
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.team.TeamSnapshotBuilder
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillCategory
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.data.model.SkillInfo
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamCoverage
import com.loyshowdown.core.data.model.TeamPositionSummary
import com.loyshowdown.core.data.model.TeamRole
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.model.TeammateRecommendationResult
import com.loyshowdown.core.data.model.TeammateRecommender
import com.loyshowdown.core.data.model.TransmissionSimulator
import com.loyshowdown.core.data.model.TypeChartAnalyzer
import com.loyshowdown.core.data.model.UnknownMappingReport
import com.loyshowdown.core.data.model.UnknownMappingType
import com.loyshowdown.core.data.model.parsePetCommentEntries
import com.loyshowdown.core.data.model.parseSkillNamesFromComment
import com.loyshowdown.core.data.model.RANDOM_IV_SENTINEL
import com.loyshowdown.core.data.model.RANDOM_PET_BASE
import com.loyshowdown.core.data.model.RANDOM_SKILL_GAME_ID
import com.loyshowdown.core.data.model.decodeLineupCode
import com.loyshowdown.core.data.model.elementNameToGameUnitType
import com.loyshowdown.core.data.model.elementToTypeShortName
import com.loyshowdown.core.data.model.encodeLineupCode
import com.loyshowdown.core.data.model.hashLineupCode
import com.loyshowdown.core.data.model.natureIdToModifier
import com.loyshowdown.core.data.model.natureIdToName
import com.loyshowdown.core.data.model.nonPercentAttrToStatKey
import com.loyshowdown.core.data.model.percentAttrToStatKey
import com.loyshowdown.core.data.model.statKeyToNonPercentAttr
import com.loyshowdown.core.data.model.statKeyToPercentAttr
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.model.parseBloodlineId
import com.loyshowdown.core.data.model.parseNatureId
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.data.repository.TeamSyncRepository
import com.loyshowdown.core.data.repository.AnalyticsRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.AiAssistantRepository
import com.loyshowdown.core.data.service.MappingDetector
import com.loyshowdown.core.data.capture.LocalPetBoxSource
import com.loyshowdown.core.data.model.BoxPickRow
import com.loyshowdown.core.data.model.PetBoxPet
import com.loyshowdown.core.data.model.PetBoxSnapshot
import com.loyshowdown.core.data.model.SkillMatch
import com.loyshowdown.core.data.model.TraitMatch
import com.loyshowdown.core.data.repository.PetBoxRepository
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.components.TransmissionPreviewState
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.data.model.natureOptions
import com.loyshowdown.feature.team.data.PopularOffenders
import com.loyshowdown.feature.team.data.autoSyncTeamsAfterLocalChange
import com.loyshowdown.core.common.CoinTip
import dagger.hilt.android.lifecycle.HiltViewModel
import uniffi.loy_showdown_ffi.getFullTypeChart
import uniffi.loy_showdown_ffi.suggestTeamEditJson
import uniffi.loy_showdown_ffi.deriveThreatsJson
import uniffi.loy_showdown_ffi.suggestCounterPickV2Json
import uniffi.loy_showdown_ffi.lineupAnalyzeJson
import javax.inject.Inject
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 队伍编辑 ViewModel — 管理 6 个精灵槽位的编队、队伍保存/加载、阵容码导入/导出、草稿恢复。
 *
 * 数据流：
 * - 初始化时加载可用精灵列表和已保存队伍
 * - 用户选择槽位 → 选择精灵 → 填入槽位
 * - 支持保存当前队伍到本地、加载已保存队伍
 * - 阵容码导入：decodeLineupCode → MappingDetector 检测 → 静默上报 → 填充槽位
 * - 阵容码导出：当前队伍 → encodeLineupCode → 剪贴板
 * - 草稿（对齐 Flutter team_draft_provider）：新建队伍未保存返回时持久化到 SharedPreferences，
 *   下次新建进入时提示恢复；保存成功后清除
 * - 公开模式发布（2026-08-23，对齐 Flutter team_edit_page._onSave 公开分支）：已接服务端
 *   POST /social/lineups（publishLineup）。未登录先弹登录引导对话框（跳 login 路由）并中止保存；
 *   已登录弹发布确认对话框（标题/描述输入）→ 本地保存 + publishLineup → 成功「发布成功」、
 *   失败「本地已保存，但广场同步失败：详情」
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class TeamEditViewModel @Inject constructor(
    private val application: Application,
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    private val mappingDetector: MappingDetector,
    private val tempLineupStore: TempLineupStore,
    private val authRepository: AuthRepository,
    private val socialRepository: SocialRepository,
    private val analyticsRepository: AnalyticsRepository,
    /** ADR-048 F-3：运营埋点（`team_edit_save` 为北极星核心动作 A）。 */
    private val eventTrackRepository: EventTrackRepository,
    /** ADR-089 W4：保存后自动增量云同步（fire-and-forget）。 */
    private val teamSyncRepository: TeamSyncRepository,
    /** ADR-076 P3b：LLM 对话接入（SSE 流式；解除 ADR-045 Android PENDING）。 */
    private val aiAssistantRepository: AiAssistantRepository,
    /** B4-8「使用已有配置」：本地已保存精灵配置（BuildPickerSheet 数据源）。 */
    private val petBuildRepository: com.loyshowdown.core.data.repository.PetBuildRepository,
    /** ADR-301「从盒子选择」：本机实时盒子快照（live 来源，与 PetBoxViewModel 同源）。 */
    private val petBoxSource: LocalPetBoxSource,
    /** ADR-301「从盒子选择」：云端中转盒子快照（cloud 来源）。 */
    private val petBoxRepository: com.loyshowdown.core.data.repository.PetBoxRepository,
) : ViewModel() {

    companion object {
        private const val TAG = "TeamEditViewModel"

        /** 数据充分性闸门：总出场场次下限（M5 数据飞轮；与 Web popularOffenders.ts 同值）。 */
        private const val DATA_MIN_TOTAL_USAGE = 50

        /** 威胁清单条数上限（与 Web popularOffenders.ts 同值）。 */
        private const val OFFENDER_LIMIT = 8

        /** 队伍默认标签（对齐 Flutter kDefaultTags：平衡队/体系队/科研/原创/转载）。
         *  2026-11-21 补「搬运」：与「转载」同义（用户裁定打任一词、筛任一词都要能搜到；
         *  服务端 expand_tag_synonyms 展开同组匹配，Web 候选同步）。 */
        val DEFAULT_TAGS = listOf("平衡队", "体系队", "科研", "原创", "转载", "搬运")

        /** 草稿存储文件名（SharedPreferences，与 Flutter SharedPreferences 默认实例隔离）。 */
        private const val DRAFT_PREFS = "team_draft"

        // ── 「不再提示」本会话抑制标记（2026-11-21 · RM-UI-011）──
        // 用户语义：**未勾选**确认 → 只在「本次会话内」不再弹，不落任何持久化标记。
        // 放 companion（进程级）而不是实例字段：TeamEditViewModel 随导航重建，
        // 实例字段会让「离开编辑页再回来」重新弹窗，违背「本次会话」。
        // App 进程结束即清空 = 下次启动仍会弹（与 Web 刷新页面后重弹同口径）。
        @Volatile private var modeGuideSessionAcked = false
        @Volatile private var ivTipSessionAcked = false

        /** 草稿 key（对齐 Flutter team_draft_provider 的 _kTeamDraftKey 'team_draft.json'）。 */
        private const val DRAFT_KEY = "team_draft.json"

        // ── 阵容码属性映射（ADR-064 D1/D2 收敛：表数据源 = Rust `core/lineup-code`，
        // 经 `LineupCode.kt` 薄壳懒加载暴露；此前本类与 LineupScanResultViewModel /
        // LineupShareViewModel 三处各持一份硬编码副本 —— 漂移风险，ADR-063 P2 销账）──
        // 阵容码 ivAttributes 携带的是「加点属性类型 ID」（最多 3 个），而非具体数值；
        // 游戏里对某属性加点即视为加满（+60），故导入时命中属性填 60，导出时从 ivXxx>0 反查属性 ID。
        // 注意 PERCENT（79-84，natureData 段 / IV）与非 PERCENT（1-6，posAttr/negAttr 段 / 性格 ±）
        // 是两个编码空间，不可混用（2026-09-21 三缺陷事故根因）。
    }

    /** UI 状态 */
    data class UiState(
        val teamName: String = "我的队伍",
        val slots: List<TeamSlot> = List(6) { TeamSlot() },
        val availablePets: List<PetForm> = emptyList(),
        /**
         * 盒子选择行（ADR-301「从盒子选择」，2026-11-07）。
         * 装载 = 本机实时快照 → 云端中转（与 PetBoxViewModel 同优先级）；form=null = 图鉴缺失。
         */
        val boxPickRows: List<BoxPickRow> = emptyList(),
        /** 盒子选择行装载中（BoxPickerSheet 转圈）。 */
        val isBoxLoading: Boolean = false,
        val selectedSlotIndex: Int? = null,
        val savedTeams: List<Team> = emptyList(),
        val isLoading: Boolean = false,
        val error: String? = null,
        /** 正在技能/性格/血脉配置的槽位索引（null = 未打开配置面板） */
        val editingSlotIndex: Int? = null,
        /** 当前编辑槽位的候选技能（该精灵全部可学技能，skillsForForm 真实数据） */
        val slotSkills: List<Skill> = emptyList(),
        /** 技能选择器分类方式（2026-10-04 用户设置；SkillConfigSheet 消费）。 */
        val skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
        /** 阵容码导入/导出对话框文本 */
        val lineupCodeText: String = "",
        /** true=导入模式，false=导出模式 */
        val isImportMode: Boolean = true,
        /** 是否显示阵容码对话框 */
        val showLineupCodeDialog: Boolean = false,
        /**
         * 导出提示（ADR-063 D6，2026-09-25，对齐 Web exportLineupCode 缺槽明示）：
         * 缺槽点名 / pokedexNo 末级兜底提示等；导出对话框列出全部明细，
         * TopAppBar 复制链路以 Snackbar 汇总提示（原实现缺槽静默跳过、兜底零知情）。
         */
        val exportNotices: List<String>? = null,
        /** 导入结果消息（成功/警告/错误） */
        val importMessage: String? = null,
        /**
         * 导入完成后的映射警告列表（非空时 UI 弹「导入完成（有警告）」对话框，对齐 Flutter
         * _showImportWarnings；展示后调 clearImportWarnings 清除）。P1-5：原实现仅 Log.i 静默。
         */
        val importWarnings: List<String>? = null,
        // ADR-057：结构化缺失（警告对话框内的手动补选入口）+ 待上报更正队列 + 导入码哈希
        val importMissingPets: List<MissingPetInfo> = emptyList(),
        val importMissingSkills: List<MissingSkillInfo> = emptyList(),
        /** ADR-066 D4 冲突/错配询问项（导入警告对话框内三选一行）。 */
        val importAsks: List<MappingAsk> = emptyList(),
        /** ADR-066 D1/D2 本次导入自动落的票键（撤销入口按 (type, game_id) 寻址）。 */
        val importAutoVoteKeys: List<Pair<String, Int>> = emptyList(),
        val pendingCorrections: List<MappingCorrectionDraft> = emptyList(),
        val importLineupHash: String? = null,
        /** 导入确认信息（解码成功待用户确认；null = 无需确认，对齐 Flutter 导入确认对话框） */
        val importConfirm: ImportConfirmInfo? = null,
        /** 当前选中的共鸣魔法 itemId（null = 不携带，对齐 Flutter _resonanceMagic） */
        val resonanceMagicId: Int? = null,
        /**
         * 已上线共鸣魔法清单（数据驱动菜单，对齐 Flutter releasedResonanceMagicListProvider）。
         * 2026-08-25 P0 数据源闭环：loadResonanceMagics 从 PetRepository（Rust FFI
         * resonance_magics 表）拉取并按 is_released 过滤；FFI 异常回退常量兜底。
         */
        val resonanceMagics: List<ResonanceMagic> = ResonanceMagics.ALL,
        /** 公开/私有模式：true=公开阵容，false=私有阵容（对齐 Flutter _isSharedMode）。 */
        val isSharedMode: Boolean = false,
        /** 公开/私有切换引导弹窗（2026-11-20）：点击模式横幅且未勾选「不再提示」时弹出，确认后才真正切换。 */
        val showModeGuideDialog: Boolean = false,
        /**
         * 个体值加点说明弹窗（2026-11-21 · RM-UI-011，对齐 Web `iv_warning` 弹窗）：
         * 未落「不再提示」账号级标记时进入阵容编辑自动弹一次；勾选 +「我知道了」才永久关闭。
         */
        val showIvTipDialog: Boolean = false,
        /** 18×18 属性克制矩阵（chart[attack][defend]，Rust core getFullTypeChart） */
        val typeChart: Map<String, Map<String, TypeChartAnalyzer.Relation>> = emptyMap(),
        /** 系别反查快照（ADR-312：抵抗面/打击面 chip 点击轻提示数据源，克制表加载后预生成） */
        val typeHints: TypeChartAnalyzer.TypeMatchupHints = TypeChartAnalyzer.TypeMatchupHints(),
        /** 队伍定位聚合（PetPositionAnalyzer.analyzeTeamPositions 产物，六维分析板块 1/2 数据源） */
        val teamPositions: TeamPositionSummary? = null,
        /** 队伍弱点计数：属性英文名 → 被克制精灵数（板块 3/4 数据源） */
        val teamWeaknessCounts: Map<String, Int> = emptyMap(),
        /** 队伍抵抗面计数：属性英文名 → 受益精灵数（板块 5 数据源） */
        val teamResistanceCounts: Map<String, Int> = emptyMap(),
        /** 队伍打击面（板块 6 数据源，基于全队攻击技能属性） */
        val teamPetCoverage: TeamCoverage? = null,
        /** 队友推荐结果（仅 0<成员<6 时有值；2026-09-16 起为 TeammateRecommender 缺口标签引擎全量实现，原「简化版 [TODO-推荐]」注释过时，ADR-063 D8 清理） */
        val teammateRecommendation: TeammateRecommendationResult? = null,
        /**
         * AI 完善提案（ADR-040 · Rust team-advisor 引擎经 FFI suggestTeamEditJson）。
         * null = 未生成 / 引擎不可用；UI 显示提案卡（采纳/换一个/关闭）。
         */
        val aiProposal: AiProposalUi? = null,
        /**
         * 弱点×热门威胁交叉视图（ADR-060 AD-10 落地面 1，threatCrossViewJson 产物）。
         * 空列表 = 无易被克制属性 / 威胁精灵不在图鉴 → 板块整体隐藏（降级不渲染噪音）。
         */
        val threatCross: List<ThreatCrossUi> = emptyList(),
        /**
         * v2 反制推荐（ADR-060 v2.2 · AD-12：技能池配装 + 伤害实证 确1/确2/接N发；
         * 唯一一只 + 方向 + 理由；suggestCounterPickV2Json 产物）。
         */
        val v2Pick: CounterPickV2Ui? = null,
        /**
         * 配队分析报告（ADR-368）：开放态 / 引擎输出 / 忙碌 / 错误 / 勾选建议。
         * 输出为 `lineup_analysis/v1` JSON（Rust 契约），Compose 只读渲染。
         */
        val lineupAnalysisOpen: Boolean = false,
        val lineupAnalysis: JsonObject? = null,
        val lineupAnalysisBusy: Boolean = false,
        val lineupAnalysisError: String? = null,
        val lineupAnalysisSelected: Set<String> = emptySet(),
        /** 报告 AI 参谋正文（ADR-368 P6.4 Android；ephemeral，不落会话历史）。 */
        val lineupAiText: String = "",
        /** 报告 AI 从引擎建议里挑出的 picks（≤3；非法 id 已在解析时丢弃）。 */
        val lineupAiPicks: List<LineupAiPickUi> = emptyList(),
        val lineupAiStreaming: Boolean = false,
        val lineupAiError: String? = null,
        /** 打开报告时的槽位快照（撤销本次应用）。 */
        val lineupAnalysisSnapshot: List<TeamSlot>? = null,
        /**
         * 发布用引擎分析快照原文（B63 2026-11-28 · ADR-402）：[runLineupAnalysis] 成功时
         * 缓存 `lineupAnalyzeJson` 的**原始输出串**（发布零重序列化，不另造口径），
         * 与 [lineupAnalysisInputSig] 同写同刷；独立于报告面板开关（关面板后发布仍可复用）。
         */
        val lineupAnalysisRawJson: String? = null,
        /** 生成 [lineupAnalysisRawJson] 时的队伍指纹（槽位内容 + 共鸣魔法；失配 = 分析已过期）。 */
        val lineupAnalysisInputSig: String? = null,
        /**
         * AI 军师对话消息流（ADR-076 P3b：LLM 对话接入，SSE 流式；正文/思考/提案分通道，
         * 提案为服务端校验后的结构体——LLM 出选择、引擎出数值+校验，F8 修订口径）。
         */
        val aiMessages: List<AiChatMessageUi> = emptyList(),
        /** AI 军师流式进行中（输入区禁发，气泡显示思考态）。 */
        val aiStreaming: Boolean = false,
        /** 无可用模型档案（Android 首版不做档案 CRUD；引导去 Web/Windows 端配置）。 */
        val aiProfileMissing: Boolean = false,
        /** 保存前合理性校验确认消息（非 null 时 UI 弹确认对话框，对齐 Flutter _showValidationConfirmDialog） */
        val pendingSaveCheck: String? = null,
        /** 队伍标签（对齐 Flutter TagEditor，默认标签见 companion DEFAULT_TAGS） */
        val tags: List<String> = emptyList(),
        /** 队伍描述（多行文本，对齐 Flutter GameRichTextEditor 的纯文本降级版） */
        val description: String = "",
        /**
         * B4-8 资源引用面板词库（阵容思路编辑器【精灵:xx】等标记插入；数据构建同
         * ArticleEditorViewModel.loadLexicon 口径，失败降级空词库——属性/血脉静态仍可用）。
         */
        val resourceLexicon: com.loyshowdown.core.ui.components.ResourceLexiconData =
            com.loyshowdown.core.ui.components.ResourceLexiconData(),
        /** B4-8「使用已有配置」数据源：本地已保存精灵配置（BuildPickerSheet 消费）。 */
        val savedBuilds: List<com.loyshowdown.core.data.model.PetBuild> = emptyList(),
        /** 一次性提示消息（g2 同家族拦截 / 保存成功等，UI 显示 Snackbar 后清空） */
        val blockMessage: String? = null,
        /**
         * 是否显示发布确认对话框（公开模式已登录，等待标题/描述输入）。
         * 对齐 Flutter _showPublishConfirmDialog：确认后本地保存 + publishLineup。
         */
        val showPublishConfirmDialog: Boolean = false,
        /**
         * 是否显示登录引导对话框（公开模式未登录）。
         * 对齐 Flutter _showLoginGuideDialog：「去登录」跳 login 路由并中止保存流程
         * （未登录不落本地，避免「本地已保存但广场同步失败」的歧义提示）。
         */
        val showLoginGuideDialog: Boolean = false,
        /** 发布中（publishLineup 请求进行中，禁用确认按钮防重复提交）。 */
        val isPublishing: Boolean = false,
        /** 本地保存中（P2-6：保存按钮显示 loading 并禁用，对齐 Flutter _saving 状态）。 */
        val isSaving: Boolean = false,
        /**
         * 当前编辑槽位精灵的单精灵定位分析结果（P1-4，编辑面板头部定位标签数据源）。
         * openSkillConfig 时计算；null = 未打开面板 / chart 未就绪 / 无精灵。
         */
        val slotPosition: PetPositionResult? = null,
        /** 定位标签规则说明弹窗内容（点击头部标签生成；UI 展示后调 clearSlotPositionRule 清除）。 */
        val slotPositionRule: PositionRuleExplanation? = null,
        /**
         * 传动模拟内嵌预览（ADR-408 AD-1，2026-11-25）：技能 tab 4 槽全满且任一技能
         * 传动值 > 0 时非 null（含引擎结果 / 计算中 / 不可用三态），否则 null → 整块不渲染。
         * 由 init 内的状态收集器统一刷新（覆盖技能增删 / 排序 / 套用配置 / 换形态全部写入路径）。
         */
        val transmissionPreview: TransmissionPreviewState? = null,
        /**
         * 保存/发布成功事件（UI 监听到 true 后 pop 返回列表页并重置为 false）。
         * 对齐 Flutter `_onSave` 成功后 `Navigator.pop()`。
         */
        val saveCompleted: Boolean = false,
    )

    /** 导入确认信息（解码成功后待用户确认的摘要，纯数据）。 */
    data class ImportConfirmInfo(
        /** 解码后的阵容（确认后填充槽位）。 */
        val decoded: DecodedLineup,
        /**
         * 原始阵容码完整文本（含备注）。
         *
         * 2026-08-27（Phase B）：确认后填充阶段用它解析备注中的精灵名/技能名
         * （按名兜底的唯一真相源）并计算上报哈希（hashLineupCode）。
         */
        val fullCode: String,
        /** 精灵数量（确认框展示「将导入 N 只精灵」）。 */
        val petCount: Int,
        /** 共鸣魔法名（null = 不携带）。 */
        val magicName: String?,
    )

    /**
     * 队伍编辑草稿（新建队伍未保存时自动持久化，对齐 Flutter TeamDraft）。
     *
     * 序列化到 SharedPreferences（key 'team_draft.json'），仅存标识符
     * （petFormId / 技能 ID / 性格名 / 血脉名 / 个体值），恢复时经 availablePets 重建 [TeamSlot]。
     */
    data class TeamDraft(
        /** 队伍名称。 */
        val teamName: String,
        /** 队伍标签。 */
        val tags: List<String>,
        /** 共鸣魔法 itemId（null = 未选择）。 */
        val resonanceMagicId: Int?,
        /** 是否公开阵容模式。 */
        val isSharedMode: Boolean,
        /** 6 个槽位的草稿（null = 空槽位）。 */
        val slots: List<TeamDraftSlot?>,
    ) {
        /** 是否有实际内容（至少一个槽位有精灵，对齐 Flutter TeamDraft.hasContent）。 */
        val hasContent: Boolean get() = slots.any { it != null }
    }

    /** 草稿槽位（[TeamSlot] 的可序列化表示，对齐 Flutter TeamDraftSlot）。 */
    data class TeamDraftSlot(
        /** 精灵形态 ID；随机槽位（slotType=random）无绑定精灵，为 null。 */
        val petFormId: String?,
        val skills: List<Int>,
        val nature: String?,
        val bloodline: String?,
        val ivHp: Int,
        val ivAttack: Int,
        val ivMagicAttack: Int,
        val ivDefense: Int,
        val ivMagicDefense: Int,
        val ivSpeed: Int,
        /** 槽位类型（normal/random）；旧草稿 JSON 无此字段 → 默认 normal。 */
        val slotType: String = "normal",
        /** 随机精灵指定属性（英文枚举名）；旧草稿 JSON 无此字段 → null。 */
        val randomType: String? = null,
        /** 咕噜球类型（BallType.name 字符串；null = 未指定）；旧草稿 JSON 无此字段 → null。 */
        val ballType: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 技能查询缓存（按 formUid，避免六维分析重复 FFI 查询）。 */
    private val skillsCache = mutableMapOf<String, List<Skill>>()

    /** 推荐排除集（「换一个」累积，内存态；对齐 Flutter _excludedRecommendFormUids）。 */
    private var excludedRecommendIds: Set<String> = emptySet()

    /** 队伍是否已保存（保存成功后置 true；退出时据此跳过存草稿，对齐 Flutter _teamSaved）。 */
    private var teamSaved = false

    /**
     * 当前正在编辑的队伍 ID（null = 新建队伍）。
     *
     * 由 [loadTeamById] 设置（编辑已有队伍进入时）。保存/发布时若非空则
     * 复用原 id 走「更新」语义（Rust saveTeam 按 id upsert），对齐 Flutter
     * `_onSave` 的 `widget.team?.id` 分支（有 id → updateTeam）；为 null 时
     * 生成新 id 走「新建」。
     *
     * 修复（2026-08-24，P0-1）：原实现保存时恒用 `System.currentTimeMillis()`
     * 生成新 id，编辑已有队伍保存后会残留旧队伍 + 新增同名重复队伍。
     */
    private var editingTeamId: String? = null

    /** 六维分析/推荐重算任务（快速连续操作时取消上一次，避免旧结果覆盖新状态）。 */
    private var recomputeJob: Job? = null

    /** 公开/私有切换引导「不再提示」标记（DataStore 镜像缓存；toggleSharedMode 同步判读用）。 */
    private var modeGuideDismissed: Boolean = false

    init {
        loadBaseline()
        // 技能选择器分类方式（2026-10-04 用户设置；DataStore 变化即时反映到技能选择面板）。
        viewModelScope.launch {
            SettingsDataStore.skillGroupModeFlow(application).collect { stored ->
                _uiState.value = _uiState.value.copy(skillGroupMode = SkillGroupMode.fromStored(stored))
            }
        }
        // 公开/私有切换引导「不再提示」标记（2026-11-20；镜像到内存供点击横幅时同步判读）。
        viewModelScope.launch {
            SettingsDataStore.teamModeGuideDismissedFlow(application).collect { dismissed ->
                modeGuideDismissed = dismissed
            }
        }
        // 个体值说明弹窗（2026-11-21 · RM-UI-011）：未落账号级标记且本会话未确认 → 自动弹一次。
        viewModelScope.launch {
            SettingsDataStore.teamIvTipDismissedFlow(application).collect { dismissed ->
                val shouldShow = !dismissed && !ivTipSessionAcked
                _uiState.value = _uiState.value.copy(
                    showIvTipDialog = if (shouldShow) true else _uiState.value.showIvTipDialog && !dismissed,
                )
            }
        }
        // 账号级「不再提示」拉取（换设备/重装后已读标记回来）：远端 true → 覆盖本地镜像。
        viewModelScope.launch { syncUiHintsOnce() }
        loadResourceLexicon()
        // B4-8：本地已保存配置列表（槽位「使用已有配置」数据源）。
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                savedBuilds = runCatching { petBuildRepository.getAll() }.getOrDefault(emptyList()),
            )
        }
        // AD-408 AD-1（2026-11-25）：编辑槽技能组合变化 → 自动刷新技能 tab 内嵌传动预览。
        // 键 =「编辑槽索引 + 该槽槽序 + 技能池 id 列表」（不含 transmissionPreview 本身，
        // 避免自身回写触发回流）；覆盖技能勾选/移除/拖拽排序/套用已有配置/换形态全部写入路径。
        // 技能池 id 列表按 slotSkills 引用缓存：AI 流式逐 token 更新 UiState 时不重复 O(池) 映射。
        viewModelScope.launch {
            var cachedPool: List<Skill>? = null
            var cachedPoolIds: List<Int> = emptyList()
            _uiState
                .map { s ->
                    val skills = s.editingSlotIndex?.let { i -> s.slots.getOrNull(i)?.skills } ?: emptyList()
                    if (s.slotSkills !== cachedPool) {
                        cachedPool = s.slotSkills
                        cachedPoolIds = s.slotSkills.map { it.id }
                    }
                    Triple(s.editingSlotIndex, skills, cachedPoolIds)
                }
                .distinctUntilChanged()
                .collect { refreshTransmissionPreview() }
        }
    }

    /**
     * B4-8：资源引用面板词库（对齐 ArticleEditorViewModel.loadLexicon 同口径：
     * 家族名+多形态精灵 marker / 技能名 / 已上线魔法 / 形态特性名去重；失败降级空词库，
     * 属性/血脉静态仍可用）。
     */
    private fun loadResourceLexicon() {
        viewModelScope.launch {
            try {
                val pets = runCatching { petRepository.getAllPets() }.getOrDefault(emptyList())
                val skills = runCatching { petRepository.getAllSkills() }.getOrDefault(emptyList())
                val magics = runCatching { petRepository.resonanceMagics() }.getOrDefault(emptyList())

                val petEntries = mutableListOf<Pair<String, String>>()
                val traitNames = mutableListOf<String>()
                val seenPet = mutableSetOf<String>()
                pets.forEach { form ->
                    val familyBase = "【精灵:${form.petName}】"
                    if (seenPet.add(familyBase)) petEntries.add(form.petName to familyBase)
                    val formMarker = if (form.formType == "default" || form.formName.isBlank()) {
                        "【精灵:${form.petName}】"
                    } else {
                        "【精灵:${form.petName}|${form.formName}|${form.formType}】"
                    }
                    if (form.formName.isNotBlank() && seenPet.add(formMarker)) {
                        petEntries.add("${form.petName}·${form.formName}" to formMarker)
                    }
                    form.traitName?.takeIf { it.isNotBlank() }?.let { traitNames.add(it) }
                }
                val magicNames = magics.filter { it.isReleased }.map { it.name }

                _uiState.value = _uiState.value.copy(
                    resourceLexicon = com.loyshowdown.core.ui.components.ResourceLexiconData(
                        petEntries = petEntries,
                        skillNames = skills.map { it.name },
                        magicNames = magicNames.distinct(),
                        traitNames = traitNames.distinct().sorted(),
                    ),
                )
            } catch (e: Exception) {
                Log.w(TAG, "阵容思路资源词库加载失败（降级空词库）: ${e.message}")
            }
        }
    }

    /**
     * 初始化加载可用精灵、已保存队伍、属性克制矩阵与共鸣魔法清单。
     *
     * 用 Deferred 承载并在 [loadTeamById] 中 await：保证「精灵/队伍基础数据就绪」是
     * 加载队伍的前置条件，避免与编辑页初始化并发竞态——槽位精灵依赖
     * [UiState.availablePets] 解析，若 availablePets 未就绪，所有已填槽会被解析成
     * null 而渲染成空白「+」槽（对齐 Flutter：编辑页进入即数据就绪，不出现空白页）。
     * 各初始化段用 try/catch 兜底，防止任一段异常中断整条初始化链导致基础数据永久为空。
     */
    private var baselineDeferred: Deferred<Unit>? = null

    private fun loadBaseline() {
        if (baselineDeferred != null) return
        baselineDeferred = viewModelScope.async {
            try {
                petRepository.initialize()
                teamRepository.initialize()
            } catch (e: Exception) {
                Log.e(TAG, "初始化仓库失败: ${e.message}")
            }
            val pets = runCatching { petRepository.getAllPets() }
                .onFailure { Log.e(TAG, "加载精灵列表失败: ${it.message}") }
                .getOrDefault(emptyList())
            val teams = runCatching { teamRepository.loadAllTeams() }
                .onFailure { Log.e(TAG, "加载队伍列表失败: ${it.message}") }
                .getOrDefault(emptyList())
            _uiState.value = _uiState.value.copy(
                availablePets = pets,
                savedTeams = teams,
            )
            // 共鸣魔法数据驱动菜单（对齐 Flutter releasedResonanceMagicListProvider 消费端）。
            loadResonanceMagics()
            // 打击面分析数据源：Rust damage-core 完整克制矩阵（18×18）。
            try {
                val chart = withContext(Dispatchers.IO) {
                    TypeChartAnalyzer.parseChart(getFullTypeChart())
                }
                _uiState.value = _uiState.value.copy(
                    typeChart = chart,
                    // ADR-312：系别反查快照与克制表同批生成（静态，不随队伍变化）
                    typeHints = TypeChartAnalyzer.matchupHints(chart),
                )
                recomputeCoverage()
            } catch (e: Exception) {
                Log.e(TAG, "加载属性克制矩阵失败: ${e.message}")
            }
        }
    }

    /**
     * 加载已上线共鸣魔法（对齐 Flutter releasedResonanceMagicListProvider）。
     * 2026-08-25 P0 数据源闭环：改从 PetRepository（Rust FFI resonance_magics 表
     * 全量 7 条）拉取并按 is_released 过滤；FFI 异常时仓库回退内置常量。
     */
    fun loadResonanceMagics() {
        viewModelScope.launch {
            val magics = petRepository.resonanceMagics().filter { it.isReleased }
            _uiState.value = _uiState.value.copy(resonanceMagics = magics)
        }
    }

    /**
     * 重新计算队伍六维分析（定位/弱点/抵抗/打击面）与队友推荐。
     *
     * 对齐 Flutter team_edit_page._buildTeamAnalysis：计算委托 PetPositionAnalyzer
     * 纯函数（chart 来自 Rust getFullTypeChart 解析产物），组件只渲染结果。
     * 槽位技能详情经 skillsCache 懒查询（suspend），故整体在协程中执行。
     */
    private fun recomputeCoverage() {
        val state = _uiState.value
        if (state.typeChart.isEmpty()) return
        recomputeJob?.cancel()
        // 六维分析 + 队友推荐为 CPU 密集纯计算，下沉 Dispatchers.Default（L1-009）。
        recomputeJob = viewModelScope.launch(Dispatchers.Default) {
            // 1. 组装成员：已配置槽位 → (PetForm, 已选技能详情)
            val members = buildList {
                state.slots.forEach { slot ->
                    val uid = slot.petFormId ?: return@forEach
                    val pet = state.availablePets.firstOrNull { it.id == uid } ?: return@forEach
                    val skills = cachedSkillsFor(uid)
                        .filter { it.id in slot.skills }
                        .map { it.toSkillInfo() }
                    add(Pair(pet, skills))
                }
            }
            // 2. 六维计算（PetPositionAnalyzer 纯函数）
            val inputs = members.map { (pet, skills) -> toPositionInput(pet, skills) }
            val positions = PetPositionAnalyzer.analyzeTeamPositions(state.typeChart, inputs)
            val weaknessCounts = PetPositionAnalyzer.teamWeaknessCounts(state.typeChart, inputs)
            val resistanceCounts = PetPositionAnalyzer.teamResistanceCounts(state.typeChart, inputs)
            val petCoverage = PetPositionAnalyzer.teamCoverage(state.typeChart, inputs)
            // 2.5 威胁面板（ADR-060 M4：弱点×热门交叉 + 反制推荐；FFI 纯本地计算零计费）
            val threatPanel = computeThreatPanel(state, members)
            // 2.6 M5 数据飞轮：阵容成型后刷新一次威胁清单（成功则重算本函数，防重入）
            refreshThreatOffenders(members.map { it.first.petName })
            // 3. 队友推荐（仅 0 < 成员 < 6 时有值，简化版）
            val recommendation = buildSimplifiedRecommendation(state, inputs, members)
            _uiState.value = _uiState.value.copy(
                teamPositions = positions,
                teamWeaknessCounts = weaknessCounts,
                teamResistanceCounts = resistanceCounts,
                teamPetCoverage = petCoverage,
                teammateRecommendation = recommendation,
                threatCross = threatPanel.first,
                v2Pick = threatPanel.second,
            )
        }
    }

    /**
     * 威胁面板计算（ADR-060 v1.7 M4-Android）：
     * ①威胁清单（PopularOffenders V0 curated）→ 图鉴装配防守/攻击面与六维
     * 　（精灵名在图鉴找不到 → 跳过不臆造，L1-019；攻击面 = 防守属性集一阶近似，
     * 　与 Web offenderCatalog 同口径，V1 使用率数据就绪后两侧同步替换）；
     * ②threatCrossViewJson → 交叉视图（每威胁精灵：它打我的属性倍率 / 我方可克面）；
     * ③suggestCounterPickJson → 全库候选四维打分 Top-5（排除已上阵物种，链级同
     * 　computeAiProposal 口径）。
     * 无成员 / FFI 异常 → 返回空（板块隐藏，绝不 panic 阻断阵容编辑主链）。
     */
    /** 六维 → JSON（v2 伤害实证输入）。 */
    private fun statsJson(form: PetForm): JsonObject = JsonObject().apply {
        addProperty("hp", form.hp)
        addProperty("attack", form.attack)
        addProperty("magic_attack", form.magicAttack)
        addProperty("defense", form.defense)
        addProperty("magic_defense", form.magicDefense)
        addProperty("speed", form.speed)
    }

    /** 技能 → JSON（v2 伤害实证输入；category = physical/magical）。 */
    private fun skillJson(skill: Skill): JsonObject = JsonObject().apply {
        addProperty("name", skill.name)
        addProperty("type_name", skill.type)
        addProperty("category", skill.category)
        addProperty("power", skill.power ?: 0)
    }

    /** v2 反制推荐「换一个」排除集（speciesId = pokedexNo）。 */
    private var v2RotateIds: Set<Long> = emptySet()

    /** 当前生效威胁清单（M5 数据飞轮：初始 V0 curated，refresh 成功后切实战数据驱动）。 */
    private var threatOffenders: List<PopularOffenders.Offender> = PopularOffenders.CURRENT

    /** 威胁清单口径戳（AD-10 阶梯：curated / usage_x_winrate；随清单切换）。 */
    private var threatOffendersSource: String = PopularOffenders.SOURCE

    /** 最近一次威胁面板装配的 ThreatV2 / CandidateV2 原始 JSON（配队分析复用，ADR-368）。 */
    @Volatile
    private var lastThreatsV2: JsonArray = JsonArray()

    @Volatile
    private var lastCandidatesV2: JsonArray = JsonArray()

    /** 防重入：威胁清单每次会话只刷新一次（成功与否都不再重复请求）。 */
    private var offendersRefreshed = false

    /** 威胁分候选（V2 装配中间态）。 */
    private data class ThreatCandidate(val petName: String, val usageCount: Long, val vsMe: Double)

    /**
     * 刷新威胁清单（ADR-060 M5 数据飞轮 V1/V2）：
     * `/analytics/pets` 使用率 × `/analytics/matchups?pet_name=X` vs-我方队伍胜率
     * → 威胁分 = usage × vs_me_winrate，Top-8 替换 V0 curated。
     * 数据闸门（entries≥4 且总出场≥DATA_MIN_TOTAL_USAGE）不过 / 任一步异常 → 保持 V0
     * （静默降级，不冒充权威，L1-019）；成功后触发一次 recomputeCoverage 重算威胁面板
     * （offendersRefreshed 防重入保证不循环）。
     */
    fun refreshThreatOffenders(myPetNames: List<String>) {
        if (offendersRefreshed || myPetNames.size < 3) return
        offendersRefreshed = true
        viewModelScope.launch(Dispatchers.Default) {
            val result = runCatching {
                val usage = analyticsRepository.getPetAnalytics(limit = 0, timeRange = "season")
                val played = usage.getAsJsonArray("entries")?.map { it.asJsonObject }
                    ?.filter { it.get("usage_count").asLong > 0 }.orEmpty()
                val totalUsage = played.sumOf { it.get("usage_count").asLong }
                if (played.size < 4 || totalUsage < DATA_MIN_TOTAL_USAGE) return@runCatching null
                val scored = played
                    .map { Triple(it.get("pet_name").asString, it.get("usage_count").asLong, it.get("win_rate").asDouble) }
                    .sortedByDescending { it.second * it.third }
                    .take(OFFENDER_LIMIT)
                val mySet = myPetNames.toSet()
                var vsMeAvailable = false
                val enriched = scored.map { (name, usageCount, globalRate) ->
                    var vsMe = globalRate
                    runCatching {
                        val matchups = analyticsRepository.getMatchups(name, limit = 200, minSamples = 5)
                        val mine = matchups.getAsJsonArray("entries")?.map { it.asJsonObject }
                            ?.filter { mySet.contains(it.get("opponent_name").asString) }.orEmpty()
                        if (mine.isNotEmpty()) {
                            vsMe = mine.map { it.get("win_rate").asDouble }.average()
                            vsMeAvailable = true
                        }
                    }
                    ThreatCandidate(name, usageCount, vsMe)
                }
                if (!vsMeAvailable) return@runCatching null // 无任何对位样本 → 达不到 V2 口径，保持 curated
                val maxThreat = enriched.maxOf { it.usageCount * it.vsMe }.coerceAtLeast(1e-9)
                enriched.sortedByDescending { it.usageCount * it.vsMe }.map {
                    PopularOffenders.Offender(
                        it.petName,
                        ((it.usageCount * it.vsMe) / maxThreat).coerceAtLeast(0.05),
                    )
                }
            }
            val list = result.getOrNull()
            if (!list.isNullOrEmpty()) {
                threatOffenders = list
                threatOffendersSource = "usage_x_winrate"
                Log.i(TAG, "威胁清单已切实战数据驱动（${list.size} 只）")
                recomputeCoverage()
            }
        }
    }

    private suspend fun computeThreatPanel(
        state: UiState,
        members: List<Pair<PetForm, List<SkillInfo>>>,
    ): Pair<List<ThreatCrossUi>, CounterPickV2Ui?> {
        if (members.isEmpty()) {
            lastThreatsV2 = JsonArray()
            lastCandidatesV2 = JsonArray()
            return Pair(emptyList(), null)
        }
        return try {
            // 成员摘要（防御属性 + 已选攻击技能属性；与 computeAiProposal 装配同构）
            val membersJson = JsonArray().apply {
                members.forEach { (pet, skills) ->
                    add(
                        JsonObject().apply {
                            add(
                                "defensive_types",
                                JsonArray().apply { listOfNotNull(pet.primaryType, pet.secondaryType).forEach { add(it) } },
                            )
                            add(
                                "attack_skill_types",
                                JsonArray().apply {
                                    skills.filter { it.category.isAttack }
                                        .map { it.type }.distinct().forEach { add(it) }
                                },
                            )
                        },
                    )
                }
            }
            // ── ① 阵容感知威胁推导（ADR-060 v2.0/AD-11：deriveThreatsJson）──
            // 威胁池 = 全图鉴按进化链（familyId）收敛到常驻最高阶形态（用户口径
            // 2026-09-30：实战基本只携带最高阶，低阶物种进池会让 2 条链霸占 6 个威胁位；
            // 首领形态为战斗内临时进化不可携带，排除）；权重 = threatOffenders（实战使用率刷新后）
            val weightByName = threatOffenders.associate { it.petName to it.threatWeight }
            val chainFinal = chainFinalForms(state)
            val poolJson = JsonArray().apply {
                chainFinal.forEach { form ->
                    add(
                        JsonObject().apply {
                            addProperty("family_id", form.pokedexNo.toLong())
                            addProperty("pet_name", form.petName)
                            val types = listOfNotNull(form.primaryType, form.secondaryType)
                            add("defensive_types", JsonArray().apply { types.forEach { add(it) } })
                            // 攻击面 = 防守属性集一阶近似（技能级攻击面在 v2 威胁装配处补全）
                            add("attack_types", JsonArray().apply { types.forEach { add(it) } })
                            addProperty("magic_defense", form.magicDefense)
                            addProperty("defense", form.defense)
                            addProperty("usage_weight", weightByName[form.petName] ?: 0.15)
                        },
                    )
                }
            }
            val deriveInput = JsonObject().apply {
                add("members", JsonParser.parseString(membersJson.toString()).asJsonArray)
                add("pool", poolJson)
                addProperty("top_n", 6)
            }
            val derived = JsonParser.parseString(deriveThreatsJson(deriveInput.toString())).asJsonArray
            if (derived.size() == 0) return Pair(emptyList(), null)
            // 装配查表：池 JSON 的 family_id = pokedexNo（物种键），链收敛后的形态按它反查
            val poolBySpeciesId = chainFinal.associateBy { it.pokedexNo }

            // ── ② 投影交叉视图（snake_case 与 Rust serde 输出一致）+ 装配 ThreatV2（六维+代表技）──
            val cross = mutableListOf<ThreatCrossUi>()
            val threatsV2 = JsonArray()
            derived.forEach { element ->
                val o = element.asJsonObject
                val threatens = mutableListOf<ThreatTypeUi>()
                o.getAsJsonArray("threatens")?.forEach { t ->
                    val to = t.asJsonObject
                    val label = to.get("type_label").asString
                    threatens.add(
                        ThreatTypeUi(
                            typeKey = label,
                            zhName = Tokens.Type.zhNames[label.lowercase()] ?: label,
                            multiplier = to.get("multiplier").asDouble,
                        ),
                    )
                }
                val beaten = mutableListOf<String>()
                o.getAsJsonArray("beaten_by_labels")?.forEach { b -> beaten.add(b.asString) }
                cross.add(ThreatCrossUi(offender = o.get("pet_name").asString, threatens = threatens, beatenByZh = beaten))

                // 威胁代表技（ADR-093 三档阶梯 · Android = wiki档 + 图鉴档）：该形态学习面
                // 攻击技按 PVP 使用率参考（training_reference.json 携带计数）降序优先——
                // 「实际会打的技能」而非最高威力；参考零命中回退威力 top-4（图鉴 worst-case
                // 假设）。live 实战携带率档 Web 端先行（携带率链未移植），不冒充实战口径（L1-019）。
                val speciesId = o.get("family_id").asInt
                val form = poolBySpeciesId[speciesId] ?: return@forEach
                val atk = representativeAttackSkills(form, 4)
                if (atk.isEmpty()) return@forEach
                threatsV2.add(
                    JsonObject().apply {
                        addProperty("family_id", speciesId.toLong())
                        addProperty("pet_name", form.petName)
                        add("defensive_types", JsonArray().apply { listOfNotNull(form.primaryType, form.secondaryType).forEach { add(it) } })
                        add("stats", statsJson(form))
                        add("attack_skills", JsonArray().apply { atk.forEach { sk -> add(skillJson(sk)) } })
                        // 假设配装（ADR-093 二批，2026-10-10 拍板）：wiki 众数性格 + 天分三维
                        // → 引擎对方侧实证按「常见配装」计算；无参考数据不带字段（保守基准）
                        TrainingReferenceIndex.buildHints(application, form.id, form.petName)?.let { h ->
                            h.natureUp?.let { addProperty("nature_up", it) }
                            h.natureDown?.let { addProperty("nature_down", it) }
                            if (h.talentStats.isNotEmpty()) {
                                add("talent_stats", JsonArray().apply { h.talentStats.forEach { add(it) } })
                            }
                        }
                    },
                )
            }

            lastThreatsV2 = threatsV2

            // ── ③ 候选池（排除已上阵物种及进化链；v2 结构：六维 + 学习面攻击技）──
            val slotPets = state.slots.mapNotNull { slot ->
                state.availablePets.firstOrNull { it.id == slot.petFormId }
            }
            val occupiedChains = slotPets.map { it.familyId }.filter { it.isNotEmpty() }.toSet()
            val excludeSpecies = state.availablePets
                .filter { it.pokedexNo in slotPets.map { p -> p.pokedexNo } || it.familyId in occupiedChains }
                .map { it.pokedexNo }
                .toSet()
            val candidatesJson = JsonArray().apply {
                // 候选同威胁池口径：链级收敛取常驻最高阶（低阶物种不该成为推荐/换一个候选）
                for (form in chainFinal) {
                    if (form.pokedexNo in excludeSpecies || form.pokedexNo.toLong() in v2RotateIds) continue
                    // 候选配装（ADR-093 二批，2026-10-10 拍板「也可以按照流行度」）：
                    // PVP 使用率参考排序优先、零命中回退威力 top-6
                    val atk = representativeAttackSkills(form, 6)
                    if (atk.isEmpty()) continue
                    add(
                        JsonObject().apply {
                            addProperty("family_id", form.pokedexNo.toLong())
                            addProperty("pet_name", form.petName)
                            add("defensive_types", JsonArray().apply { listOfNotNull(form.primaryType, form.secondaryType).forEach { add(it) } })
                            add("stats", statsJson(form))
                            add("attack_skills", JsonArray().apply { atk.forEach { sk -> add(skillJson(sk)) } })
                        },
                    )
                }
            }

            lastCandidatesV2 = candidatesJson

            // ── ④ 伤害实证推荐 v2（Top-1：唯一一只 + 配装 + 方向 + 实证 + 理由）──
            val v2Input = JsonObject().apply {
                add("members", JsonParser.parseString(membersJson.toString()).asJsonArray)
                add("threats", threatsV2)
                add("candidates", candidatesJson)
                add("exclude_family_ids", JsonArray())
                addProperty("top_n", 1)
            }
            val v2Raw = JsonParser.parseString(suggestCounterPickV2Json(v2Input.toString())).asJsonObject
            val first = v2Raw.getAsJsonArray("candidates")?.firstOrNull()?.takeIf { it.isJsonObject }?.asJsonObject
            val v2Pick = first?.let { o ->
                val reasons = mutableListOf<String>()
                o.getAsJsonArray("reasons")?.forEach { r -> reasons.add(r.asString) }
                val skills = mutableListOf<String>()
                o.getAsJsonArray("skills")?.forEach { sk -> skills.add(sk.asString) }
                val evidence = mutableListOf<DuelEvidenceUi>()
                o.getAsJsonArray("evidence")?.forEach { e ->
                    val eo = e.asJsonObject
                    evidence.add(
                        DuelEvidenceUi(
                            threat = eo.get("threat").asString,
                            ourSkill = eo.get("our_skill").asString,
                            ourDamage = eo.get("our_damage").asInt,
                            theirHp = eo.get("their_hp").asInt,
                            killsIn = eo.get("kills_in").asInt,
                            theirSkill = eo.get("their_skill").asString,
                            theirDamage = eo.get("their_damage").asInt,
                            ourHp = eo.get("our_hp").asInt,
                            survivesHits = eo.get("survives_hits").asInt,
                        ),
                    )
                }
                CounterPickV2Ui(
                    speciesId = o.get("family_id").asLong,
                    petName = o.get("pet_name").asString,
                    score = o.get("score").asDouble,
                    skills = skills,
                    direction = o.get("direction").asString,
                    reasons = reasons,
                    evidence = evidence,
                )
            }
            Pair(cross, v2Pick)
        } catch (e: Exception) {
            Log.w(TAG, "威胁面板计算失败（降级隐藏）", e)
            lastThreatsV2 = JsonArray()
            lastCandidatesV2 = JsonArray()
            Pair(emptyList(), null)
        }
    }

    /**
     * 采纳 v2 反制推荐（ADR-060 v2.2 · AD-12）：同链校验 → 按 direction 配性格/个体 +
     * 主属性系别血脉 + 引擎配装技能（名→id 反查）→ 写入首个空槽。
     */
    fun adoptV2Pick() {
        val state = _uiState.value
        val pick = state.v2Pick ?: return
        val form = chainFinalForms(state).firstOrNull { it.pokedexNo.toLong() == pick.speciesId }
            ?: poolBySpeciesOf(state, pick.speciesId) ?: return
        // 同家族（进化链）校验
        val conflict = state.slots.any { slot ->
            slot.petFormId != null && state.availablePets
                .firstOrNull { it.id == slot.petFormId }
                ?.familyId == form.familyId
        }
        if (conflict) {
            _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
            return
        }
        val index = state.slots.indexOfFirst { it.petFormId == null && it.slotType != "random" } // 随机槽不可被覆盖写入（slotType=normal 会顶掉随机配置，审计 P1-2）
        if (index < 0) return
        viewModelScope.launch {
            val nameToId = cachedSkillsFor(form.id).associate { it.name to it.id }
            val skillIds = pick.skills.mapNotNull { nameToId[it] }.distinct().take(4)
            val magical = pick.direction == "magical"
            val slots = state.slots.toMutableList()
            slots[index] = TeamSlot(
                petFormId = form.id,
                skills = skillIds,
                nature = if (magical) "聪明 魔攻+ 物攻-" else "固执",
                bloodline = "type:${form.primaryType}",
                ivHp = 60,
                ivAttack = if (magical) 0 else 60,
                ivMagicAttack = if (magical) 60 else 0,
                ivDefense = 0,
                ivMagicDefense = 0,
                ivSpeed = 60,
            )
            _uiState.value = state.copy(slots = slots, selectedSlotIndex = index, blockMessage = null)
            recomputeCoverage()
        }
    }

    // ── 配队分析（ADR-368：整队打法 + 字段级建议；FFI 本地计算零计费） ──

    /** 打开配队分析（快照当前槽位，供撤销）。 */
    fun openLineupAnalysis() {
        val state = _uiState.value
        if (state.lineupAnalysisBusy) return
        val next = state.copy(
            lineupAnalysisOpen = true,
            lineupAnalysis = null,
            lineupAnalysisError = null,
            lineupAnalysisSelected = emptySet(),
            lineupAnalysisSnapshot = state.slots,
        )
        _uiState.value = next
        runLineupAnalysis(next)
    }

    fun closeLineupAnalysis() {
        _uiState.value = _uiState.value.copy(
            lineupAnalysisOpen = false,
            lineupAnalysis = null,
            lineupAnalysisError = null,
            lineupAnalysisSelected = emptySet(),
            lineupAnalysisSnapshot = null,
            lineupAnalysisBusy = false,
        )
    }

    fun toggleLineupOptimization(id: String) {
        val state = _uiState.value
        val next = state.lineupAnalysisSelected.toMutableSet()
        if (!next.add(id)) next.remove(id)
        _uiState.value = state.copy(lineupAnalysisSelected = next)
    }

    fun selectAllLineupOptimizations(checked: Boolean) {
        val state = _uiState.value
        val all = if (!checked) emptySet() else buildSet {
            state.lineupAnalysis?.getAsJsonArray("optimizations")?.forEach { el ->
                el.asJsonObject.get("id")?.asString?.let { add(it) }
            }
        }
        _uiState.value = state.copy(lineupAnalysisSelected = all)
    }

    /** 应用单条建议（换宠或配置类），随后自动重跑分析。 */
    fun applyLineupOptimization(id: String) {
        val state = _uiState.value
        val opt = findLineupOptimization(state, id) ?: return
        viewModelScope.launch(Dispatchers.Default) {
            val patch = opt.getAsJsonObject("patch") ?: return@launch
            val (slots, error) = applyLineupPatchToSlots(state, state.slots, patch)
            if (error != null) {
                _uiState.value = _uiState.value.copy(lineupAnalysisError = error)
                return@launch
            }
            val next = _uiState.value.copy(
                slots = slots,
                lineupAnalysisSnapshot = _uiState.value.lineupAnalysisSnapshot ?: state.slots,
                lineupAnalysisError = null,
            )
            _uiState.value = next
            recomputeCoverage()
            runLineupAnalysis(next)
        }
    }

    /** 应用选中建议：换宠单独应用；配置类同批应用。 */
    fun applySelectedLineupOptimizations() {
        val state = _uiState.value
        val selected = state.lineupAnalysisSelected
        if (selected.isEmpty()) return
        val opts = selected.mapNotNull { id -> findLineupOptimization(state, id) }
        if (opts.isEmpty()) return
        val petSwap = opts.firstOrNull { it.get("category")?.asString == "pet_swap" }
        val list = if (petSwap != null) listOf(petSwap) else opts
        viewModelScope.launch(Dispatchers.Default) {
            var current = state.slots
            var error: String? = null
            for (opt in list) {
                val patch = opt.getAsJsonObject("patch") ?: continue
                val (slots, e) = applyLineupPatchToSlots(state, current, patch)
                if (e != null) {
                    error = e
                    break
                }
                current = slots
            }
            if (current == state.slots && error == null) return@launch
            val next = _uiState.value.copy(
                slots = current,
                lineupAnalysisSnapshot = _uiState.value.lineupAnalysisSnapshot ?: state.slots,
                lineupAnalysisError = error,
            )
            _uiState.value = next
            recomputeCoverage()
            runLineupAnalysis(next)
        }
    }

    /** 撤销本次打开报告后的全部应用。 */
    fun undoLineupAnalysis() {
        val state = _uiState.value
        val snapshot = state.lineupAnalysisSnapshot ?: return
        val next = state.copy(
            slots = snapshot,
            lineupAnalysisSnapshot = null,
            lineupAnalysisError = null,
        )
        _uiState.value = next
        recomputeCoverage()
        runLineupAnalysis(next)
    }

    private fun findLineupOptimization(state: UiState, id: String): JsonObject? =
        state.lineupAnalysis?.getAsJsonArray("optimizations")
            ?.map { it.asJsonObject }
            ?.firstOrNull { it.get("id")?.asString == id }

    private fun runLineupAnalysis(state: UiState) {
        if (state.slots.none { it.petFormId != null }) {
            _uiState.value = state.copy(
                lineupAnalysisOpen = true,
                lineupAnalysisBusy = false,
                lineupAnalysisError = "至少放入 1 只精灵后才能分析",
            )
            return
        }
        _uiState.value = _uiState.value.copy(
            lineupAnalysisOpen = true,
            lineupAnalysisBusy = true,
            lineupAnalysisError = null,
        )
        viewModelScope.launch(Dispatchers.Default) {
            try {
                val members = buildList {
                    state.slots.forEach { slot ->
                        val uid = slot.petFormId ?: return@forEach
                        val pet = state.availablePets.firstOrNull { it.id == uid } ?: return@forEach
                        val skills = cachedSkillsFor(uid)
                            .filter { it.id in slot.skills }
                            .map { it.toSkillInfo() }
                        add(Pair(pet, skills))
                    }
                }
                // 复用威胁面板装配，填充 lastThreatsV2 / lastCandidatesV2（同源，不另建威胁池）。
                computeThreatPanel(state, members)
                val input = buildLineupAnalysisInputJson(state)
                val raw = lineupAnalyzeJson(input)
                val obj = JsonParser.parseString(raw).asJsonObject
                val degraded = obj.get("degraded")?.asBoolean ?: true
                val selected = buildSet {
                    obj.getAsJsonArray("optimizations")?.forEach { el ->
                        val o = el.asJsonObject
                        if (o.get("category")?.asString != "pet_swap") {
                            o.get("id")?.asString?.let { add(it) }
                        }
                    }
                }
                _uiState.value = _uiState.value.copy(
                    lineupAnalysisOpen = true,
                    lineupAnalysis = obj,
                    // B63：同写发布用快照（引擎原文）+ 生成时的队伍指纹；分析重跑即刷新，
                    // 队伍变化后指纹失配 ⇒ 发布不带（见 publishAnalysisJson）。
                    lineupAnalysisRawJson = raw,
                    lineupAnalysisInputSig = teamAnalysisSig(state.slots, state.resonanceMagicId),
                    lineupAnalysisBusy = false,
                    lineupAnalysisError = if (degraded) {
                        obj.get("basis")?.asString ?: "分析降级：输入不足"
                    } else null,
                    lineupAnalysisSelected = selected,
                    // 分析重跑 ⇒ 旧 AI 参谋与 picks 立即失效（防拿旧 id 应用）。
                    lineupAiText = "",
                    lineupAiPicks = emptyList(),
                    lineupAiStreaming = false,
                    lineupAiError = null,
                )
            } catch (e: Exception) {
                Log.w(TAG, "配队分析失败", e)
                _uiState.value = _uiState.value.copy(
                    lineupAnalysisBusy = false,
                    lineupAnalysisError = e.message ?: "配队分析失败",
                )
            }
        }
    }

    /**
     * 队伍内容指纹（B63 2026-11-28）：槽位（形态/技能/性格/个体/血脉）+ 共鸣魔法的
     * 稳定串 MD5。只覆盖 buildLineupAnalysisInputJson 的**队伍相关**输入；威胁/候选是
     * 咨询上下文，其变化不等于队伍变化，不参与指纹（否则会误杀仍然有效的分析）。
     * 精灵目录（availablePets/技能表）为会话级静态加载，不在指纹内。
     */
    private fun teamAnalysisSig(slots: List<TeamSlot>, resonanceMagicItemId: Int?): String {
        val canonical = buildString {
            slots.forEach { s ->
                append(s.petFormId.orEmpty()).append('|')
                append(s.skills.joinToString(",")).append('|')
                append(s.nature.orEmpty()).append('|')
                append(s.ivHp).append(',').append(s.ivAttack).append(',').append(s.ivMagicAttack)
                    .append(',').append(s.ivDefense).append(',').append(s.ivMagicDefense)
                    .append(',').append(s.ivSpeed)
                append('|').append(s.bloodline.orEmpty()).append('\n')
            }
            append("resonance=").append(resonanceMagicItemId?.toString() ?: "")
        }
        val digest = java.security.MessageDigest.getInstance("MD5")
            .digest(canonical.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    /**
     * 发布应携带的 analysis_json（B63 2026-11-28 · ADR-402）。
     *
     * 实际实现效果：仅当缓存分析存在、不在分析中、且**本次发布队伍**（[slots] +
     * [resonanceMagicItemId]，即 publishLineup/updateLineup 实际上送的那份）的指纹与
     * 生成分析时的指纹一致时，返回引擎 `lineupAnalyzeJson` 的原始输出；其余一律返回
     * null——发布照常成功，不因分析阻断（引擎未就绪/分析失败期间/队伍已变/超服务端
     * 512KB 闸均落到 null）。队伍快照变化后的「置空」即由此实现：指纹失配 ⇒ 请求体
     * 不含 analysis_json，不会把旧分析发给新队伍。
     */
    private fun publishAnalysisJson(slots: List<TeamSlot>, resonanceMagicItemId: Int?): String? {
        val state = _uiState.value
        val raw = state.lineupAnalysisRawJson ?: return null
        if (state.lineupAnalysisBusy) return null
        if (state.lineupAnalysisInputSig != teamAnalysisSig(slots, resonanceMagicItemId)) return null
        // 服务端 sanitize_lineup_analysis 闸：>512KB 整体 422 ⇒ 超限不带，发布不阻断。
        if (raw.toByteArray(Charsets.UTF_8).size > SocialRepository.ANALYSIS_JSON_MAX_BYTES) return null
        return raw
    }

    private suspend fun buildLineupAnalysisInputJson(state: UiState): String {
        val team = JsonArray()
        state.slots.take(6).forEachIndexed { index, slot ->
            team.add(buildLineupPetJson(index, slot, state))
        }
        val threats = lastThreatsV2
        val candidates = lastCandidatesV2
        return JsonObject().apply {
            addProperty("version", 1)
            addProperty("source", "own_team")
            add("config", JsonObject().apply {
                addProperty("level", 60)
                addProperty("max_per_category", 3)
                addProperty("include_pet_swap", candidates.size() > 0)
                addProperty("include_opponent_plan", false)
            })
            add("team", team)
            add("opponent", JsonArray())
            add("threats", threats)
            add("candidates", candidates)
            // 共鸣魔法名（ADR-368 P5）：愿力经济学按引擎口径消费（愿力强化 + 系别血脉
            // ⇒ 愿力冲击 威力80/能耗2/属性=血脉系别）。UI 存 itemId，映射回展示名。
            state.resonanceMagicId?.let { id ->
                state.resonanceMagics.firstOrNull { it.itemId == id }?.name?.let { name ->
                    addProperty("resonance_magic_name", name)
                }
            }
        }.toString()
    }

    private suspend fun buildLineupPetJson(index: Int, slot: TeamSlot, state: UiState): JsonObject {
        val form = slot.petFormId?.let { uid -> state.availablePets.firstOrNull { it.id == uid } }
        return JsonObject().apply {
            addProperty("slot", index)
            if (form == null) {
                addProperty("form_uid", "")
                addProperty("pet_name", "")
                add("types", JsonArray())
                add("base_stats", zeroStatsJson())
                add("skills", JsonArray())
                add("learnable_skills", JsonArray())
                add("available_bloodlines", JsonArray())
                add("provenance", JsonObject())
                return@apply
            }
            val allSkills = cachedSkillsFor(form.id)
            val equipped = slot.skills.filter { it != 0 }
                .mapNotNull { id -> allSkills.firstOrNull { it.id == id } }
            addProperty("form_uid", form.id)
            addProperty("pet_name", form.petName)
            add("types", JsonArray().apply {
                listOfNotNull(form.primaryType, form.secondaryType).forEach { add(it) }
            })
            add("base_stats", statsJson(form))
            addProperty("level", 60)
            slot.nature?.substringBefore(' ')?.trim()?.takeIf { it.isNotEmpty() }?.let { short ->
                add("nature", JsonObject().apply { addProperty("name", short) })
            }
            val ivs = JsonObject()
            listOf(
                "hp" to slot.ivHp,
                "attack" to slot.ivAttack,
                "magic_attack" to slot.ivMagicAttack,
                "defense" to slot.ivDefense,
                "magic_defense" to slot.ivMagicDefense,
                "speed" to slot.ivSpeed,
            ).forEach { (key, internal) ->
                val raw = internal / 6
                if (raw in 7..10) ivs.addProperty(key, raw)
            }
            if (ivs.size() > 0) add("ivs", ivs)
            add("bloodline", bloodlineJson(slot.bloodline))
            addProperty("trait_name", form.traitName)
            add("skills", JsonArray().apply { equipped.forEach { add(analysisSkillJson(it)) } })
            add("learnable_skills", JsonArray().apply { allSkills.take(80).forEach { add(analysisSkillJson(it)) } })
            add("available_bloodlines", JsonArray().apply {
                Tokens.Type.zhNames.keys.forEach { type ->
                    add(JsonObject().apply {
                        addProperty("kind", "type")
                        addProperty("type_name", type)
                        add("skill_uids", JsonArray())
                    })
                }
                if (state.availablePets.any { it.familyId == form.familyId && it.formType == "leader" }) {
                    add(JsonObject().apply {
                        addProperty("kind", "leader")
                        add("skill_uids", JsonArray())
                    })
                }
            })
            add("provenance", JsonObject().apply {
                addProperty("nature", "user_config")
                addProperty("ivs", "user_config")
                addProperty("bloodline", "user_config")
                addProperty("skills", "user_config")
                addProperty("trait_name", "catalog_default")
            })
        }
    }

    private fun analysisSkillJson(skill: Skill): JsonObject = JsonObject().apply {
        addProperty("uid", skill.skillUid ?: "")
        addProperty("id", skill.id.toLong())
        addProperty("name", skill.name)
        addProperty("type_name", skill.type)
        addProperty("category", skill.category)
        addProperty("power", skill.power ?: 0)
        addProperty("cost", skill.cost)
        addProperty("priority", skill.priority)
        addProperty("hits", skill.maxHits ?: 0)
        addProperty("learn_method", skill.learnMethod)
    }

    private fun zeroStatsJson(): JsonObject = JsonObject().apply {
        addProperty("hp", 0)
        addProperty("attack", 0)
        addProperty("magic_attack", 0)
        addProperty("defense", 0)
        addProperty("magic_defense", 0)
        addProperty("speed", 0)
    }

    private fun bloodlineJson(value: String?): JsonObject = JsonObject().apply {
        when {
            value == null || value.isBlank() -> addProperty("kind", "none")
            value == "leader" -> addProperty("kind", "leader")
            value.startsWith("type:") -> {
                addProperty("kind", "type")
                addProperty("type_name", value.removePrefix("type:"))
            }
            else -> addProperty("kind", "none")
        }
    }

    private suspend fun applyLineupPatchToSlots(
        state: UiState,
        slotsIn: List<TeamSlot>,
        patch: JsonObject,
    ): Pair<List<TeamSlot>, String?> {
        val slotIndex = patch.get("slot")?.asInt ?: return slotsIn to "patch 缺少 slot"
        if (slotIndex !in slotsIn.indices) return slotsIn to "槽位越界"
        val slots = slotsIn.toMutableList()
        val current = slots[slotIndex]
        when (patch.get("kind")?.asString) {
            "set_nature" -> {
                val name = patch.get("nature_name")?.asString ?: return slotsIn to "缺少 nature_name"
                val storage = natureOptions.firstOrNull { it.name.startsWith("$name ") }?.name ?: name
                slots[slotIndex] = current.copy(nature = storage)
            }
            "set_ivs" -> {
                val ivs = patch.getAsJsonObject("ivs") ?: return slotsIn to "缺少 ivs"
                fun raw(key: String): Int = ivs.get(key)?.asInt?.takeIf { it in 7..10 }?.times(6) ?: 0
                slots[slotIndex] = current.copy(
                    ivHp = raw("hp"),
                    ivAttack = raw("attack"),
                    ivMagicAttack = raw("magic_attack"),
                    ivDefense = raw("defense"),
                    ivMagicDefense = raw("magic_defense"),
                    ivSpeed = raw("speed"),
                )
            }
            "set_bloodline" -> {
                val b = patch.getAsJsonObject("bloodline") ?: return slotsIn to "缺少 bloodline"
                val kind = b.get("kind")?.asString ?: "none"
                val type = b.get("type_name")?.asString
                slots[slotIndex] = current.copy(
                    bloodline = when {
                        kind == "leader" -> "leader"
                        kind == "type" && !type.isNullOrEmpty() -> "type:$type"
                        else -> null
                    },
                )
            }
            "set_skill" -> {
                val index = patch.get("index")?.asInt ?: return slotsIn to "缺少 index"
                if (index !in 0..3) return slotsIn to "技能槽越界"
                val uid = current.petFormId ?: return slotsIn to "该槽位没有精灵"
                val skillId = patch.get("skill_id")?.asLong?.toInt()
                val name = patch.get("skill_name")?.asString
                val skill = cachedSkillsFor(uid).firstOrNull {
                    (skillId != null && it.id == skillId) || (name != null && it.name == name)
                } ?: return slotsIn to "技能不在学习面：${name ?: skillId}"
                val skills = current.skills.toMutableList()
                while (skills.size <= index) skills.add(0)
                skills[index] = skill.id
                slots[slotIndex] = current.copy(skills = skills)
            }
            "set_pet", "fill_slot" -> {
                val familyId = patch.get("family_id")?.asLong ?: return slotsIn to "缺少 family_id"
                val form = chainFinalForms(state).firstOrNull { it.pokedexNo.toLong() == familyId }
                    ?: state.availablePets.firstOrNull { it.pokedexNo.toLong() == familyId }
                    ?: return slotsIn to "图鉴中找不到 family_id=$familyId"
                val magical = patch.get("direction")?.asString == "magical"
                val byName = cachedSkillsFor(form.id).associateBy { it.name }
                val skillIds = patch.getAsJsonArray("skills")
                    ?.mapNotNull { byName[it.asString]?.id }
                    ?.distinct()?.take(4) ?: emptyList()
                slots[slotIndex] = TeamSlot(
                    petFormId = form.id,
                    skills = skillIds,
                    nature = natureOptions.firstOrNull { it.name.startsWith(if (magical) "聪明 " else "固执 ") }?.name,
                    bloodline = "type:${form.primaryType}",
                    ivHp = 0,
                    ivAttack = if (magical) 0 else 60,
                    ivMagicAttack = if (magical) 60 else 0,
                    ivDefense = 0,
                    ivMagicDefense = 0,
                    ivSpeed = 60,
                )
            }
            else -> return slotsIn to "未知 patch 类型"
        }
        return slots.toList() to null
    }

    /** v2 推荐「换一个」：排除当前推荐物种并重算（排除累积）。 */
    fun rotateV2Pick() {
        val pick = _uiState.value.v2Pick ?: return
        v2RotateIds = v2RotateIds + pick.speciesId
        recomputeCoverage()
    }

    // ── AI 军师 LLM 对话（ADR-076 P3b：SSE 流式 + 配队提案，解除 ADR-045 PENDING）──

    /** 档案 id 懒加载缓存（服务端按 user_id 隔离，登录期间稳定）。 */
    private var aiProfileIdCache: String? = null

    /** 消息自增 id（仅本地 UI 键，不参与服务端会话）。 */
    private var aiMsgSeq: Long = 0L

    /**
     * 发起军师问答：完整队伍配置 + 弱点分析经 context 字段注入服务端【用户上下文】块
     * （与 Web 同名同义契约，L1-012）；SSE 流式逐事件更新 [UiState.aiMessages]。
     * 无档案 → [UiState.aiProfileMissing] 引导（Android 首版不做档案 CRUD，留 Web 端）。
     */
    fun askAdvisor(question: String) {
        val q = question.trim()
        if (q.isEmpty() || _uiState.value.aiStreaming) return
        viewModelScope.launch {
            val profileId = aiProfileIdCache
                ?: aiAssistantRepository.defaultProfileId()?.also { aiProfileIdCache = it }
            if (profileId == null) {
                _uiState.value = _uiState.value.copy(aiProfileMissing = true)
                return@launch
            }
            val assistantId = ++aiMsgSeq
            val state = _uiState.value
            _uiState.value = state.copy(
                aiMessages = state.aiMessages +
                    AiChatMessageUi(++aiMsgSeq, "user", q, null, null, "done") +
                    AiChatMessageUi(assistantId, "assistant", "", "", null, "streaming"),
                aiStreaming = true,
                aiProfileMissing = false,
            )
            val contextBlocks = buildAdvisorContextBlocks()
            val gapTypes = computeAdvisorGapTypes()
            try {
                // ephemeral=true（ADR-136）：浮球为瞬态交互，不建会话/不落消息/不回带历史——
                // 修正对齐批前的残留（旧版未传该字段，服务端照常落历史留残史）
                aiAssistantRepository.ask(
                    question = q,
                    style = "advisor",
                    modelProfileId = profileId,
                    contextBlocks = contextBlocks,
                    gapTypes = gapTypes,
                    ephemeral = true,
                ) { ev ->
                    // StateFlow.value 更新线程安全（仓库回调在 IO 线程）
                    applyStreamEvent(assistantId, ev)
                }
            } catch (e: Exception) {
                applyStreamEvent(
                    assistantId,
                    AiAssistantRepository.AiStreamEvent.Error(e.message ?: "网络错误"),
                )
            } finally {
                val cur = _uiState.value
                _uiState.value = cur.copy(
                    aiStreaming = false,
                    aiMessages = cur.aiMessages.map {
                        if (it.id == assistantId && it.status == "streaming") it.copy(status = "done") else it
                    },
                )
            }
        }
    }

    /**
     * 报告 AI 参谋（ADR-368 P6.4 Android 对齐）：单轮解读 + 从引擎建议里挑 picks。
     *
     * 与 Web 的差异（显式登记）：
     * - 只做单轮（多轮追问 Android PENDING）；
     * - 只解析 picks（自由字段 patch Android PENDING，仍只在 Web/Windows 提供）；
     * - context.kind = lineup_analysis：只带引擎档案 + RAG，不触发 team_edit 提案契约。
     */
    fun askLineupReportAi(question: String) {
        val q = question.trim()
        val before = _uiState.value
        if (q.isEmpty() || before.lineupAiStreaming || before.lineupAnalysis == null) return
        viewModelScope.launch {
            val profileId = aiProfileIdCache
                ?: aiAssistantRepository.defaultProfileId()?.also { aiProfileIdCache = it }
            if (profileId == null) {
                _uiState.value = _uiState.value.copy(lineupAiError = "未配置模型档案：请先在 AI 助手页配置 BYOK 模型档案")
                return@launch
            }
            val analysis = _uiState.value.lineupAnalysis ?: return@launch
            val blocks = buildLineupReportContextBlocks(analysis)
            _uiState.value = _uiState.value.copy(
                lineupAiText = "",
                lineupAiPicks = emptyList(),
                lineupAiStreaming = true,
                lineupAiError = null,
            )
            val full = StringBuilder()
            try {
                aiAssistantRepository.ask(
                    question = q,
                    style = "advisor",
                    modelProfileId = profileId,
                    contextBlocks = blocks,
                    contextKind = "lineup_analysis",
                    ephemeral = true,
                    historyLimit = 0,
                ) { ev ->
                    when (ev) {
                        is AiAssistantRepository.AiStreamEvent.Delta -> {
                            full.append(ev.text)
                            _uiState.value = _uiState.value.copy(lineupAiText = full.toString())
                        }
                        is AiAssistantRepository.AiStreamEvent.Done -> {
                            val (narrative, picks) = parseLineupAiPicks(full.toString(), analysis)
                            _uiState.value = _uiState.value.copy(
                                lineupAiText = narrative,
                                lineupAiPicks = picks,
                                lineupAiStreaming = false,
                            )
                        }
                        is AiAssistantRepository.AiStreamEvent.Error -> {
                            _uiState.value = _uiState.value.copy(
                                lineupAiError = ev.message,
                                lineupAiStreaming = false,
                            )
                        }
                        else -> Unit
                    }
                }
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    lineupAiError = e.message ?: "AI 参谋请求失败",
                    lineupAiStreaming = false,
                )
            } finally {
                if (_uiState.value.lineupAiStreaming) {
                    _uiState.value = _uiState.value.copy(lineupAiStreaming = false)
                }
            }
        }
    }

    /** 报告 AI 上下文：复用军师队伍/环境块 + 引擎分析 JSON + RAG 签名（≤8 块服务端上限）。 */
    private suspend fun buildLineupReportContextBlocks(
        analysis: JsonObject,
    ): List<AiAssistantRepository.ContextBlock> {
        val base = buildAdvisorContextBlocks().orEmpty()
        val signature = JsonObject().apply {
            add("packages", JsonArray().apply {
                analysis.getAsJsonArray("packages")?.forEach { p ->
                    p.asJsonObject.get("id")?.asString?.let { add(it) }
                }
            })
            add("pets", JsonArray().apply {
                analysis.getAsJsonArray("pets")?.forEach { p ->
                    p.asJsonObject.get("name")?.asString?.let { add(it) }
                }
            })
            add("skills", JsonArray().apply {
                _uiState.value.slots.forEach { slot ->
                    val uid = slot.petFormId ?: return@forEach
                    cachedSkillsFor(uid).filter { it.id in slot.skills }.forEach { add(it.name) }
                }
            })
            val key = analysis.getAsJsonObject("summary")
                ?.getAsJsonObject("archetype")
                ?.getAsJsonObject("primary")
                ?.get("key")?.asString
            addProperty("archetype", key ?: "")
        }
        return (base + listOf(
            AiAssistantRepository.ContextBlock(
                title = "引擎分析与引擎建议（lineup_analysis/v1，客户端实时状态）",
                body = analysis.toString(),
            ),
            AiAssistantRepository.ContextBlock(
                title = "lineup_signature",
                body = signature.toString(),
            ),
        )).take(8)
    }

    /** 解析 AI 回答中的 picks：只认 analysis.optimizations 的 id；代码块从正文剥离。 */
    private fun parseLineupAiPicks(
        raw: String,
        analysis: JsonObject,
    ): Pair<String, List<LineupAiPickUi>> {
        val fences = Regex("""```(?:json)?\s*([\s\S]*?)```""").findAll(raw).toList()
        val optimizations = analysis.getAsJsonArray("optimizations") ?: JsonArray()
        val byId = buildMap {
            for (i in 0 until optimizations.size()) {
                val o = runCatching { optimizations[i].asJsonObject }.getOrNull() ?: continue
                val id = o.get("id")?.asString ?: continue
                put(id, o)
            }
        }
        for (m in fences.asReversed()) {
            val obj = runCatching { JsonParser.parseString(m.groupValues[1]).asJsonObject }.getOrNull() ?: continue
            if (!obj.has("picks") && !obj.has("patches")) continue
            val out = mutableListOf<LineupAiPickUi>()
            obj.getAsJsonArray("picks")?.forEach { item ->
                if (out.size >= 3) return@forEach
                val p = runCatching { item.asJsonObject }.getOrNull() ?: return@forEach
                val id = p.get("id")?.asString ?: return@forEach
                val opt = byId[id] ?: return@forEach
                val slot = opt.get("slot")?.asInt ?: 0
                out.add(
                    LineupAiPickUi(
                        id = id,
                        why = p.get("why")?.asString.orEmpty(),
                        slot = slot,
                        pet = opt.get("pet")?.asString.orEmpty(),
                        before = opt.get("before")?.asString.orEmpty(),
                        after = opt.get("after")?.asString.orEmpty(),
                        expectedGain = opt.get("expected_gain")?.asString.orEmpty(),
                    ),
                )
            }
            return raw.removeRange(m.range).trim() to out
        }
        return raw.trim() to emptyList()
    }

    /** 单事件归并到当前 assistant 消息（正文/思考/提案分通道；error 清正文，语义对齐 Web）。 */
    private fun applyStreamEvent(assistantId: Long, ev: AiAssistantRepository.AiStreamEvent) {
        val cur = _uiState.value
        _uiState.value = cur.copy(
            aiMessages = cur.aiMessages.map { m ->
                if (m.id != assistantId) m else when (ev) {
                    is AiAssistantRepository.AiStreamEvent.Delta -> m.copy(content = m.content + ev.text)
                    is AiAssistantRepository.AiStreamEvent.Thinking -> m.copy(thinking = (m.thinking ?: "") + ev.text)
                    is AiAssistantRepository.AiStreamEvent.Proposal -> {
                        // 2026-10-06 拓展：多提案逐张累积（服务端 ≤3 张逐事件下发）
                        val parsed = parseProposalUi(ev.json)
                        m.copy(proposal = parsed, proposals = m.proposals + parsed)
                    }
                    is AiAssistantRepository.AiStreamEvent.GroundedWarning ->
                        m.copy(groundedWarning = ev.entities)
                    is AiAssistantRepository.AiStreamEvent.Error ->
                        m.copy(status = "error", error = ev.message)
                    is AiAssistantRepository.AiStreamEvent.Meta,
                    is AiAssistantRepository.AiStreamEvent.Done,
                    -> m
                }
            },
        )
    }

    /**
     * 采纳配队提案卡（对齐 Web adoptProposal 同名同义）：服务端已校验（精灵命中图鉴/
     * 性格合法/技能在学习面，六维与属性为 DB 真值）；本地补同链校验、性格短名→全名、
     * 技能按名反查（跨端 id 空间双保险）、槽位选择（slot_index → 首个空槽 → 当前选中槽）。
     */
    fun adoptAiProposalCard(proposal: AiTeamProposalUi) {
        val state = _uiState.value
        // 形态解析（2026-10-06 审计 C-P2-2 修复）：服务端 formId（已保证常驻形态）优先；
        // 缺省回落**链终形态**查表（与威胁/推荐装配同口径）——旧 poolBySpeciesOf 取目录序
        // 第一条形态，多形态物种会落错形态致技能按名反查静默丢失
        val form = adoptTargetForm(state, proposal.formName, proposal.familyId) ?: run {
            _uiState.value = state.copy(blockMessage = "图鉴中找不到该精灵，无法带入")
            return
        }
        var index = if (proposal.slotIndex in 1..state.slots.size) proposal.slotIndex - 1 else -1
        if (index < 0) index = state.slots.indexOfFirst { it.petFormId == null && it.slotType != "random" } // 随机槽不可被覆盖写入（slotType=normal 会顶掉随机配置，审计 P1-2）
        if (index < 0) index = state.selectedSlotIndex ?: 0
        // 同链冲突豁免目标槽（审计 C-P3-5，对齐 Web skipSlotIndex）：replace 语义指向的
        // 占用槽正是被替换对象，不豁免会拦死「低阶换最高阶」类合法替换
        val conflict = state.slots.indexOfFirst { it.petFormId != null } >= 0 &&
            state.slots.withIndex().any { (i, slot) ->
                i != index && slot.petFormId != null && state.availablePets
                    .firstOrNull { it.id == slot.petFormId }
                    ?.familyId == form.familyId
            }
        if (conflict) {
            _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
            return
        }
        viewModelScope.launch {
            val nameToId = cachedSkillsFor(form.id).associate { it.name to it.id }
            val skillIds = proposal.skills.mapNotNull { nameToId[it.name] }.distinct().take(4)
            val magical = proposal.direction == "magical"
            val nature = proposal.nature?.let { short ->
                GameConstants.NATURE_OPTIONS.firstOrNull { it.startsWith(short) }
            } ?: if (magical) "聪明 魔攻+ 物攻-" else "固执"
            val slots = state.slots.toMutableList()
            slots[index] = TeamSlot(
                petFormId = form.id,
                skills = skillIds,
                nature = nature,
                bloodline = "type:${form.primaryType}",
                ivHp = 60,
                ivAttack = if (magical) 0 else 60,
                ivMagicAttack = if (magical) 60 else 0,
                ivDefense = 0,
                ivMagicDefense = 0,
                ivSpeed = 60,
            )
            _uiState.value = state.copy(slots = slots, selectedSlotIndex = index, blockMessage = null)
            recomputeCoverage()
        }
    }

    /**
     * 配队接地上下文（与 Web advisorTeamContext 同义）：阵容完整配置块 + 弱点分析块。
     * 弱点计数取 [UiState.teamWeaknessCounts]（本地引擎分析）；属性中文名取
     * Tokens.Type.zhNames（中文名唯一真相源，CORR-LINEUP-001）。
     */
    private suspend fun buildAdvisorContextBlocks(): List<AiAssistantRepository.ContextBlock>? {
        val state = _uiState.value
        val configured = state.slots.filter { it.petFormId != null }
        if (configured.isEmpty()) return null
        val roster = state.slots.mapIndexed { idx, slot ->
            val uid = slot.petFormId ?: run {
                if (slot.slotType == "random") {
                    val rt = slot.randomType?.let { "·${Tokens.Type.zhNames[it.lowercase()] ?: it}" } ?: ""
                    return@mapIndexed "槽${idx + 1}：（随机精灵$rt，不绑定具体精灵）"
                }
                return@mapIndexed "槽${idx + 1}：（空）"
            }
            val form = state.availablePets.firstOrNull { it.id == uid } ?: return@mapIndexed "槽${idx + 1}：（未知精灵）"
            val skillNames = cachedSkillsFor(uid).filter { it.id in slot.skills }.map { it.name }
            val ivParts = buildList {
                if (slot.ivHp > 0) add("HP${slot.ivHp}")
                if (slot.ivAttack > 0) add("物攻${slot.ivAttack}")
                if (slot.ivMagicAttack > 0) add("魔攻${slot.ivMagicAttack}")
                if (slot.ivDefense > 0) add("物防${slot.ivDefense}")
                if (slot.ivMagicDefense > 0) add("魔防${slot.ivMagicDefense}")
                if (slot.ivSpeed > 0) add("速度${slot.ivSpeed}")
            }
            val types = listOfNotNull(
                Tokens.Type.zhNames[form.primaryType.lowercase()] ?: form.primaryType,
                form.secondaryType?.let { Tokens.Type.zhNames[it.lowercase()] ?: it },
            ).joinToString("/")
            val blood = slot.bloodline?.let { bl ->
                val element = if (bl == BloodlineSemantics.LEADER_ELEMENT) bl else bl.removePrefix("type:")
                // 表数据来自 Rust `lineupBloodTable`（ADR-317 收敛）；表外元素保留原拼名兜底。
                BloodlineSemantics.nameOfElement(element)
                    ?: "${Tokens.Type.zhNames[element.lowercase()] ?: element}系血脉"
            } ?: "无"
            "槽${idx + 1}：${form.petName}（$types｜特性：${form.traitName ?: "未登记"}｜性格：${slot.nature ?: "未设置"}｜个体：${
                if (ivParts.isEmpty()) "未设置" else ivParts.joinToString("、")
            }｜血脉：$blood｜技能：${if (skillNames.isEmpty()) "未配置" else skillNames.joinToString("、")}）"
        }
        val weakLines = state.teamWeaknessCounts.entries
            .sortedByDescending { it.value }
            .take(8)
            .map { "- ${Tokens.Type.zhNames[it.key.lowercase()] ?: it.key}系：${it.value} 只被克制" }
        // 共鸣魔法（队伍级，2026-10-06 补入与 Web 同步——此前上下文只覆盖槽位，LLM 看不到共鸣魔法）
        val magic = state.resonanceMagicId
            ?.let { id -> state.resonanceMagics.firstOrNull { it.itemId == id } }
        val magicLine = "队伍共鸣魔法：" + (
            magic?.let { "${it.name}（${it.description.replace(Regex("\\s+"), " ").take(60)}）" } ?: "未设置"
            )
        // 环境分析块（2026-10-06 补入与 Web 同步）：高威胁 Top6 附六维/代表技/对我队克制关系——
        // LLM 此前只有「被克制热点」计数，缺环境实体细节，推荐论证只能靠通用经验
        val chainFinal = chainFinalForms(state)
        val envFormByName = chainFinal.associateBy { it.petName }
        val envLines = state.threatCross.take(6).map { row ->
            val form = envFormByName[row.offender]
            val types = form?.let {
                listOfNotNull(
                    Tokens.Type.zhNames[it.primaryType.lowercase()] ?: it.primaryType,
                    it.secondaryType?.let { s -> Tokens.Type.zhNames[s.lowercase()] ?: s },
                ).joinToString("/")
            } ?: ""
            val stats = form?.let { "HP${it.hp}｜物攻${it.attack}｜魔攻${it.magicAttack}｜速度${it.speed}" } ?: ""
            val trait = form?.traitName?.let { "｜特性：$it" }.orEmpty()
            val skills = form?.let { f ->
                representativeAttackSkills(f, 3).joinToString("、") { it.name }
            } ?: ""
            val threat = row.threatens.take(2).joinToString("、") { "${it.zhName}×${it.multiplier}" }
            val counter = row.beatenByZh.take(4).joinToString("、")
            "- ${row.offender}（$types｜$stats$trait｜代表技：${skills.ifEmpty { "未知" }}｜" +
                "对我队威胁：${threat.ifEmpty { "无克制点" }}｜我方可克属性：${counter.ifEmpty { "无" }}）"
        }
        // 本地引擎反制推荐注入上下文（2026-09-30 用户反馈「对话与页面推荐割裂」）：LLM 可引用
        // 并与本地引擎结论互相印证——两条推荐链（本地引擎 / LLM）数据同源呈现。
        // 2026-10-06 加深与 Web 同步：附种族六维——只给名字时 LLM 无六维信息做不出对比论证
        val v2PickBlock = state.v2Pick?.let { pick ->
            val form = poolBySpeciesOf(state, pick.speciesId)
            val stats = form
                ?.let { "｜种族：HP${it.hp}/物攻${it.attack}/魔攻${it.magicAttack}/速度${it.speed}" }
                .orEmpty()
            val trait = form?.traitName?.let { "｜特性：$it" }.orEmpty()
            "推荐精灵：${pick.petName}（${if (pick.direction == "magical") "魔攻向" else "物攻向"}$stats$trait｜配装：" +
                (pick.skills.joinToString("、").ifEmpty { "未定" }) +
                "｜理由：" + pick.reasons.take(3).joinToString("；") + "）"
        } ?: "（当前无引擎推荐——队满或威胁数据未就绪）"
        return listOf(
            AiAssistantRepository.ContextBlock(
                title = "本队阵容（完整配置，用户实时编辑态）",
                body = (listOf(magicLine) + roster).joinToString("\n"),
            ),
            AiAssistantRepository.ContextBlock(
                title = "弱点与打击面分析（本地引擎计算）",
                body = if (weakLines.isEmpty()) "无明显属性弱点热点"
                else "被克制热点（按数量降序）：\n" + weakLines.joinToString("\n"),
            ),
            AiAssistantRepository.ContextBlock(
                title = "当前环境高威胁精灵（本地引擎按实战使用率与阵容克制推导 Top6，均为常驻最高阶非首领形态）",
                body = envLines.ifEmpty { listOf("（威胁数据未就绪）") }.joinToString("\n"),
            ),
            AiAssistantRepository.ContextBlock(
                title = "本地引擎反制推荐（伤害实证，可引用印证；你有更优数据支撑时可给出不同结论并说明）",
                body = v2PickBlock,
            ),
        )
    }

    /**
     * 打击缺口攻击属性（2026-10-06 根修，与 Web rankCoverageGapTypes 同义契约 L1-012）：
     * 全队已选技能属性 → 候选池价值排序前 3（引擎属性键）。服务端对 team_edit 据此
     * **无条件**取保底候选池——意图路由失手（「帮我补一只」无实体可提被判 out_of_scope）
     * 时模型仍持有合法精灵词汇表（提案契约 pet_name 来源）。全覆盖 → 空列表不上送。
     */
    private suspend fun computeAdvisorGapTypes(): List<String> {
        val state = _uiState.value
        if (state.typeChart.isEmpty()) return emptyList()
        val skillTypes = buildList {
            state.slots.forEach { slot ->
                val uid = slot.petFormId ?: return@forEach
                cachedSkillsFor(uid).filter { it.id in slot.skills }.forEach { add(it.type) }
            }
        }
        return TypeChartAnalyzer.rankCoverageGapTypes(state.typeChart, skillTypes, 3)
    }

    /** 服务端 proposal JSON → UI 强类型（服务端已全量校验；这里只做字段透传/收敛）。 */
    private fun parseProposalUi(json: org.json.JSONObject): AiTeamProposalUi = AiTeamProposalUi(
        action = json.optString("action", "add"),
        slotIndex = json.optInt("slot_index", -1),
        petName = json.optString("pet_name"),
        familyId = json.optLong("family_id", -1L),
        formId = json.optLong("form_id", -1L).takeIf { it > 0 },
        formName = json.optString("form_name").takeIf { it.isNotEmpty() },
        typesZh = json.optString("types_zh"),
        nature = json.optString("nature").takeIf { it.isNotEmpty() },
        direction = json.optString("direction").takeIf { it.isNotEmpty() },
        skills = json.optJSONArray("skills")?.let { arr ->
            (0 until arr.length()).mapNotNull { i ->
                val s = arr.optJSONObject(i) ?: return@mapNotNull null
                AiProposalSkillUi(s.optLong("id"), s.optString("name"))
            }
        } ?: emptyList(),
        targets = json.optJSONArray("targets")?.let { arr ->
            (0 until arr.length()).map { arr.optString(it) }
        } ?: emptyList(),
        reasons = json.optJSONArray("reasons")?.let { arr ->
            (0 until arr.length()).map { arr.optString(it) }
        } ?: emptyList(),
        warnings = json.optJSONArray("warnings")?.let { arr ->
            (0 until arr.length()).map { arr.optString(it) }
        } ?: emptyList(),
    )

    /** 按 pokedexNo 取图鉴代表形态（v2 采纳用）。 */
    /**
     * 链级收敛池（常驻最高阶、排除首领；2026-10-06 从 computeThreatPanel 抽取为公共实现）：
     * 威胁池 / v2 候选池 / 配队上下文环境块共用。2026-10-15 抽取为
     * [ChainFinalForms.of] 单点（Web `chainFinalFamilies` 同名同义镜像，AI 随机组队
     * AiRandomTeamSampler 同源消费）；空 familyId 退化口径见 ChainFinalForms 注释。
     */
    private fun chainFinalForms(state: UiState): List<PetForm> =
        ChainFinalForms.of(state.availablePets)

    private fun poolBySpeciesOf(state: UiState, speciesId: Long): PetForm? =
        state.availablePets.firstOrNull { it.pokedexNo.toLong() == speciesId }

    /**
     * 采纳链形态解析（2026-10-06 审计 C-P2-2 修复）：formName（跨端共享键）优先 →
     * 链终形态查表 → 目录序兜底。⚠️ Android `PetForm.id` 是 uid 串，与服务器数字
     * `form_id` **不同空间**（2026-10-06 实证），禁止按数字 id 跨端匹配。
     */
    private fun adoptTargetForm(state: UiState, formName: String?, speciesId: Long): PetForm? {
        val bySpecies = { f: PetForm -> f.pokedexNo.toLong() == speciesId }
        formName?.takeIf { it.isNotEmpty() }?.let { fn ->
            state.availablePets.firstOrNull { bySpecies(it) && it.formName == fn }?.let { return it }
        }
        return chainFinalForms(state).firstOrNull(bySpecies)
            ?: poolBySpeciesOf(state, speciesId)
    }

    /** 技能详情（缓存优先，避免重复 FFI 查询）。 */
    private suspend fun cachedSkillsFor(uid: String): List<Skill> {
        skillsCache[uid]?.let { return it }
        val skills = petRepository.skillsForForm(uid).distinctBy { it.id }
        skillsCache[uid] = skills
        return skills
    }

    /**
     * 代表攻击技装配（ADR-093 阶梯 · 威胁 top-4 / 候选 top-6 共用）：学习面攻击技
     * （威力>0 且物理/魔法）按 PVP 使用率参考携带计数降序（同分威力降序 → 名称升序）；
     * 参考零命中回退图鉴威力降序（worst-case 假设档）。
     */
    private suspend fun representativeAttackSkills(form: PetForm, limit: Int): List<Skill> {
        val pool = cachedSkillsFor(form.id)
            .filter { (it.category == "physical" || it.category == "magical") && (it.power ?: 0) > 0 }
        val usage = TrainingReferenceIndex.skillUsage(application, form.id, form.petName)
        return if (usage != null && pool.any { (usage[it.id] ?: 0) > 0 }) {
            pool.sortedWith(
                compareByDescending<Skill> { usage[it.id] ?: 0 }
                    .thenByDescending { it.power ?: 0 }
                    .thenBy { it.name },
            ).take(limit)
        } else {
            pool.sortedByDescending { it.power ?: 0 }.take(limit)
        }
    }

    /** PetForm + 已选技能 → 定位分析输入（特性仅传名称，描述未加载 [TODO]）。 */
    private fun toPositionInput(pet: PetForm, skills: List<SkillInfo>) = PositionAnalysisInput(
        petName = pet.petName,
        formName = pet.formName,
        baseStats = PetBaseStats(
            hp = pet.hp,
            attack = pet.attack,
            magicAttack = pet.magicAttack,
            defense = pet.defense,
            magicDefense = pet.magicDefense,
            speed = pet.speed,
        ),
        types = listOfNotNull(pet.primaryType, pet.secondaryType),
        skills = skills,
        // [TODO] 特性效果描述未加载（traitDescription 需额外 FFI 查询），
        // 容器特性（契约的形状/稀兽花宝）的按球/血脉分支暂不生效。
        trait = pet.traitName?.let { PositionTraitInfo(name = it) },
        ballType = BallType.None,
        bloodlineType = null,
    )

    /** Skill → 分析器技能输入（category 字符串 → 枚举，无威力按 null）。 */
    private fun Skill.toSkillInfo() = SkillInfo(
        name = name,
        description = description,
        category = when (category) {
            "physical" -> SkillCategory.Physical
            "magical" -> SkillCategory.Magical
            "defense" -> SkillCategory.Defense
            else -> SkillCategory.Status
        },
        type = type,
        power = power.takeIf { it > 0 },
        priority = priority,
    )

    /** 选中某个槽位进行编辑 */
    fun selectSlot(index: Int) {
        _uiState.value = _uiState.value.copy(selectedSlotIndex = index)
    }

    /** 将指定精灵填入当前选中的槽位（g2：同家族拦截）。 */
    fun assignPetToSlot(petFormId: String) {
        val slotIndex = _uiState.value.selectedSlotIndex ?: return
        val state = _uiState.value
        val target = state.availablePets.firstOrNull { it.id == petFormId }
        // g2 同家族限制（对齐 Flutter team_edit_page §同家族约束）：
        // 遍历其余槽位，存在同 familyId 精灵则拒绝并提示，槽位保持原状态。
        if (target != null && target.familyId.isNotEmpty()) {
            val conflict = state.slots.withIndex().any { (i, slot) ->
                i != slotIndex && slot.petFormId != null && state.availablePets
                    .firstOrNull { it.id == slot.petFormId }
                    ?.familyId == target.familyId
            }
            if (conflict) {
                _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
                return
            }
        }
        val slots = state.slots.toMutableList()
        // ADR-063 D6（2026-09-25）：换精灵一律全量重置为新槽（对齐 Web handlePickPet
        // 「只落新精灵、四项不预置」）。原实现 copy(petFormId=...) 保留旧槽全部字段——
        // 其中不可见的 gameBaseConfId/gameSkillIds 残留会让导出编出「新精灵+旧精灵
        // 游戏 ID」的错码；技能/性格/IV/血脉同理属于旧精灵配置，不随精灵迁移。
        slots[slotIndex] = TeamSlot(petFormId = petFormId)
        // 清空编辑面板状态：更换精灵后旧精灵技能缓存失效（对齐 Flutter 切精灵后编辑器重建）。
        _uiState.value = state.copy(
            slots = slots,
            selectedSlotIndex = null,
            editingSlotIndex = null,
            slotSkills = emptyList(),
            blockMessage = null,
        )
        recomputeCoverage()
    }

    /**
     * 按技能反查后选中精灵 → 该技能随精灵入槽（2026-11-07 用户需求）。
     *
     * 与 [assignPetToSlot] 的差异仅在技能位：用户显式「按技能找精灵」，技能是其选定意图，
     * 故写入 skills[0]（Android skills 存 game_skill_id，`skills.id` 即游戏技能 id）+
     * gameSkillIds（ADR-065 D6 导出保真）；性格/个体/血脉仍不预置（CORR-LINEUP-003 边界
     * 仅放宽「用户显式选定的技能」这一项）。
     */
    fun assignPetToSlotWithSkill(petFormId: String, skillIds: List<Int>) {
        val slotIndex = _uiState.value.selectedSlotIndex ?: return
        val state = _uiState.value
        val target = state.availablePets.firstOrNull { it.id == petFormId }
        if (target != null && target.familyId.isNotEmpty()) {
            val conflict = state.slots.withIndex().any { (i, slot) ->
                i != slotIndex && slot.petFormId != null && state.availablePets
                    .firstOrNull { it.id == slot.petFormId }
                    ?.familyId == target.familyId
            }
            if (conflict) {
                _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
                return
            }
        }
        val capped = skillIds.distinct().take(4)
        val slots = state.slots.toMutableList()
        slots[slotIndex] = TeamSlot(
            petFormId = petFormId,
            skills = capped,
            gameSkillIds = capped,
        )
        _uiState.value = state.copy(
            slots = slots,
            selectedSlotIndex = null,
            editingSlotIndex = null,
            slotSkills = emptyList(),
            blockMessage = null,
        )
        recomputeCoverage()
    }

    /** 清空一次性提示消息（UI 显示 Snackbar 后调用）。 */
    fun clearBlockMessage() {
        _uiState.value = _uiState.value.copy(blockMessage = null)
    }

    /** 消费保存成功事件（UI pop 返回列表页前调用，避免重复触发）。 */
    fun consumeSaveCompleted() {
        _uiState.value = _uiState.value.copy(saveCompleted = false)
    }

    /**
     * 队友推荐（2026-09-16 对齐 Flutter recommendOne 缺口标签引擎，仅 0<成员<6 时有值）。
     *
     * 引擎（[TeammateRecommender.recommendOne]，纯函数）产出推荐结论：定位缺口
     * （拦截/倾泻/联攻/联防）+ 属性短板（攻向补打击面/受向补致命弱点抗性）双维打分，
     * 强度梯度（GET /analytics/pets 使用率表，失败降级 null）→ 有效种族值兜底排序。
     * 候选以无技能默认配置参与分析（对齐参考端 createDefaultPetBuild skillSlots 恒空）。
     *
     * 入槽配置：与 AI 提案采纳共用同一构造（基础技能前 4 + 默认性格/IV/主属性血脉，
     * skillsAreDefault=true 标注模板兜底）。
     */
    private suspend fun buildSimplifiedRecommendation(
        state: UiState,
        inputs: List<PositionAnalysisInput>,
        members: List<Pair<PetForm, List<SkillInfo>>>,
    ): TeammateRecommendationResult? {
        if (members.isEmpty() || members.size >= 6) return null
        val chart = state.typeChart
        if (chart.isEmpty()) return null

        // 强度梯度使用率表（best-effort：离线/失败降级 null，引擎自动走有效种族值兜底）。
        val usageByName = loadUsageByName()

        // 候选池：排除首领形态（不可入队，对齐 PetSelectSheet 口径），默认配置输入。
        val candidates = state.availablePets.filter { !it.isLeaderForm }.map { pet ->
            TeammateRecommender.Candidate(
                formUid = pet.id,
                familyId = pet.familyId,
                petName = pet.petName,
                input = toCandidateInput(pet),
            )
        }
        val rec = TeammateRecommender.recommendOne(
            chart = chart,
            current = inputs,
            currentFamilyIds = members.map { it.first.familyId }.toSet(),
            candidates = candidates,
            usageByName = usageByName,
            excludedFormUids = excludedRecommendIds,
            typeLabel = { Tokens.Type.zhNames[it.lowercase()] ?: it },
        ) ?: return null

        val best = state.availablePets.firstOrNull { it.id == rec.formUid } ?: return null
        // 推荐配置：与 AI 提案采纳共用同一构造（基础技能前 4 + 默认性格/IV/主属性血脉）。
        val build = petBuildFor(best)
        return TeammateRecommendationResult(
            build = build,
            reason = rec.reason,
            gapTags = rec.gapTags,
            skillsAreDefault = true,
        )
    }

    /**
     * 强度梯度使用率表（GET /analytics/pets，limit=300 对齐参考端 _kRecommendUsageLimit）。
     * 失败/离线返回 null（引擎降级有效种族值排序），不阻断推荐。
     */
    private suspend fun loadUsageByName(): Map<String, PetUsageEntry>? = try {
        val json = analyticsRepository.getPetAnalytics(limit = 300)
        val entries = json.getAsJsonArray("entries")
            ?.mapNotNull { el ->
                (el as? JsonObject)?.let { PetUsageEntry.fromJson(it) }
            } ?: emptyList()
        if (entries.isEmpty()) null else entries.associateBy { it.petName }
    } catch (e: Exception) {
        Log.w(TAG, "使用率表拉取失败，推荐降级有效种族值排序: ${e.message}")
        null
    }

    /**
     * 候选 PetForm → 推荐 PetBuild（推荐技能 + 性格/IV/主属性血脉）。供队友推荐
     * （[buildSimplifiedRecommendation]）与 AI 提案采纳（[adoptAiProposal]）共用，
     * 禁止两处复制（L2-011）。
     *
     * 推荐技能（ADR-093 三批，2026-10-10 拍板）：攻击技按 PVP 携带率序 top-4
     * （零命中回退威力序，对齐 Web；原「学习面前 4」分叉已收敛），无攻击技回退技能池前 4。
     * 性格/个体：wiki 培养参考众数性格 + 天分 top-3 优先（[recommendedConfigFor]）。
     */
    private suspend fun petBuildFor(pet: PetForm): PetBuild {
        val skills = representativeAttackSkills(pet, 4).ifEmpty { cachedSkillsFor(pet.id).take(4) }
        val (natureName, ivMap) = recommendedConfigFor(pet)
        return PetBuild(
            petFormId = pet.id,
            petName = pet.petName,
            formName = pet.formName,
            familyId = pet.familyId,
            primaryType = pet.primaryType,
            secondaryType = pet.secondaryType,
            nature = natureName,
            bloodline = bloodlineNameOfType(pet.primaryType) ?: "",
            skillIds = skills.map { it.id },
            skillNames = skills.map { it.name },
            ivHp = ivMap["hp"] ?: 0,
            ivAttack = ivMap["attack"] ?: 0,
            ivMagicAttack = ivMap["magicAttack"] ?: 0,
            ivDefense = ivMap["defense"] ?: 0,
            ivMagicDefense = ivMap["magicDefense"] ?: 0,
            ivSpeed = ivMap["speed"] ?: 0,
        )
    }

    /**
     * 推荐性格/个体（ADR-093 三批）：wiki 众数性格 + 天分 top-3（各 60）优先，
     * 且保证含主攻击维（物攻/魔攻取种族值较高者，防自相矛盾）；无参考数据回退
     * [defaultTemplateFor] 种族值模板。
     */
    private fun recommendedConfigFor(pet: PetForm): Pair<String, Map<String, Int>> {
        val hints = TrainingReferenceIndex.buildHints(application, pet.id, pet.petName)
            ?: return defaultTemplateFor(pet)
        val trio = hints.talentStats.mapNotNull { IV_KEY_BY_STAT[it] }.toMutableList()
        val mainAtk = if (pet.attack >= pet.magicAttack) "attack" else "magicAttack"
        if (!trio.contains(mainAtk)) {
            if (trio.size < 3) trio.add(mainAtk) else trio[trio.size - 1] = mainAtk
        }
        if (trio.isEmpty()) return defaultTemplateFor(pet)
        // 跨模块属性不可智能转换，先绑局部变量（Kotlin smart cast 限制）
        val nName = hints.natureName
        val nUp = hints.natureUp
        val nDown = hints.natureDown
        val nature = if (!nName.isNullOrEmpty() && nUp != null && nDown != null) {
            TrainingReferenceIndex.natureStorageString(nName, nUp, nDown)
        } else {
            defaultTemplateFor(pet).first
        }
        return nature to trio.take(3).associateWith { 60 }
    }

    /** 引擎维键（wiki 培养参考）→ PetBuild IV 字段键（camelCase）。 */
    private val IV_KEY_BY_STAT = mapOf(
        "hp" to "hp",
        "attack" to "attack",
        "magic_attack" to "magicAttack",
        "defense" to "defense",
        "magic_defense" to "magicDefense",
        "speed" to "speed",
    )

    /**
     * 按种族值最高项套用通用模板（性格 + 个体加点，简化版对齐 Flutter resolveTemplateBuild）。
     *
     * 判定优先级：HP > 物防/魔防 > 速度 > 物攻/魔攻（并列时按该顺序取）；
     * 个体值 3 项 60（内部值），性格名取 [GameConstants.NATURE_OPTIONS] 中现成项。
     * 仅在 wiki 培养参考缺档时使用（ADR-093 三批，见 [recommendedConfigFor]）。
     */
    private fun defaultTemplateFor(pet: PetForm): Pair<String, Map<String, Int>> {
        val max = maxOf(
            pet.hp, pet.attack, pet.magicAttack,
            pet.defense, pet.magicDefense, pet.speed,
        )
        return when {
            // HP 最高 → 加生命，个体 HP/物防/魔防
            pet.hp == max ->
                "沉默 生命+ 物攻-" to mapOf("hp" to 60, "defense" to 60, "magicDefense" to 60)
            // 防御最高（物防/魔防）→ 加物防，个体 物防/魔防/生命
            pet.defense == max || pet.magicDefense == max ->
                "稳重 物防+ 物攻-" to mapOf("defense" to 60, "magicDefense" to 60, "hp" to 60)
            // 速度最高 → 加速度，个体 速度/物攻/魔攻（攻取较高者）
            pet.speed == max -> {
                val attackIv = if (pet.attack >= pet.magicAttack) "attack" else "magicAttack"
                "胆小 速度+ 物攻-" to mapOf("speed" to 60, attackIv to 60, "hp" to 60)
            }
            // 物攻最高 → 加物攻
            pet.attack == max ->
                "固执 物攻+ 魔攻-" to mapOf("attack" to 60, "speed" to 60, "hp" to 60)
            // 魔攻最高 → 加魔攻
            else ->
                "聪明 魔攻+ 物攻-" to mapOf("magicAttack" to 60, "speed" to 60, "hp" to 60)
        }
    }

    /**
     * 候选精灵分析输入（默认配置口径：无技能，对齐参考端 createDefaultPetBuild
     * skillSlots 恒空；特性传形态默认特性名，供定位/倾泻位判定）。
     */
    private fun toCandidateInput(pet: PetForm): PositionAnalysisInput =
        toPositionInput(pet, emptyList())

    /** 采纳推荐：同家族校验后填入第一个空槽（对齐 Flutter _addRecommended）。 */
    fun addRecommendedBuild(build: PetBuild) {
        val state = _uiState.value
        // 同家族限制（对齐 g2：无法上阵同家族精灵）。
        if (build.familyId.isNotEmpty()) {
            val conflict = state.slots.any { slot ->
                slot.petFormId != null && state.availablePets
                    .firstOrNull { it.id == slot.petFormId }
                    ?.familyId == build.familyId
            }
            if (conflict) {
                _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
                return
            }
        }
        val index = state.slots.indexOfFirst { it.petFormId == null && it.slotType != "random" } // 随机槽不可被覆盖写入（slotType=normal 会顶掉随机配置，审计 P1-2）
        if (index < 0) return
        val slots = state.slots.toMutableList()
        // 2026-08-24（s3）：推荐携带完整配置（技能/性格/IV/血脉/咕噜球），入槽时一并写入；
        // 原实现只写 petFormId，推荐配置（性格/IV/血脉/技能）全部丢失。
        slots[index] = TeamSlot(
            petFormId = build.petFormId,
            skills = build.skillIds,
            nature = build.nature.ifEmpty { null },
            bloodline = build.bloodline.ifEmpty { null },
            ivHp = build.ivHp,
            ivAttack = build.ivAttack,
            ivMagicAttack = build.ivMagicAttack,
            ivDefense = build.ivDefense,
            ivMagicDefense = build.ivMagicDefense,
            ivSpeed = build.ivSpeed,
            ballType = BallType.fromKey(build.ballType).takeIf { it != BallType.None }?.key,
        )
        _uiState.value = state.copy(slots = slots, selectedSlotIndex = null, blockMessage = null)
        recomputeCoverage()
    }

    /** 「换一个」推荐：当前推荐加入排除集并重算（对齐 Flutter onExclude）。 */
    fun excludeRecommended() {
        val rec = _uiState.value.teammateRecommendation ?: return
        excludedRecommendIds = excludedRecommendIds + rec.build.petFormId
        recomputeCoverage()
    }

    // ── AI 完善（ADR-040 · Rust team-advisor 引擎经 FFI suggestTeamEditJson；纯本地计算零计费） ──

    /** AI 提案「换一个」排除集（家族 id）。 */
    private var aiRotateIds: List<Long> = emptyList()

    /** 生成 AI 提案：装配属性摘要（引擎口径）→ FFI suggestTeamEditJson → 解析入 UiState。 */
    fun generateAiProposal() {
        val state = _uiState.value
        val filled = state.slots.filter { it.petFormId != null || it.slotType == "random" }
        if (filled.size >= 6 || state.availablePets.isEmpty()) return
        viewModelScope.launch(Dispatchers.Default) {
            val proposal = runCatching { computeAiProposal(state) }
                .onFailure { Log.w("TeamEditViewModel", "AI 提案生成失败", it) }
                .getOrNull()
            _uiState.value = _uiState.value.copy(aiProposal = proposal)
        }
    }

    /** 采纳 AI 提案：提案物种 → 推荐 PetBuild（与队友推荐同一配置构造）→ 复用写槽链 [addRecommendedBuild]。 */
    fun adoptAiProposal() {
        val proposal = _uiState.value.aiProposal ?: return
        viewModelScope.launch(Dispatchers.Default) {
            // 引擎 `family_id` 为物种级键（= 图鉴条目 id / `pokedexNo`，与 Web `PetFamily.id` 同源）。
            // 同物种多形态（如鸭吉吉 6 形态）取图鉴代表形态（非首领 → default 优先 → id 升序）。
            val speciesForms = _uiState.value.availablePets.filter { it.pokedexNo.toLong() == proposal.familyId }
            val pet = PetSpeciesAnalyzer.defaultFormOf(speciesForms)
            if (pet == null) {
                _uiState.value = _uiState.value.copy(blockMessage = "提案精灵不在图鉴中")
                return@launch
            }
            val build = petBuildFor(pet)
            addRecommendedBuild(build)
            _uiState.value = _uiState.value.copy(aiProposal = null)
            aiRotateIds = emptyList()
        }
    }

    /** AI 提案「换一个」：排除当前提案家族并重新生成。 */
    fun rotateAiProposal() {
        val proposal = _uiState.value.aiProposal ?: return
        aiRotateIds = aiRotateIds + proposal.familyId
        _uiState.value = _uiState.value.copy(aiProposal = null)
        generateAiProposal()
    }

    /** 关闭 AI 提案卡（清排除集，下次从头生成）。 */
    fun dismissAiProposal() {
        aiRotateIds = emptyList()
        _uiState.value = _uiState.value.copy(aiProposal = null)
    }

    /**
     * 装配 AdvisorInput 并调用引擎（属性名 = 引擎英文小写口径，与权威库存储值一致）：
     * members = 已上阵槽（防御属性 + 已选攻击技能属性）；candidates = 物种级
     * 攻击技能属性合并去重；物理/魔法之外的技能分类不计攻击面。
     *
     * id 口径（2026-09-21 修复）：引擎 `family_id` = **物种级**键，取 `pokedexNo`
     * （= 图鉴条目 id，与 Web `PetFamily.id` / `pets.json.id` 同源，三端同义，L1-012）。
     * 此前用 `familyId.toLongOrNull()` 转换链级键 `family_N`，恒为 null ⇒ 候选全被跳过、
     * 排除集恒空、采纳时按 `"family_N" == "41"` 比对必然失败，AI 提案实际为死链。
     * 排除集按**整条进化链**展开（同链不得同上阵，用户确认 2026-07-27；对齐 Web 链级排除）。
     */
    private suspend fun computeAiProposal(state: UiState): AiProposalUi? {
        val slotPets = state.slots.mapNotNull { slot ->
            state.availablePets.firstOrNull { it.id == slot.petFormId }
        }
        // 排除项：已上阵物种 + 其所属进化链上的全部物种（链级，familyId 为空时仅自身）
        val occupiedChainIds = slotPets.map { it.familyId }.filter { it.isNotEmpty() }.toSet()
        val excludeIds = state.availablePets
            .filter { it.pokedexNo in slotPets.map { p -> p.pokedexNo } || it.familyId in occupiedChainIds }
            .map { it.pokedexNo.toLong() }
            .toSet()
        val members = state.slots.mapNotNull { slot ->
            val uid = slot.petFormId ?: return@mapNotNull null
            val pet = state.availablePets.firstOrNull { it.id == uid } ?: return@mapNotNull null
            val atkTypes = cachedSkillsFor(uid)
                .filter { it.id in slot.skills }
                .filter { it.category == "physical" || it.category == "magical" }
                .map { it.type }
                .distinct()
            JsonObject().apply {
                add(
                    "defensive_types",
                    JsonArray().apply { listOfNotNull(pet.primaryType, pet.secondaryType).forEach { add(it) } },
                )
                add("attack_skill_types", JsonArray().apply { atkTypes.forEach { add(it) } })
            }
        }
        // 候选：物种级（pokedexNo；同物种多形态的技能属性合并去重）
        val candidateBySpecies = LinkedHashMap<Long, MutableSet<String>>()
        for (pet in state.availablePets) {
            val speciesId = pet.pokedexNo.toLong()
            if (speciesId in excludeIds) continue
            val types = candidateBySpecies.getOrPut(speciesId) { mutableSetOf() }
            for (skill in cachedSkillsFor(pet.id)) {
                if (skill.category == "physical" || skill.category == "magical") types.add(skill.type)
            }
        }
        val payload = JsonObject().apply {
            add("members", JsonArray().apply { members.forEach { add(it) } })
            add(
                "candidates",
                JsonArray().apply {
                    candidateBySpecies.forEach { (speciesId, types) ->
                        add(
                            JsonObject().apply {
                                addProperty("family_id", speciesId)
                                add("attack_skill_types", JsonArray().apply { types.sorted().forEach { add(it) } })
                            },
                        )
                    }
                },
            )
            add("exclude_family_ids", JsonArray().apply { excludeIds.forEach { add(it) } })
            add("rotate_family_ids", JsonArray().apply { aiRotateIds.forEach { add(it) } })
            add("intent", JsonObject().apply { addProperty("kind", "fill_empty_slot") })
        }
        val raw = suggestTeamEditJson(payload.toString())
        val obj = JsonParser.parseString(raw).asJsonObject
        val ops = obj.getAsJsonArray("ops") ?: return null
        if (ops.size() == 0) return null
        val op = ops[0].asJsonObject
        val speciesId = op.get("family_id").asLong
        return AiProposalUi(
            familyId = speciesId,
            // 提案为物种级键 → 同物种取图鉴代表形态名（非首领 → default 优先 → id 升序）
            petName = PetSpeciesAnalyzer.defaultFormOf(
                state.availablePets.filter { it.pokedexNo.toLong() == speciesId },
            )?.petName ?: "#$speciesId",
            score = op.get("score").asInt,
            reason = op.get("reason").asString,
            uncovered = obj.getAsJsonArray("uncovered")?.map { it.asString } ?: emptyList(),
            basis = obj.get("basis").asString,
        )
    }

    /** 清空指定槽位 */
    fun removePetFromSlot(index: Int) {
        val state = _uiState.value
        val slots = state.slots.toMutableList()
        slots[index] = TeamSlot()
        // 2026-11-02（ADR-254 D1）：移除动作从槽位小头像上收到配置卡 —— 移除后同步收起
        // 该槽的选中/编辑态，否则配置卡会挂在已被清空的槽位上（随机槽配置卡同样依赖此处隐藏）。
        _uiState.value = state.copy(
            slots = slots,
            selectedSlotIndex = if (state.selectedSlotIndex == index) null else state.selectedSlotIndex,
            editingSlotIndex = if (state.editingSlotIndex == index) null else state.editingSlotIndex,
            slotSkills = if (state.editingSlotIndex == index) emptyList() else state.slotSkills,
            slotPosition = if (state.editingSlotIndex == index) null else state.slotPosition,
        )
        recomputeCoverage()
    }

    /**
     * 将当前选中的槽位设为随机精灵位（大师以下对局可携带随机精灵）。
     *
     * 实际实现效果：随机槽位不绑定具体精灵（petFormId 为空、slotType=random），
     * 每局由游戏随机抽取；识别到的随机精灵实体配置记录在对局记录而非队伍本身
     * （见 BattleRecord.myRandomSlots）。点选空槽 → 选择面板「随机精灵」触发。
     */
    fun setSlotRandom(randomType: String? = null) {
        val slotIndex = _uiState.value.selectedSlotIndex ?: return
        val slots = _uiState.value.slots.toMutableList()
        slots[slotIndex] = TeamSlot(slotType = "random", randomType = randomType)
        _uiState.value = _uiState.value.copy(
            slots = slots,
            selectedSlotIndex = null,
            editingSlotIndex = null,
            blockMessage = null,
        )
        recomputeCoverage()
    }

    /**
     * 槽位拖拽排序（对齐 Flutter _onSlotReorder）。
     *
     * 实现效果：长按拖拽松手后重排 [UiState.slots]，并关闭正在编辑的技能配置面板
     * （拖拽后索引已变，对齐 Flutter `_selectedIndex = null`）。
     *
     * onReorder 语义对齐 Flutter 3.41 兼容回调：newIndex > oldIndex 时需手动前移补偿
     * （newIndex -= 1），因此先 removeAt(fromIndex) 再按补偿后索引 insert。
     *
     * @param fromIndex 拖拽起始槽位索引（0..5）
     * @param toIndex 目标槽位索引（UI 按累计位移换算，0..5 含边界）
     */
    fun reorderSlot(fromIndex: Int, toIndex: Int) {
        val state = _uiState.value
        if (fromIndex !in state.slots.indices || toIndex !in state.slots.indices) return
        if (fromIndex == toIndex) return
        // 转为可变 List 重排（对齐 Flutter 固定长度 List 先转 growable 再写回的写法）。
        val slots = state.slots.toMutableList()
        val removed = slots.removeAt(fromIndex)
        // 对齐 Flutter onReorder 语义：newIndex > oldIndex 时 newIndex -= 1。
        val insertIndex = if (toIndex > fromIndex) toIndex - 1 else toIndex
        slots.add(insertIndex, removed)
        // 拖拽后索引已变：若有正在编辑的技能配置面板则关闭（同时清空技能候选）。
        _uiState.value = state.copy(
            slots = slots,
            editingSlotIndex = null,
            slotSkills = emptyList(),
        )
        recomputeCoverage()
    }

    /** 更新队伍名称 */
    fun updateTeamName(name: String) {
        _uiState.value = _uiState.value.copy(teamName = name)
    }

    /** 设置共鸣魔法（itemId；null = 不携带，对齐 Flutter 共鸣魔法选择「不携带」首项）。 */
    fun setResonanceMagic(itemId: Int?) {
        _uiState.value = _uiState.value.copy(resonanceMagicId = itemId)
    }

    /** 切换公开/私有模式（对齐 Flutter _onModeSwitchTap；右上角按钮文案随之切换）。
     *  2026-11-20 引导拦截：未落「不再提示」标记的用户点击模式横幅时先弹引导弹窗讲清两种模式语义，
     *  确认后才真正切换（Web 同款交互）；已落标记（或本会话已确认过）的用户保持旧口径直接切换。 */
    fun toggleSharedMode() {
        if (modeGuideDismissed || modeGuideSessionAcked) {
            _uiState.value = _uiState.value.copy(isSharedMode = !_uiState.value.isSharedMode)
            return
        }
        _uiState.value = _uiState.value.copy(showModeGuideDialog = true)
    }

    /**
     * 引导弹窗「确认切换」（dismissForever = 弹窗勾选框状态，默认 false）。
     *
     * 2026-11-21 语义（用户定稿）：
     * - 勾选「不再提示」→ 落账号级标记（DataStore 镜像 + 服务端 `/settings/ui-hints`），永久不再弹；
     * - 未勾选 → **只在本会话内不再弹**（进程级标记，不写任何持久化），下次启动仍会弹。
     */
    fun confirmModeToggle(dismissForever: Boolean) {
        if (dismissForever) {
            viewModelScope.launch {
                runCatching { SettingsDataStore.setTeamModeGuideDismissed(application, true) }
                pushUiHint("mode_guide_dismissed")
            }
        } else {
            modeGuideSessionAcked = true
        }
        _uiState.value = _uiState.value.copy(showModeGuideDialog = false, isSharedMode = !_uiState.value.isSharedMode)
    }

    /** 引导弹窗「取消/遮罩」：不切换、不写标记、不做会话抑制（下次点击仍弹）。 */
    fun dismissModeGuide() {
        _uiState.value = _uiState.value.copy(showModeGuideDialog = false)
    }

    /**
     * 个体值说明弹窗关闭（dismissForever = 弹窗勾选框状态，默认 false）。
     *
     * 语义同 [confirmModeToggle]：勾选 → 账号级永久关闭；未勾选 → 仅本会话不再弹。
     */
    fun dismissIvTip(dismissForever: Boolean) {
        if (dismissForever) {
            viewModelScope.launch {
                runCatching { SettingsDataStore.setTeamIvTipDismissed(application, true) }
                pushUiHint("iv_tip_dismissed")
            }
        } else {
            ivTipSessionAcked = true
        }
        _uiState.value = _uiState.value.copy(showIvTipDialog = false)
    }

    /**
     * 推送账号级「不再提示」标记（合并补丁：只覆盖这一个键）。
     * 失败静默：本地镜像已是真相，下次进入页面 `syncUiHintsOnce` 兜底对齐。
     */
    private suspend fun pushUiHint(key: String) {
        try {
            val body = JsonObject().apply { addProperty(key, true) }
            authRepository.authedPut(ServerConfig.UI_HINTS, body.toString())
        } catch (e: Exception) {
            Log.d(TAG, "[pushUiHint] 推送跳过（未登录/离线）: ${e.message}")
        }
    }

    /** 拉取账号级「不再提示」标记（未登录/离线静默跳过）：远端 true → 覆盖本地镜像。 */
    private suspend fun syncUiHintsOnce() {
        try {
            val remote = authRepository.authedGet(ServerConfig.UI_HINTS)
            if (remote.get("iv_tip_dismissed")?.asBoolean == true) {
                SettingsDataStore.setTeamIvTipDismissed(application, true)
            }
            if (remote.get("mode_guide_dismissed")?.asBoolean == true) {
                SettingsDataStore.setTeamModeGuideDismissed(application, true)
            }
        } catch (e: Exception) {
            Log.d(TAG, "[syncUiHintsOnce] 拉取跳过（未登录/离线）: ${e.message}")
        }
    }

    /** 设置队伍标签（TagEditor 受控回调，每次以新的 Set 驱动，对齐 Flutter TagEditor 数据流）。 */
    fun setTags(tags: Set<String>) {
        _uiState.value = _uiState.value.copy(tags = tags.toList())
    }

    /** 更新队伍描述（多行文本）。 */
    fun updateDescription(text: String) {
        _uiState.value = _uiState.value.copy(description = text)
    }

    // ── 保存（含保存前合理性校验，对齐 Flutter _onSave） ──

    /**
     * 保存按钮入口：先做保存前合理性校验（对齐 Flutter _onSave 校验1/2）。
     * 任一不通过时设置 [UiState.pendingSaveCheck]，由 UI 弹确认对话框
     * （否=FilledButton 高亮居左 / 是，保存=TextButton 居右），确认后继续保存。
     * 校验通过则直接保存。
     */
    fun requestSave() {
        val state = _uiState.value
        // 校验1：未配置共鸣魔法 → 「未配置共鸣魔法，是否保存」
        if (state.resonanceMagicId == null) {
            _uiState.value = state.copy(pendingSaveCheck = "未配置共鸣魔法，是否保存")
            return
        }
        // 校验2：存在未携带任何技能的精灵（多只以「、」分隔列出全部名称）→ 「XX未携带任何技能，是否保存」
        // 空位保留：skills 可能仅含 0 空位哨兵，按非 0 技能数判断。
        val noSkillNames = state.slots.mapNotNull { slot ->
            val uid = slot.petFormId ?: return@mapNotNull null
            if (slot.skills.none { it > 0 }) {
                state.availablePets.firstOrNull { it.id == uid }?.petName
            } else {
                null
            }
        }
        if (noSkillNames.isNotEmpty()) {
            _uiState.value = state.copy(pendingSaveCheck = "${noSkillNames.joinToString("、")}未携带任何技能，是否保存")
            return
        }
        performSave()
    }

    /** 确认保存（校验对话框「是，保存」）。 */
    fun confirmSave() {
        _uiState.value = _uiState.value.copy(pendingSaveCheck = null)
        performSave()
    }

    /** 取消保存（校验对话框「否」，中止保存流程）。 */
    fun cancelSave() {
        _uiState.value = _uiState.value.copy(pendingSaveCheck = null)
    }

    /**
     * 执行保存（对齐 Flutter _onSave 的保存/发布分支）：
     * - 私有模式：本地保存 → 「保存成功」
     * - 公开模式：未登录 → 弹登录引导对话框并中止（不落本地，避免「本地已保存但广场同步失败」
     *   的歧义提示，对齐 Flutter 401 前置检查在保存前）；已登录 → 弹发布确认对话框
     *   （标题/描述输入），确认后由 [confirmPublish] 本地保存 + publishLineup。
     */
    private fun performSave() {
        val state = _uiState.value
        // 校验0：至少选择一只精灵（对齐 Flutter _onSave 首行「至少选择一只精灵」拦截）。
        // 修复（2026-08-24，P1-1）：原实现空队伍会直接进入共鸣魔法校验。
        // 随机槽（slotType=random）也是合法选择：游戏内随机精灵每局抽取，队伍只需记录
        // 随机位与属性（2026-10-27 修正——此前只认 petFormId，全随机队被误拦）。
        if (state.slots.none { it.petFormId != null || it.slotType == "random" }) {
            _uiState.value = state.copy(blockMessage = "至少选择一只精灵或随机精灵")
            return
        }
        if (state.isSharedMode) {
            if (!authRepository.isLoggedIn()) {
                _uiState.value = state.copy(showLoginGuideDialog = true)
                return
            }
            _uiState.value = state.copy(showPublishConfirmDialog = true)
            return
        }
        viewModelScope.launch {
            // P2-6：保存中状态（保存按钮 loading + 禁用，防重复提交）。
            _uiState.value = _uiState.value.copy(isSaving = true)
            // 编辑已有队伍时保留既有关联（sharedLineupId 不被私有保存清空，
            // 对齐 Flutter 普通保存不清社交字段；仅发布/取消分享/删除分享会变更）。
            val existing = if (editingTeamId != null) {
                _uiState.value.savedTeams.find { it.id == editingTeamId }
            } else null
            val team = Team(
                // P0-1：编辑已有队伍（editingTeamId 非空）复用原 id 走更新（Rust saveTeam 按 id upsert），
                // 新建队伍才生成新 id。原实现恒新建导致编辑保存后旧队伍残留 + 重复队伍。
                id = editingTeamId ?: System.currentTimeMillis().toString(),
                // 空队名自动命名「队伍N」（对齐 Flutter _onSave 名称处理）。
                name = state.teamName.trim().ifEmpty { autoTeamName() },
                slots = state.slots,
                // 共鸣魔法/标签/描述/公开标记/用途：Team 模型字段 → Rust teams.db 主存储（ADR-028）。
                resonanceMagicItemId = state.resonanceMagicId,
                tags = state.tags,
                description = state.description,
                isShared = state.isSharedMode,
                // purpose 映射（2026-08-25 · ADR-028 第二部分）：私有模式 = 自用（Flutter TeamPurpose.selfUse）。
                purpose = "selfUse",
                // 保留既有分享关联（已发布队伍编辑保存不清除，对齐 Flutter 语义）。
                sharedLineupId = existing?.sharedLineupId,
            )
            teamRepository.saveTeam(team)
            trackTeamEditSaved(team)
            // ADR-089 W4：保存后自动增量云同步（fire-and-forget；未登录内部静默跳过，
            // 失败保留脏标下次自然重试）。私有/发布两条路径共用的保存收尾语义。
            autoSyncTeamsAfterLocalChange(viewModelScope, authRepository, teamSyncRepository, eventTrackRepository)
            // ADR-057：手动更正批量上报（用户口径「保存后自动提交，即使仅本地保存」；
            // 幂等 upsert + 失败静默，不影响保存流程）。
            val pending = _uiState.value.pendingCorrections
            if (pending.isNotEmpty()) {
                val lineupHash = _uiState.value.importLineupHash
                viewModelScope.launch {
                    pending.forEach { draft ->
                        mappingDetector.reportCorrection(
                            correctionType = draft.correctionType,
                            gameId = draft.gameId,
                            targetFormUid = draft.targetFormUid,
                            targetSkillUid = draft.targetSkillUid,
                            targetName = draft.targetName,
                            lineupHash = lineupHash,
                            token = authRepository.getAccessTokenValue()?.let { "Bearer $it" },
                        )
                    }
                }
                _uiState.value = _uiState.value.copy(pendingCorrections = emptyList())
            }
            // 保存成功：队伍已持久化，清除草稿并标记（退出时不再落草稿，对齐 Flutter _teamSaved）。
            clearDraft()
            teamSaved = true
            _uiState.value = _uiState.value.copy(
                savedTeams = teamRepository.loadAllTeams(),
                isSaving = false,
                // 保存成功事件：UI 监听到后 pop 返回列表页（对齐 Flutter 保存成功后 Navigator.pop）。
                saveCompleted = true,
            )
        }
    }

    /**
     * ADR-048 F-3：阵容保存埋点（**核心动作 A**，北极星口径）。
     *
     * 抽成单一 helper 供两条保存路径（私有 `performSave` / 公开 `confirmPublish`）共用：
     * 两处分别写会让「公开保存漏记」这类偏差在很久以后才被发现，而核心动作少记会
     * **直接压低北极星指标**（周活跃有效用户），属最难察觉的一类数据事故。
     *
     * 记在**保存成功之后**（saveTeam 抛出即不记）——只有真正落库的编辑才算完成了一次配置投入。
     */
    private fun trackTeamEditSaved(team: Team) {
        eventTrackRepository.trackEvent(
            TrackEvents.TEAM_EDIT_SAVE,
            JsonObject().apply {
                addProperty("pet_count", team.slots.count { it.petFormId != null })
                // is_new：本次编辑是新建还是改既有（原 id 复用语义见 performSave 注释）
                addProperty("is_new", editingTeamId == null)
            },
        )
    }

    /** 关闭登录引导对话框（「取消」按钮；「去登录」由 UI 关闭并跳转 login 路由）。 */
    fun dismissLoginGuideDialog() {
        _uiState.value = _uiState.value.copy(showLoginGuideDialog = false)
    }

    /**
     * 空队名自动命名「队伍N」（对齐 Flutter _onSave 名称处理：
     * 提取既有队伍名中「队伍N」的编号集合，从 1 递增到第一个不冲突编号）。
     */
    private fun autoTeamName(): String {
        val existingNums = _uiState.value.savedTeams.mapNotNull { team ->
            Regex("^队伍(\\d+)$").find(team.name)?.groupValues?.get(1)?.toIntOrNull()
        }.toSet()
        var num = 1
        while (num in existingNums) num++
        return "队伍$num"
    }

    /** 关闭发布确认对话框（「取消」按钮：中止发布，不保存本地，对齐 Flutter 确认弹窗取消）。 */
    fun cancelPublish() {
        _uiState.value = _uiState.value.copy(showPublishConfirmDialog = false)
    }

    /**
     * 确认发布（发布确认对话框「发布」按钮，对齐 Flutter _onSave 公开分支的保存+发布两步）：
     * 1. 本地保存队伍（title 为空时回退当前队伍名，再兜底「队伍」；公开标记 isShared=true、
     *    purpose="sharing" 随 Rust teams.db 主存储持久化）
     * 2. 构造 team_snapshot → POST /social/lineups（publishLineup）
     * 3. 成功 → 解析响应 lineup_id 回写本地队伍 sharedLineupId（对齐 Flutter
     *    updateTeamSocialFields：sharedLineupId + is_shared=1），提示「发布成功」；
     *    失败 → 「本地已保存，但广场同步失败：详情」
     *
     * @param title 发布标题（对话框输入；空则回退队伍名）
     * @param description 发布描述（对话框输入；空则不携带）
     */
    fun confirmPublish(title: String, description: String) {
        viewModelScope.launch {
            // ADR-368 D5：公开发布描述至少 20 字（去空白；纯符号不算），否则不发起请求。
            val plainLen = description.trim().replace(Regex("\\s+"), "").length
            if (plainLen < 20) {
                _uiState.value = _uiState.value.copy(
                    blockMessage = "公开发布的描述至少 20 字（当前 $plainLen 字）。请补充核心打法、关键技巧与应对。",
                )
                return@launch
            }
            // 保持对话框可见并显示「发布中...」；请求结束后统一关闭对话框 + 提示。
            _uiState.value = _uiState.value.copy(isPublishing = true)
            val finalTitle = title.trim().ifEmpty {
                _uiState.value.teamName.trim().ifEmpty { "队伍" }
            }
            val finalDesc = description.trim()
            // 编辑已有队伍时保留既有关联（重新发布失败时不丢失原 sharedLineupId；
            // 发布成功后再由 lineup_id 回写覆盖）。
            val existing = if (editingTeamId != null) {
                _uiState.value.savedTeams.find { it.id == editingTeamId }
            } else null
            val team = Team(
                // P0-1：编辑已有队伍复用原 id 走更新（发布后本地保存不产生重复队伍）。
                id = editingTeamId ?: System.currentTimeMillis().toString(),
                name = finalTitle,
                slots = _uiState.value.slots,
                resonanceMagicItemId = _uiState.value.resonanceMagicId,
                tags = _uiState.value.tags,
                description = finalDesc,
                isShared = true,
                // purpose 映射（2026-08-25 · ADR-028 第二部分）：公开发布 = 分享（Flutter TeamPurpose.sharing）。
                purpose = "sharing",
                // 保留既有分享关联（重新发布走 POST 新阵容，旧关联发布成功后被覆盖）。
                sharedLineupId = existing?.sharedLineupId,
            )
            try {
                // 1. 先保存到本地（对齐 Flutter：先 createTeam/updateTeam 再 publishLineup）。
                teamRepository.saveTeam(team)
                trackTeamEditSaved(team)
                // ADR-089 W4：发布路径同样先落本地 ⇒ 保存后自动增量云同步（与私有保存同语义）。
                autoSyncTeamsAfterLocalChange(viewModelScope, authRepository, teamSyncRepository, eventTrackRepository)
                clearDraft()
                teamSaved = true
                _uiState.value = _uiState.value.copy(
                    teamName = finalTitle,
                    description = finalDesc,
                    savedTeams = teamRepository.loadAllTeams(),
                )
                // 2. 发布到阵容广场（需登录；token 为空走统一失败分支，提示本地已保存）。
                //    B1 修正（2026-10-27）：已有 sharedLineupId → 走 PUT 编辑（对齐 Web），
                //    此前永远 POST → 广场重复记录 + 本地不指向新记录，用户视角即「发布失败」。
                val token = authRepository.getAccessTokenValue()
                    ?: throw SocialRepository.SocialException("未登录")
                val snapshot = buildTeamSnapshotForPublish(team)
                val existingSharedId = team.sharedLineupId
                // B63（2026-11-28 · ADR-402）：发布时上送引擎分析快照。指纹以本次实际
                // 上送的队伍（team.slots / resonanceMagicItemId）核对，失配 ⇒ 不带（null）；
                // PUT 与 404 回退 POST 携带同一份，两路径口径一致。
                val analysisJson = publishAnalysisJson(team.slots, team.resonanceMagicItemId)
                // B4-8：发布描述 = markdown 标记串 → **Delta JSON 字符串**（对齐 Web
                // TeamEditPage mdToDeltaJson 契约 + Flutter _publishDescriptionJson；
                // 本地 Team.description 仍存 markdown 原文）。此前直传纯文本，描述含
                // `**加粗**`/【精灵:…】标记时广场详情会原样露出（Web W-P1-2 同源缺陷）。
                val publishDescriptionJson = finalDesc.ifEmpty { null }
                    ?.let { com.loyshowdown.core.ui.components.MarkdownDelta.markdownToDelta(it).toString() }
                suspend fun postNew(): com.google.gson.JsonObject = socialRepository.publishLineup(
                    title = finalTitle,
                    description = publishDescriptionJson,
                    teamSnapshot = snapshot,
                    resonanceMagicName = ResonanceMagics.byItemId(team.resonanceMagicItemId)?.name,
                    tags = team.tags,
                    sourceTeamLocalId = team.id,
                    analysisJson = analysisJson,
                    token = token,
                )
                val response = if (!existingSharedId.isNullOrBlank()) {
                    try {
                        socialRepository.updateLineup(
                            lineupId = existingSharedId,
                            title = finalTitle,
                            description = publishDescriptionJson,
                            teamSnapshot = snapshot,
                            tags = team.tags,
                            analysisJson = analysisJson,
                            token = token,
                        )
                    } catch (e: SocialRepository.LineupNotFoundException) {
                        // 2026-10-27：取消分享（软删）后再次发布 → PUT 404。回退 POST 重新发布，
                        // 而不是把用户卡在「本地已保存但广场同步失败」（旧实现必然 404）。
                        Log.i(TAG, "目标阵容已删除（${e.message}），回退 POST 重新发布")
                        postNew()
                    }
                } else {
                    postNew()
                }
                // 3. 发布成功 → 回写 sharedLineupId（对齐 Flutter updateTeamSocialFields：
                //    本地 teams.shared_lineup_id = 服务端 lineup id，is_shared 保持 1）。
                //    B1 修正：服务端 SharedLineup 主键字段是 **`id`**（POST/PUT 都是）；
                //    此前读 `lineup_id` 永远拿不到 → 本地永远不回写。保留 lineup_id 兜底兼容。
                val lineupId = listOf("id", "lineup_id").firstNotNullOfOrNull { key ->
                    (response.get(key) as? com.google.gson.JsonPrimitive)?.takeIf { it.isString && it.asString.isNotBlank() }?.asString
                } ?: existingSharedId
                if (!lineupId.isNullOrBlank()) {
                    // B23 二批（ADR-234）：发布成功 ⇒ 显式状态 ok + 清失败痕 + 落时刻
                    //（真值在 Rust teams.publish_state，徽标不再按 isShared && id==null 推断）。
                    teamRepository.saveTeam(
                        team.copy(
                            sharedLineupId = lineupId,
                            publishState = "ok",
                            lastPublishError = null,
                            lastPublishAtMs = System.currentTimeMillis(),
                        ),
                    )
                    _uiState.value = _uiState.value.copy(
                        savedTeams = teamRepository.loadAllTeams(),
                    )
                }
                _uiState.value = _uiState.value.copy(
                    showPublishConfirmDialog = false,
                    isPublishing = false,
                    // 发布成功事件：UI 监听到后 pop 返回列表页（对齐 Flutter 发布成功返回）。
                    saveCompleted = true,
                )
                // 发布阵容洛奕币奖励轻提示（2026-08-25：+2/篇，与文章合计每日上限 10）：
                // 服务端在发布事务内发放并回传 coin_reward.awarded，>0 时弹「洛奕币 +N」。
                val awarded = (response.get("coin_reward") as? JsonObject)
                    ?.get("awarded")?.takeIf { !it.isJsonNull }?.asInt ?: 0
                if (awarded > 0) CoinTip.earn(application, awarded)
                // ADR-089 阵容漏斗第 3 层：广场发布成功埋点（与 team_edit_save 配合算「保存→发布」转化）。
                trackTeamPublishPlaza(team, isUpdate = existing?.sharedLineupId != null, ok = true)
            } catch (e: Exception) {
                Log.e(TAG, "发布异常（本地已保存，广场同步失败）: ${e.message}")
                // ADR-089：发布失败单次上报（不重试风暴；归因粗分类 server，网络/服务端不细分）。
                trackTeamPublishPlaza(team, isUpdate = existing?.sharedLineupId != null, ok = false)
                // B23 二批（ADR-234）：失败落显式状态——原因与时刻入库，列表卡可见、可重试
                //（与 Web/Windows 同语义）。写回失败只记日志，不覆盖主流程错误提示。
                runCatching {
                    teamRepository.saveTeam(
                        team.copy(
                            publishState = "failed",
                            lastPublishError = publishErrorText(e),
                            lastPublishAtMs = System.currentTimeMillis(),
                        ),
                    )
                    _uiState.value = _uiState.value.copy(savedTeams = teamRepository.loadAllTeams())
                }.onFailure { w -> Log.w(TAG, "发布失败态写回再失败: ${w.message}") }
                _uiState.value = _uiState.value.copy(
                    showPublishConfirmDialog = false,
                    isPublishing = false,
                    blockMessage = "本地已保存，但广场同步失败：${publishErrorText(e)}",
                )
            }
        }
    }

    /**
     * 发布失败文案分类（2026-10-27）：此前只显示「HTTP xxx」，用户不知道是登录过期、
     * 内容审核还是服务端故障。按状态码给可行动提示；未知异常保留原文。
     */
    private fun publishErrorText(e: Exception): String {
        val msg = e.message.orEmpty()
        return when {
            e is SocialRepository.LineupNotFoundException -> "原阵容已被删除，请重试"
            "HTTP 401" in msg -> "登录已过期，请重新登录后重试"
            "HTTP 403" in msg -> "无权限修改该阵容（仅作者可编辑）"
            "HTTP 404" in msg -> "原阵容已不存在，请重试"
            "HTTP 422" in msg -> "内容未通过审核或字段不合法"
            "HTTP 5" in msg -> "服务端暂时不可用，请稍后重试"
            else -> msg.ifBlank { "未知错误" }
        }
    }

    /**
     * ADR-089：`team_publish_plaza` 埋点（成功/失败各一条；pet_count 与
     * [trackTeamEditSaved] 同口径 = 有效精灵位）。
     */
    private fun trackTeamPublishPlaza(team: Team, isUpdate: Boolean, ok: Boolean) {
        eventTrackRepository.trackEvent(
            TrackEvents.TEAM_PUBLISH_PLAZA,
            JsonObject().apply {
                addProperty("pet_count", team.slots.count { it.petFormId != null })
                addProperty("is_update", isUpdate)
                addProperty("ok", ok)
                if (!ok) addProperty("error_kind", "server")
            },
        )
    }

    /**
     * 构造发布用 team_snapshot（SavedTeamSpec JSON，对齐 Flutter social_provider._buildTeamSnapshot）。
     *
     * 结构：
     * ```json
     * {
     *   "team_name": "...",
     *   "resonance_magic": "光合治愈",
     *   "members": [{
     *     "pet_form_uid": "form_uid", "pet_name": "...", "types": ["light"],
     *     "nature_name": "固执 攻击+ 魔攻-", "iv_boosted_stats": ["物攻"],
     *     "skill_uids": ["123"], "skill_names": ["撞击"], "skill_types": ["normal"],
     *     "bloodline_type": "type", "bloodline_element": "grass"
     *   }]
     * }
     * ```
     *
     * 实际实现效果与已知简化（对照 Flutter）：
     * - pet_form_uid = 本地 PetForm.id（form_uid，广场详情反查同一键）
     * - skill_uids 直接使用本地技能 ID 字符串（Android 技能表 id 即游戏技能 ID，
     *   与阵容码编码/广场详情 getSkillByGameId 反查同一体系）
     * - nature_name = 槽位性格完整名（含加减项，如「固执 攻击+ 魔攻-」；
     *   详情页直接展示，解析端 parseNatureId 取空格前短名，round-trip 稳定）
     * - iv_boosted_stats：6 项个体值 > 0 的属性中文名（对齐 Flutter 从 PetBuild.ivs 提取）
     * - 随机槽位（slotType=random）不写入成员：未绑定具体精灵，发布快照无对应实体
     *   （随机精灵每局由游戏抽取，识别结果记录在对局记录而非队伍本身）
     * - [TODO-魔法]：resonance_magic 取 ResonanceMagics.byItemId 常量名（与阵容码一致，
     *   未接 Rust Core ResonanceMagicType 权威源）
     * - [TODO-formation]：formation_template_uid（migration005 SHA-256 内容哈希）未计算，
     *   服务端可空（旧客户端不传为 null）；Team 模型暂无对应字段
     */
    private suspend fun buildTeamSnapshotForPublish(team: Team): JsonObject {
        val state = _uiState.value
        // ADR-234 B23：构造逻辑下沉 core:data（`TeamSnapshotBuilder`），与「发布失败自愈」
        // 的 M4 补发共用同一实现——此前只在此处存在，协调器无法复用。
        return TeamSnapshotBuilder.build(
            teamName = team.name,
            resonanceMagicItemId = team.resonanceMagicItemId,
            slots = state.slots,
            availablePets = state.availablePets,
            skillsFor = { uid -> cachedSkillsFor(uid) },
        )
    }

    /**
     * 血脉中文名 → 快照字段（(bloodline_type, bloodline_element)）。
     *
     * - 首领血脉 → ("leader", null)（无元素字段，对齐 Flutter LeaderBloodline）
     * - 属性血脉（如「草系血脉」）→ ("type", "grass")（元素英文枚举名）
     * - null/空 → null（未设置；调用方按形态首个系别兜底，游戏不存在无血脉）
     *
     * 命名口径（2026-09-14 统一）：血脉名 = 属性中文名 +「系血脉」（血脉由属性衍生），
     * 故 ground→「地系血脉」、ghost→「幽系血脉」、dark→「恶系血脉」，与 Tokens.Type.zhNames 一致。
     * 关键词反查下，「幽」「恶」天然覆盖旧写法「幽灵」「恶魔」；仅「石系血脉」不含「地」，
     * 故 ground 同时接受「地」「石」以保旧存档阵容码往返不断链。
     *
     * 反查表与 PlazaLineupDetailViewModel.bloodlineNameOf（元素英文名 ↔ 中文系名）互为逆映射。
     */
    private fun bloodlineJsonOf(bloodline: String?): Pair<String, String?>? =
        // ADR-234 B23：血脉 → 快照字段的单一实现在 core:data（发布构造器同批使用）
        TeamSnapshotBuilder.bloodlineSnapshotOf(bloodline)

    /** 加载已保存的队伍到编辑器中（含共鸣魔法/标签/描述/公开标记，读取时从 prefs 合并）。 */
    fun loadTeam(team: Team) {
        _uiState.value = _uiState.value.copy(
            teamName = team.name,
            slots = team.slots,
            resonanceMagicId = team.resonanceMagicItemId,
            tags = team.tags,
            description = team.description,
            isSharedMode = team.isShared,
        )
        recomputeCoverage()
    }

    /**
     * 按 id 加载已保存队伍（g1 修复：路由带参进入时调用；记录编辑中的队伍 id）。
     *
     * 重构（2026-08-31，对齐 Flutter：编辑页进入即数据就绪，消除空白页竞态）：
     * 1. 先 await [loadBaseline] 确保 availablePets / savedTeams 就绪，再加载队伍，
     *    避免此前「loadData 异步加载 availablePets」与「本方法加载队伍」并行竞态，
     *    导致槽位精灵解析为 null、编辑页空白；
     * 2. 改用 [TeamRepository.loadTeam] 按 id 单查，替代此前遍历 loadAllTeams().find，
     *    与 Flutter TeamEditPage(team: team) 的「直接取该队伍」语义对齐。
     */
    fun loadTeamById(teamId: String) {
        viewModelScope.launch {
            baselineDeferred?.await()
            val team = teamRepository.loadTeam(teamId)
            if (team != null) {
                editingTeamId = teamId
                loadTeam(team)
            } else {
                // 2026-08-31（兜底补齐）：此前仅 Log.w，用户点击已有队伍后看到全新空编辑页，
                // 无任何错误提示。加载失败时显式置 error，由 UI 显示错误态而非静默空白。
                Log.w(TAG, "[g1] 未找到 teamId=$teamId 对应队伍")
                _uiState.value = _uiState.value.copy(
                    error = "未找到该队伍（可能已被删除或数据损坏），请返回队伍列表重试",
                )
            }
        }
    }

    /**
     * 用临时阵容预填槽位（对齐 Flutter TempLineupPanel._goToEdit：去编辑 = 草稿消费）。
     *
     * 实际实现效果（2026-08-22 对齐）：
     * 1. 读取 [TempLineupStore] 当前阵容（跨页面共享单例，非 VM 内存态）
     * 2. 按顺序填充前 N 个空槽位（仅 petFormId，技能/性格/血脉留待用户配置）
     * 3. 清空 Store（草稿消费语义：去编辑 = 把草稿搬到编辑页，临时区清空）
     * 4. 重新计算六维分析
     *
     * 时序说明：Store 的清理在本方法（TeamEdit VM init 后）执行，而非面板跳转时
     * 执行，避免「面板 clear → VM 读取已空」的竞态（面板仅携带 tempLineup 路由标记）。
     */
    fun fillSlotsFromTempLineup() {
        val tempPets = tempLineupStore.lineup.value
        if (tempPets.isEmpty()) {
            Log.w(TAG, "[fillSlotsFromTempLineup] 临时阵容为空，跳过预填")
            return
        }
        viewModelScope.launch {
            val slots = _uiState.value.slots.toMutableList()
            tempPets.take(6).forEachIndexed { i, pet ->
                slots[i] = TeamSlot(petFormId = pet.id)
            }
            _uiState.value = _uiState.value.copy(slots = slots)
            Log.i(TAG, "[fillSlotsFromTempLineup] 预填 ${tempPets.size} 个槽位")
            // 草稿消费：清空临时阵容（对齐 Flutter _goToEdit 的 clear()）。
            tempLineupStore.clear()
            recomputeCoverage()
        }
    }

    /**
     * 用阵容截图识别结果预填槽位（P0-5，2026-09-01，对齐 Flutter TeamEditPage.initialScanResult）。
     *
     * 实际实现效果：
     * 1. 入参为 [LineupRecognizerResult.toJson] 序列化 JSON（扫描结果页「确认导入阵容」带入）
     * 2. 解析失败 / 空串 → 静默返回，不做任何修改
     * 3. 队伍名识别非空 → 覆盖默认名「我的队伍」；共鸣魔法识别命中 → 覆盖当前选择
     * 4. 逐槽位（最多 6）：识别到精灵名 → 本地反查（先 petName+formName 在
     *    availablePets 精确匹配形态，回退 [PetRepository.findFormByName] 默认形态）；
     *    识别到的技能按名反查本地技能（4 槽，0=空位哨兵，未命中留空槽）；
     *    性格（短名+修正串）、血脉（识别标签）、个体值取识别值
     * 5. 未识别到精灵的槽位保持空；本地无数据的精灵跳过并汇入 [UiState.importWarnings]
     *    （UI 弹「导入完成（有警告）」对话框，对齐阵容码导入的警告展示）
     * 6. 填充后重算六维分析（recomputeCoverage）
     *
     * 与阵容码导入的区别：无 importConfirm 确认弹窗（识别结果页已确认过），直接静默填充。
     */
    fun fillSlotsFromScanResult(json: String) {
        if (json.isBlank()) return
        viewModelScope.launch {
            val result = LineupRecognizerResult.fromJson(json) ?: return@launch
            val state = _uiState.value
            val warnings = mutableListOf<String>()
            val slots = state.slots.toMutableList()
            // B12：结构化缺失列表（与扫码/粘贴同一对话框消费；OCR 行 gameId 恒 null）。
            val missingPets = mutableListOf<MissingPetInfo>()
            val missingSkills = mutableListOf<MissingSkillInfo>()

            // 队伍名 + 共鸣魔法（识别命中才覆盖，未命中保持默认/当前值）。
            val teamName = result.teamName?.takeIf { it.isNotBlank() } ?: state.teamName
            val magicId = result.resonanceMagic?.itemId?.toInt()?.takeIf {
                ResonanceMagics.byItemId(it) != null
            } ?: state.resonanceMagicId

            // 本地反查前置：petCache 就绪（initialize 幂等，与 LineupScanResultViewModel 同款）。
            petRepository.initialize()

            for (slot in result.slots) {
                val index = slot.slotIndex
                if (index !in 0..5) continue
                // 未识别到精灵 → 保持空槽位。
                val petName = slot.recognizedPetName?.takeIf { it.isNotBlank() }
                    ?: slot.form?.petName?.takeIf { it.isNotBlank() } ?: continue

                // 本地反查：优先精确形态（petName + formName），回退仅名匹配的默认形态。
                var localForm: PetForm? = null
                val form = slot.form
                if (form != null && form.formName.isNotBlank()) {
                    localForm = state.availablePets.firstOrNull {
                        it.petName == form.petName && it.formName == form.formName
                    }
                }
                if (localForm == null) {
                    localForm = petRepository.findFormByName(petName)
                }
                if (localForm == null) {
                    warnings.add("「$petName」未找到本地精灵数据，已跳过该槽位")
                    Log.w(TAG, "扫描结果精灵「$petName」本地未找到，跳过槽位 $index")
                    // B12：也进结构化缺失列表（gameId = null = OCR 行，只提示不上报），
                    // 复用扫码/粘贴同一条「导入完成（有警告）」对话框。
                    missingPets.add(MissingPetInfo(index, null, petName))
                    continue
                }

                // 技能：按识别名反查本地技能（4 槽，0=空位哨兵；未命中留空槽）。
                val skillSlots = MutableList(4) { 0 }
                // B12（CORR-LINEUP-017，2026-11-02）：同时收集命中的本地技能 id，
                // 供下面的形态级自愈使用（与 fillSlotsFromDecoded 同一证据源）。
                val resolvedSkillIds = mutableListOf<Int>()
                val unresolvedSkillNames = mutableListOf<String>()
                for (s in slot.skills) {
                    val skillIndex = s.slotIndex
                    if (skillIndex !in 0..3) continue
                    val skillName = s.recognizedName?.takeIf { it.isNotBlank() } ?: continue
                    val localSkill = petRepository.findSkillByName(skillName)
                    if (localSkill != null) {
                        skillSlots[skillIndex] = localSkill.id
                        resolvedSkillIds.add(localSkill.id)
                    } else {
                        unresolvedSkillNames.add(skillName)
                    }
                }

                // ── 形态级自愈（B12 · 对齐 fillSlotsFromDecoded / Web refineFormBySkillCoverage）──
                // OCR 只读到名字 ⇒ 同名多形态（乌拉塔 极昼/极夜）会落到 `findFormByName` 的默认
                // 形态；用「识别出的技能面 ⊆ 该形态学习面」纠偏（证据 = 技能名反查到的本地 id，
                // 与 refineFormBySkillCoverage 的池同命名空间）。
                val refinedForm = petRepository.refineFormBySkillCoverage(
                    localForm,
                    resolvedSkillIds,
                    RANDOM_SKILL_GAME_ID,
                )
                val formRefined = refinedForm.id != localForm.id
                if (formRefined) {
                    Log.i(
                        TAG,
                        "槽位 $index 形态级自愈（OCR 技能面证据）：${localForm.petName}（${localForm.formName}）" +
                            " → ${refinedForm.formName}",
                    )
                    warnings.add(
                        "「${refinedForm.petName}」按技能面判定为「${refinedForm.formName}」" +
                            "（识别到 ${localForm.formName} 学不到的技能）",
                    )
                }
                // L1-019：OCR 无协议 id，本轮落槽**只有名称证据**——必须显式标注，
                // 不能让它看起来像扫码/粘贴那样逐槽验证过。
                warnings.add("第 ${index + 1} 槽「${refinedForm.petName}」按名称匹配" +
                    "（OCR 无协议 id，未经验证；请核对形态/技能）")
                if (unresolvedSkillNames.isNotEmpty()) {
                    warnings.add(
                        "第 ${index + 1} 槽有 ${unresolvedSkillNames.size} 个技能名未命中本地库：" +
                            unresolvedSkillNames.joinToString("、") + "（已留空槽，请手动补选）",
                    )
                }

                // 性格：识别短名 + 修正串（如「固执 物攻+ 魔攻-」，对齐 fillSlotsFromDecoded 格式）。
                val nature = slot.nature?.let { n ->
                    if (n.name.isBlank()) null
                    else {
                        val modifier = n.modifier?.takeIf { it.isNotBlank() }
                        if (modifier != null) "${n.name} $modifier" else n.name
                    }
                }
                // 血脉：识别标签（如「草系血脉」，消费侧 parseBloodlineId 兼容）。
                val bloodline = slot.bloodline?.label?.takeIf { it.isNotBlank() }
                val ivs = slot.ivs

                slots[index] = TeamSlot(
                    petFormId = refinedForm.id,
                    skills = skillSlots,
                    nature = nature,
                    bloodline = bloodline,
                    ivHp = ivs?.hp ?: 0,
                    ivAttack = ivs?.attack ?: 0,
                    ivMagicAttack = ivs?.magicAttack ?: 0,
                    ivDefense = ivs?.defense ?: 0,
                    ivMagicDefense = ivs?.magicDefense ?: 0,
                    ivSpeed = ivs?.speed ?: 0,
                )
                Log.i(TAG, "扫描结果预填槽位 $index：${refinedForm.petName}（${refinedForm.formName}）")
                // B12：未命中技能也进结构化缺失（OCR 行 gameId=null，只提示不上报）。
                unresolvedSkillNames.forEach { name ->
                    missingSkills.add(MissingSkillInfo(index, null, refinedForm.petName, name))
                }
            }

            _uiState.value = _uiState.value.copy(
                teamName = teamName,
                resonanceMagicId = magicId,
                slots = slots,
                importWarnings = warnings.takeIf { it.isNotEmpty() },
                // B12：与扫码/粘贴同一对话框消费（含缺失行；OCR 行不带 gameId）。
                importMissingPets = missingPets,
                importMissingSkills = missingSkills,
            )
            recomputeCoverage()
        }
    }

    /** 删除指定队伍 */
    fun deleteTeam(teamId: String) {
        viewModelScope.launch {
            teamRepository.deleteTeam(teamId)
            _uiState.value = _uiState.value.copy(
                savedTeams = teamRepository.loadAllTeams(),
            )
        }
    }

    /** 关闭阵容码对话框（同时清空待确认的导入信息、警告与导出提示）。 */
    fun dismissLineupCodeDialog() {
        _uiState.value = _uiState.value.copy(
            showLineupCodeDialog = false,
            importConfirm = null,
            importWarnings = null,
            exportNotices = null,
        )
    }

    // ── 阵容码导入 ──

    /**
     * 更新阵容码输入文本（剪贴板导入/输入框预填，对齐 Flutter autoImportClipboard 预填）。
     */
    fun updateLineupCodeText(text: String) {
        _uiState.value = _uiState.value.copy(lineupCodeText = text)
    }

    /**
     * 打开导入对话框。
     *
     * @param prefill 预填阵容码（ADR-063 D8：TopAppBar 粘贴图标读剪贴板预填，对齐
     *   队伍列表 FAB 行为；null/空白 = 打开空对话框，用户手动粘贴）。
     */
    fun openImportDialog(prefill: String? = null) {
        _uiState.value = _uiState.value.copy(
            isImportMode = true,
            lineupCodeText = prefill?.trim().orEmpty(),
            showLineupCodeDialog = true,
            importMessage = null,
            importConfirm = null,
            importWarnings = null,
        )
    }

    /**
     * 执行阵容码解码（预校验 + 确认，对齐 Flutter 导入流程）：
     * - 解码失败 → 提示「请先复制适用的阵容码」（预校验，[TODO-导入] 完整错误分类）
     * - 解码成功 → 进入确认态 [UiState.importConfirm]（展示精灵数量 + 共鸣魔法名），
     *   用户点「确认导入」后由 [confirmImportLineup] 填充槽位。
     */
    fun importLineupCode() {
        val code = _uiState.value.lineupCodeText.trim()
        if (code.isEmpty()) return

        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, importMessage = null, importConfirm = null)
            // 2026-10-27：导入前刷新更正清单（服务端「首条即全局 + 后来者竞争」），
            // 否则 Android 永远用不到其他账号刚生效的映射（此前 refreshCorrections 全仓零调用）。
            runCatching {
                mappingDetector.refreshCorrections(
                    authRepository.getAccessTokenValue()?.let { "Bearer $it" },
                )
            }
            try {
                val decoded = withContext(Dispatchers.Default) {
                    decodeLineupCode(code)
                }
                if (decoded == null) {
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        importMessage = "请先复制适用的阵容码",
                    )
                    return@launch
                }

                // 解码成功 → 进入确认态（UI 展示精灵数量 + 共鸣魔法名，确认后填充）。
                // 2026-08-27（对齐 Flutter Phase B）：映射检测/按名兜底/静默上报统一
                // 下沉到确认后的 [fillSlotsFromDecoded] 一次性完成（原 importLineupCode 阶段
                // 的 detect 独立检测已被移除，避免与填充重复检测、且上报不再阻塞确认）。
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    importWarnings = null,
                    importConfirm = ImportConfirmInfo(
                        decoded = decoded,
                        fullCode = code,
                        petCount = decoded.pets.size,
                        magicName = ResonanceMagics.byItemId(decoded.magicId)?.name,
                    ),
                )
            } catch (e: Exception) {
                Log.e(TAG, "阵容码导入异常: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    importMessage = "导入失败：${e.message}",
                )
            }
        }
    }

    /** 确认导入：将确认态的解码阵容填入槽位并关闭对话框。 */
    fun confirmImportLineup() {
        val confirm = _uiState.value.importConfirm ?: return
        val decoded = confirm.decoded
        viewModelScope.launch {
            // 2026-08-27（Phase B）：填充阶段统一完成映射检测/按名兜底/上报收集，
            // 返回需要用户感知的警告列表（纯兜底成功场景静默，无警告）。
            // 上报在 fillSlotsFromDecoded 内部异步执行（对齐 Flutter unawaited 后台上报，
            // 不阻塞填充与 UI）。
            val result = fillSlotsFromDecoded(decoded, confirm.fullCode)
            _uiState.value = _uiState.value.copy(
                importConfirm = null,
                showLineupCodeDialog = false,
                importMessage = "导入成功（${decoded.pets.size} 只精灵）",
                // 警告随导入完成状态传递，UI 弹对话框展示（对齐 Flutter _showImportWarnings）。
                // ADR-066 D4：有询问项 / 结构化缺失时**即使零警告**也要弹窗（否则用户看不到
                // 「映射可能有分歧」的提示），空列表进入即渲染空警告区。
                importWarnings = result.warnings.ifEmpty {
                    if (result.asks.isNotEmpty() ||
                        result.missingPets.isNotEmpty() ||
                        result.missingSkills.isNotEmpty()
                    ) {
                        emptyList()
                    } else {
                        null
                    }
                },
                // ADR-057：结构化缺失 + 阵容码哈希入 state（警告对话框生成补选入口）。
                importMissingPets = result.missingPets,
                importMissingSkills = result.missingSkills,
                importLineupHash = result.lineupHash,
                // ADR-066 D1/D4：询问项 + 自动票键（有询问项时 UI 也要弹窗，即使零警告）
                importAsks = result.asks,
                importAutoVoteKeys = result.autoVoteKeys,
            )
        }
    }

    // ── ADR-066 冲突询问（保持映射 / 采用备注）+ 撤销自动票 ──

    /** 询问·保持映射：不改槽位，投一张 `human_pick` 票指向现行映射目标。 */
    fun keepImportAsk(ask: MappingAsk) {
        val uid = ask.effectiveUid ?: return
        viewModelScope.launch {
            mappingDetector.reportCorrection(
                correctionType = ask.correctionType,
                gameId = ask.gameId,
                targetFormUid = if (ask.correctionType == "pet") uid else null,
                targetSkillUid = if (ask.correctionType == "skill") uid else null,
                targetName = ask.effectiveName ?: "",
                lineupHash = _uiState.value.importLineupHash,
                token = authRepository.getAccessTokenValue()?.let { "Bearer $it" },
                evidenceKind = "human_pick",
            )
        }
        _uiState.value = _uiState.value.copy(importAsks = _uiState.value.importAsks - ask)
    }

    /**
     * 询问·采用备注：把备注指定的本地目标落到该槽位，并投一张 `human_pick` 票指向它。
     *
     * 技能按备注名反查本地技能；精灵按备注名反查默认形态（与导入兜底同口径）。
     */
    fun useRemarkImportAsk(ask: MappingAsk) {
        val name = ask.remarkName ?: return
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue()?.let { "Bearer $it" }
            if (ask.correctionType == "skill") {
                val picked = petRepository.findSkillByName(name) ?: return@launch
                val state = _uiState.value
                val slots = state.slots.toMutableList()
                val slot = slots.getOrNull(ask.slotIndex) ?: return@launch
                val skills = slot.skills.toMutableList()
                val slotIdx = ask.skillSlot ?: 0
                while (skills.size <= slotIdx) skills.add(0)
                skills[slotIdx] = picked.id
                val trimmed = skills.filter { it > 0 }.take(4)
                slots[ask.slotIndex] = slot.copy(skills = trimmed)
                _uiState.value = state.copy(
                    slots = slots,
                    importAsks = state.importAsks - ask,
                )
                recomputeCoverage()
                mappingDetector.reportCorrection(
                    correctionType = "skill",
                    gameId = ask.gameId,
                    targetFormUid = null,
                    targetSkillUid = picked.skillUid,
                    targetName = picked.name,
                    lineupHash = state.importLineupHash,
                    token = token,
                    evidenceKind = "human_pick",
                )
            } else {
                val picked = petRepository.findFormByName(name) ?: return@launch
                val state = _uiState.value
                val slots = state.slots.toMutableList()
                val slot = slots.getOrNull(ask.slotIndex) ?: return@launch
                // 保留原 game id（ADR-065 D6 导出保真），其余养成按「换精灵全量重置」口径清空
                slots[ask.slotIndex] = TeamSlot(
                    petFormId = picked.id,
                    gameBaseConfId = slot.gameBaseConfId,
                )
                _uiState.value = state.copy(
                    slots = slots,
                    importAsks = state.importAsks - ask,
                )
                recomputeCoverage()
                mappingDetector.reportCorrection(
                    correctionType = "pet",
                    gameId = ask.gameId,
                    targetFormUid = picked.id,
                    targetSkillUid = null,
                    targetName = picked.petName,
                    lineupHash = state.importLineupHash,
                    token = token,
                    evidenceKind = "human_pick",
                )
            }
        }
    }

    /** 撤销本次导入自动落下的票（ADR-066 D4；按 (type, game_id) 键寻址，仅本人票可撤）。 */
    fun revokeImportAutoVotes() {
        val keys = _uiState.value.importAutoVoteKeys
        if (keys.isEmpty()) return
        viewModelScope.launch {
            val revoked = mappingDetector.revokeCorrections(
                correctionIds = emptyList(),
                keys = keys,
                token = authRepository.getAccessTokenValue()?.let { "Bearer $it" },
            )
            _uiState.value = _uiState.value.copy(
                importAutoVoteKeys = emptyList(),
                blockMessage = if (revoked > 0) "已撤销 $revoked 条映射上报" else "没有可撤销的上报",
            )
        }
    }

    /**
     * 询问·手动指定（ADR-066 D4）：复用既有补选链路——把该 game id **插入待补选列表首位**
     * 并移出询问列表；UI 侧随即打开对应弹层（PetSelectSheet / 技能搜索），
     * 选择结果由既有 [pickCorrectionPet] / [pickCorrectionSkill] 落槽并上报 `human_pick` 票。
     */
    fun manualPickForAsk(ask: MappingAsk) {
        val state = _uiState.value
        _uiState.value = if (ask.correctionType == "skill") {
            state.copy(
                importMissingSkills = listOf(
                    MissingSkillInfo(ask.slotIndex, ask.gameId, ask.petName ?: ""),
                ) + state.importMissingSkills,
                importAsks = state.importAsks - ask,
            )
        } else {
            state.copy(
                importMissingPets = listOf(
                    MissingPetInfo(
                        ask.slotIndex,
                        ask.gameId,
                        ask.remarkName ?: ask.effectiveName ?: "未知精灵",
                    ),
                ) + state.importMissingPets,
                importAsks = state.importAsks - ask,
            )
        }
    }

    /** 关闭导入完成警告对话框。 */
    fun clearImportWarnings() {
        _uiState.value = _uiState.value.copy(importWarnings = null)
    }

    /**
     * 属性英文系名 → 系别血脉中文名（如 "grass" → 「草系血脉」）。
     *
     * 命名口径：血脉名 = 属性中文名 +「系血脉」（血脉由属性衍生），故 ground→「地系血脉」、
     * ghost→「幽系血脉」、dark→「恶系血脉」，与 Tokens.Type.zhNames 一致。
     * 单一真相源 = [BloodlineSemantics.nameOfElement]（Rust BLOOD_TABLE 经 FFI），本文件不再
     * 持有字面量表（ADR-317 收敛；2026-11-20 起含 normal→「普通系血脉」，游戏不存在无血脉）。
     */
    private fun bloodlineNameOfType(type: String): String? =
        BloodlineSemantics.nameOfElement(type)

    /**
     * 将解码后的阵容填入槽位（对齐 Flutter `_mapPetInfo` 的 Phase B 自愈闭环，2026-08-27）。
     *
     * 实际实现效果（用户无感知的自愈 + 静默上报，对齐 Flutter lineup_code_provider Phase B）：
     *
     * **精灵映射**：
     * 1. 优先经 `game_pet_id_maps` 映射表查本地精灵（[PetRepository.getPetByGameId]，
     *    baseConfId 是游戏 ID，与 pokedexNo 图鉴编号不同命名空间，必须经映射表）；
     * 2. 未命中 → 用阵容码备注精灵名按名兜底（[PetRepository.findFormByName]），
     *    无论兜底是否命中都静默上报未知精灵映射（服务端 Bwiki 核实后推送 mapping_patch）；
     * 3. 兜底仍未命中 → 跳过该槽位（槽位留空），并给出用户可见警告（自愈失败需知情）。
     *
     * **技能映射**（4 槽位，0=空位哨兵；与 UI `toggleSlotSkill` 的槽位语义一致）：
     * 1. 本地 [PetRepository.getSkillByGameId] 命中：
     *    - 备注期望技能名非空且与本地映射技能名不一致 → **错误映射**：
     *      按备注名兜底替换（[PetRepository.findSkillByName]），兜底未命中仍用原映射
     *      （避免空槽阻塞用户），保留原 game_skill_id 供导出还原，静默上报
     *      （mappedSkillName=当前错误映射名）；
     *    - 名称一致 / 无备注期望名 → 正常使用，保留原 game_skill_id；
     * 2. 本地未命中（**未知技能**）：
     *    - 用备注技能名按名兜底（[PetRepository.findSkillByName]），
     *      无论兜底是否命中都静默上报未知技能映射；
     *    - 兜底命中补全技能槽；未命中留空槽并给出用户可见警告（自愈失败需知情）；
     *    - 【关键】保留原 game_skill_id —— 即使本地映射缺失/错误，导出仍用原 ID 保真
     *      （用户编辑后导出的阵容码与导入时一致，映射修复前不丢数据）。
     *
     * **导出保真字段**：TeamSlot.gameSkillIds（4 槽原 game_skill_id）与
     * gameBaseConfId（原精灵 baseConfId）随 canonicalJson 持久化（见 TeamRepository）。
     *
     * @return 需要展示的警告列表（空 = 全部静默兜底成功；非空 = 兜底未命中导致
     *   槽位缺失的阻塞性问题，UI 弹「导入完成（有警告）」对话框）。
     */
    private suspend fun fillSlotsFromDecoded(
        decoded: DecodedLineup,
        fullCode: String,
    ): ImportFillResult {
        val slots = _uiState.value.slots.toMutableList()
        val warnings = mutableListOf<String>()
        val reports = mutableListOf<UnknownMappingReport>()
        // ADR-057：结构化缺失（导入警告对话框的手动补选入口数据源）
        val missingPets = mutableListOf<MissingPetInfo>()
        val missingSkills = mutableListOf<MissingSkillInfo>()
        // ADR-066：询问项 / 本次自动落票键 / 验证信号（D4 / D1-D2 / D6）
        val asks = mutableListOf<MappingAsk>()
        val autoVoteKeys = mutableListOf<Pair<String, Int>>()
        val verifyItems = mutableListOf<MappingDetector.VerifyItem>()
        val authToken = authRepository.getAccessTokenValue()?.let { "Bearer $it" }
        val lineupHash = hashLineupCode(fullCode)
        // 阵容码备注是唯一真相源（对齐 Flutter Phase B）：
        // - petCommentEntries 按出场顺序（**不去重**）按位关联解码精灵——同名多形态
        //   （好友对战 4×同精灵，CORR-RECOG-003）去重后第 2 只起全部错位；对齐 Web 2026-09-21。
        // - skillNames 按精灵名关联技能名列表，用于按名兜底与错误映射检测。
        val petCommentEntries = parsePetCommentEntries(fullCode)
        val skillNames = parseSkillNamesFromComment(fullCode)
        val reporterAccountId = authRepository.currentAccountId()
        // 备注行只对真实精灵书写（随机位注释行无 {} 不入备注），
        // 故备注下标只对非随机精灵递增，防随机位之后的精灵备注整体错位
        var realPetCommentIndex = -1

        for ((i, petInfo) in decoded.pets.withIndex()) {
            if (i >= 6) break
            // 随机精灵槽位（baseConfId=10000+unit_type 哨兵）：不绑定具体精灵，
            // 仅记录随机结构 + 指定属性（对齐游戏「随机精灵可指定属性」语义）。
            if (petInfo.isRandom) {
                slots[i] = TeamSlot(slotType = "random", randomType = petInfo.randomType)
                Log.i(TAG, "槽位 $i 导入随机精灵位（指定属性=${petInfo.randomType ?: "未指定"}）")
                continue
            }

            // 备注精灵名（唯一真相源，按**非随机**精灵顺序关联；越界 null）。
            realPetCommentIndex += 1
            val commentPetName = petCommentEntries.getOrNull(realPetCommentIndex)?.first

            // 1. 经 game_pet_id_maps 映射表查本地精灵（baseConfId 是游戏 ID，
            //    与图鉴编号不同命名空间 → 必须经映射表，不能直比 pokedexNo）。
            var localPet = petRepository.getPetByGameId(petInfo.baseConfId)

            // 1.5 ADR-057：映射手动更正（≥3 账号晋升的全局清单）优先于按名兜底。
            if (localPet == null) {
                val correctedFormUid = mappingDetector.correctedPetFormUid(petInfo.baseConfId)
                if (correctedFormUid != null) {
                    localPet = petRepository.getPetByFormUid(correctedFormUid)
                    if (localPet != null) {
                        Log.i(TAG, "精灵 baseConfId=${petInfo.baseConfId} 命中手动更正 → formUid=$correctedFormUid")
                    }
                }
            }

            // 2. 未命中 → 按名兜底 + 上报未知精灵映射。
            var pendingRemarkVote = false
            if (localPet == null) {
                if (!commentPetName.isNullOrEmpty()) {
                    localPet = petRepository.findFormByName(commentPetName)
                }
                // ADR-066 D2：id 未命中 + 备注名精确命中本地库 ⇒ 真值来源 → 自动落一张
                // `remark_exact` personal 票（首票对本人生效，D1；无备注/名未命中一律不落票）。
                // 落票**延后**到形态级自愈之后（2026-10-14，对齐 Web）：同名多形态时按名兜底
                // 取到的形态未必是技能面指向的形态；精修改判则不落票（remark_exact 证据只担保
                // 物种名，形态级目标是技能面推断，不得混入权威映射表，L1-019）。
                if (localPet != null && localPet.id.isNotEmpty()) {
                    pendingRemarkVote = true
                }
                // 无论兜底是否命中都上报（服务端核实后修复映射，对齐 Flutter reportUnknownPet）。
                reports.add(
                    UnknownMappingReport(
                        type = UnknownMappingType.PET,
                        gameId = petInfo.baseConfId,
                        skillName = null,
                        mappedSkillName = null,
                        petName = commentPetName,
                        pokedexNo = localPet?.pokedexNo,
                        source = "lineup_code",
                        reporterAccountId = reporterAccountId,
                        clientVersion = null,
                        lineupHash = lineupHash,
                    )
                )
                if (localPet == null) {
                    // 兜底未命中：跳过槽位并提示（自愈失败需用户知情，区别于 Flutter 纯静默）。
                    // ADR-057：结构化缺失入列（导入警告对话框生成「手动补选」入口）。
                    warnings.add(
                        "「${commentPetName ?: "未知精灵"}」baseConfId=${petInfo.baseConfId} 未找到本地精灵，已跳过"
                    )
                    missingPets.add(
                        MissingPetInfo(
                            slotIndex = i,
                            gameId = petInfo.baseConfId,
                            displayName = commentPetName ?: "未知精灵",
                        )
                    )
                    Log.w(TAG, "精灵 baseConfId=${petInfo.baseConfId} 本地未找到，按名兜底也未命中，跳过（已上报）")
                    continue
                }
                Log.i(TAG, "精灵 baseConfId=${petInfo.baseConfId} 映射缺失，按名「$commentPetName」兜底命中 ${localPet.id}")
            }

            // ── 形态级自愈（2026-10-14，对齐 Web refineFormBySkillCoverage）──
            // 名字（含备注）只到物种粒度，同名多形态（乌拉塔 极昼/极夜）只能靠技能池区分
            // （滚雪球仅极夜可学）；映射污染 / 按名兜底取错形态时在此纠偏。
            val refinedPet = petRepository.refineFormBySkillCoverage(localPet, petInfo.skillIds, RANDOM_SKILL_GAME_ID)
            val formRefined = refinedPet.id != localPet.id
            if (formRefined) {
                Log.i(
                    TAG,
                    "槽位 $i 形态级自愈：${localPet.petName}（${localPet.formName}）→ ${refinedPet.formName}（解码技能面证据）"
                )
            }
            // 备注兜底自动落票（延后至此：形态改判则不落票，见上）
            if (pendingRemarkVote && !formRefined) {
                autoVoteKeys.add("pet" to petInfo.baseConfId)
                val voteFormUid = localPet.id
                val voteName = localPet.petName
                val voteToken = authRepository.getAccessTokenValue()?.let { "Bearer $it" }
                viewModelScope.launch {
                    mappingDetector.reportCorrection(
                        correctionType = "pet",
                        gameId = petInfo.baseConfId,
                        targetFormUid = voteFormUid,
                        targetSkillUid = null,
                        targetName = voteName,
                        lineupHash = lineupHash,
                        token = voteToken,
                        evidenceKind = "remark_exact",
                    )
                }
            }

            // ADR-066 D1/D4：精灵侧冲突/错配询问 + 验证信号（询问行锚「映射解析目标」= 自愈前，
            // 与 Web 口径一致；验证信号在形态改判时跳过——不把存疑映射推进晋升链，L1-019）
            run {
                val resolvedPet = localPet ?: return@run
                val conflict = mappingDetector.conflictOf("pet", petInfo.baseConfId)
                if (conflict != null) {
                    asks.add(
                        MappingAsk(
                            kind = "conflict",
                            correctionType = "pet",
                            gameId = petInfo.baseConfId,
                            slotIndex = i,
                            skillSlot = null,
                            remarkName = commentPetName,
                            effectiveName = resolvedPet.petName,
                            effectiveUid = resolvedPet.id,
                            mineName = conflict.mineName,
                            petName = resolvedPet.petName,
                        )
                    )
                } else if (
                    commentPetName != null &&
                    commentPetName != resolvedPet.petName &&
                    petRepository.findFormByName(commentPetName) != null
                ) {
                    // D5：备注名在本地库存在另一个目标 ⇒ 错配候选（询问行）
                    asks.add(
                        MappingAsk(
                            kind = "mismatch",
                            correctionType = "pet",
                            gameId = petInfo.baseConfId,
                            slotIndex = i,
                            skillSlot = null,
                            remarkName = commentPetName,
                            effectiveName = resolvedPet.petName,
                            effectiveUid = resolvedPet.id,
                            petName = resolvedPet.petName,
                        )
                    )
                } else if (
                    resolvedPet.id.isNotEmpty() &&
                    !formRefined &&
                    (commentPetName == null || commentPetName == resolvedPet.petName)
                ) {
                    // D6：映射命中且备注名一致（或无备注基准）→ 记一次验证信号。
                    // 形态改判（技能面与解析目标不一致）时不记：验证会把存疑映射推进晋升链。
                    verifyItems.add(
                        MappingDetector.VerifyItem(
                            correctionType = "pet",
                            gameId = petInfo.baseConfId,
                            formUid = resolvedPet.id,
                        )
                    )
                }
            }

            // 3. 技能映射（4 槽位，0=空位哨兵；gameSkillIds 保留原 ID 供导出还原）。
            //    技能槽填充为 4 槽含 0（对齐 UI toggleSlotSkill 槽位语义，非紧凑列表）。
            val skillSlots = MutableList(4) { 0 }
            val gameSkillIds = MutableList<Int?>(4) { null }
            // 技能名查找的真相源：优先备注精灵名（即使精灵映射命中，也用它关联
            // 备注技能列表，避免精灵映射错误时用错精灵名导致技能兜底失效）。
            val commentSkills = skillNames[commentPetName]
            val skillLookupPetName = commentPetName ?: localPet.petName
            for (slotIdx in 0 until 4) {
                val gameSkillId = petInfo.skillIds.getOrNull(slotIdx) ?: 0
                if (gameSkillId == 0) continue // 空槽位哨兵
                // 备注期望技能名（安全索引：备注技能列表可能短于 4，越界 null = 无期望名）。
                val expectedName = commentSkills?.getOrNull(slotIdx)?.takeIf { it.isNotEmpty() }

                // 本地映射优先，未命中走 ADR-057 手动更正清单，再判错误映射/兜底。
                val localSkill = petRepository.getSkillByGameId(gameSkillId)
                    ?: mappingDetector.correctedSkillUid(gameSkillId)?.let { petRepository.getSkillByUid(it) }
                if (localSkill != null && expectedName != null && localSkill.name != expectedName) {
                    // ── 名字不符：按「备注名在本地库是否存在」分流（ADR-066 D5）──
                    // 本地数据可能因数据提取策略/旧版本密钥导致错误映射；阵容码由游戏导出，
                    // 是当前最权威配置 → 存在另一个同名目标时按名兜底替换；若本地库根本没有
                    // 这个名字，则判「本地名过时 / 游戏改名」：保持映射结果、只留 name_stale 线索。
                    val fallbackSkill = petRepository.findSkillByName(expectedName)
                    val resolvedSkill = fallbackSkill ?: localSkill
                    skillSlots[slotIdx] = resolvedSkill.id
                    gameSkillIds[slotIdx] = gameSkillId // 保留原 game_skill_id 导出还原
                    if (fallbackSkill != null) {
                        // D4 询问行：错配候选（用户可改回「保持映射」）
                        asks.add(
                            MappingAsk(
                                kind = "mismatch",
                                correctionType = "skill",
                                gameId = gameSkillId,
                                slotIndex = i,
                                skillSlot = slotIdx,
                                remarkName = expectedName,
                                effectiveName = localSkill.name,
                                effectiveUid = localSkill.skillUid,
                                petName = skillLookupPetName,
                            )
                        )
                    }
                    reports.add(
                        UnknownMappingReport(
                            type = UnknownMappingType.SKILL,
                            gameId = gameSkillId,
                            skillName = expectedName,
                            mappedSkillName = localSkill.name,
                            petName = skillLookupPetName,
                            pokedexNo = null,
                            source = "lineup_code",
                            reporterAccountId = reporterAccountId,
                            clientVersion = null,
                            lineupHash = lineupHash,
                            reportKind = if (fallbackSkill != null) "wrong_target" else "name_stale",
                            mappedUid = localSkill.skillUid,
                        )
                    )
                    Log.i(
                        TAG,
                        "技能 gameSkillId=$gameSkillId 名字不符（本地=${localSkill.name}，期望=$expectedName）" +
                            if (fallbackSkill != null) "→ 错配候选，按名兜底命中 ${resolvedSkill.name}" else "→ 本地无此名（改名线索，保持映射）"
                    )
                } else if (localSkill != null) {
                    // 正常映射（本地命中且名称一致 / 无备注期望名）：直接使用，保留原 ID。
                    skillSlots[slotIdx] = localSkill.id
                    gameSkillIds[slotIdx] = gameSkillId
                    // ADR-066 D6：命中且备注名一致（或无备注基准）→ 验证信号
                    localSkill.skillUid?.takeIf { it.isNotEmpty() }?.let {
                        verifyItems.add(
                            MappingDetector.VerifyItem(
                                correctionType = "skill",
                                gameId = gameSkillId,
                                skillUid = it,
                            )
                        )
                    }
                    // ADR-066 D1/D4：本人票与现行映射分歧 → 询问行（不静默取一方）
                    mappingDetector.conflictOf("skill", gameSkillId)?.let { conflict ->
                        asks.add(
                            MappingAsk(
                                kind = "conflict",
                                correctionType = "skill",
                                gameId = gameSkillId,
                                slotIndex = i,
                                skillSlot = slotIdx,
                                remarkName = expectedName,
                                effectiveName = localSkill.name,
                                effectiveUid = localSkill.skillUid,
                                mineName = conflict.mineName,
                                petName = skillLookupPetName,
                            )
                        )
                    }
                } else {
                    // ── 未知技能：本地无 game_skill_id → 按名兜底 + 上报 ──
                    var fallbackSkill: Skill? = null
                    if (expectedName != null) {
                        fallbackSkill = petRepository.findSkillByName(expectedName)
                    }
                    // 兜底命中补全技能槽；未命中留空槽。
                    if (fallbackSkill != null) {
                        skillSlots[slotIdx] = fallbackSkill.id
                        // ADR-066 D2：id 未命中 + 备注名精确命中 ⇒ 真值来源 → 自动落一张
                        // `remark_exact` personal 票（首票对本人生效，D1；登录才计票）。
                        val voteUid = fallbackSkill.skillUid
                        if (!voteUid.isNullOrEmpty()) {
                            autoVoteKeys.add("skill" to gameSkillId)
                            val voteName = fallbackSkill.name
                            viewModelScope.launch {
                                mappingDetector.reportCorrection(
                                    correctionType = "skill",
                                    gameId = gameSkillId,
                                    targetFormUid = null,
                                    targetSkillUid = voteUid,
                                    targetName = voteName,
                                    lineupHash = lineupHash,
                                    token = authToken,
                                    evidenceKind = "remark_exact",
                                )
                            }
                        }
                    }
                    gameSkillIds[slotIdx] = gameSkillId // 【关键】保留原 ID 导出保真
                    reports.add(
                        UnknownMappingReport(
                            type = UnknownMappingType.SKILL,
                            gameId = gameSkillId,
                            skillName = expectedName,
                            mappedSkillName = null,
                            petName = skillLookupPetName,
                            pokedexNo = null,
                            source = "lineup_code",
                            reporterAccountId = reporterAccountId,
                            clientVersion = null,
                            lineupHash = lineupHash,
                        )
                    )
                    if (fallbackSkill == null) {
                        // 兜底未命中：留空槽并提示（自愈失败需用户知情）。
                        // ADR-057：结构化缺失入列（补选后保存自动上报更正）。
                        warnings.add("「$skillLookupPetName」的技能 ID $gameSkillId 未在映射表中找到，已留空槽")
                        missingSkills.add(
                            MissingSkillInfo(
                                slotIndex = i,
                                gameId = gameSkillId,
                                petName = skillLookupPetName,
                            )
                        )
                    }
                    Log.i(
                        TAG,
                        "技能 gameSkillId=$gameSkillId 无本地映射" +
                            (if (fallbackSkill != null) "，按名「$expectedName」兜底命中 ${fallbackSkill.name}" else "，兜底未命中留空槽（已上报）")
                    )
                }
            }

            // 导入 IV 加点（2026-08-31）：阵容码 ivAttributes 仅携带加点属性类型 ID，
            // 游戏内一但加点某属性即加满 → 命中属性填 60（玩家视角 10），未命中属性 0。
            val ivStatKeys = petInfo.ivAttributes.mapNotNull { percentAttrToStatKey[it] }.toSet()

            slots[i] = TeamSlot(
                // 形态级落槽（2026-10-14）：自愈改判后的最终形态
                petFormId = refinedPet.id,
                skills = skillSlots,
                // 导出保真：原游戏技能 ID（4 槽）与原精灵 baseConfId 随槽位持久化。
                // 类型兼容：内部 MutableList<Int?> → List<Int>；null 按「0=空位哨兵」落盘
                //（消费侧 filter { it > 0 } 等价过滤，语义不变）。
                gameSkillIds = gameSkillIds.map { it ?: 0 },
                gameBaseConfId = petInfo.baseConfId,
                // 性格：natureId 原始 ±属性为基，posAttr/negAttr 非零时**分别**覆盖对应方向
                // （性格修改道具可单独改 + 或 -，非「两者都非零才覆盖」；对齐 Flutter
                // findNatureByStats / 游戏 Lua GetRealNatureName 的分别判断语义。
                // 2026-09-21 修复：此前只读 natureId 原始性格，道具修正丢失——
                // 如原始「大胆 物攻+物防-」+ negAttr=魔攻- 实际应为「固执 物攻+魔攻-」）
                nature = run {
                    var posStat: String? = natureIdToModifier[petInfo.natureId]?.first
                    var negStat: String? = natureIdToModifier[petInfo.natureId]?.second
                    if (petInfo.posAttrType > 0) {
                        posStat = nonPercentAttrToStatKey[petInfo.posAttrType] ?: posStat
                    }
                    if (petInfo.negAttrType > 0) {
                        negStat = nonPercentAttrToStatKey[petInfo.negAttrType] ?: negStat
                    }
                    val inc = posStat
                    val dec = negStat
                    if (inc == null || dec == null) {
                        null
                    } else {
                        // 按修正后组合反查 natureId 取性格名（无命中时名字留空，保留 ±属性信息）
                        val fixedId = natureIdToModifier.entries
                            .firstOrNull { it.value.first == inc && it.value.second == dec }?.key
                        val name = fixedId?.let { natureIdToName[it] } ?: ""
                        "$name ${GameConstants.statKeyToZh(inc)}+ ${GameConstants.statKeyToZh(dec)}-"
                    }
                },
                // 游戏不存在「无血脉」：码内 0 = 未设置 → 按形态首个系别兜底（2026-11-20 用户口径）；
                // 1 = 普通系血脉（proto PBT_COMMON），已由 Rust 表直接具名。
                bloodline = bloodIdToBloodlineName(petInfo.bloodId)
                    ?: bloodlineNameOfType(refinedPet.primaryType),
                // 导入的加点属性 → 六项个体值（命中=60 加满；对齐 Flutter import_team 落 ivXxx）。
                ivHp = if ("hp" in ivStatKeys) 60 else 0,
                ivAttack = if ("attack" in ivStatKeys) 60 else 0,
                ivMagicAttack = if ("magicAttack" in ivStatKeys) 60 else 0,
                ivDefense = if ("defense" in ivStatKeys) 60 else 0,
                ivMagicDefense = if ("magicDefense" in ivStatKeys) 60 else 0,
                ivSpeed = if ("speed" in ivStatKeys) 60 else 0,
            )
        }

        // 2026-09-02 修复：阵容码导入落地共鸣魔法（对齐 Flutter _doImportLineupCode 的
        // _resonanceMagic = result.resonanceMagic）。此前仅确认框展示 magicName，导入后魔法不生效；
        // 参考端为整槽替换语义：码不带魔法 → 置 null（清空当前魔法），与 UI「将替换当前阵容」一致。
        val magicId = decoded.magicId?.takeIf { ResonanceMagics.byItemId(it) != null }
        _uiState.value = _uiState.value.copy(
            slots = slots,
            resonanceMagicId = magicId,
        )
        recomputeCoverage()

        // 静默上报（对齐 Flutter unawaited 后台上报：不阻塞填充与 UI；去重后逐个上报）。
        if (reports.isNotEmpty()) {
            val deduped = reports.distinctBy { it.dedupKey }
            viewModelScope.launch {
                deduped.forEach { mappingDetector.reportMapping(it) }
            }
        }
        // ADR-066 D6：验证信号批量上报（命中且备注名一致；fire-and-forget，不阻断导入）。
        if (verifyItems.isNotEmpty()) {
            val toVerify = verifyItems.toList()
            viewModelScope.launch { mappingDetector.verifyCorrections(toVerify, token = authToken) }
        }
        return ImportFillResult(
            warnings = warnings,
            missingPets = missingPets,
            missingSkills = missingSkills,
            lineupHash = lineupHash,
            asks = asks,
            autoVoteKeys = autoVoteKeys,
        )
    }

    // ── ADR-057 映射手动更正：补选（入口在导入警告对话框）+ 保存时批量上报 ──

    /** 导入填充结果（ADR-057：警告 + 结构化缺失 + 阵容码哈希）。 */
    data class ImportFillResult(
        val warnings: List<String>,
        val missingPets: List<MissingPetInfo>,
        val missingSkills: List<MissingSkillInfo>,
        val lineupHash: String,
        /** ADR-066 D4 冲突/错配询问项（保持映射 / 采用备注 / 手动指定；不阻断导入）。 */
        val asks: List<MappingAsk> = emptyList(),
        /** ADR-066 D1/D2 本次导入自动落的票键（撤销入口按 (type, game_id) 寻址）。 */
        val autoVoteKeys: List<Pair<String, Int>> = emptyList(),
    )

    /**
     * 冲突询问项（ADR-066 D4）。
     *
     * - `conflict`：本人票与现行生效映射目标不同（D1 明确「不静默取一方」）；
     * - `mismatch`：映射命中但备注名指向本地库中存在的另一个目标（错配候选）。
     */
    data class MappingAsk(
        /** conflict | mismatch。 */
        val kind: String,
        /** pet | skill。 */
        val correctionType: String,
        val gameId: Int,
        val slotIndex: Int,
        /** 技能槽位（pet 类型为 null）。 */
        val skillSlot: Int?,
        val remarkName: String?,
        val effectiveName: String?,
        val effectiveUid: String?,
        val mineName: String? = null,
        val petName: String? = null,
    )

    /** 结构化缺失·精灵（slotIndex = 该精灵在解码序列中的槽位）。 */
    /**
     * 结构化缺失·精灵。
     *
     * [gameId] 为 **null** = 该行来自 OCR 旁路（识别只给名字，没有协议 game id）——
     * 此类行只作**提示**（列出第几槽、缺哪只），**不提供映射更正上报**：上报键是
     * `gameId → formUid`，无 id 硬造会污染映射链（L1-019）。
     */
    data class MissingPetInfo(val slotIndex: Int, val gameId: Int?, val displayName: String)

    /** 结构化缺失·技能（[gameId] null 语义同上；[skillName] 供 OCR 行展示）。 */
    data class MissingSkillInfo(
        val slotIndex: Int,
        val gameId: Int?,
        val petName: String,
        val skillName: String? = null,
    )

    /** 待上报的手动更正（保存队伍时批量提交服务端）。 */
    data class MappingCorrectionDraft(
        val correctionType: String,
        val gameId: Int,
        val targetFormUid: String?,
        val targetSkillUid: String?,
        val targetName: String,
        val lineupHash: String?,
    )

    /** 补选精灵落槽：写入缺失项对应槽位（用户从 PetSelectSheet 选中后回调）。 */
    fun pickCorrectionPet(formUid: String, petName: String) {
        val state = _uiState.value
        val missing = state.importMissingPets.firstOrNull() ?: return
        // OCR 行（gameId == null）只作提示、不走上报：映射更正的键是 gameId，缺它无法落票。
        val missingGameId = missing.gameId ?: return
        viewModelScope.launch {
            val petForm = petRepository.getPetByFormUid(formUid) ?: return@launch
            val slots = state.slots.toMutableList()
            slots[missing.slotIndex] = TeamSlot(
                petFormId = petForm.id,
                skills = mutableListOf(),
                nature = null,
                // 不预置养成（CORR-LINEUP-003）；空 = 未设置，显示/导出按首个系别兜底
                // （游戏不存在无血脉，2026-11-20 用户口径）
                bloodline = "",
            )
            _uiState.value = _uiState.value.copy(
                slots = slots,
                importMissingPets = state.importMissingPets.filterNot { it.gameId == missingGameId },
                pendingCorrections = state.pendingCorrections + MappingCorrectionDraft(
                    correctionType = "pet",
                    gameId = missingGameId,
                    targetFormUid = formUid,
                    targetSkillUid = null,
                    targetName = petName,
                    lineupHash = state.importLineupHash,
                ),
            )
            recomputeCoverage()
        }
    }

    /** 补选技能落槽：写入缺失项对应精灵槽的技能列表（≤4 去重）。 */
    fun pickCorrectionSkill(skill: Skill, gameId: Int) {
        val state = _uiState.value
        val missing = state.importMissingSkills.firstOrNull { it.gameId == gameId } ?: return
        val slot = state.slots.getOrNull(missing.slotIndex) ?: return
        val currentSkills = slot.skills.toMutableList()
        if (!currentSkills.contains(skill.id) && currentSkills.count { it != 0 } < 4) {
            currentSkills.add(skill.id)
        }
        val slots = state.slots.toMutableList()
        slots[missing.slotIndex] = slot.copy(skills = currentSkills)
        _uiState.value = state.copy(
            slots = slots,
            importMissingSkills = state.importMissingSkills.filterNot { it.gameId == gameId },
            pendingCorrections = state.pendingCorrections + MappingCorrectionDraft(
                correctionType = "skill",
                gameId = gameId,
                targetFormUid = null,
                targetSkillUid = skill.skillUid,
                targetName = skill.name,
                lineupHash = state.importLineupHash,
            ),
        )
    }

    /** 技能补选候选（全技能目录按查询过滤；ADR-057）。搜索走统一搜索核心（ADR-121，字段=技能名）。 */
    fun skillCorrectionCandidates(query: String): List<Skill> {
        val all = petRepository.allSkillsSnapshot()
        // 统一搜索核心（ADR-121）：字段=技能名，口径与全应用一致（空查询返回原列表引用）
        return SearchCore.filter(all, query) { listOf(it.name) }.take(50)
    }

    // ── 阵容码导出 ──

    /**
     * 导出构建结果（ADR-063 D6 / ADR-065 D1）。
     *
     * @param code 纯阵容码（分享图 / 二维码 / 服务端发布用）
     * @param formattedText 游戏原生格式完整文本（`### 队名` + 魔法行 + 备注行 + 码行 + 说明行），
     *   导出对话框展示与「复制」链路消费 —— 可直接粘贴回游戏编队界面
     * @param notices 用户须知提示（缺槽点名 / pokedexNo 兜底）
     */
    data class LineupExport(
        val code: String,
        val formattedText: String,
        val notices: List<String>,
    )

    /** 打开导出对话框（携带导出提示，UI 列出明细）。 */
    fun openExportDialog() {
        viewModelScope.launch {
            val export = buildLineupExport()
            _uiState.value = _uiState.value.copy(
                isImportMode = false,
                // ADR-065 D1：对话框展示/复制的是**游戏原生格式完整文本**（原为裸码）
                lineupCodeText = export.formattedText,
                exportNotices = export.notices.ifEmpty { null },
                showLineupCodeDialog = export.code.isNotEmpty(),
            )
        }
    }

    /**
     * 构建导出阵容码 + 提示（ADR-063 D6，公开：TopAppBar 复制链路以 Snackbar 汇总
     * notices；明细在导出对话框展示）。空队伍返回 null（notices 随之无意义）。
     */
    suspend fun buildLineupExportOrNull(): LineupExport? {
        val export = buildLineupExport()
        return export.takeIf { it.code.isNotEmpty() }
    }

    /** 构建导出阵容码（公开，供「分享」跳转 LineupShareScreen 用）；空队伍返回 null。 */
    suspend fun buildExportLineupCodeOrNull(): String? = buildLineupExportOrNull()?.code

    /** 构建导出阵容码与提示。 */
    private suspend fun buildLineupExport(): LineupExport {
        val state = _uiState.value
        val pets = mutableListOf<com.loyshowdown.core.data.model.DecodedPetInfo>()
        val notices = mutableListOf<String>()
        // ADR-065 D1/D3：备注行与 `pets` **一一对应**（只对真正编码进码的槽位产出，
        // 顺序一致）——备注是导入侧按名兜底（自愈）的唯一期望名来源，多写/少写都会错位。
        val remarks = mutableListOf<String>()
        for ((slotIndex, slot) in state.slots.withIndex()) {
            // 随机槽位编码回游戏阵容码：baseConfId=10000+unit_type + 个体/技能哨兵
            // （与 decode 侧 isRandom 判定互为逆操作，round-trip 稳定）。
            if (slot.slotType == "random") {
                val unitType = slot.randomType?.let { elementNameToGameUnitType[it] }
                pets.add(
                    com.loyshowdown.core.data.model.DecodedPetInfo(
                        baseConfId = RANDOM_PET_BASE + (unitType ?: 0),
                        bloodId = 0,
                        natureId = 0,
                        // 2026-10-27 真机真值（用户四组游戏导出码）：随机位加点段为空、
                        // 技能段全 0；此前写哨兵会产出与游戏不同的码段（游戏可读性未证实）。
                        ivAttributes = emptyList(),
                        skillIds = List(4) { 0 },
                        posAttrType = 0,
                        negAttrType = 0,
                    )
                )
                // 备注无 `{}` ⇒ 解析器不产出条目、不参与备注索引（不会让后续精灵错位）
                val typeLabel = slot.randomType
                    ?.let { elementToTypeShortName(it) }
                    ?.let { "（${it}系）" }
                    .orEmpty()
                remarks.add("# 随机精灵$typeLabel")
                continue
            }
            val uid = slot.petFormId
            if (uid == null) {
                // ADR-063 D6：缺槽点名（对齐 Web missingNames——原实现静默跳过，
                // 游戏导入时该位置缺失而用户零知情）。
                notices.add("第 ${slotIndex + 1} 槽位为空，游戏导入时该位置将缺失")
                continue
            }
            val pet = state.availablePets.firstOrNull { it.id == uid } ?: continue
            val natureId = slot.nature?.let { parseNatureId(it) } ?: 1
            // 游戏不存在「无血脉」：槽位未设置血脉 → 按形态首个系别兜底（2026-11-20 用户口径）。
            // 只有形态主系也未知时才落到 1（普通系血脉）的结构性兜底。
            val bloodId = slot.bloodline?.let { parseBloodlineId(it) }
                ?: bloodlineNameOfType(pet.primaryType)?.let { parseBloodlineId(it) }
                ?: 1
            // 2026-08-27 导出保真（对齐 Flutter gameBaseConfId）：优先用导入时保留的
            // 原游戏精灵 baseConfId（映射修复前也不丢 ID）；无导入数据时再经
            // game_pet_id_maps 反查（对齐 Flutter findGameBaseConfIdByLocal）；
            // 均无映射时回退 pokedexNo（保证非空，兼容无映射形态的导出）。
            // ADR-063 D6：走 pokedexNo 末级兜底时必须提示（近似口径须用户知情，L1-019
            // ——pokedexNo 不在游戏 baseConfId 空间，游戏端可能无法识别；此近似已登记
            // DBT-DATA-020，收敛路径 = backfill_game_base_conf_id.py 待 pak 更新）。
            val mappedBaseConfId = slot.gameBaseConfId
                ?: petRepository.getGameBaseConfIdByLocal(pet.id)
            if (mappedBaseConfId == null) {
                notices.add("「${pet.petName}」未找到游戏编号映射，阵容码中的编号可能无法被游戏识别")
            }
            val gameBaseConfId = mappedBaseConfId ?: pet.pokedexNo
            // 2026-08-27 导出保真（对齐 Flutter gameSkillIds）：优先用导入时保留的
            // 原游戏技能 ID（4 槽含 0 哨兵；即使本地映射缺失/错误，导出仍用原 ID 还原，
            // 用户编辑后导出的阵容码与导入时一致），无导入数据时回退当前本地技能 ID。
            // ADR-065 D3：逐槽配对（保真 ID 优先，本地技能供备注名），备注名与码内 ID 同源计数。
            val exportSkills = mutableListOf<Int>()
            val exportSkillNames = mutableListOf<String>()
            for (skillSlot in 0 until 4) {
                val localSkillId = slot.skills.getOrNull(skillSlot) ?: 0
                val localSkill = if (localSkillId > 0) petRepository.getSkillById(localSkillId) else null
                // 保留值 0 / 缺位 = 无保留 ID（0 为 `TeamSlot.gameSkillIds` 的空位哨兵）→ 回退本地技能 ID
                val preserved = slot.gameSkillIds?.getOrNull(skillSlot)?.takeIf { it > 0 }
                // 2026-12-03（DBT-DATA-086）：导出前单向收敛旧 7999xxx → 协议 id（游戏只认新 id）。
                val gameSkillId = SkillNameFixes.canonicalGameId(preserved ?: localSkill?.id ?: 0)
                if (gameSkillId <= 0) continue
                exportSkills.add(gameSkillId)
                localSkill?.name?.takeIf { it.isNotEmpty() }?.let { exportSkillNames.add(it) }
            }
            // 导出 IV 加点（2026-08-31）：从六项个体值反向收集加点属性类型 ID（>0 即视为加满），
            // 与导入侧 percentAttrToStatKey 互逆（ADR-064 D2 收敛：表源 = Rust `core/lineup-code`）；
            // 游戏「最多 3 项」保证列表 ≤ 3。
            val exportIvAttrs = listOf(
                "hp", "attack", "magicAttack", "defense", "magicDefense", "speed",
            ).mapNotNull { key ->
                val value = when (key) {
                    "hp" -> slot.ivHp
                    "attack" -> slot.ivAttack
                    "magicAttack" -> slot.ivMagicAttack
                    "defense" -> slot.ivDefense
                    "magicDefense" -> slot.ivMagicDefense
                    "speed" -> slot.ivSpeed
                    else -> 0
                }
                if (value > 0) statKeyToPercentAttr[key] else null
            }
            // 性格 ±属性导出（ADR-063 D6，对齐 Web exportLineupCode）：从性格串后缀
            // 解析「X+ Y-」回写 posAttr/negAttr。原实现恒 0 → 导出的码在游戏内丢失
            // 道具修正 ±（导入有修正、导出丢失，往返不对称）。
            val (exportPosAttr, exportNegAttr) = parseNatureModifiers(slot.nature)
            pets.add(
                com.loyshowdown.core.data.model.DecodedPetInfo(
                    baseConfId = gameBaseConfId,
                    bloodId = bloodId,
                    natureId = natureId,
                    ivAttributes = exportIvAttrs,
                    skillIds = exportSkills + List(4 - exportSkills.size) { 0 },
                    posAttrType = exportPosAttr,
                    negAttrType = exportNegAttr,
                )
            )
            // 备注：血脉名由码内 bloodId 反推（同源，结构上不可能与码不一致；CORR-LINEUP-001
            // 口径 = 属性中文名 + 「系血脉」；1 = 普通系血脉，游戏不存在无血脉）；技能括号恒在 ——
            // 无技能写 `{}`，避免该行不产出条目导致后续精灵按名兜底整体错位（ADR-065 D3）。
            val bloodName = bloodIdToBloodlineName(bloodId) ?: "普通系血脉"
            remarks.add("# ${pet.petName}：$bloodName、{${exportSkillNames.joinToString("、")}}")
        }
        if (pets.isEmpty()) return LineupExport("", "", emptyList())

        val magicIdForCode = _uiState.value.resonanceMagicId
        val lineup = com.loyshowdown.core.data.model.DecodedLineup(
            version = 1,
            petNum = pets.size,
            pets = pets,
            // 共鸣魔法 itemId 编入阵容码（对齐 Flutter lineup_code_provider：
            // magicId = resonanceMagic.itemId，104001/104002/104007），
            // 分享图 LineupShareViewModel 按 byItemId 反查名称并渲染 ResonanceMagicIcon。
            magicId = magicIdForCode,
            // ADR-065 D4：teamType 写 5 —— 实测不变量（两份独立真实游戏码均 5）。
            // 语义未解，按实测常量写并留痕，不反向推断。
            teamType = 5,
        )
        val code = encodeLineupCode(lineup)
        // 游戏原生格式完整文本（ADR-065 D1）：模板单点 = [LineupExportText]（纯函数，可独立单测）
        val magicName = magicIdForCode?.let { ResonanceMagics.byItemId(it)?.name }
        val formattedText = com.loyshowdown.core.data.model.LineupExportText.build(
            teamName = state.teamName,
            magicName = magicName,
            remarks = remarks,
            code = code,
        )
        return LineupExport(code = code, formattedText = formattedText, notices = notices)
    }

    /**
     * 性格串 → (posAttrType, negAttrType)（ADR-063 D6 导出用）。
     *
     * 性格串为「名称 属性名+ 属性名-」格式（导入的道具修正与 [GameConstants.NATURE_OPTIONS]
     * 自选均为此格式），扫描全部段：段以「+」结尾 → 增益、以「-」结尾 → 减益，
     * 中文属性名经 [GameConstants.zhToStatKey] 反查英文 key 后映射回非 PERCENT
     * 属性 ID（1-6，与导入侧 [nonPercentAttrToStatKey] 同表互逆）。
     * 无 ± 段 → (0, 0)。与 Web exportLineupCode 的 natureId→modifier 推导同口径，
     * 且对「导入无法反查性格名（名称留空、仅存 ± 段）」的边界更稳健。
     */
    private fun parseNatureModifiers(nature: String?): Pair<Int, Int> {
        if (nature.isNullOrBlank()) return 0 to 0
        var pos = 0
        var neg = 0
        for (segment in nature.split(' ')) {
            val trimmed = segment.trim()
            if (trimmed.length < 2) continue
            val isPos = trimmed.endsWith('+')
            if (!isPos && !trimmed.endsWith('-')) continue
            val statKey = GameConstants.zhToStatKey(trimmed.dropLast(1)) ?: continue
            val attrId = statKeyToNonPercentAttr[statKey] ?: continue
            if (isPos) pos = attrId else neg = attrId
        }
        return pos to neg
    }

    /**
     * 技能列表变更后重建「原游戏技能 ID」配对（ADR-065 D6，与 Web `realignGameSkillIds` 同口径）。
     *
     * Android 本地技能 `id` 即游戏 ID（见 `PetRepository.getSkillByGameId` 注释），故「新技能」的
     * 配对值 = 其本地 ID；同位未变的技能沿用原 ID；位置重排 / 中途移除按**技能身份**找回；
     * 被移除项丢弃（写 0 哨兵）。**必须与 `TeamSlot.skills` 同步重建** —— 否则保留的原 ID 会错配到
     * 别的技能上，导出静默错码（比丢失保真更危险）。
     *
     * @return `prevIds == null`（非码导入槽位）→ 原样返回 null；否则返回与 [nextSkills] 等长的
     *   `0=空位/无保留值` 列表（对齐 [TeamSlot.gameSkillIds] 既有形态）
     */
    private fun realignGameSkillIds(
        prevSkills: List<Int>,
        prevIds: List<Int>?,
        nextSkills: List<Int>,
    ): List<Int>? {
        if (prevIds == null) return null
        return nextSkills.mapIndexed { i, sid ->
            val sameSlot = if (i < prevSkills.size && prevSkills[i] == sid) prevIds.getOrNull(i) else null
            sameSlot?.takeIf { it > 0 }
                ?: prevSkills.indexOfFirst { it == sid && it > 0 }
                    .takeIf { it >= 0 }
                    ?.let { prevIds.getOrNull(it) }
                    ?.takeIf { it > 0 }
                ?: sid.takeIf { it > 0 }
                ?: 0
        }
    }

    // ── 草稿持久化（对齐 Flutter team_draft_provider + TeamDraft） ──

    /**
     * 保存草稿（新建队伍未保存返回时调用）。
     *
     * 仅当至少 1 个槽位有精灵时写入；无内容时清除已有草稿（对齐 Flutter
     * TeamDraftNotifier.save 的 hasContent 判断）。序列化到 SharedPreferences
     * （key 'team_draft.json'），存 JSON 字符串（org.json 风格，与 TeamRepository 旧版一致）。
     */
    suspend fun saveDraft(
        teamName: String,
        tags: Set<String>,
        resonanceMagicId: Int?,
        isSharedMode: Boolean,
        slots: List<TeamSlot>,
    ) {
        val hasContent = slots.any { it.petFormId != null || it.slotType == "random" }
        if (!hasContent) {
            clearDraft()
            return
        }
        val draft = TeamDraft(
            teamName = teamName,
            tags = tags.toList(),
            resonanceMagicId = resonanceMagicId,
            isSharedMode = isSharedMode,
            slots = slots.map { slot ->
                // 随机槽位：无绑定精灵也需入草稿（保留随机结构）；常规空槽丢弃（null 占位）
                if (slot.slotType == "random") {
                    TeamDraftSlot(
                        petFormId = null,
                        skills = emptyList(),
                        nature = null,
                        bloodline = null,
                        ivHp = 0, ivAttack = 0, ivMagicAttack = 0,
                        ivDefense = 0, ivMagicDefense = 0, ivSpeed = 0,
                        slotType = "random",
                        randomType = slot.randomType,
                    )
                } else {
                    slot.petFormId?.let { uid ->
                        TeamDraftSlot(
                            petFormId = uid,
                            skills = slot.skills,
                            nature = slot.nature,
                            bloodline = slot.bloodline,
                            ivHp = slot.ivHp,
                            ivAttack = slot.ivAttack,
                            ivMagicAttack = slot.ivMagicAttack,
                            ivDefense = slot.ivDefense,
                            ivMagicDefense = slot.ivMagicDefense,
                            ivSpeed = slot.ivSpeed,
                            slotType = slot.slotType,
                            randomType = slot.randomType,
                            ballType = slot.ballType?.let { BallType.fromKey(it) }
                                ?.takeIf { it != BallType.None }?.key,
                        )
                    }
                }
            },
        )
        withContext(Dispatchers.IO) {
            val prefs = application.getSharedPreferences(DRAFT_PREFS, Context.MODE_PRIVATE)
            prefs.edit().putString(DRAFT_KEY, draft.toJsonString()).apply()
        }
        Log.i(TAG, "[草稿] 保存成功: name=$teamName")
    }

    /**
     * 读取草稿；null 表示无草稿（未存过 / 解析失败 / 无实际内容）。
     * 空草稿或解析失败时清理残留（对齐 Flutter TeamDraftNotifier._load）。
     */
    suspend fun loadDraft(): TeamDraft? = withContext(Dispatchers.IO) {
        val prefs = application.getSharedPreferences(DRAFT_PREFS, Context.MODE_PRIVATE)
        val jsonStr = prefs.getString(DRAFT_KEY, null)
        if (jsonStr == null) {
            null
        } else {
            val draft = parseDraftJson(jsonStr)
            if (draft != null && draft.hasContent) {
                draft
            } else {
                // 空草稿或解析失败：清理残留
                prefs.edit().remove(DRAFT_KEY).apply()
                null
            }
        }
    }

    /** 清除草稿。 */
    suspend fun clearDraft() {
        withContext(Dispatchers.IO) {
            val prefs = application.getSharedPreferences(DRAFT_PREFS, Context.MODE_PRIVATE)
            prefs.edit().remove(DRAFT_KEY).apply()
        }
        Log.i(TAG, "[草稿] 已清除")
    }

    /**
     * 恢复草稿到编辑状态（对话框「继续」时调用）。
     *
     * 槽位精灵经 availablePets 解析（PetForm 查找）；某精灵缺失时跳过该槽
     * （对齐 Flutter TeamDraftNotifier.restoreToTeam 的 build == null 跳过语义）。
     */
    suspend fun restoreDraft(draft: TeamDraft) {
        // 精灵数据兜底就绪（对齐 Flutter restoreToTeam 等待 petListProvider.future）。
        if (_uiState.value.availablePets.isEmpty()) {
            petRepository.initialize()
            _uiState.value = _uiState.value.copy(availablePets = petRepository.getAllPets())
        }
        val state = _uiState.value
        val slots = List(6) { i ->
            val slotDraft = draft.slots.getOrNull(i) ?: return@List TeamSlot()
            // 随机槽位：无绑定精灵，直接恢复为随机结构（含指定属性）
            if (slotDraft.slotType == "random") {
                TeamSlot(slotType = "random", randomType = slotDraft.randomType)
            } else {
                val pet = slotDraft.petFormId
                    ?.let { uid -> state.availablePets.firstOrNull { it.id == uid } }
                if (pet == null) {
                    Log.w(TAG, "[草稿] 恢复槽位 $i 精灵缺失（${slotDraft.petFormId}），跳过该槽")
                    TeamSlot()
                } else {
                    TeamSlot(
                        petFormId = slotDraft.petFormId,
                        skills = slotDraft.skills,
                        nature = slotDraft.nature,
                        bloodline = slotDraft.bloodline,
                        ivHp = slotDraft.ivHp,
                        ivAttack = slotDraft.ivAttack,
                        ivMagicAttack = slotDraft.ivMagicAttack,
                        ivDefense = slotDraft.ivDefense,
                        ivMagicDefense = slotDraft.ivMagicDefense,
                        ivSpeed = slotDraft.ivSpeed,
                        slotType = slotDraft.slotType,
                        randomType = slotDraft.randomType,
                        ballType = slotDraft.ballType?.let { BallType.fromKey(it) }
                            ?.takeIf { it != BallType.None }?.key,
                    )
                }
            }
        }
        _uiState.value = state.copy(
            teamName = draft.teamName,
            tags = draft.tags,
            resonanceMagicId = draft.resonanceMagicId,
            isSharedMode = draft.isSharedMode,
            slots = slots,
        )
        recomputeCoverage()
        Log.i(TAG, "[草稿] 恢复完成: name=${draft.teamName}")
    }

    /**
     * 页面退出时保存草稿（TopAppBar 返回 / 系统返回手势共用）。
     *
     * 对齐 Flutter team_edit_page PopScope.onPopInvokedWithResult 草稿分支：
     * - 编辑已有队伍（teamId 非空）返回：不保存草稿（已有持久化数据）
     * - 新建且已保存返回：清除草稿（队伍已持久化，无需恢复）
     * - 新建未保存返回：保存草稿（saveDraft 内部仅在有内容时写入）
     */
    suspend fun saveDraftOnExit(teamId: String?) {
        if (!teamId.isNullOrEmpty()) return
        if (teamSaved) {
            clearDraft()
            return
        }
        val state = _uiState.value
        saveDraft(
            teamName = state.teamName,
            tags = state.tags.toSet(),
            resonanceMagicId = state.resonanceMagicId,
            isSharedMode = state.isSharedMode,
            slots = state.slots,
        )
    }

    // ── 草稿 JSON 序列化（org.json，与 TeamRepository.parseLegacyJson 风格一致） ──

    private fun TeamDraft.toJsonString(): String {
        val json = org.json.JSONObject()
        json.put("teamName", teamName)
        json.put("tags", org.json.JSONArray(tags))
        // JSONObject.put(name, null) 会删除 key，null 必须用 JSONObject.NULL 占位。
        json.put("resonanceMagicId", resonanceMagicId ?: org.json.JSONObject.NULL)
        json.put("isSharedMode", isSharedMode)
        val slotsArr = org.json.JSONArray()
        slots.forEach { slot ->
            if (slot == null) {
                slotsArr.put(org.json.JSONObject.NULL)
            } else {
                val slotJson = org.json.JSONObject()
                // 随机槽位 petFormId 为空 → NULL 占位（避免 put 删除 key）
                slotJson.put("petFormId", slot.petFormId ?: org.json.JSONObject.NULL)
                slotJson.put("skills", org.json.JSONArray(slot.skills))
                slotJson.put("nature", slot.nature ?: org.json.JSONObject.NULL)
                slotJson.put("bloodline", slot.bloodline ?: org.json.JSONObject.NULL)
                slotJson.put("ivHp", slot.ivHp)
                slotJson.put("ivAttack", slot.ivAttack)
                slotJson.put("ivMagicAttack", slot.ivMagicAttack)
                slotJson.put("ivDefense", slot.ivDefense)
                slotJson.put("ivMagicDefense", slot.ivMagicDefense)
                slotJson.put("ivSpeed", slot.ivSpeed)
                slotJson.put("slotType", slot.slotType)
                // 随机槽位指定属性（null 用 NULL 占位，避免 put 删除 key）
                slotJson.put("randomType", slot.randomType ?: org.json.JSONObject.NULL)
                // 咕噜球类型（null 用 NULL 占位）
                slotJson.put("ballType", slot.ballType ?: org.json.JSONObject.NULL)
                slotsArr.put(slotJson)
            }
        }
        json.put("slots", slotsArr)
        return json.toString()
    }

    private fun parseDraftJson(jsonStr: String): TeamDraft? = try {
        val json = org.json.JSONObject(jsonStr)
        val slotsArr = json.optJSONArray("slots")
        val storedSlots = if (slotsArr != null) {
            (0 until slotsArr.length()).map { i ->
                if (slotsArr.isNull(i)) null else parseDraftSlotJson(slotsArr.getJSONObject(i))
            }
        } else {
            emptyList()
        }
        // 固定 6 槽（对齐 Flutter TeamDraft.fromJson 的 List.filled(6, null) 兜底）。
        val slots = List(6) { i -> storedSlots.getOrNull(i) }
        TeamDraft(
            teamName = json.optString("teamName"),
            tags = json.optJSONArray("tags")?.let { arr ->
                (0 until arr.length()).mapNotNull { i -> arr.optString(i).ifEmpty { null } }
            } ?: emptyList(),
            resonanceMagicId = if (json.has("resonanceMagicId") && !json.isNull("resonanceMagicId")) {
                json.getInt("resonanceMagicId")
            } else null,
            isSharedMode = json.optBoolean("isSharedMode"),
            slots = slots,
        )
    } catch (e: Exception) {
        Log.w(TAG, "[草稿] 解析失败，按无草稿处理: $e")
        null
    }

    private fun parseDraftSlotJson(json: org.json.JSONObject): TeamDraftSlot? {
        val slotType = json.optString("slotType").ifBlank { "normal" }
        // 随机槽位允许 petFormId 为空（保留随机结构）；常规槽位无精灵则视为无效丢弃
        val petFormId = json.optString("petFormId").ifEmpty { null }
        if (petFormId == null && slotType != "random") return null
        return TeamDraftSlot(
            petFormId = petFormId,
            skills = json.optJSONArray("skills")?.let { arr ->
                (0 until arr.length()).map { i -> arr.optInt(i) }
            } ?: emptyList(),
            nature = json.optString("nature").ifEmpty { null },
            bloodline = json.optString("bloodline").ifEmpty { null },
            ivHp = json.optInt("ivHp"),
            ivAttack = json.optInt("ivAttack"),
            ivMagicAttack = json.optInt("ivMagicAttack"),
            ivDefense = json.optInt("ivDefense"),
            ivMagicDefense = json.optInt("ivMagicDefense"),
            ivSpeed = json.optInt("ivSpeed"),
            slotType = slotType,
            randomType = json.optString("randomType").ifEmpty { null },
            ballType = BallType.fromKey(json.optString("ballType"))
                .takeIf { it != BallType.None }?.key,
        )
    }

    // ── 槽位技能 / 性格 / 血脉配置 ──

    /** 打开指定槽位的配置面板。 */
    fun openSkillConfig(index: Int) {
        val slot = _uiState.value.slots.getOrNull(index) ?: return
        val uid = slot.petFormId ?: return
        _uiState.value = _uiState.value.copy(editingSlotIndex = index)
        viewModelScope.launch {
            // 2026-08-24：改用 skillsForFormWithMethod（含 learn_method，技能池分组/血脉技能判定用）；
            // 原 skillsForForm 无 learnMethod，血脉技能无法识别、筛选分组不可用。
            val skills = petRepository.skillsForFormWithMethod(uid)
            _uiState.value = _uiState.value.copy(
                slotSkills = skills,
                // P1-4：编辑面板头部定位标签数据源（单精灵定位分析）。
                slotPosition = computeSlotPosition(index, skills),
            )
        }
    }

    /** 关闭配置面板。 */
    fun closeSkillConfig() {
        _uiState.value = _uiState.value.copy(
            editingSlotIndex = null,
            slotSkills = emptyList(),
            slotPosition = null,
        )
    }

    /** 传动预览在途任务（技能连续变化时取消上一次，防晚到结果覆盖新组合）。 */
    private var transmissionPreviewJob: Job? = null

    /**
     * 刷新技能 tab 内嵌传动预览（ADR-408 AD-1，2026-11-25）。
     *
     * 触发口径（与工具页「4 槽全满才自动计算」一致）：
     * - 正在编辑某槽位，且该槽槽序前 4 位全部非 0（4 槽全满）；
     * - 且 4 个技能中任一 `Skill.transmission > 0`。
     *
     * 不满足 → `transmissionPreview = null`（区块整块不渲染）。
     * 满足 → 先发布「计算中」态，再经 [TransmissionSimulator]（引擎单点
     * `transmissionSimulateJson`）计算结果；引擎导出缺失/解析失败 → `unavailable = true`
     * 显式降级提示（L1-019，不静默当作「位置不变」）。**Kotlin 侧零传动算法**。
     */
    private fun refreshTransmissionPreview() {
        val state = _uiState.value
        val index = state.editingSlotIndex
        val orderedSkills = index?.let { i -> state.slots.getOrNull(i)?.skills }
            ?.take(4)
            ?.map { id -> state.slotSkills.firstOrNull { it.id == id } }

        // 4 槽全满 = 前 4 位均非 0 且都能在技能池解析到（槽位语义：0 = 空位）。
        val trigger = orderedSkills != null &&
            orderedSkills.size == 4 &&
            orderedSkills.all { it != null } &&
            orderedSkills.any { it!!.transmission > 0 }
        if (!trigger) {
            transmissionPreviewJob?.cancel()
            if (state.transmissionPreview != null) {
                _uiState.value = state.copy(transmissionPreview = null)
            }
            return
        }
        val skills = orderedSkills!!.filterNotNull()
        val count = skills.count { it.transmission > 0 }
        val expectedIds = skills.map { it.id }
        _uiState.value = state.copy(
            transmissionPreview = TransmissionPreviewState(
                result = null,
                transmissionCount = count,
                isComputing = true,
            ),
        )
        transmissionPreviewJob?.cancel()
        transmissionPreviewJob = viewModelScope.launch {
            val result = TransmissionSimulator.simulate(
                initialValues = skills.map { it.transmission },
                skillNames = skills.map { it.name },
            )
            // 回写前复核：编辑槽与技能组合未变（否则丢弃晚到结果，防旧组合覆盖新组合）。
            val now = _uiState.value
            val nowSkills = now.editingSlotIndex?.let { i -> now.slots.getOrNull(i)?.skills }
                ?.take(4) ?: emptyList()
            if (now.editingSlotIndex != index || nowSkills.mapNotNull { id -> id.takeIf { it > 0 } } != expectedIds) return@launch
            _uiState.value = now.copy(
                transmissionPreview = TransmissionPreviewState(
                    result = result,
                    transmissionCount = count,
                    unavailable = result == null,
                ),
            )
        }
    }

    /**
     * 仅锚定「当前编辑槽位」，不加载技能池（2026-11-05 P1「使用已有配置」入口归位）：
     * 空槽路径直接从选宠弹层进入配置列表，没有已填精灵可加载技能池
     *（openSkillConfig 对空槽提前返回），而 applyBuildToEditingSlot 依赖
     * editingSlotIndex，需先行锚定。
     */
    fun anchorEditingSlot(index: Int) {
        if (_uiState.value.slots.getOrNull(index) != null) {
            _uiState.value = _uiState.value.copy(editingSlotIndex = index)
        }
    }

    /**
     * 技能结构化效果拉取（P0 数据源闭环，2026-08-25）。
     * 经 PetRepository → Rust FFI skill_effects 表按需查询；skill_uid 为空返回空列表。
     */
    suspend fun skillEffectsForSkill(skillUid: String?): List<SkillEffect> =
        skillUid?.let { petRepository.skillEffects(it) } ?: emptyList()

    /** 该精灵可学技能（skillsCache 缓存，避免重复 FFI 查询）。 */
    private suspend fun repositorySkillsFor(uid: String): List<Skill> = cachedSkillsFor(uid)

    /**
     * 计算当前编辑槽位精灵的单精灵定位（P1-4，对齐 Flutter analyzePetPosition）。
     *
     * 队伍上下文 [currentSlotTeam] 中的当前精灵与 [input] 为同一实例（identical 语义，
     * 供 resolveTeamRole 判定）；chart 未就绪 / 无精灵时返回 null。
     */
    private fun computeSlotPosition(index: Int, skills: List<Skill>): PetPositionResult? {
        val state = _uiState.value
        if (state.typeChart.isEmpty()) return null
        val slot = state.slots.getOrNull(index) ?: return null
        val uid = slot.petFormId ?: return null
        val pet = state.availablePets.firstOrNull { it.id == uid } ?: return null
        val input = toPositionInput(pet, skills.filter { it.id in slot.skills }.map { it.toSkillInfo() })
        val team = currentSlotTeam(input) ?: return null
        return PetPositionAnalyzer.analyzePetPosition(state.typeChart, input, team)
    }

    /** 当前编辑槽位的定位分析输入（无精灵 → null）。 */
    private fun currentSlotInput(): PositionAnalysisInput? {
        val state = _uiState.value
        val index = state.editingSlotIndex ?: return null
        val slot = state.slots.getOrNull(index) ?: return null
        val uid = slot.petFormId ?: return null
        val pet = state.availablePets.firstOrNull { it.id == uid } ?: return null
        return toPositionInput(pet, state.slotSkills.filter { it.id in slot.skills }.map { it.toSkillInfo() })
    }

    /**
     * 全队定位分析输入（当前编辑槽位用 [selfInput] 同一实例，供联攻联防 identical 判定）。
     * 其他成员技能走 skillsCache 缓存（同步路径）；无缓存时用空技能（不崩溃，定位可能不完整）。
     */
    private fun currentSlotTeam(selfInput: PositionAnalysisInput): List<PositionAnalysisInput>? {
        val state = _uiState.value
        if (state.typeChart.isEmpty()) return null
        val selfIndex = state.editingSlotIndex
        return state.slots.mapIndexedNotNull { i, slot ->
            val uid = slot.petFormId ?: return@mapIndexedNotNull null
            val pet = state.availablePets.firstOrNull { it.id == uid } ?: return@mapIndexedNotNull null
            if (i == selfIndex) {
                selfInput
            } else {
                val skills = skillsCache[uid]?.filter { it.id in slot.skills }?.map { it.toSkillInfo() }
                    ?: emptyList()
                toPositionInput(pet, skills)
            }
        }
    }

    /** 生成主定位标签规则说明（UI 点击头部标签时调用，slotPositionRule 弹窗展示）。 */
    fun explainSlotPosition(position: PetPosition) {
        val state = _uiState.value
        val input = currentSlotInput() ?: return
        val score = state.slotPosition?.scoreDetails?.get(position) ?: return
        _uiState.value = state.copy(
            slotPositionRule = PetPositionAnalyzer.explainMainPosition(input, position, score),
        )
    }

    /** 生成联攻/联防标签规则说明。 */
    fun explainSlotTeamRole(role: TeamRole) {
        val state = _uiState.value
        val input = currentSlotInput() ?: return
        val team = currentSlotTeam(input) ?: return
        _uiState.value = state.copy(
            slotPositionRule = PetPositionAnalyzer.explainTeamRole(state.typeChart, input, role, team),
        )
    }

    /** 生成倾泻标签规则说明。 */
    fun explainSlotMarkClear() {
        val state = _uiState.value
        val input = currentSlotInput() ?: return
        _uiState.value = state.copy(
            slotPositionRule = PetPositionAnalyzer.explainMarkClear(input),
        )
    }

    /** 关闭定位规则弹窗。 */
    fun clearSlotPositionRule() {
        _uiState.value = _uiState.value.copy(slotPositionRule = null)
    }

    /**
     * 勾选/取消勾选技能（对齐 Flutter _onSkillPoolTapped 语义，2026-08-24 补全）：
     * - 不可重复精灵：已选该技能 → 该槽位置 0（空位保留，对齐 Flutter「移除后空位保留」）
     * - 可重复精灵（canDuplicateSkills，牵线魔偶家族 pokedexNo 373/374）：已选 → 添加副本
     * - 新增技能 → 填入第一个空位（对齐 Flutter「按从1到4的顺序填补空位」）
     * - 上限 4 个（已满再选 → Snackbar 提示，不写入）
     * - 血脉技能（learnMethod=bloodline）最多 1 个：选新血脉技能时替换旧血脉技能
     * - 选血脉技能且当前血脉非同属性 → 自动切换为对应属性系别血脉并提示
     *
     * 技能槽位语义（2026-08-24 空位保留）：[TeamSlot.skills] 为 4 槽位数组，
     * 0 表示空位（顺序即槽位），FFI 边界过滤 0、canonicalJson 存空位结构。
     */
    fun toggleSlotSkill(skillId: Int) {
        val index = _uiState.value.editingSlotIndex ?: return
        val state = _uiState.value
        val skill = state.slotSkills.firstOrNull { it.id == skillId } ?: return
        val slots = state.slots.toMutableList()
        val slot = slots[index]
        val skills = slot.skills.toMutableList()
        // 当前编辑槽位精灵是否可重复携带技能（牵线魔偶家族）。
        val canDuplicate = slot.petFormId?.let { uid ->
            state.availablePets.firstOrNull { it.id == uid }?.canDuplicateSkills
        } ?: false

        // 已选技能的第一个槽位位置（含 0 空位数组中的首个匹配）。
        val existingSlot = skills.indexOf(skillId)
        val filledCount = skills.count { it > 0 }
        when {
            // 1. 不可重复 + 已选该技能 → 取消选中：该槽位置 0（空位保留）。
            !canDuplicate && existingSlot >= 0 -> skills[existingSlot] = 0
            // 2. 可重复 + 已选该技能 → 添加副本（填第一个空位，有 4 上限）。
            canDuplicate && existingSlot >= 0 -> {
                if (filledCount >= 4) {
                    _uiState.value = state.copy(blockMessage = "技能槽已满，请先移除一个技能")
                    return
                }
                val empty = skills.indexOf(0)
                if (empty >= 0) skills[empty] = skillId else skills.add(skillId)
            }
            // 3. 未选 → 填入第一个空位（对齐 Flutter「按从1到4的顺序填补空位」）。
            else -> {
                if (filledCount >= 4) {
                    _uiState.value = state.copy(blockMessage = "技能槽已满，请先移除一个技能")
                    return
                }
                // 3a. 血脉技能最多 1 个：清除其他血脉技能（保留空位，对齐 Flutter 血脉替换）。
                if (skill.learnMethod == "bloodline") {
                    val bloodlineSkillIds = state.slotSkills
                        .filter { it.learnMethod == "bloodline" }
                        .map { it.id }
                        .toSet()
                    for (i in skills.indices) {
                        if (skills[i] in bloodlineSkillIds) skills[i] = 0
                    }
                }
                val empty = skills.indexOf(0)
                if (empty >= 0) skills[empty] = skillId else skills.add(skillId)
            }
        }
        // 裁剪尾部空位（保持列表紧凑，避免数组膨胀；空位结构由 canonicalJson 保留）。
        while (skills.isNotEmpty() && skills.last() == 0) skills.removeAt(skills.size - 1)

        // 3c. 选血脉技能且当前血脉非同属性 → 自动切换为对应系别血脉（对齐 Flutter 提示）。
        var bloodline = slot.bloodline
        if (skill.learnMethod == "bloodline") {
            val target = bloodlineNameOfType(skill.type)
            if (target != null && bloodline != target) {
                bloodline = target
                // 提示文案对齐 Flutter：bloodlineNameOfType 返回「火系血脉」，
                // Flutter 为 type.label + 血脉 → 「已自动切换为火血脉」。
                _uiState.value = state.copy(
                    blockMessage = "已自动切换为${target.removeSuffix("系血脉")}血脉",
                )
            }
        }

        slots[index] = slot.copy(
            skills = skills,
            bloodline = bloodline,
            // ADR-065 D6：技能槽变更后同步重建「原游戏技能 ID」配对（防旧 ID 配错技能）
            gameSkillIds = realignGameSkillIds(slot.skills, slot.gameSkillIds, skills),
        )
        _uiState.value = state.copy(slots = slots)
    }

    /**
     * 移除指定技能槽位索引的技能（对齐 Flutter _removeSkill：移除后空位保留）。
     *
     * 2026-08-24（空位保留）：将槽位置 0 而非删除元素重排；可重复精灵只移除该槽位一份。
     */
    fun removeSlotSkill(slotIndex: Int) {
        val index = _uiState.value.editingSlotIndex ?: return
        val state = _uiState.value
        val slots = state.slots.toMutableList()
        val skills = slots[index].skills.toMutableList()
        if (slotIndex !in skills.indices || skills[slotIndex] <= 0) return
        skills[slotIndex] = 0
        while (skills.isNotEmpty() && skills.last() == 0) skills.removeAt(skills.size - 1)
        slots[index] = slots[index].copy(
            skills = skills,
            // ADR-065 D6：槽位清空后同步重建「原游戏技能 ID」配对
            gameSkillIds = realignGameSkillIds(slots[index].skills, slots[index].gameSkillIds, skills),
        )
        _uiState.value = state.copy(slots = slots)
    }

    /**
     * 技能槽拖拽排序（2026-08-24，4 槽位有序模型：重排 [TeamSlot.skills] 列表顺序）。
     *
     * 语义对齐 Flutter _onSkillReorder：newIndex > oldIndex 时需前移补偿（newIndex -= 1）。
     * 槽位展开到 4 个（尾部补 0 空位）后整体重排（空位随拖拽移动，对齐 Flutter 4 槽整体重排），
     * 再裁剪尾部空位。
     *
     * @param fromIndex 拖拽起始技能槽索引（0..3）
     * @param toIndex 目标技能槽索引（UI 按累计位移换算）
     */
    fun reorderSlotSkill(fromIndex: Int, toIndex: Int) {
        val index = _uiState.value.editingSlotIndex ?: return
        if (fromIndex == toIndex) return
        val state = _uiState.value
        val slots = state.slots.toMutableList()
        val skills = slots[index].skills.toMutableList()
        // 展开到 4 槽（尾部补 0 空位），保证空位随拖拽整体移动。
        while (skills.size < 4) skills.add(0)
        if (fromIndex !in skills.indices) return
        val item = skills.removeAt(fromIndex)
        val insertIndex = if (toIndex > fromIndex) toIndex - 1 else toIndex
        skills.add(insertIndex.coerceIn(0, 4), item)
        // 裁剪尾部空位（空位结构由 canonicalJson 保留）。
        while (skills.isNotEmpty() && skills.last() == 0) skills.removeAt(skills.size - 1)
        // ADR-065 D6：位置重排后同步重建「原游戏技能 ID」配对（按技能身份找回，防旧 ID 配错技能）
        slots[index] = slots[index].copy(
            skills = skills,
            gameSkillIds = realignGameSkillIds(slots[index].skills, slots[index].gameSkillIds, skills),
        )
        _uiState.value = state.copy(slots = slots)
    }

    /** 更新槽位性格。 */
    fun updateSlotNature(nature: String?) {
        val index = _uiState.value.editingSlotIndex ?: return
        val slots = _uiState.value.slots.toMutableList()
        slots[index] = slots[index].copy(nature = nature)
        _uiState.value = _uiState.value.copy(slots = slots)
    }

    /**
     * 切换编辑槽位的精灵形态（P1-3，2026-08-24 对齐 Flutter TeamMemberEditor._onFormChanged）。
     *
     * 数据源：同 petName 的非首领形态列表（PetRepository.formsByName 语义，见 PetForm 注释；
     * 这里直接过滤已缓存的 availablePets，避免额外 IO）。
     *
     * 切换语义（对齐 Flutter）：
     * - 清空已选技能（新形态技能池不同）
     * - 血脉调整：首领血脉保留；系别血脉不在新形态属性集合 → 回退新形态主属性血脉
     * - 重新加载新形态技能池（slotSkills）并重算单精灵定位
     *
     * @param formUid 目标形态 id（form_uid）
     */
    fun switchSlotForm(formUid: String) {
        val index = _uiState.value.editingSlotIndex ?: return
        val state = _uiState.value
        val current = state.slots.getOrNull(index) ?: return
        val newForm = state.availablePets.firstOrNull { it.id == formUid } ?: return
        if (formUid == current.petFormId) return

        val slots = state.slots.toMutableList()
        slots[index] = current.copy(
            petFormId = formUid,
            // 清空技能（新形态技能池不同，对齐 Flutter _onFormChanged 的 _skillSlots 清空）。
            skills = emptyList(),
            // 血脉调整：首领血脉保留；系别血脉不匹配新形态属性 → 回退新形态主属性血脉。
            bloodline = adjustBloodlineForForm(current.bloodline, newForm),
        )
        _uiState.value = state.copy(slots = slots, editingSlotIndex = index)
        // 重新加载新形态技能池 + 重算单精灵定位（技能池随形态变）。
        viewModelScope.launch {
            val skills = repositorySkillsFor(formUid)
            _uiState.value = _uiState.value.copy(
                slotSkills = skills,
                slotPosition = computeSlotPosition(index, skills),
            )
        }
        recomputeCoverage()
    }

    /**
     * 切换形态时的血脉调整（对齐 Flutter _onFormChanged 血脉规则）：
     * - 首领血脉：始终保留（首领血脉与首领形态无关，任意普通形态可携带）
     * - 系别血脉：旧系别不在新形态属性集合 → 回退新形态主属性血脉
     * - 空（未设置）：回退新形态主属性血脉
     */
    private fun adjustBloodlineForForm(bloodline: String?, newForm: PetForm): String? {
        if (bloodline.isNullOrBlank()) {
            return bloodlineNameOfType(newForm.primaryType)
        }
        if (bloodline.contains("首领")) return bloodline
        val element = bloodlineJsonOf(bloodline)?.second ?: return bloodline
        val formTypes = listOfNotNull(newForm.primaryType, newForm.secondaryType)
        return if (element in formTypes) bloodline else bloodlineNameOfType(newForm.primaryType)
    }

    /**
     * 更新槽位血脉（2026-08-24 补全技能联动，对齐 Flutter _onBloodlineChanged →
     * _clearBloodlineSkillsExcept）：
     * - 切换为系别血脉（如「草系血脉」）：保留同属性血脉技能，移除其他系血脉技能
     * - 切换为首领血脉：移除全部系别血脉技能（learnMethod=bloodline）
     * - null/空 = 未设置（旧调用）→ 按当前形态首个系别兜底（游戏不存在无血脉，2026-11-20 用户口径）
     * - 基础技能 / 技能石技能不受血脉影响，始终保留
     * - 有移除时 Snackbar 提示「已经自动移除X」
     *
     * 原实现仅设置值（P1-2）：血脉技能与血脉不联动，可产生非法配置
     * （如草系血脉 + 火系血脉技能）。
     */
    fun updateSlotBloodline(bloodline: String?) {
        val index = _uiState.value.editingSlotIndex ?: return
        val state = _uiState.value
        val slots = state.slots.toMutableList()
        val slot = slots[index]
        // 游戏不存在「无血脉」：null/空 = 未设置 → 按形态首个系别兜底（2026-11-20 用户口径）
        val effective = bloodline?.takeIf { it.isNotBlank() }
            ?: slot.petFormId?.let { uid ->
                state.availablePets.firstOrNull { it.id == uid }?.let { bloodlineNameOfType(it.primaryType) }
            }
        if (effective == slot.bloodline) return

        // 目标系别（英文枚举名）；首领血脉 → null（不匹配任何系别血脉技能）。
        val targetType = bloodlineJsonOf(effective)?.second
        val removedNames = mutableListOf<String>()
        val skills = slot.skills.filter { id ->
            val s = state.slotSkills.firstOrNull { it.id == id }
            if (s == null || s.learnMethod != "bloodline") {
                true // 非血脉技能（基础/技能石）或未知技能：保留
            } else if (targetType != null && s.type == targetType) {
                true // 与目标系别同属性的血脉技能：保留
            } else {
                removedNames.add(s.name) // 不匹配的血脉技能：移除
                false
            }
        }
        slots[index] = slot.copy(bloodline = effective, skills = skills)
        _uiState.value = state.copy(slots = slots)
        if (removedNames.isNotEmpty()) {
            _uiState.value = state.copy(blockMessage = "已经自动移除${removedNames.joinToString("、")}")
        }
    }

    /**
     * 更新槽位咕噜球（"契约的形状"特性持有者可选，对齐 Flutter TeamMemberEditor
     * BallSelector；BallType.None = 未指定 → 存 null）。
     */
    fun updateSlotBallType(ball: BallType) {
        val index = _uiState.value.editingSlotIndex ?: return
        val slots = _uiState.value.slots.toMutableList()
        slots[index] = slots[index].copy(ballType = if (ball == BallType.None) null else ball.key)
        _uiState.value = _uiState.value.copy(slots = slots)
    }

    /**
     * 更新槽位个体值（g4：对齐 Flutter IndividualValues 6 项，范围 0-60 内部值）。
     *
     * 2026-08-24（P0-3）：新增「最多同时选中 3 项」上限拦截（对齐 Flutter
     * `_onIvChipTapped` 的 maxIvSelected）：
     * - 该项当前为 0（新增加点）且全队已有 3 项非 0 → 拒绝并 Snackbar 提示
     * - 该项当前非 0（切换档位）或点击取消（value=0）→ 放行
     *
     * @param stat 属性键：hp/attack/magicAttack/defense/magicDefense/speed
     * @param value 内部值（UI 层传 0 或档位×6 = 42/48/54/60；防御性 coerceIn 0-60）
     */
    /**
     * B4-8「使用已有配置」：把选中的已保存配置复制进**当前打开的编辑槽位**
     * （对齐 Web TeamEditPage applyStoredBuild：精灵/形态/技能/性格/IV/血脉/咕噜球整组写入；
     * 2026-11-05 P1 入口归位：与 Web 同形态收进选宠弹层工具入口，槽位面板上方旧入口移除）。
     */
    fun applyBuildToEditingSlot(build: com.loyshowdown.core.data.model.PetBuild) {
        val state = _uiState.value
        val index = state.editingSlotIndex ?: return
        val form = state.availablePets.firstOrNull { it.id == build.petFormId }
        if (form == null) {
            _uiState.value = state.copy(blockMessage = "该配置的精灵形态不在当前图鉴，无法套用")
            return
        }
        // 同家族限制（编辑槽自身除外，对齐 g2 无法上阵同家族精灵）。
        if (form.familyId.isNotEmpty()) {
            val conflict = state.slots.anyIndexedSlot { i, slot ->
                i != index && slot.petFormId != null &&
                    state.availablePets.firstOrNull { it.id == slot.petFormId }?.familyId == form.familyId
            }
            if (conflict) {
                _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
                return
            }
        }
        val slots = state.slots.toMutableList()
        // 写入口径与队友推荐入槽同源（技能/性格/IV/血脉/咕噜球整组写入，见 applyRecommended 写法）。
        slots[index] = state.slots[index].copy(
            petFormId = form.id,
            skills = build.skillIds,
            nature = build.nature.ifEmpty { null },
            bloodline = build.bloodline.ifEmpty { null },
            ivHp = build.ivHp,
            ivAttack = build.ivAttack,
            ivMagicAttack = build.ivMagicAttack,
            ivDefense = build.ivDefense,
            ivMagicDefense = build.ivMagicDefense,
            ivSpeed = build.ivSpeed,
            ballType = BallType.fromKey(build.ballType).takeIf { it != BallType.None }?.key,
        )
        _uiState.value = state.copy(slots = slots, blockMessage = null)
        recomputeCoverage()
        // 重载该槽技能池/定位（面板保持打开，技能列表跟随新形态刷新）。
        openSkillConfig(index)
        _uiState.value = _uiState.value.copy(blockMessage = "已套用「${build.petName}」配置")
    }

    private inline fun List<com.loyshowdown.core.data.model.TeamSlot>.anyIndexedSlot(
        predicate: (Int, com.loyshowdown.core.data.model.TeamSlot) -> Boolean,
    ): Boolean {
        for (i in indices) if (predicate(i, this[i])) return true
        return false
    }

    // ── ADR-301「从盒子选择」+「按技能反查」（2026-11-07；与 Web TeamEditPage 同批同口径）──

    /**
     * 装载盒子选择行（BoxPickerSheet 数据源）。
     *
     * 来源优先级与本机盒子页同口径（PetBoxViewModel.load）：本机实时快照（采集运行时）
     * → 云端中转（登录态，取第一个游戏角色）。两者皆无 → rows 空，UI 空态给原因。
     * 行映射：`base_conf_id`（协议 f15 物种锚）经 `getPetByGameId` 精确反查图鉴形态，
     * 失败按名兜底（`findFormByName`），再失败 = 图鉴缺失行（UI 置灰，L1-019 不模糊猜测）。
     */
    fun loadBoxPickRows() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isBoxLoading = true)
            val snapshot = withContext(Dispatchers.IO) {
                val liveJson = runCatching { petBoxSource.snapshotJson() }.getOrDefault("")
                val live = PetBoxSnapshot.parse(liveJson)
                if (live != null && live.pets.isNotEmpty()) return@withContext live
                // 本机没有 ⇒ 云端中转（未登录/网络失败降级为 null，不阻塞弹层）
                runCatching {
                    val uid = petBoxRepository.accounts().firstOrNull()
                        ?.get("game_uid")?.takeIf { !it.isJsonNull }?.asString
                    if (uid.isNullOrBlank()) return@runCatching null
                    petBoxRepository.snapshot(uid).first?.let { PetBoxSnapshot.parse(it) }
                }.getOrNull()
            }
            val rows = snapshot?.pets?.map { pet ->
                val form = withContext(Dispatchers.IO) {
                    pet.baseConfId?.let { petRepository.getPetByGameId(it) }
                        ?: pet.name.takeIf { it.isNotBlank() && it != "未知精灵" }?.let { petRepository.findFormByName(it) }
                }
                BoxPickRow(pet = pet, form = form)
            } ?: emptyList()
            _uiState.value = _uiState.value.copy(isBoxLoading = false, boxPickRows = rows)
        }
    }

    /**
     * 把盒子条目填入**当前锚定的编辑槽位**（ADR-301；对齐 [applyBuildToEditingSlot] 的
     * 编辑槽语义：面板保持打开，成功后 Snackbar 反馈）。
     *
     * 预填边界：盒子 = 协议直采的**用户真实精灵**，非臆造推荐——CORR-LINEUP-003「编辑器
     * 不得代用户预置养成」针对臆造/推荐口径，本入口预填的是真实数据（性格/血脉/技能）。
     * - 精灵：ADR-063 D6 全量重置为新槽（同 [assignPetToSlot]），避免旧槽 gameBaseConfId/
     *   gameSkillIds 残留编出「新精灵+旧 ID」错码。
     * - 性格：nature_name（短名）→ `NATURE_OPTIONS` 完整显示串（前缀唯一匹配；失败不预填，L1-019）。
     * - 血脉：「火系血脉」→ 'type:fire'（CORR-LINEUP-001 contains 反解，Tokens.Type 单一真相源）。
     * - 技能：盒子 skill_id 即游戏技能 ID（Android `skills.id 即 game_skill_id`，本地存在才写入；
     *   gameSkillIds 恒保留原 ID，对齐 ADR-065 D6 导出保真）。
     * - **个体值不预填**：盒子 talent = 个体值 0~31（pet_box.rs f2），槽位 iv = 加点 7/8/9/10×6
     *   模型，两套口径不同禁止强行换算（L1-019）；留 0 = 战斗按满个体兜底（PVP 假设）。
     */
    fun applyBoxPetToEditingSlot(row: BoxPickRow) {
        val state = _uiState.value
        val index = state.editingSlotIndex ?: return
        val form = row.form
        if (form == null) {
            _uiState.value = state.copy(blockMessage = "该精灵暂未映射到图鉴，无法填入槽位")
            return
        }
        if (form.familyId.isNotEmpty()) {
            val conflict = state.slots.anyIndexedSlot { i, slot ->
                i != index && slot.petFormId != null &&
                    state.availablePets.firstOrNull { it.id == slot.petFormId }?.familyId == form.familyId
            }
            if (conflict) {
                _uiState.value = state.copy(blockMessage = "无法上阵同家族精灵")
                return
            }
        }
        val pet = row.pet
        viewModelScope.launch {
            // 技能：本地存在才写入 skills（可被技能池选中），原 ID 恒入 gameSkillIds（导出保真）
            val resolved = withContext(Dispatchers.IO) {
                pet.skillSlots.sortedBy { it.slot }.take(4).map { slot ->
                    val local = runCatching { petRepository.getSkillByGameId(slot.skillId) }.getOrNull()
                    Triple(slot.skillId, local != null, local?.id)
                }
            }
            val gameSkillIds = IntArray(4)
            val skillIds = IntArray(4)
            resolved.forEachIndexed { i, (gameId, exists, localId) ->
                gameSkillIds[i] = gameId
                if (exists) skillIds[i] = localId ?: gameId
            }
            val nature = pet.natureName?.let { short ->
                GameConstants.NATURE_OPTIONS.firstOrNull { it.startsWith(short) }
            }
            val bloodline = boxBloodlineOf(pet.bloodName)
            val slots = state.slots.toMutableList()
            slots[index] = TeamSlot(
                petFormId = form.id,
                skills = skillIds.toList(),
                gameSkillIds = if (gameSkillIds.any { it > 0 }) gameSkillIds.toList() else null,
                gameBaseConfId = pet.baseConfId,
                nature = nature,
                bloodline = bloodline,
            )
            _uiState.value = state.copy(slots = slots, blockMessage = null)
            recomputeCoverage()
            // 重载该槽技能池/定位（面板保持打开，技能列表跟随新形态刷新，对齐 applyBuildToEditingSlot）
            openSkillConfig(index)
            _uiState.value = _uiState.value.copy(blockMessage = "已从盒子载入「${pet.displayName}」")
        }
    }

    /**
     * 盒子血脉名 → 槽位血脉值（ADR-301）。
     *
     * 反向解析按 CORR-LINEUP-001：中文关键字 contains 反查（经 Tokens.Type 单一真相源取词）；
     * ground 兼容旧写法「石」（地/石混写旧存档往返口径）；首领血脉独立判。
     * 无法解析返回 null（不预填——禁止按名模糊猜测落错血脉，L1-019）。
     */
    private fun boxBloodlineOf(bloodName: String?): String? {
        if (bloodName.isNullOrBlank()) return null
        if (bloodName.contains("首领血脉")) return "leader"
        for ((type, zh) in Tokens.Type.zhNames) {
            if (bloodName.contains(zh) || (type == "ground" && bloodName.contains("石"))) {
                return "type:$type"
            }
        }
        return null
    }

    /**
     * 按技能反查——技能匹配（ADR-301，PetSelectSheet.skillSearch 数据源）。
     *
     * 匹配域与外部图鉴搜索同口径（用户 2026-11-07 三轮）：技能名 / 技能描述 /
     * 技能效果正文（例：搜「霞光」→ 技能「筑梦」，描述「将天气改为霞光梦境」命中），
     * 走 SearchCore（ADR-121 模糊/拼音/繁简，上限 8）；可学物种数 = [PetRepository.formsBySkill]
     * 反查 → 映射回候选集取 pokedexNo 去重；`featurePokedexNos` 非空（特性筛选非「不限」）
     * 时只计集合内物种（学习者范围跟随特性筛选——用户二轮澄清，与 Web 同口径）。
     */
    suspend fun searchSkillMatches(query: String, featurePokedexNos: Set<Int>?): List<SkillMatch> =
        withContext(Dispatchers.IO) {
            val all = runCatching { petRepository.getAllSkills() }.getOrDefault(emptyList())
            val keywords = splitSelectorKeywords(query)
            if (keywords.isEmpty()) return@withContext emptyList()
            // 多词 → **并集**（用户 2026-11-07 设计定稿）：任一关键词命中即呈现，
            // 由用户多选技能卡累积「同时可学」条件（选中态互不取消）
            val matched = all.filter { skill ->
                val fields = listOf(skill.name, skill.description) + skill.effects.map { it.effectText }
                keywords.any { kw -> fields.any { f -> SearchCore.matchField(f, kw) } }
            }.take(12)
            if (matched.isEmpty()) return@withContext emptyList()
            val petsById = _uiState.value.availablePets.associateBy { it.id }
            matched.map { skill ->
                val learners = runCatching { petRepository.formsBySkill(skill.id) }.getOrDefault(emptyList())
                val species = learners.mapNotNull { learner -> petsById[learner.formUid]?.pokedexNo }
                    .let { list -> if (featurePokedexNos != null) list.filter { it in featurePokedexNos } else list }
                    .distinct()
                SkillMatch(skill = skill, learnerSpeciesCount = species.size)
            }
        }

    /** 按技能反查——某技能的学习者形态（映射回候选集的 PetForm 行；ADR-301）。 */
    suspend fun formsLearningSkill(skill: Skill): List<PetForm> = withContext(Dispatchers.IO) {
        val learners = runCatching { petRepository.formsBySkill(skill.id) }.getOrDefault(emptyList())
        val petsById = _uiState.value.availablePets.associateBy { it.id }
        learners.mapNotNull { petsById[it.formUid] }
    }

    /**
     * 按特性反查——特性匹配（ADR-301 三轮，PetSelectSheet.traitSearch 数据源）。
     *
     * 匹配域 = 特性名 / 特性描述（「连击」经乘风连击**描述文本**命中——用户澄清；
     * 与外部图鉴搜索同走 SearchCore 模糊匹配）。特性名集合取自候选集
     * （PetForm.traitName 去重），描述经 [PetRepository.traitDescriptionCached] 首轮
     * 全量预取缓存（对齐 PetListViewModel.traitDescByNameCache，~255 条 × 单查）。
     * 登记差异：特性**效果正文**域 Android 暂缺（外部图鉴搜索同缺，枚举无该域），
     * Web 弹层覆盖效果正文——双向收敛待 Android 图鉴补效果域后同批对齐。
     * 拥有者物种计数跟随 `featurePokedexNos`（与 Web 同口径）。
     */
    suspend fun searchTraitMatches(query: String, featurePokedexNos: Set<Int>?): List<TraitMatch> =
        withContext(Dispatchers.IO) {
            val pets = _uiState.value.availablePets
            val names = pets.mapNotNull { it.traitName }.distinct()
            if (names.isEmpty()) return@withContext emptyList()
            // 描述全量预取（首次查询后全命中内存；与 PetListViewModel 同口径）
            for (name in names) {
                traitDescCache.getOrPut(name) {
                    runCatching { petRepository.traitDescriptionCached(name) }.getOrDefault("")
                }
            }
            val keywords = splitSelectorKeywords(query)
            if (keywords.isEmpty()) return@withContext emptyList()
            names.mapNotNull { traitName ->
                val description = traitDescCache[traitName]?.ifBlank { null }
                // 多条件 AND：每个关键词都要命中 特性名/描述 之一（用户 2026-11-07）
                val fields = listOf(traitName) + listOfNotNull(description)
                val hit = keywords.all { kw -> fields.any { f -> SearchCore.matchField(f, kw) } }
                if (!hit) return@mapNotNull null
                val owners = pets.filter { it.traitName == traitName }
                val species = owners.map { it.pokedexNo }
                    .let { list -> if (featurePokedexNos != null) list.filter { it in featurePokedexNos } else list }
                    .distinct()
                TraitMatch(traitName = traitName, description = description, ownerSpeciesCount = species.size)
            }.take(6)
        }

    /** 特性描述缓存（[searchTraitMatches] 首轮全量预取；与 PetListViewModel.traitDescByNameCache 同口径）。 */
    private val traitDescCache = mutableMapOf<String, String>()

    /**
     * 弹层内多条件分词（2026-11-07 用户需求：搜索「脱离、富养化」等多条件需**同时满足**）。
     *
     * 兼容通用搜索 [SearchCore.parseKeywords] 的分隔符（空白/中英文逗号/分号/顿号），并额外
     * 把 `/ ／ \ * ＊ . 。 · ・ | ｜ + ＋ ~ ～` 当间隔符（用户口径「间隔符可以有很多种，
     * 区分开字和符号就可以了」）。**不改通用搜索**（仅本 VM 的弹层搜索使用）。
     */
    private fun splitSelectorKeywords(query: String): List<String> {
        val separator = Regex("""[,，;；、\s\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff/／\\*＊.。·・|｜+＋~～]+""")
        val seen = LinkedHashSet<String>()
        for (raw in query.split(separator)) {
            val kw = raw.trim()
            if (kw.isNotEmpty()) seen.add(kw)
        }
        return seen.toList()
    }

    /** 按特性反查——携带某特性的形态（映射回候选集的 PetForm 行；ADR-301 三轮）。 */
    suspend fun formsWithTrait(traitName: String): List<PetForm> = withContext(Dispatchers.IO) {
        _uiState.value.availablePets.filter { it.traitName == traitName }
    }

    fun updateSlotIv(stat: String, value: Int) {
        val index = _uiState.value.editingSlotIndex ?: return
        val state = _uiState.value
        val slots = state.slots.toMutableList()
        val slot = slots[index]
        val current = when (stat) {
            "hp" -> slot.ivHp
            "attack" -> slot.ivAttack
            "magicAttack" -> slot.ivMagicAttack
            "defense" -> slot.ivDefense
            "magicDefense" -> slot.ivMagicDefense
            "speed" -> slot.ivSpeed
            else -> return
        }
        // 3 项上限拦截：0→非0 视为「新增」，已达 3 项则拒绝（对齐 Flutter maxIvSelected）。
        if (current == 0 && value > 0) {
            val nonZeroCount = listOf(
                slot.ivHp, slot.ivAttack, slot.ivMagicAttack,
                slot.ivDefense, slot.ivMagicDefense, slot.ivSpeed,
            ).count { it > 0 }
            if (nonZeroCount >= 3) {
                _uiState.value = state.copy(blockMessage = "个体值最多只能同时选中 3 项")
                return
            }
        }
        val clamped = value.coerceIn(0, 60)
        slots[index] = when (stat) {
            "hp" -> slots[index].copy(ivHp = clamped)
            "attack" -> slots[index].copy(ivAttack = clamped)
            "magicAttack" -> slots[index].copy(ivMagicAttack = clamped)
            "defense" -> slots[index].copy(ivDefense = clamped)
            "magicDefense" -> slots[index].copy(ivMagicDefense = clamped)
            "speed" -> slots[index].copy(ivSpeed = clamped)
            else -> slots[index]
        }
        _uiState.value = state.copy(slots = slots)
    }
}

/**
 * AI 完善提案 UI 模型（ADR-040）：[suggestTeamEditJson] 引擎产物的投影
 * （首期 ops 仅 set_slot_pet，故展开为单条；目标槽位由采纳链写入首个空槽）。
 */
data class AiProposalUi(
    /** 提案家族 id（ops[0].family_id）。 */
    val familyId: Long,
    /** 提案精灵名（候选目录反查，展示用）。 */
    val petName: String,
    /** 可克制的未覆盖属性数（评分）。 */
    val score: Int,
    /** 可读依据（引擎生成，如「补打击面：可克制当前未覆盖属性 水、草（2 项）」）。 */
    val reason: String,
    /** 全队当前未覆盖属性（中文标签）。 */
    val uncovered: List<String>,
    /** 依据口径（固定含「本地图鉴口径，无对局统计依据」）。 */
    val basis: String,
)

/**
 * 弱点×热门威胁交叉行（ADR-060 AD-10 落地面 1）：[threatCrossViewJson] 出参投影。
 * 空 threatens = 该威胁精灵攻击面对我方无克制点（理论上不出现在 cross 里）。
 */
data class ThreatCrossUi(
    /** 威胁精灵名（小头像 + 展示）。 */
    val offender: String,
    /** 它会用来打我方的属性（引擎中文 label + 复合倍率，按倍率降序）。 */
    val threatens: List<ThreatTypeUi>,
    /** 我方全队攻击面可 2x 克它的属性中文标签（展示用）。 */
    val beatenByZh: List<String>,
)

/** 单条威胁属性（图标 key + 中文名 + 对我方最大倍率）。 */
data class ThreatTypeUi(
    val typeKey: String,
    val zhName: String,
    val multiplier: Double,
)

/**
 * 反制推荐候选（ADR-060 M3 阶段一四维打分投影）：[suggestCounterPickJson] 出参。
 * 阶段一为启发式（图鉴口径 + 威胁清单），无引擎 Δ 胜率实证——UI 须带 basis 标注（L1-019）。
 */
data class CounterPickV2Ui(
    /** 物种 id（pokedexNo）。 */
    val speciesId: Long,
    val petName: String,
    val score: Double,
    /** 引擎威胁感知配装（技能名，≤4）。 */
    val skills: List<String>,
    /** 物魔方向（physical/magical——性格/个体按此配置）。 */
    val direction: String,
    /** 人话理由（对X确N / 能接N发）。 */
    val reasons: List<String>,
    /** 逐威胁伤害实证明细。 */
    val evidence: List<DuelEvidenceUi>,
)

/**
 * 报告 AI 参谋 pick（ADR-368 P6.4 Android 对齐）：AI 从引擎建议里挑出的条目。
 * 只在 `lineup_analysis` 上下文下解析；应用仍走 `applyLineupOptimization(id)`。
 */
data class LineupAiPickUi(
    val id: String,
    val why: String,
    val slot: Int,
    val pet: String,
    val before: String,
    val after: String,
    val expectedGain: String,
)

data class AiChatMessageUi(
    val id: Long,
    val role: String,
    val content: String,
    val thinking: String?,
    val proposal: AiTeamProposalUi?,
    val status: String,
    /** 流内错误文案（status == "error" 时有值）。 */
    val error: String? = null,
    /** 多提案（2026-10-06 拓展）：逐张累积（≤3）；proposal 保留末张供兼容 */
    val proposals: List<AiTeamProposalUi> = emptyList(),
    /** 接地告警（2026-10-06 拓展）：回答含图鉴外实体名（幻觉名） */
    val groundedWarning: List<String> = emptyList(),
)

/** 配队提案技能项（服务端已校验在学习面；采纳时按名反查本地技能 id）。 */
data class AiProposalSkillUi(val id: Long, val name: String)

/**
 * 配队提案（ADR-076 P3a 契约的 Android 侧镜像，服务端校验后形态；与既有
 * [AiProposalUi]（ADR-040 引擎提案）分属两链——本类为 LLM 对话提案）：
 * LLM 出选择（精灵/性格/技能/方向），引擎出数值 + 校验。
 * `familyId` = pokedexNo（与 Web PetFamily.id 同源）；性格为短名（如「固执」），采纳时映射全名。
 */
data class AiTeamProposalUi(
    val action: String,
    val slotIndex: Int,
    val petName: String,
    val familyId: Long,
    /** 服务端命中的常驻形态 id（2026-10-06 拓展：form_name 点名命中的具体形态；null=代表形态） */
    val formId: Long?,
    /** 命中形态名（展示用） */
    val formName: String? = null,
    val typesZh: String,
    val nature: String?,
    val direction: String?,
    val skills: List<AiProposalSkillUi>,
    val targets: List<String>,
    val reasons: List<String>,
    val warnings: List<String>,
)

/** 单对（候选×威胁）伤害实证明细（damage_core 60 级保守基准）。 */
data class DuelEvidenceUi(
    val threat: String,
    val ourSkill: String,
    val ourDamage: Int,
    val theirHp: Int,
    /** 1=确1 2=确2 0=两发内不确。 */
    val killsIn: Int,
    val theirSkill: String,
    val theirDamage: Int,
    val ourHp: Int,
    /** 能接发数（99=无效伤害占位）。 */
    val survivesHits: Int,
)
data class CounterPickUi(
    /** 物种 id（pokedexNo，与 AdvisorInput family_id 同口径）。 */
    val speciesId: Long,
    val petName: String,
    /** 四维加权总分（排序键）。 */
    val score: Double,
    /** 克制链人话理由（如「光 克制 恶魔狼(恶)」「幻 抵抗 幻攻击」）。 */
    val reasons: List<String>,
    /** 该候选可 2x 克制的威胁精灵名。 */
    val beats: List<String>,
)