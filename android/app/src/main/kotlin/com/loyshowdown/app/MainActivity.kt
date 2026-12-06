package com.loyshowdown.app

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.service.NameNormalizer
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.capture.ProtocolSessionPhase
import com.loyshowdown.app.capture.ProtocolSessionState
import com.loyshowdown.app.navigation.DeepLinkParser
import com.loyshowdown.app.web.WebShellActivity
import com.loyshowdown.app.notifications.AssistantNotificationCardManager
import com.loyshowdown.app.overlay.ForcedSwitchUi
import com.loyshowdown.app.overlay.SkillFaceVisionGate
import com.loyshowdown.app.overlay.FloatingBallService
import com.loyshowdown.app.overlay.FloatingBattleEngineManager
import com.loyshowdown.app.overlay.EnemyConfigMatcher
import com.loyshowdown.app.overlay.EnemyPetConfig
import com.loyshowdown.app.overlay.EnemyPossibleConfig
import com.loyshowdown.app.service.SampleContributor
import com.loyshowdown.app.service.LanguageManager
import com.loyshowdown.feature.battleui.contract.describe
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract
import com.loyshowdown.app.ui.LoyShowdownApp
import com.loyshowdown.core.common.CoinTip
import com.loyshowdown.core.ui.components.LocalTerms
import com.loyshowdown.app.viewmodel.TermsProviderViewModel
import com.loyshowdown.feature.battleui.BattleAssistantViewModel
import com.loyshowdown.feature.battleui.LineupRecognitionViewModel
import com.loyshowdown.feature.battleui.StarterAnalysisHelper
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.EntryPointAccessors
import javax.inject.Inject
import dagger.hilt.components.SingletonComponent
import java.io.File
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.loyshowdown.app.overlay.OverlayPet
import com.loyshowdown.app.overlay.OverlayState
import com.loyshowdown.app.overlay.buildProtocolLivePayload

/**
 * 主 Activity — 应用入口（原 FlutterActivity，已重构为纯 Android ComponentActivity）。
 *
 * 职责：
 * - Compose UI 入口（setContent → LoyShowdownApp）
 * - 悬浮战斗助手服务（FloatingBallService）绑定与管理
 * - MediaProjection 截屏授权流程
 * - 阵容分享图片（FileProvider + ACTION_SEND）
 *
 * ✅ 符合 L1-001~015，L2-005~017（Android Compose + Hilt DI）
 */
@AndroidEntryPoint
// ADR-298 批1：实现会话宿主接口——协议 collector（进程级）经 host 调用仍留在
// Activity 的 UI 侧方法（引擎启动链/自动开局/补位/合法动作/活体载荷）。
class MainActivity : ComponentActivity(), com.loyshowdown.app.overlay.BattleSessionState.Host {

    /** 通知栏卡片状态机（2026-10-26）：App 启动/回前台刷新，VPN 开关后自动切卡。 */
    @Inject
    lateinit var assistantNotificationCardManager: AssistantNotificationCardManager

    /**
     * 面板「反馈」上报出口（ADR-266 D2）：浮窗点击「反馈」→ 服务转发诊断摘要 →
     * 这里写匿名批次通道（event=`overlay_user_feedback`）。
     *
     * 为什么经 Activity 而不在 Service 直取：Service 非 Hilt 管理，直取需把内部依赖
     * 暴露到 EntryPoint；Activity 已 @AndroidEntryPoint，注入成本最低（L1-016 单点出口）。
     */
    @Inject
    lateinit var errorReportService: com.loyshowdown.app.service.ErrorReportService

    // ── 应用语言（ADR-067 · <33 经 Context 包装注入 Locale）──────────────

    /**
     * 包装 base Context 注入持久化语言（ADR-067）：
     * API 26~32 路径由 [LanguageManager.wrapContext] 以 createConfigurationContext
     * 注入 Locale（<33 无系统 per-app language，这是唯一生效点）；
     * API 33+ 由系统 LocaleManager 注入，wrapContext 直接透传。
     */
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(LanguageManager.wrapContext(newBase))
    }

    // ── 悬浮战斗助手服务 ──────────────────────────────────────

    private var floatingService: FloatingBallService? = null

    /**
     * 补绑在途标志（ADR-297 自愈）：门控每秒都会评估，若不挡住会反复 `bindService`
     * （每次调用都增加绑定引用计数，需成对 unbind，否则泄漏）。
     */
    private var rebindInFlight: Boolean = false
    private var serviceBound = false

    /**
     * 悬浮助手是否已被用户主动激活（2026-08-31）。
     *
     * 仅在用户点击悬浮球时置 true，同时开启持续跟踪（自动轮询 + 自动推进引擎）；
     * `uiState.collect` 的战斗浮窗显隐逻辑以此为门控——未激活时不展示浮窗。
     *
     * 结束条件：
     * - 检测到结算（battle_result）→ 自动清除并停止跟踪轮询；
     * - 用户手动结束对局（onEndBattleRequested）→ 清除并停止跟踪轮询。
     */
    private var isAssistantActivated: Boolean
        get() = com.loyshowdown.app.overlay.BattleSessionState.isAssistantActivated
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.isAssistantActivated = value }

    /**
     * 首发面板本局去重（2026-08-31 真机定位）：首发页（starter_select）经 sceneVoter 多帧投票后
     * 会 reset 再累积，同一次首发等待期间可能重复达到投票阈值 → 同一局弹 2 次首发面板。
     * 置 true 后本局不再重复弹出；由「结算」（battle_result）或「识别结果被清空」（对局收尾 reset，
     * result=null）复位，保证下一局可正常弹一次。
     */
    private var lineupPanelShownForThisSession: Boolean
        get() = com.loyshowdown.app.overlay.BattleSessionState.lineupPanelShownForThisSession
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.lineupPanelShownForThisSession = value }

    /**
     * 已执行协议结算收尾的纪元（ADR-183 批1）。
     *
     * 0x132c 结算帧到达 → 阶段机进 SETTLE 并保持到下一局纪元推进；本字段保证同一纪元
     * 的会话收尾只做一次（阶段流会重复发射同一快照）。
     */
    private var protocolSettledEpoch: Long
        get() = com.loyshowdown.app.overlay.BattleSessionState.protocolSettledEpoch
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.protocolSettledEpoch = value }

    /**
     * ADR-214 自动开局：入场协程（每局至多一个）与「本局不再自动开局」抑制纪元。
     *
     * [autoEnterStarterJob]：`STARTER` 出现即挂，`0x3bc` 之后满 [AUTO_ENTER_MIN_INTERVAL_MS]
     * 才入场（跳过首发界面入场动画）；离开 STARTER / 已入场即取消。
     * [autoStartSuppressedEpoch]：用户手动结束对局后写入当前纪元 —— 0x3bc 成簇会重复推进
     * 同一局，没有抑制位就会「刚关又开」（与桌面 `autoStartSuppressedEpoch` 同口径）。
     */
    private var autoEnterStarterJob: kotlinx.coroutines.Job? = null
    private var autoStartSuppressedEpoch: Long = -1L

    /** 自动入场的最小等待（自 `starterUsec` 起算；桌面 `firstDelayMs` 900ms 同量级）。 */
    private val AUTO_ENTER_MIN_INTERVAL_MS = 1_000L

    /**
     * 引擎/协议链专用协程作用域（ADR-298 批1：**进程级**，随悬浮球服务终止）。
     *
     * 为什么必须独立（2026-10-23 实机定案）：引擎自动启动与首发确认分析都跑在
     * `lifecycleScope` 上，而用户在游戏里全屏/旋转时 Activity 会重建 ⇒ 协程被静默取消。
     * 症状 = 日志里连「纠正写回」「引擎启动」都不出现、面板恒「引擎未就绪」——看起来像
     * 逻辑 bug，实为生命周期竞态。
     * 2026-11-07 升级（ADR-298）：本作用域原为 Activity 实例字段且 onDestroy 显式取消
     * ⇒ Activity 被系统销毁（对局中后台回收）时整条协议驱动链死亡、面板冻结在当回合。
     * 现改为转发 `BattleSessionState.sessionScope`（进程级，服务销毁才取消），
     * 本类内全部 `engineScope.launch` 调用点零改动即获得跨销毁存活。
     */
    private val engineScope: kotlinx.coroutines.CoroutineScope
        get() = com.loyshowdown.app.overlay.BattleSessionState.sessionScope

    /** 已观测到的协议纪元（新局边界检测，ADR-183 批3）。 */
    private var protocolEpochSeen: Long
        get() = com.loyshowdown.app.overlay.BattleSessionState.protocolEpochSeen
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.protocolEpochSeen = value }

    /** 上一拍协议相位（判断「新局边界是否属于同一局」，ADR-183 批3）。 */
    private var protocolPhaseSeen: ProtocolSessionState
        get() = com.loyshowdown.app.overlay.BattleSessionState.protocolPhaseSeen
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.protocolPhaseSeen = value }

    /** 上一次已注入引擎的协议真值载荷（去重；相同内容不重复调 FFI）。 */
    private var lastProtocolLiveSignature: String?
        get() = com.loyshowdown.app.overlay.BattleSessionState.lastProtocolLiveSignature
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.lastProtocolLiveSignature = value }

    /** 本回合合法动作（引擎 `legal_actions` 直出；军师下方分组校对用）。 */
    private var legalActionsCache: List<com.loyshowdown.app.overlay.LegalActionUi>
        get() = com.loyshowdown.app.overlay.BattleSessionState.legalActionsCache
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.legalActionsCache = value }
    /** 合法动作缓存的失效键（回合/引擎活跃态变化即重取）。 */
    private var legalActionsKey: String
        get() = com.loyshowdown.app.overlay.BattleSessionState.legalActionsKey
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.legalActionsKey = value }

    /**
     * 刷新合法动作全集（引擎活跃时；按「回合号 + 引擎态签名」去重，避免每拍重取）。
     *
     * 语义单源 = FFI `battle_legal_actions_json`（引擎 `legal_actions`，已排除冷却；
     * `affordable` 由 FFI 按当前能量标注）。**不是推荐**——军师推荐在它下方展示，
     * 两者的差集就是「推荐是否越界」的可视证据（用户实际排查过假动作 bug）。
     */
    // 批3a：`refreshLegalActions` 已迁入 BattleSessionState（纯会话侧，不经 host）。

    /** 协议引擎自动启动已执行的纪元（每局至多一次；用户面板确认路径优先，-1 = 未执行）。 */
    private var protocolEngineEpoch: Long
        get() = com.loyshowdown.app.overlay.BattleSessionState.protocolEngineEpoch
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.protocolEngineEpoch = value }

    /**
     * 协议模式自动启动引擎（ADR-183 批4 补）：BATTLE 态且引擎未活跃时，直接用协议
     * roster（0x132c 物种+形态）构造引擎入参——**不依赖用户在首发面板点「确认」**。
     *
     * 背景（2026-10-23 实机）：引擎启动原本只挂在面板「确认」回调上；用户直接收面板
     * （「好的」/取消）进入对局 ⇒ 引擎永不起（面板「引擎未就绪」，回合号却对——回合
     * 来自协议合并）。Windows 同场景引擎由协议播种自动启动，Android 对齐。
     *
     * 幂等：引擎已活跃 / 本纪元已执行过 ⇒ 跳过；roster 未到 ⇒ 不置纪元标记，下一拍
     * 探针数据到达时重试。用户已确认（引擎已起）时本函数天然跳过（确认路径优先）。
     */
    /**
     * ADR-298 批3b-2b：触发点与协议入参组装已迁入 BattleSessionState（会话作用域）。
     * 这里只保留 Host 的启动入口——入参收集（识别/已保存队伍）尚未下沉（§6.3）。
     */
    override fun startBattleEngineAfterStarterSelect(myWentFirst: Boolean?) {
        startBattleEngineAfterStarterSelect(
            myWentFirst = myWentFirst,
            myStarterIndex = tempMyStarterIndex,
            enemyStarterIndex = tempEnemyStarterIndex,
        )
    }

    /**
     * 协议确认产物（ADR-183 批4）：首发面板「确认」时由**协议真值**构造的识别结果替身。
     *
     * 为什么需要：`startBattleEngineAfterStarterSelect` 原本强依赖 `uiState.result`（视觉识别），
     * 协议模式下视觉链被降级，`result` 可能为空 ⇒ 引擎永远起不来（军师/预估/技能面全废）。
     * 本字段 = 面板确认载荷经 `buildCorrectedRosterFromPayload` 反查 formId 后的产物，
     * 与视觉结果同构（`RecognizedPet`），供引擎启动直接消费。
     * 生命周期：首发确认时写入；结算/新局边界清空（跨局不得复用）。
     */
    private var protocolSyntheticResult: LineupRecognitionViewModel.RecognitionResult?
        get() = com.loyshowdown.app.overlay.BattleSessionState.protocolSyntheticResult
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.protocolSyntheticResult = value }

    // ── ViewModel 引用（供 Service 回调使用） ──
    // 使用 by lazy + ViewModelProvider：首次访问时才初始化，避免 setContent 内
    // hiltViewModel() 延迟 composition 导致 lifecycleScope 协程访问未初始化属性闪退。
    private val lineupRecognitionViewModel: LineupRecognitionViewModel by lazy {
        ViewModelProvider(this)[LineupRecognitionViewModel::class.java]
    }
    private val battleAssistantViewModel: BattleAssistantViewModel by lazy {
        ViewModelProvider(this)[BattleAssistantViewModel::class.java]
    }

    /** 录制专用 MediaProjection 授权请求码（2026-08-29 · 仅长按「开始录制」主动使用时） */
    private val RECORDING_PROJECTION_AUTH_REQUEST_CODE = 1002

    /**
     * 免弹窗截屏引导对话框可见状态（2026-08-27 根因修复）。
     *
     * 背景（HyperOS 实测）：adb/应用商店**覆盖安装后系统会自动撤销本应用无障碍
     * 开关**（enabled_accessibility_services 已无本服务，设置页 UI 可能仍显示开启），
     * a11y 截屏后端不可用。2026-10-26 用户口径：无障碍是唯一截图后端，
     * 不再回落 MediaProjection（临时录屏授权已从权限流程移除）。
     */
    private var showA11yGuide by mutableStateOf(false)

    /** 引导对话框防抖时间戳：10s 内不重复弹，避免连续点击叠窗。 */
    private var lastA11yGuideAt = 0L

    /**
     * 深链待导航路由（P2-5，2026-09-01）。
     *
     * 外部 VIEW intent（阵容分享链接 / loyshowdown:// 站内深链）经 [DeepLinkParser]
     * 解析为 NavHost 路由字符串，暂存后由 [com.loyshowdown.app.ui.LoyShowdownApp]
     * 在 NavHost 就绪后 navigate（冷启动 onCreate 经参数传递；热启动 onNewIntent 经
     * `LoyShowdownApp(initialDeepLinkRoute = ...)` 重新组合导航）。
     */
    private var initialDeepLinkRoute by mutableStateOf<String?>(null)

    // 模块抽离前置（ADR-298 收尾）：`ActivityEntryPoint` 已从本类嵌套接口提升为
    // 顶层 `com.loyshowdown.app.ActivityEntryPoint`——会话层（BattleSessionState）
    // 曾是 `MainActivity.ActivityEntryPoint`，等于反向依赖 Activity 壳，是搬模块时
    // 最先撞到的环。同包引用无需任何改动。

    private val sampleContributor: SampleContributor by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).sampleContributor()
    }

    /** 标定区域加载器（B 批）：纠正帧样本的 `bucket`/`regions_used` 由此取，禁止自行拼接。 */
    private val regionConfigLoader: com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).regionConfigLoader()
    }

    /**
     * 阵容识别服务（悬浮助手 §5.3）：仅用于开局下传本局候选白名单（[pushRecognitionWhitelist]）。
     * 与 VM 内的识别调用是同一单例（Hilt @Singleton），白名单为进程内全局态，故无需经 VM 转发。
     */
    private val recognitionService: RecognitionServiceContract by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).recognitionService()
    }

    /** 远端模板热更（ADR-013 S1-1）：启动 + 对局结束两个触发点，节流在 Updater 内部。 */
    private val remoteTemplateUpdater: com.loyshowdown.app.service.RemoteTemplateUpdater by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).remoteTemplateUpdater()
    }

    /** 图鉴种子数据包热更（ADR-116）：与模板热更同触发点，节流在 Updater 内部。 */
    private val dataPackageUpdater: com.loyshowdown.app.service.DataPackageUpdater by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).dataPackageUpdater()
    }

    /** wiki 培养参考单文件热更（ADR-207）：同触发点，24h 节流在 Updater 内部。 */
    private val trainingReferenceUpdater: com.loyshowdown.app.service.TrainingReferenceUpdater by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).trainingReferenceUpdater()
    }

    /** 每日登录领币（POST /social/coins/daily-login）所需依赖，经 EntryPoint 惰性获取。 */
    private val authRepository: AuthRepository by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).authRepository()
    }
    private val socialRepository: SocialRepository by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).socialRepository()
    }

    /** 战斗引擎管理器（2026-08-26 · 战斗引擎接入）：管理 Rust Core 战斗引擎会话生命周期。
     *  ADR-298 批1：进程唯一实例（BattleSessionState 单点，含军师档位回读），Activity 与
     *  服务共享同一会话——Activity 销毁重建不再产生第二引擎实例（防会话分叉）。 */
    private val engineManager: FloatingBattleEngineManager
        get() = com.loyshowdown.app.overlay.BattleSessionState.engineManager(applicationContext)

    // ── 推断页（ADR-206 D2 · B3）────────────────────────────────

    /**
     * 装配推断页模型（去抖 350ms）并回灌浮窗。
     *
     * ADR-298 批2：实现已迁入 [com.loyshowdown.app.overlay.BattleSessionState]（会话
     * 作用域）——Activity 被系统回收后推断页/速度线不再停止刷新。此处只保留转发，
     * 调用点零改动。
     */
    private fun scheduleInferenceBuild(state: OverlayState) {
        com.loyshowdown.app.overlay.BattleSessionState.scheduleInferenceBuild(state)
    }

    /** 精灵数据仓库（2026-09-03 技能回写链路）：技能库反查（skillsForForm）。 */
    private val petRepository: com.loyshowdown.core.data.repository.PetRepository by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).petRepository()
    }

    /** 当前出战队伍 ID 存储（2026-08-27 我方出战队伍数据源打通）：ShowdownHub selectTeam 写入。 */
    private val selectedTeamStore: com.loyshowdown.core.data.SelectedTeamStore by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java).selectedTeamStore()
    }

    /** 敌方数据匹配器（2026-08-26 · 阵容广场配置聚合）：L1 整队模板 + L2 单精灵高频配置；
     *  G5（2026-09-04）注入 petRepository 支持「未匹配按常见配置预填」；ADR-093（2026-10-10）
     *  G5 升级携带率参考（PVP 使用率序 top-4 + 常见配装性格/天分），零命中回退技能库前 4。 */
    /**
     * 敌方配置匹配器（进程唯一实例，ADR-298 批3c 起由 BattleSessionState 持有）。
     *
     * 为什么不再各自 `by lazy`：Activity 重建会新建一份缓存，与补槽用的那份不一致
     * （同一批敌方配置被请求两遍，且两处 Map 不同步）；单点后两侧共享同一实例。
     */
    private val enemyConfigMatcher: EnemyConfigMatcher
        get() = com.loyshowdown.app.overlay.BattleSessionState.enemyConfigMatcher(applicationContext)

    /**
     * 引擎启动用**临时**首发槽位索引（ADR-032 S2b · 2026-08-30 语义变更）。
     *
     * 首发/敌方阵容确认后由 [handleAnalyzeLead] 写入（starter_analysis 建议/预测
     * Top-1 槽位；分析失败回退 0），引擎启动时消费。**仅为临时值**——实际双方
     * 首发以进入战斗后场上头像识别为准（driveAutoEngine 首帧校准覆盖），
     * 面板不再产出首发槽位（首发预测 ≠ 首发选择）。
     */
    private var tempMyStarterIndex: Int = 0
    private var tempEnemyStarterIndex: Int = 0

    /**
     * 会话级「面板确认后」我方引擎入参（实施规范 v1.1 §4.3-A · r8.6，2026-09-11）。
     *
     * 来源与合并（**按槽合并、保长 6、下标 = 面板槽序号**）：
     * - 底座：面板选中候选队伍（载荷 `myTeamSelected=true`，各槽已物化队伍库槽级配装）
     *   > 已保存出战队伍 [resolveSavedMyTeam]（面板未选中队伍时的回退）
     *   > 载荷本身（无本地队伍时以识别结果为底）；
     * - 覆盖：面板手工编辑槽（载荷 `edited=true`）以面板值为准，配装改走阵容广场
     *   [EnemyConfigMatcher.matchSinglePetConfig]（广场无数据 = 无配置，不做预填）；
     * - 随机槽（`isRandom=true`）：name/form/formId 空但**保位**——引擎侧以占位
     *   （`is_placeholder`）保留槽序，对局中识别/补槽时原位替换（`battleUpsertSidePet`）。
     *
     * 引擎输入优先级（[startBattleEngineAfterStarterSelect] / [startAutoEngine]）：
     * 本字段（面板确认产物）> savedMyTeam（回退）> uiState 原始识别。
     * 注意：本字段非空即代表已完成上述合并（含回退），故引擎侧直接消费即可。
     * 随 [resetAutoEngine] / 对局收尾清理，防跨局复用。
     */
    private var correctedMyTeam: List<LineupRecognitionViewModel.RecognizedPet>?
        get() = com.loyshowdown.app.overlay.BattleSessionState.correctedMyTeam
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.correctedMyTeam = value }

    /** 与 [correctedMyTeam] 同源同序的槽级配装（下标对齐；缺键 = 该槽无配置）。 */
    private var correctedMyConfigs: Map<Int, com.loyshowdown.app.overlay.EnemyPetConfig>
        get() = com.loyshowdown.app.overlay.BattleSessionState.correctedMyConfigs
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.correctedMyConfigs = value }

    /**
     * 会话级「面板确认后」敌方引擎入参（同 §4.3-A）：面板纠正后的敌方 6 槽（保位，
     * 随机槽带 `isRandom`）；配装仍由 [resolveEnemyConfigsForTier] 的广场匹配提供。
     */
    private var correctedEnemyTeam: List<LineupRecognitionViewModel.RecognizedPet>?
        get() = com.loyshowdown.app.overlay.BattleSessionState.correctedEnemyTeam
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.correctedEnemyTeam = value }

    // ── 自动记录引擎驱动（实施规范 v1 §5.1，2026-08-26） ──
    /**
     * 自动模式引擎是否已开局（首个 battle_* 稳定帧 startEngine 后置 true；结算/切手动/服务断开复位）。
     */
    private var autoEngineStarted: Boolean
        get() = com.loyshowdown.app.overlay.BattleSessionState.autoEngineStarted
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.autoEngineStarted = value }

    /**
     * 已消费的横幅快照原文（去重，实施规范 v1 §5.1 状态保护）：
     * 同一 (我方横幅, 敌方横幅) 快照连续帧不重复推进引擎，防止横幅残留文本导致重复动作。
     * （2026-09-03 回合推进重做：同帧对去重已被「回合内事件级去重」取代，字段保留
     * 仅供日志对照，不再参与推进判定。）
     */
    private var autoLastMyBanner: String? = null
    private var autoLastEnemyBanner: String? = null

    // ── 回合动作缓冲（2026-09-03 · 跨帧累积，取代「双方横幅同帧凑齐」）──
    /**
     * 本回合已推断成功的双侧动作 JSON（下标 0=我方 1=敌方；null = 该侧未凑齐）。
     *
     * 背景教训：旧实现要求双方横幅在**同一帧**内齐全才推进——而游戏横幅先后出现
     * （我方消失后敌方才出现），单帧几乎永远凑不齐 → 引擎永不推进（turn 冻结 1）。
     * 现改为：横幅事件跨帧累积进本缓冲，双侧凑齐即推进；技能面板帧（回合边界）
     * 到来时未凑齐的半收集回合作废清空。
     */
    private val pendingTurnActions = arrayOfNulls<String>(2)

    /** 本回合已消费的横幅事件原文（事件级去重：横幅残留多帧不重复推断动作）。 */
    private val consumedEventRaw = mutableSetOf<String>()

    /**
     * 引擎推进连续失败计数（F9 错误上限）：失败也清缓冲（回合在实况中已消耗），
     * 连续 ≥3 次失败时升级日志（P0 级可见），仍不清 autoEngineStarted 等待结算自愈。
     */
    private var autoAdvanceFailCount = 0

    // ── 回合推进主线方案阶段 2 · P0-1 占位/降级状态（2026-09-04）──
    /**
     * 已连续处于「选择期帧」（技能面板在场、缓冲不完整、但本回合横幅已消费）的帧数。
     * 达阈值（[SELECTION_PLACEHOLDER_FRAMES]）即视为「本回合横幅确已收尾」→ 缺失侧
     * 以 resonance_only 占位推进保引擎同步（废除旧「清空作废」路径——它会让引擎
     * 与真实对局永久错位一回合）。
     */
    private var selectionPhaseFrames = 0

    /** 本局占位推进累计次数（缺失侧以 resonance_only 占位；≥3 次升级降级，P0-1）。 */
    private var placeholderAdvanceCount = 0

    /** 场上精灵 vs 引擎快照连续失配回合数（≥2 升级降级，P0-1 错位探针）。 */
    private var mismatchStreak = 0
    /** ADR-459 P0-1：降级态下连续「可比且一致」回合数（达阈值回升；旧实现降级同场不可逆）。 */
    private var mismatchRecoverStreak = 0

    /** 本局是否已降级（停伤害预推/军师建议，横幅记录/回合归组照常，浮窗显角标）。 */
    private var battleDegraded: Boolean
        get() = com.loyshowdown.app.overlay.BattleSessionState.battleDegraded
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.battleDegraded = value }

    /**
     * 回合推进在飞标志（2026-09-08）：syncBattleFromAuto 是挂起点、缓冲要等其返回
     * 才清空，横幅残留多帧会让 consumeBannerEvents 每帧都走到 tryAdvanceTurn——
     * 无守卫时会把同一回合推进两次（battle_step_both 原样重放 → turn+2、引擎领先
     * 实况）。check 与 set 同在主线程且无挂起点穿插，单标志即可串行化。
     */
    @Volatile
    private var turnAdvanceInFlight = false

    /**
     * 已被横幅/技能面板确认的真实技能槽（防回写覆盖已确认槽）：
     * 键 = "side:petIdx"，值 = 该精灵已确认的槽位集合。开局/复位清空。
     */
    private val confirmedSkillSlots = mutableMapOf<String, MutableSet<Int>>()

    /** 协议技能池签名（ADR-181 P1；同签名不重复回写引擎）。 */
    private var lastProtocolSkillSignature: String? = null

    /**
     * ADR-459 P0-2：技能面写回重试节流（同签名但引擎面未落地时，按间隔重写一次）。
     * 旧实现同签名直接 return ⇒ 写入失败/被回灌时整局无恢复通道。
     */
    private var lastSkillFaceWriteAtMs: Long = 0

    /**
     * 已接受的协议技能面（ADR-253；键 = "side:slot"，值 = 4 个技能 id）。
     *
     * 与 [pendingSkillFaces] 一起实现「抖动抑制」：同一只精灵的协议携带面在两个不同
     * 4 技集合间交替（换宠瞬态 / 动态栏滞后）时，**连续两次一致**才接受，期间保持
     * 已接受面不动——否则面板技能会每几秒来回跳（桌面 2026-11-01 同缺陷）。
     */
    private val acceptedSkillFaces = mutableMapOf<String, List<Int>>()

    /**
     * ADR-459 P0-2：已接受技能面的**期望名**（键 = "side:slot"，值 = 技能名列表）。
     * 用于「落地复检」——协议签名不变时也要检查引擎面是否已生效（旧实现签名相同即
     * return，引擎面晚一拍落地/写入被回灌时 skillFaceStale 粘滞整局）。
     */
    private val acceptedSkillFaceNames = mutableMapOf<String, List<String>>()

    /** 待二次确认的候选面（键 = "side:slot"，值 = 候选 id 列表 → 连续出现次数）。 */
    private val pendingSkillFaces = mutableMapOf<String, Pair<List<Int>, Int>>()

    /** 上一帧我方技能面板识别名拼接键（帧间去重，避免重复回写 FFI）。 */
    private var lastMySkillPanelKey: String? = null

    /**
     * 最近一帧「战斗界面技能栏 OCR」读到的我方技能名（B27 视觉佐证选源的佐证源；
     * 空 = 本局尚未读到技能栏 / 视觉未授权）。带时间戳：超过 [VISION_SKILL_HINT_TTL_MS]
     * 视为过期不作佐证（换宠后旧面板残留会把新宠的候选否决掉）。
     */
    private var visionSkillNamesHint: List<String> = emptyList()
    private var visionSkillNamesAtMs: Long = 0L

    /**
     * Activity 是否处于 RESUMED 状态。
     */
    private var activityResumed = false

    /** 录制专用授权请求进行中标志（2026-08-29 · 防叠窗）。 */
    private var recordingProjectionAuthInFlight = false

    /** 待处理的录制 MediaProjection 授权结果（resultCode, data，2026-08-29）。 */
    private var pendingRecordingProjection: Pair<Int, Intent>? = null

    /** 待弹出的录制 MediaProjection 授权（Activity 拉前台后 onResume 中弹出）。 */
    private var pendingRecordingProjectionAuth = false

    /** 静态引用：允许 Service 触发 Activity 的录制授权流程 */
    companion object {
        /** 通知栏卡片「去准备」：通知 Activity 拉起主界面后直达完整权限检查页。 */
        const val EXTRA_OPEN_ASSISTANT_PERMISSIONS = "open_assistant_permissions"

        /** 阵容槽位上限（首发面板 / 队伍槽位均为 6 槽，r8.6 保位口径统一）。 */
        private const val SLOT_COUNT = 6
        /** IV 六维中文名（对齐 iv_boosted_stats 属性名，供「可能配置」展示）。 */
        private val IV_STAT_NAMES = listOf("生命", "物攻", "魔攻", "物防", "魔防", "速度")

        // ── 回合推进主线方案阶段 2 · P0-1 占位/降级阈值（2026-09-04）──

        /**
         * 选择期帧占位推进阈值：连续多少帧「技能面板在场且无新横幅」确认本回合收尾。
         * 自动轮询对局内 200ms 档，3 帧 ≈ 600ms，足以区分「动画残留」与「真回到选择期」。
         */
        private const val SELECTION_PLACEHOLDER_FRAMES = 3

        /** 场上精灵连续失配回合数达到该值 → 降级（P0-1 错位探针）。 */
        private const val MISMATCH_DEGRADE_TURNS = 2

        /** ADR-459 P0-1：降级态下连续「可比且一致」回合数达到该值 → 回升（对齐 Windows P0-5）。 */
        private const val MISMATCH_RECOVER_TURNS = 2

        /** 占位推进累计上限：达到即降级（P0-1）。 */
        private const val PLACEHOLDER_DEGRADE_LIMIT = 3

        /**
         * B27 视觉佐证的有效期：技能栏 OCR 名超过此时长不再作选源依据——换宠后旧面板残留
         * 会把新宠的正确候选否决掉（宁可回落「连续两次一致」，不拿过期视觉当真值）。
         */
        private const val VISION_SKILL_HINT_TTL_MS = 8_000L

        /**
         * P0-1 占位推进动作 JSON：缺失侧以「仅共鸣魔法（无技能/无换人）」占位。
         * 引擎既有动作类型（[uniffi.loy_showdown_ffi] battle_step_both 正常分支容忍），
         * 该侧不产生伤害，仅保住 turn 计数与换人同步。
         */
        private const val RESONANCE_ONLY_ACTION = """{"type":"resonance_only"}"""
    }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val localBinder = binder as FloatingBallService.LocalBinder
            floatingService = localBinder.getService()
            rebindInFlight = false

            // 截图回调 → 触发阵容识别管线（直传 Bitmap，免落盘往返，2026-08-27）
            floatingService?.onScreenshotCaptured = { bitmap ->
                android.util.Log.i("LoyFloating", "截图完成: ${bitmap.width}x${bitmap.height}")
                // 用户主动点击悬浮球 → 开始持续跟踪（2026-08-31 统一自动记录）：
                // ① 标记助手已激活（浮窗显隐门控）；
                // ② 开启自动轮询（后续帧由哨兵+多帧投票持续识别，自动推进引擎）；
                // ③ 本帧截图走「手动识别管线」立即驱动 UI——自动管线需 sceneVoter 满
                //    threshold=3 票才输出稳定场景，首帧（1 票）stable=null → 不驱动任何
                //    浮窗（2026-08-31 真机回归：点击悬浮球「识别中…」后无后续）。
                //    手动路径在首帧即完整识别并驱动状态机/首发面板，契合
                //    「首发界面点球→识别首发→进入对局」的预期使用流程。
                isAssistantActivated = true
                enableAutoTracking()
                val vm = lineupRecognitionViewModel
                vm.recognizeFromScreenshot(bitmap)
            }

            // 自动记录截图回调 → 触发自动识别管线（含多帧投票，2026-08-23；直传 Bitmap）。
            // contentChanged（实时性 v2）：哨兵判定画面有变化；识别级据此走场景内刷新路径
            floatingService?.onAutoScreenshotCaptured = { bitmap, contentChanged ->
                android.util.Log.i(
                    "LoyFloating",
                    "自动截图完成: ${bitmap.width}x${bitmap.height} contentChanged=$contentChanged",
                )
                lineupRecognitionViewModel.recognizeFromAutoScreenshot(bitmap, contentChanged)
            }

            // 自动记录单轮识别完成复位 → 转发到服务轮询（防重入 + 空闲降频）
            lineupRecognitionViewModel.onAutoRecognitionDone = { detectedBattle ->
                android.util.Log.i("LoyFloating", "自动识别完成: detectedBattle=$detectedBattle")
                floatingService?.notifyAutoRecognitionDone(detectedBattle)
                // **ADR-306 W1**：把「是否对局场景」喂给 Rust 通道健康（唯一判定点）。
                // 这是**平台信号**（识别侧场景分类），只决定「该不该报警」，不写任何游戏字段
                // （L1-020 视觉零权级）；通道死时协议自身进不了对战态，必须靠这条外部信号，
                // 否则 FB-56/57「整局盲但面板显示正常」无法被发现。
                com.loyshowdown.app.capture.ProtocolCaptureProbe.feedBattleScene(detectedBattle)
            }

            // 对局态 → 轮询档位（会话态驱动，2026-09-10）：对局中恒定 200ms、永不降频。
            // 由 VM 以 battleSession.inBattle 相位变化上报（唯一真相），避免单帧误判降频。
            lineupRecognitionViewModel.onBattleActiveChanged = { battleActive ->
                android.util.Log.i("LoyFloating", "对局态变更: battleActive=$battleActive")
                floatingService?.setBattleActive(battleActive)
            }

            // 统一自动记录模式（2026-08-31 移除 manual/auto 切换）：
            // 战斗浮窗恒为只读展示（autoMode，隐藏操作按钮 + 记录状态指示）；
            // 自动轮询由「点击悬浮球激活跟踪」（enableAutoTracking）开启、结算/手动结束关闭。
            floatingService?.setAutoMode(true)

            // ADR-183：协议面板搜索名录（进程级共享，无注入时序窗口）。
            // 重试：服务连接往往早于种子库初始化（实机 `Repository not initialized`），
            // 旧实现只试一次并把空结果缓存 ⇒ 整局搜索不可用。这里按 2s × 15 次重试。
            lifecycleScope.launch {
                repeat(15) { attempt ->
                    val names = runCatching { loadPetFormCatalog() }.getOrDefault(emptyList())
                    if (names.isNotEmpty()) {
                        com.loyshowdown.app.overlay.ProtocolPetCatalog.set(names)
                        android.util.Log.i(
                            "LoyFloating",
                            "协议面板名录就绪: ${names.size} 条（第 ${attempt + 1} 次尝试）",
                        )
                        return@launch
                    }
                    kotlinx.coroutines.delay(2_000L)
                }
                android.util.Log.w("LoyFloating", "协议面板名录 30s 内仍不可用（搜索将降级）")
            }

            // 军师推荐统一渲染（实时性 v2，2026-08-28）：单一 collector 替代
            // 引擎启动处的逐局新增 collector（多局叠加重复渲染）与推进后的
            // 一次性渲染（军师异步化后立刻读 value 只会拿到上一回合旧建议）
            lifecycleScope.launch {
                engineManager.aiRecommendation.collect { rec ->
                    floatingService?.renderAiRecommendation(rec)
                }
            }

            // 军师五区块（M2 2-1 · ADR-044 D1）：与单动作主卡同一 collector 面板透传，
            // 数据源 = engineManager.aiAdvice（sessionAdvice FFI → parseAdvice 单源解析）
            lifecycleScope.launch {
                engineManager.aiAdvice.collect { advice ->
                    floatingService?.renderAiAdvice(advice)
                    // ADR-253：技能面未落地 ⇒ 军师页显式标注停发理由（不静默空白）。
                    if (engineManager.skillFaceStale.value) {
                        floatingService?.renderAdvisorPage(
                            com.loyshowdown.app.overlay.AdvisorPageModel(
                                myActions = emptyList(),
                                enemyActions = emptyList(),
                                enemyEstimated = true,
                                briefing = com.loyshowdown.app.overlay.AdvisorPageModel.Briefing(
                                    // ADR-459 P0-2：写回失败可重试——文案要说明「在重试」，
                                    // 不是笼统「未落地」（用户无法判断是否卡死）。
                                    conclusion = "技能面已写回引擎，等待生效（自动重试中）——生效后自动恢复建议",
                                ),
                                mode = "command",
                            ),
                        )
                        return@collect
                    }
                    // ADR-459 D5：视觉错位降级按原因出文案（旧实现 render(null) ⇒ 页面空白）。
                    if (battleDegraded) {
                        floatingService?.renderAdvisorPage(
                            com.loyshowdown.app.overlay.AdvisorPageModel(
                                myActions = emptyList(),
                                enemyActions = emptyList(),
                                enemyEstimated = true,
                                briefing = com.loyshowdown.app.overlay.AdvisorPageModel.Briefing(
                                    conclusion = "本局数据降级：引擎与识别错位，建议停发——连续 $MISMATCH_RECOVER_TURNS 回合一致后自动恢复",
                                ),
                                mode = "command",
                            ),
                        )
                        return@collect
                    }
                    // B5（ADR-206 D4）：军师页模型 = 五区块 + E4 敌方价值表 + 账本证据锚点。
                    // 每次建议刷新装配一次（E4 建矩阵要跑 rollout，不能逐帧）。
                    if (advice != null) {
                        val state = currentOverlayState()
                        launch {
                            val model = runCatching {
                                engineManager.buildAdvisorPageModel(advice, state)
                            }.onFailure {
                                android.util.Log.w("LoyFloating", "军师页装配失败: $it")
                            }.getOrNull()
                            floatingService?.renderAdvisorPage(model)
                        }
                    } else if (com.loyshowdown.app.overlay.BattleSessionState.protocolDesyncDegraded) {
                        // ADR-459 P0-1：协议模式 Rust 守卫降级、引擎无建议载荷时按原因出文案
                        // （载荷非空时由 buildBriefing 按 reason 出文案，含引擎/协议回合号）。
                        floatingService?.renderAdvisorPage(
                            com.loyshowdown.app.overlay.AdvisorPageModel(
                                myActions = emptyList(),
                                enemyActions = emptyList(),
                                enemyEstimated = true,
                                briefing = com.loyshowdown.app.overlay.AdvisorPageModel.Briefing(
                                    conclusion = "引擎与协议回合失同步，本决策点建议停发——对账恢复后自动续算",
                                ),
                                mode = "command",
                            ),
                        )
                    } else {
                        floatingService?.renderAdvisorPage(null)
                    }
                }
            }

            // 状态变更回调
            floatingService?.onStatusChanged = { status ->
                android.util.Log.i("LoyFloating", "悬浮服务状态: $status")
            }

            // 截屏能力缺失（2026-10-26 用户口径）：无障碍是唯一截图后端，不再向导
            // MediaProjection 临时录屏授权；协议模式下视觉仅补形态，直接跳过。
            floatingService?.onNeedsProjectionAuth = {
                android.util.Log.i("LoyFloating", "需要截屏能力（无障碍为唯一后端）")
                // **协议模式不提示**（2026-10-23 用户口径：没权限就用引擎，别一直弹窗口
                // 打断对局）。协议链的显示（回合/血量/技能/军师）全部来自协议真值，视觉只
                // 补形态；一次性提示由 FloatingBallService.notifyVisualUnavailableOnce 负责。
                if (ProtocolCaptureProbe.state.value.running) {
                    android.util.Log.i(
                        "LoyFloating",
                        "协议模式：跳过截屏提示（视觉仅补形态）",
                    )
                } else {
                    maybeGuideAccessibility()
                }
            }

            // 录制专用授权回调（2026-08-29 · 悬浮球长按菜单「开始录制」触发）：
            // 仅用户主动录制时按需弹系统录屏授权；常驻权限流程已移除预授权。
            floatingService?.onNeedsRecordingProjectionAuth = {
                android.util.Log.i("LoyFloating", "需要录制 MediaProjection 授权")
                requestRecordingProjectionAuth()
            }

            // 录制启动成功 → 复位场景识别（2026-08-30 · 开始录制自动触发截图识别）：
            // 清空残留场景投票，使延时截图识别从「当前帧」重新投票，避免授权/切前台期间
            // 残留的旧 battle_* 投票误驱动战斗助手。
            floatingService?.onStartCaptureFromRecording = {
                android.util.Log.i("LoyFloating", "录制启动：复位场景识别，从当前帧重判")
                lineupRecognitionViewModel.resetSceneRecognition()
            }

            // 首发阵容确认回调（ADR-032 S2a · 2026-08-30 两次确认改造）：
            // 面板 result 态点「确认」= 用户确认阵容修正完毕 → 自动触发首发分析。
            // 分析文案经 lead_analysis 下发面板 lead 态呈现（纯参考，仅「好的」收起），
            // 引擎启动（临时首发 = 建议/预测 Top-1）也在分析完成后进行——
            // 原 onLineupConfirmed 绑定（消费面板首发槽位）已废弃：首发预测 ≠ 首发
            // 选择，实际双方首发以进入战斗后场上头像识别为准（S2b 首帧校准）。
            floatingService?.onAnalyzeLineup = { payload ->
                android.util.Log.i("LoyFloating", "阵容确认（自动触发首发分析）: $payload")
                handleAnalyzeLead(payload)
            }
            floatingService?.onLineupCanceled = {
                android.util.Log.i("LoyFloating", "首发取消")
            }

            // 结束对局回调（2026-08-29 · 对局中再次点悬浮球 → 确认后触发）：
            // 清理引擎、停止跟踪轮询、隐藏浮窗、复位对局态，使悬浮球回到「点击识别」初始状态。
            floatingService?.onEndBattleRequested = {
                android.util.Log.i("LoyFloating", "用户手动结束对局")
                // ADR-214：用户主动停 = **本局不再自动开局**（0x3bc 成簇会重复推进同一局，
                // 没有抑制位就会「刚关又开」；桌面同口径）。下一局纪元推进即自动解除。
                autoStartSuppressedEpoch = ProtocolSessionPhase.state.value.epoch
                autoEnterStarterJob?.cancel()
                autoEnterStarterJob = null
                // **停止自动补推**：显示闸 = phase==BATTLE && userEntered；不清入场标记，
                // 协议拍会继续以 userEntered=true 拉回战斗卡（实机「关掉又拉起」无限循环）。
                ProtocolSessionPhase.endByUser()
                // 结束引擎会话（手动/自动均清理）
                engineManager.endEngine()
                floatingService?.setEngineActive(false)
                if (autoEngineStarted) resetAutoEngine()
                // 停止自动跟踪轮询 + 隐藏战斗浮窗 + 复位对局态 + 清除激活标记
                disableAutoTracking()
                floatingService?.hideBattleOverlay()
                // ⑤（2026-09-17）：关局后上一回合展开的 tab 复位为默认收起（对齐 Windows）
                floatingService?.resetBattleOverlayTabs()
                floatingService?.inBattleHint = false
                isAssistantActivated = false
                // v1.1 §4.3-C：手动结束 = 对局收尾 → 清纠正阵容 + 释放上传闸门（闲时 flush）
                releaseMatchSessionState()
                floatingService?.showBriefNote("对局已结束")
            }

            // 截屏初始化失败回调（补可见反馈：旧版「点了没反应」的根因之一）
            floatingService?.onProjectionInitError = {
                android.util.Log.i("LoyFloating", "截屏初始化失败")
                floatingService?.showBriefNote("截屏初始化失败，请重开悬浮助手")
            }

            // 军师档位即时生效回调（ADR-103 批 A3 · D1=B）：设置卡写 prefs 后回推
            // engineManager.setAdvisorGrade，对局中下一轮建议即用新档；非法值引擎侧自守卫。
            floatingService?.onAdvisorGradeChanged = { grade ->
                engineManager.setAdvisorGrade(grade)
            }

            // 截图失败回调
            floatingService?.onCaptureError = { msg ->
                android.util.Log.i("LoyFloating", "截图失败: $msg")
                // ADR-183 批2（G3）：协议模式下视觉抓帧只是「形态补充」输入 —— 失败不打扰
                // 用户（面板/浮窗/回合动态全部来自协议真值），仅留日志。
                if (!ProtocolCaptureProbe.state.value.running) {
                    floatingService?.showBriefNote("截屏失败：$msg")
                }
            }

            // ADR-266 D2：面板「反馈」→ 匿名上报通道（event=overlay_user_feedback）。
            // 上报器在这里注入（Activity 已 @AndroidEntryPoint），Service 只管收集摘要。
            floatingService?.onReportIssue = { text ->
                runCatching {
                    errorReportService.report(
                        event = "overlay_user_feedback",
                        level = "warning",
                        message = text,
                    )
                }.onFailure {
                    android.util.Log.w("LoyFloating", "反馈上报失败: ${it.message}")
                }
            }
            android.util.Log.i(
                "LoyFloating",
                "[OVW#WIRE] reportIssue=${if (floatingService?.onReportIssue != null) "on" else "off"}",
            )

            // 前台应用检测 → 战斗浮窗联动（2026-08-29 用户要求）：
            // 目标游戏在前台=显示可交互浮窗；切走=隐藏浮窗（记录管线继续，不中断战斗记录）
            // 复位场景识别（2026-08-30）：授权/切前台期间残留的旧 battle_* 投票会误驱动
            // 战斗助手（首发识别被跳过）；回前台统一清投票，让识别管线从当前帧重判。
            floatingService?.onForegroundDetected = {
                android.util.Log.i("LoyFloating", "目标应用进入前台")
                lineupRecognitionViewModel.resetSceneRecognition()
                floatingService?.onGameForegroundDetected()
            }
            floatingService?.onForegroundLeft = {
                android.util.Log.i("LoyFloating", "目标应用离开前台")
                floatingService?.onGameForegroundLeft()
            }

            // ── 战斗引擎操作回调（2026-08-26 · 战斗引擎接入） ──
            // 战斗浮窗已统一为只读展示（autoMode），本回调仅作兜底：任何引擎指令
            // 直接执行（不再走 stageAction 两段式——2026-08-31 已移除）。
            floatingService?.onBattleAction = { actionJson ->
                android.util.Log.i("LoyFloating", "战斗操作: $actionJson")
                lifecycleScope.launch {
                    val newState = engineManager.executeAction(actionJson)
                    if (newState != null) {
                        floatingService?.showBattleOverlay(newState)
                        // 对局结束时关闭引擎交互模式
                        if (newState.finished) {
                            engineManager.endEngine()
                            floatingService?.setEngineActive(false)
                            // ⑤（2026-09-17）：对局自然结束同样复位展开态
                            floatingService?.resetBattleOverlayTabs()
                            // v1.1 §4.3-C：手动回合引擎自然结束 = 对局收尾 → 释放上传闸门
                            releaseMatchSessionState()
                            android.util.Log.i("LoyFloating", "对局结束，引擎已关闭")
                        }
                    }
                }
            }

            // ── 推断页（ADR-206 D2 · B3）：模型装配 + 三场景演算 ──
            // 装配必须在本 Activity（持有 engineManager），服务只转发；
            // 模型重建去抖 350ms（快照每帧推送，但签名变化才回调）。
            // ADR-298 批2：直接调会话作用域单点，**不经 Activity 方法**——否则服务里
            // 这个回调会一直持有已销毁的 Activity（内存滞留）且调用链多一跳。
            floatingService?.onInferenceDirty = { state ->
                com.loyshowdown.app.overlay.BattleSessionState.scheduleInferenceBuild(state)
            }
            floatingService?.onSkillVariantsRequested = { req, key, state ->
                lifecycleScope.launch {
                    val variants = runCatching {
                        engineManager.previewSkillVariants(req.attackerSide, req.skillName, state)
                    }.getOrNull() ?: com.loyshowdown.app.overlay.SkillVariantsUi(
                        ok = false,
                        reason = "exception",
                    )
                    floatingService?.renderSkillVariants(key, variants)
                }
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            floatingService = null
            serviceBound = false
            rebindInFlight = false
        }
    }

    // ── 自动记录引擎驱动（实施规范 v1 §5.1，2026-08-26） ─────────────────

    /**
     * 自动记录引擎驱动入口（由 [LineupRecognitionViewModel.onAutoStableFrame] 回调触发）。
     *
     * 仅悬浮助手已激活（[isAssistantActivated]，用户点击悬浮球开始跟踪）生效。
     *
     * 分流逻辑（回合推进主线方案阶段 1 · G1 改造，2026-09-04）：
     * - **横幅优先**：本帧 [frameEvents] 非空（任一横幅区域命中 ADR-012 句式白名单，
     *   识别侧已与场景判定解耦，[probeBannerEvents] 产出）且引擎活跃 → 直接消费横幅
     *   推断动作推进回合，**与 scene 判定无关**（横幅帧即使被判 battle_* 之外的
     *   场景也不漏拍，修复横幅消费埋死在 battle 场景分支的结构性漏拍）；
     * - 其余按 scene：starter_select 复位残留引擎；battle_* 补开局与技能面板识别回写；
     *   battle_result 收尾。
     *
     * 实际实现效果（v1）：
     * - 引擎推进失败（横幅未识别到动作/精灵名未匹配）时静默跳过，不产生错误动作；
     * - 引擎开局失败时等待下一稳定帧重试；对局结束后自动结束引擎会话。
     */
    private fun driveAutoEngine(
        result: LineupRecognitionViewModel.RecognitionResult,
        scene: String,
        frameEvents: List<BattleBannerParserContract.BattleEvent>,
    ) {
        if (!isAssistantActivated) return
        // ADR-183 批3：**协议模式下视觉链不写引擎身份**——
        // 引擎只由协议真值启动（批4 首发确认链：0x3bc/0x132c species+form）与协议侧推进；
        // 视觉识别在协议模式只作「形态补充」，禁止写 name/昵称/可见性（准确率差，
        // 且「视觉先于协议」时序会把错误名字钉进引擎）。
        // 例外：引擎已由协议链启动后，横幅帧仍用于回合边界推进（批5 换协议推进前保留）。
        val protocolMode = ProtocolCaptureProbe.state.value.running
        if (protocolMode && !autoEngineStarted) return
        // ── 横幅优先（G1）：只要引擎活跃即消费横幅，与 scene 判定无关 ──
        // 安全性：starter_select / battle_result 场景横幅区域文本恒空（识别侧结算互斥守门：
        // winner 判定以「横幅区无文本」为前提，横幅在场即判对局中），不会误把边界场景
        // 当横幅帧消费；故此处不需按 scene 过滤，引擎活跃即消费（含 battle_result/unknown
        // 等识别滞后帧，横幅不漏拍）。
        if (frameEvents.isNotEmpty() && autoEngineStarted) {
            lifecycleScope.launch { consumeBannerEvents(result, frameEvents) }
            return
        }
        when (scene) {
            "starter_select" -> {
                // 新对局首发页（稳定帧，2026-08-28 真机修复）：上一局中途退出（无结算帧）
                // 时引擎残留 active，不复位会导致新对局无法重新开局、战斗浮窗滞留。
                if (autoEngineStarted) resetAutoEngine()
            }
            "battle_4skills", "battle_7skills" -> lifecycleScope.launch {
                if (!autoEngineStarted) {
                    startAutoEngine(result)
                    return@launch
                }
                if (!protocolMode) {
                    // G4 大师以下增量：对局中每次识别到新敌方精灵（formId 未见过）→ 广场配置整队
                    // 重匹配 + 原位注入引擎敌方首个占位槽（[maybeIncrementalEnemyMatch]）
                    // ADR-183 批3：协议模式下禁止视觉写引擎身份（敌方精灵以 0x132c roster 为准）。
                    maybeIncrementalEnemyMatch(result)
                    // 技能面板识别 → 真实技能回写引擎（2026-09-03：技能名 OCR 此前零消费）
                    // ADR-183 批3：协议模式下技能真值来自 0x131a 技能池（applyProtocolSkillPools）。
                    reconcileMySkillsFromScreen(result)
                }
                // ── 非横幅战场帧 = 回合边界信号（阶段 2 · G2 + P0-1 改造，2026-09-04）──
                // 判据演进：旧版以「技能面板在场」为边界单点信号、缓冲不完整即作废清空
                // （会让引擎与真实对局永久错位）。现改为「横幅语义为主 + 选择期帧辅助确认」：
                //   a. 缓冲完整（横幅先后出现、横幅帧漏推进）→ 边界补推进；
                //   b. 本回合横幅确已消费但单侧缺失（横幅漏拍）→ 选择期帧计数达阈值
                //      即确认「已回到下一回合选择期」→ resonance_only 占位推进保同步；
                //   c. 无任何横幅活动（开局前/新回合尚未动作）→ 保留等待，不清缓冲。
                if (hasSkillPanelTexts(result)) {
                    if (pendingTurnActions[0] != null && pendingTurnActions[1] != null) {
                        tryAdvanceTurn(result)
                    } else if (hasTurnActivity()) {
                        selectionPhaseFrames++
                        if (selectionPhaseFrames >= SELECTION_PLACEHOLDER_FRAMES) {
                            selectionPhaseFrames = 0
                            android.util.Log.w(
                                "LoyFloating",
                                "回合边界：选择期已连续 $SELECTION_PLACEHOLDER_FRAMES 帧，" +
                                    "本回合缓冲不完整（my=${pendingTurnActions[0] != null} " +
                                    "enemy=${pendingTurnActions[1] != null}）→ resonance_only 占位推进",
                            )
                            tryAdvanceTurn(result, allowPlaceholder = true)
                        }
                    } else {
                        // 无横幅活动（开局首回合 / 引擎刚推进完成的新回合）：不推进、不计数。
                        selectionPhaseFrames = 0
                    }
                }
            }
            "battle_result" -> {
                // 结算帧：若引擎仍活跃则结束复位（识别侧已完成胜负判定与写历史）
                if (autoEngineStarted) {
                    android.util.Log.i("LoyFloating", "自动引擎：识别到结算，结束会话")
                    resetAutoEngine()
                }
                // ADR-187 补：协议模式的**结束兜底**——`0x132c` 结算帧可能迟到/丢包
                // （实机 2026-10-25：整局无 roster，结束后战斗面板一直不收）。
                // 视觉结算场景只作**隐藏信号**（安全方向：宁可早收，不可常驻）。
                if (protocolEngineEpoch > 0L && ProtocolCaptureProbe.state.value.running) {
                    android.util.Log.i(
                        "LoyFloating",
                        "协议模式：视觉结算场景 ⇒ 收起战斗面板（0x132c 结算帧未到时的兜底）",
                    )
                    floatingService?.hideBattleOverlay()
                }
            }
        }
    }

    /**
     * 消费本帧横幅事件：事件级去重 + 逐侧推断动作，跨帧累积进回合缓冲（阶段 1 · G1 抽取）。
     *
     * 由 [driveAutoEngine] 横幅优先分流调用（引擎已活跃，与 scene 无关）。
     * 规则（阶段 2 · P1-1 同侧守卫补充，2026-09-04）：
     * - 同一事件 raw 只在 [consumedEventRaw] 出现一次（横幅残留多帧不重复动作）；
     * - 暂停态（阵亡强换）侧别取恢复指令（complete_switch），正常态取回合动作
     *   （use_skill/switch_pet）；
     * - **同侧主操作守卫**：每回合每侧至多一项主操作（换人 / 用技能）。该侧已有主操作
     *   占坑（[pendingTurnActions[sideIdx]] 非空）时，后到的主操作**不覆盖、只旁路记录**
     *   ——迅捷场景「换人后迅捷技能横幅」后到即属此类（引擎内部经 _activeSwitchEntry →
     *   check_swift 自动补触发迅捷，Android 侧送 switch 即够，覆盖反而会让标记未写、
     *   迅捷永不触发）；逆序异常（先 use_skill 后 switch）同样不覆盖并打警告，按识别噪声处理。
     * - 旁路事件（特性/力竭等 marker）经 [inferTurnAction]/[inferRecoveryAction] 返回 null，
     *   天然不进缓冲，仅随 [consumedEventRaw] 供回合归组展示（P1-2 marker 归类落地）。
     * - 双侧凑齐立即 [tryAdvanceTurn] 推进。
     */
    private suspend fun consumeBannerEvents(
        result: LineupRecognitionViewModel.RecognitionResult,
        frameEvents: List<BattleBannerParserContract.BattleEvent>,
    ) {
        // 技能面板识别 → 真实技能回写引擎（横幅帧也可能伴随面板 OCR 可取，先回写再推断）
        reconcileMySkillsFromScreen(result)
        android.util.Log.d(
            "LoyFloating",
            "battle 帧：横幅事件 ${frameEvents.size} 条 " +
                "(my=${frameEvents.firstOrNull { it.side == BattleBannerParserContract.Side.MY }?.raw?.take(40)} " +
                "enemy=${frameEvents.firstOrNull { it.side == BattleBannerParserContract.Side.ENEMY }?.raw?.take(40)})",
        )
        val pending = engineManager.pendingInfo
        val pauseActive = pending.hasPendingSwitch
        // ADR-244（B26）：补位窗口刷新（引擎 pending ∪ 协议阵亡；两源都无则撤面板）。
        refreshForcedSwitchAsync()
        for (event in frameEvents) {
            if (!consumedEventRaw.add(event.raw)) continue // 横幅残留多帧去重
            val sideIdx = if (event.side == BattleBannerParserContract.Side.MY) 0 else 1
            val action = if (pauseActive) {
                // 暂停态：仅真正暂停的侧别取恢复指令（complete_switch）
                val alive = if (sideIdx == 0) pending.mySwitchAlive else pending.enemySwitchAlive
                if (alive != null) inferRecoveryAction(event, alive) else null
            } else {
                inferTurnAction(event)
            }
            if (action != null) {
                // P1-1 同侧守卫：该侧已有主操作占坑 → 后到不覆盖，仅旁路记录。
                // 迅捷场景：先 switch 后迅捷 use_skill 横幅 = 引擎内部自动补的同一动作，
                // 覆盖会丢 switch 标记；逆序（use_skill 先到）视为识别噪声，同样不覆盖。
                val existing = pendingTurnActions[sideIdx]
                if (existing == null) {
                    pendingTurnActions[sideIdx] = action
                    android.util.Log.i(
                        "LoyFloating",
                        "回合动作缓冲：${sideLabel(event.side)} ← ${event.raw.take(40)} → $action",
                    )
                } else if (existing != action) {
                    android.util.Log.w(
                        "LoyFloating",
                        "回合动作缓冲：${sideLabel(event.side)} 已有主操作 $existing，" +
                            "后到 ${event.raw.take(40)} → $action 不覆盖（P1-1 同侧守卫，仅旁路记录）",
                    )
                }
            }
        }
        // 双侧凑齐立即推进（横幅齐现的快节奏回合）
        tryAdvanceTurn(result)
    }

    /**
     * 尝试用回合缓冲推进引擎（2026-09-03 跨帧累积重做；阶段 2 · P0-1 增占位/降级，2026-09-04）。
     *
     * 就绪判定：正常回合需双侧动作齐全（battle_step_both 正常分支要求两侧有效
     * Turn 动作）；暂停态（阵亡强换）只要求真正暂停的侧别具备恢复指令（另一侧
     * 传空串，引擎 Go 分支容忍）。
     *
     * 占位推进（[allowPlaceholder]=true，P0-1 第 2 层）：非暂停态且缓冲**不完整但至少一侧
     * 已收集**时，缺失侧以 `resonance_only` 占位、已收集侧照常回放——resonance_only 是引擎
     * 既有动作类型（该侧不产生伤害），保住 turn 计数与换人同步，把失真压到「缺失侧本回合
     * 技能效果」最小范围。占位累计 ≥ [PLACEHOLDER_DEGRADE_LIMIT] 次 → 降级（第 3 层）。
     *
     * 降级（P0-1 第 3 层）：占位累计超限 / 错位探针连续失配 → [degradeBattle] 置降级标记，
     * 此后不再推进引擎（引擎与实况已错位，继续推进只会累积错误），横幅记录 / 回合归组 /
     * 结算收尾照常，浮窗显示「本局数据降级」角标。
     *
     * 推进结果处理：
     * - 成功：清空缓冲 + HP 展示层校正上屏 + 回合归组（本回合已消费的横幅原文）；
     * - 失败（null）：同样清空缓冲（回合在实况中已消耗，保留只会污染下回合），
     *   连续失败计数 +1，≥3 次升级 P0 日志（F9 上限；不清 autoEngineStarted，
     *   等待结算帧自愈，避免误杀健康对局）。
     */
    /**
     * ADR-297：数据包版本缓存（决策快照 stamp 的第四项）。
     *
     * 取 `PetRepository.getDataVersionInfo().first`；读取失败保持空 ⇒ 采集侧据此**拒绝记录**
     * （不拿 `ServerConfig.DATA_VERSION` 之类内置常量顶替——那是「期望值」不是「活跃值」，
     * 热更后会对不上，属 L1-019 禁止的近似）。
     */
    @Volatile
    private var decisionDataVersionCache: String = ""

    @Volatile
    private var decisionDataVersionLoading: Boolean = false

    /**
     * ADR-297：把决策快照需要的四项环境值注入引擎管理器（幂等，每次推进前刷新）。
     *
     * 四项分属不同层，只有 Activity 同时够得着：会话 id（会话状态）／app 版本（BuildConfig）／
     * 数据包版本（DataRepository）／快照出口（会话记录方法）。
     */
    private fun syncDecisionSnapshotEnv() {
        val session = lineupRecognitionViewModel.battleSession
        val startedAt = session.data.startedAt
        if (startedAt > 0L) {
            engineManager.decisionSessionId = "floating_$startedAt"
        }
        engineManager.decisionAppVersion = BuildConfig.VERSION_NAME
        engineManager.decisionDataVersion = decisionDataVersionCache
        engineManager.decisionSink = { json -> session.recordDecisionSnapshot(json) }

        if (decisionDataVersionCache.isEmpty() && !decisionDataVersionLoading) {
            decisionDataVersionLoading = true
            lifecycleScope.launch {
                decisionDataVersionCache = runCatching {
                    petRepository.getDataVersionInfo().first
                }.getOrDefault("")
                decisionDataVersionLoading = false
            }
        }
    }

    private suspend fun tryAdvanceTurn(
        result: LineupRecognitionViewModel.RecognitionResult,
        allowPlaceholder: Boolean = false,
    ) {
        // ADR-429 批1：协议模式停用「横幅/占位 → step_both」回放推进——引擎 turn 改由
        // 协议真值载荷的 `turn`（收束计数）驱动（ProtocolTruthInjector），横幅 OCR 降级为
        // 校准留痕（L1-020 视觉零权级）。此处单点收口：横幅推进、选择期占位推进、
        // 错位探针与占位降级链在协议模式下全部不可达；纯视觉模式（无协议采集）保留原链。
        if (com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value.running) {
            return
        }
        // 已降级：引擎与实况已错位，停止推进（横幅记录/结算收尾照常，浮窗已显角标）
        if (battleDegraded) {
            // ADR-459 P0-1：降级态**仍做错位复检**（P0-5 回升通道）——旧实现直接 return，
            // 探针永不运行 ⇒ 降级同场不可逆。用当前识别帧 vs 引擎快照（视觉模式可比）。
            probeFieldMisalignment(result, engineManager.overlayState.value)
            // **ADR-306 W2（2026-11-08 实机补洞）**：降级 = 引擎冻结，这条分支不再 step
            // ⇒ 挂在 step 成功后的对账永不执行 ⇒ 守卫对「冻结型失同步」失明。
            // 每个到达的回合仍对账一次，让 Δ 随协议增长并进守卫（自愈耗尽 ⇒ 停发）。
            runCatching {
                val protocolRound = com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value.roundNo
                if (protocolRound > 0) {
                    uniffi.loy_showdown_ffi.sessionDesyncObserve(protocolRound.toUInt())
                }
            }
            return
        }
        // ADR-297：推进前刷新决策快照环境值（幂等；必须在本次 step 之前完成，
        // 因为收口发生在 syncBattleFromAuto 内部）
        syncDecisionSnapshotEnv()
        // 在飞守卫（2026-09-08）：上一帧的 battle_step_both 还在挂起时，横幅残留帧
        // 会再次走到本函数并读到未清空的缓冲，把同一回合推进两次。单标志串行化，
        // 推进体抽到 [doTryAdvanceTurn]，finally 自清。
        if (turnAdvanceInFlight) return
        turnAdvanceInFlight = true
        try {
            doTryAdvanceTurn(result, allowPlaceholder)
        } finally {
            turnAdvanceInFlight = false
        }
    }

    /** [tryAdvanceTurn] 的推进体（在飞守卫包裹层，见其注释）。 */
    private suspend fun doTryAdvanceTurn(
        result: LineupRecognitionViewModel.RecognitionResult,
        allowPlaceholder: Boolean = false,
    ) {
        val pending = engineManager.pendingInfo
        var myAction = pendingTurnActions[0]
        var enemyAction = pendingTurnActions[1]
        val ready = if (pending.hasPendingSwitch) {
            (pending.mySwitchAlive == null || myAction != null) &&
                (pending.enemySwitchAlive == null || enemyAction != null)
        } else {
            myAction != null && enemyAction != null
        }
        if (!ready) {
            // P0-1 占位推进：仅非暂停态（暂停需 complete_switch，不可占位）+ 请求了占位 +
            // 至少一侧已收集（否则是新回合尚未动作，不推进）。
            if (!(allowPlaceholder && !pending.hasPendingSwitch &&
                    (myAction != null || enemyAction != null))
            ) {
                return
            }
            placeholderAdvanceCount++
            if (myAction == null) myAction = RESONANCE_ONLY_ACTION
            if (enemyAction == null) enemyAction = RESONANCE_ONLY_ACTION
            android.util.Log.w(
                "LoyFloating",
                "回合占位推进 #$placeholderAdvanceCount：缺失侧 resonance_only 占位保同步",
            )
            if (placeholderAdvanceCount >= PLACEHOLDER_DEGRADE_LIMIT) {
                degradeBattle("占位推进累计 $placeholderAdvanceCount 次（≥$PLACEHOLDER_DEGRADE_LIMIT）")
                return // 已达上限：本次不推进，直接停引擎推进（防在错位基线上继续累积）
            }
        }
        val turnTexts = consumedEventRaw.toList()
        val newState = engineManager.syncBattleFromAuto(
            myAction ?: "",
            enemyAction ?: "",
        )
        clearTurnBuffer()
        if (newState != null) {
            autoAdvanceFailCount = 0
            android.util.Log.i(
                "LoyFloating",
                "自动引擎推进：turn=${newState.turn} finished=${newState.finished}",
            )
            // **ADR-306 W2**：回合收束点对账（**必须在引擎推进成功之后**——收批时引擎还没 step，
            // 那时对账恒得 Δ=-1，连续两回合就会误判失同步；2026-11-07 实机验收发现）。
            // 判定在 Rust（`battle_core::desync_guard`），此处只触发一次/回合。
            runCatching {
                val protocolRound = com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value.roundNo
                if (protocolRound > 0) {
                    uniffi.loy_showdown_ffi.sessionDesyncObserve(protocolRound.toUInt())
                }
            }
            // P0-1 错位探针：以识别到的场上精灵对比引擎快照 active pet（连续失配 → 降级）。
            // 仅当本帧识别出「当前出战」槽位（hpPercent 非空）才参与比对，避免识别缺漏误判。
            probeFieldMisalignment(result, newState)
            // 展示层校正（实施规范 v1 §5.2）：识别 HP/存活优先覆盖引擎快照展示值
            if (isAssistantActivated && !battleDegraded) {
                floatingService?.showBattleOverlay(
                    correctStateWithRecognition(
                        newState.copy(
                            enemyObservedSkills = buildEnemyObservedSkills(newState),
                            degraded = battleDegraded,
                            adviceSkillFaceStale = !battleDegraded && engineManager.skillFaceStale.value,
                        ),
                        result,
                    ),
                )
            }
            // 回合归组（实施规范 v1 §5.5 / 阶段 3 · G8）：引擎回合递增 → 先触发回合边界
            // （会话镜像 currentTurn + 单调校验日志），再把本回合横幅事件文本写入会话 turns。
            if (isAssistantActivated || autoEngineStarted) {
                lineupRecognitionViewModel.battleSession.onTurnBoundary(newState.turn)
                // ADR-297 P2：把当前决策点交给悬浮球，供长按录音写进 decision_note 元数据。
                // 协议回合不可读 ⇒ -1（元数据不写 turn 键），赛后按时间窗对齐快照 ts_usec，不猜。
                floatingService?.currentProtocolTurn =
                    if (newState.protocolRoundKnown) newState.protocolTurn else -1
                floatingService?.currentSessionId = engineManager.decisionSessionId
            }
            if (turnTexts.isNotEmpty()) {
                lineupRecognitionViewModel.battleSession.recordTurn(turnTexts)
            }
            if (newState.finished) {
                android.util.Log.i("LoyFloating", "自动引擎：对局结束，结束会话")
                resetAutoEngine()
            }
        } else {
            autoAdvanceFailCount++
            if (autoAdvanceFailCount >= 3) {
                android.util.Log.e(
                    "LoyFloating",
                    "自动引擎连续 $autoAdvanceFailCount 回合推进失败（横幅动作与引擎状态不匹配），" +
                        "保持跟踪等待自愈；若持续请抓取日志排查",
                )
            }
        }
    }

    /**
     * 本回合是否已有横幅活动（缓冲任一动作已收集 或 事件原文已消费）。
     * 用于选择期帧判定：无任何活动（开局首回合/引擎刚推进的新回合）不占位、不计数。
     */
    private fun hasTurnActivity(): Boolean =
        pendingTurnActions[0] != null || pendingTurnActions[1] != null || consumedEventRaw.isNotEmpty()

    /**
     * P0-1 错位探针（2026-09-04）：以「识别到的场上精灵」对比引擎快照 active pet。
     *
     * 语义：识别到当前出战（hpPercent 非空槽位）与引擎 current 不一致 → 引擎与实况可能错位。
     * 双侧分别比对，任一侧失配即计一次；连续失配 ≥ [MISMATCH_DEGRADE_TURNS] 回合 → [degradeBattle]。
     * 识别侧未识别出场上精灵（无 hpPercent）时跳过该侧（避免缺拍误判）。
     */
    private fun probeFieldMisalignment(
        result: LineupRecognitionViewModel.RecognitionResult,
        state: OverlayState,
    ) {
        if (result.sceneType !in setOf("battle_4skills", "battle_7skills")) return
        var comparable = false
        var mismatched = false
        // 我方：识别当前出战（首个 hpPercent 非空槽位）vs 引擎我方 current
        // 仅当引擎 current 精灵存活才可比对（阵亡时引擎正在处理强制换人，识别滞后属正常，
        // 不算失配；current 越界视同阵亡跳过）。
        result.myTeam.indexOfFirst { it.hpPercent != null }.takeIf { it >= 0 }?.let { recIdx ->
            val engineAlive = state.my.getOrNull(state.myCurrentIdx)?.fainted != true
            if (engineAlive) {
                comparable = true
                if (recIdx != state.myCurrentIdx) mismatched = true
            }
        }
        // 敌方同理
        result.enemyTeam.indexOfFirst { it.hpPercent != null }.takeIf { it >= 0 }?.let { recIdx ->
            val engineAlive = state.enemy.getOrNull(state.enemyCurrentIdx)?.fainted != true
            if (engineAlive) {
                comparable = true
                if (recIdx != state.enemyCurrentIdx) mismatched = true
            }
        }
        // ADR-459 P0-1：降级态下**继续比对**（旧实现在函数头 `battleDegraded ||` 早退，
        // 降级即同场不可逆）。回升必须有正向一致证据：可比且未失配；不可比不推进也不清零。
        if (battleDegraded) {
            if (mismatched) {
                mismatchRecoverStreak = 0
            } else if (comparable) {
                mismatchRecoverStreak++
                if (mismatchRecoverStreak >= MISMATCH_RECOVER_TURNS) {
                    battleDegraded = false
                    mismatchStreak = 0
                    mismatchRecoverStreak = 0
                    android.util.Log.i(
                        "LoyFloating",
                        "P0-5 错位回升（ADR-459）：连续 ${MISMATCH_RECOVER_TURNS} 回合识别与引擎 active 一致，复位降级恢复引擎推进",
                    )
                    engineManager.ensureAdvisorFresh()
                }
            }
            return
        }
        if (mismatched) {
            mismatchStreak++
            if (mismatchStreak >= MISMATCH_DEGRADE_TURNS) {
                degradeBattle(
                    "场上精灵错位探针连续 $mismatchStreak 回合失配（≥$MISMATCH_DEGRADE_TURNS）",
                )
            }
        } else {
            mismatchStreak = 0
        }
    }

    /** P0-1 降级：停止引擎推进 + 浮窗角标（横幅记录/回合归组/结算照常，诚实呈现）。 */
    private fun degradeBattle(reason: String) {
        if (battleDegraded) return
        battleDegraded = true
        selectionPhaseFrames = 0
        // M2 2-3（ADR-044 D3）：降级即清两路建议（单动作 + 五区块）——诚实停发，
        // 降级态面板显式「本局数据降级」，不得残留降级前的过期建议。
        engineManager.clearAdvice()
        android.util.Log.e("LoyFloating", "本局数据降级：$reason —— 停止引擎推进与伤害预推/军师，浮窗显示角标")
    }

    /** 清空回合动作缓冲与事件去重集（推进完成 / 复位时调用；作废路径已随 P0-1 废除）。 */
    private fun clearTurnBuffer() {
        pendingTurnActions[0] = null
        pendingTurnActions[1] = null
        consumedEventRaw.clear()
    }

    /**
     * 本帧是否为「技能面板在场」帧（回合边界判据）：
     * 任一 skill_N_name 区域 OCR 非空 = 新回合选择期。以技能名为锚（而非空横幅），
     * 避免横幅漏拍帧误判为边界而丢弃尚在收集的回合缓冲。
     */
    private fun hasSkillPanelTexts(result: LineupRecognitionViewModel.RecognitionResult): Boolean =
        mySkillPanelNames(result.sceneType, result.regionTexts).isNotEmpty()

    /**
     * 提取我方技能面板识别名（按场景取区域前缀：battle → skill_N_name，
     * battle_7skills → battle7_skill_N_name），槽位序 → 技能名。
     */
    private fun mySkillPanelNames(
        scene: String,
        regionTexts: Map<String, String>,
    ): List<String> {
        val prefix = if (scene == "battle_7skills") "battle7_skill_" else "skill_"
        val max = if (scene == "battle_7skills") 7 else 4
        return (1..max).mapNotNull { n ->
            regionTexts["$prefix${n}_name"]?.takeIf { it.isNotBlank() }
        }
    }

    /**
     * G4 大师分流：按段位决定敌方配置预设策略（2026-09-04）。
     *
     * - master_above：敌方 6 只可见 → 广场匹配预设（L1 整队 + L2 单精灵 + G5 未匹配预填）；
     * - master_below：敌方不预设（基准 L7）→ 空表；对局中识别到新精灵增量补（[maybeIncrementalEnemyMatch]）；
     * - unknown：段位未判定，保守按有匹配处理（保留既有行为，不因段位缺失丢敌方配置）。
     *
     * 附带日志输出命中策略与匹配结果，供真机核对段位判定与配置策略一致性。
     */
    private suspend fun resolveEnemyConfigsForTier(
        result: LineupRecognitionViewModel.RecognitionResult,
    ): Map<Int, EnemyPetConfig> {
        val configs = if (result.tier == "master_below") {
            android.util.Log.i(
                "LoyFloating",
                "G4 大师以下：敌方不预设配置（tier=${result.tier}，敌识别 ${result.enemyTeam.size} 只），待对局中增量匹配",
            )
            emptyMap()
        } else {
            withContext(kotlinx.coroutines.Dispatchers.IO) {
                enemyConfigMatcher.matchEnemyConfigs(result.enemyTeam)
            }.also { matched ->
                android.util.Log.i(
                    "LoyFloating",
                    "G4 大师以上/unknown 敌方预设配置：tier=${result.tier} 命中 ${matched.size}/${result.enemyTeam.size} 只",
                )
            }
        }
        latestEnemyConfigs = configs
        return configs
    }

    /**
     * G4 大师以下对局中增量识别 → 敌方随机槽真注入（2026-09-04 引入；2026-09-11 r8.8 打通注入）。
     *
     * 语义（实施规范 §14.3-§14.5）：
     * - 大师以下敌方 6 槽不可见，面板以随机占位槽（`is_placeholder`）保位下发引擎（见
     *   [FloatingBattleEngineManager.startEngine] 的大师以下敌方豁免）；
     * - 对局中识别到「此前未见」的敌方精灵（formId 非空）→ 累积进 [incrementalEnemyPets]
     *   （同一 formId 只累积/注入一次，防逐帧重复）→ 以**累积集合**整队重匹配广场配置
     *   （刷新 [latestEnemyConfigs] 供浮窗「敌方可能配置」展示），并把新精灵逐个注入引擎
     *   敌方**首个空槽**（占位槽）——经 [FloatingBattleEngineManager.upsertSidePet] 走
     *   FFI `battle_upsert_side_pet` **原位替换**（不追加、不改数组长度），补槽后该槽恢复
     *   正常参战（纳入换人候选与 AI 决策）。
     *
     * 槽位口径：对局帧识别结果为「当前场上敌方精灵」单只（battle 场景仅 enemy_pet_avatar），
     * 无从得知其在敌方 6 槽中的真实序号；按规范「首个识别到的敌方精灵不承诺是首发」，
     * 一律落在引擎侧首个空槽（开局为槽 0，与首帧 enemyStarterIndex 指向一致）。
     *
     * 为何整队而非只配新精灵：[EnemyConfigMatcher] 的 Map 索引与入参列表索引对齐，传子列表
     * 会得到错误槽索引；L1 整队模板匹配本就以全部 formUid 为入参（模板语义是「整队套用」，
     * 且 §14.4 要求模板须含全部已识别精灵，累积集合更准）。
     *
     * @return true = 本帧至少成功注入一只新敌方精灵
     */
    private suspend fun maybeIncrementalEnemyMatch(
        result: LineupRecognitionViewModel.RecognitionResult,
    ): Boolean {
        if (result.tier != "master_below") return false
        if (result.enemyTeam.isEmpty()) return false
        if (!engineManager.isActive) return false

        // 去重 + 累积：不在引擎敌方槽、也不在累积集合中的新形态 → 收编待注入
        val engineEnemyFormIds = engineManager.sideFormIds(sideIdx = 1)
        val queued = mutableListOf<Pair<Int, LineupRecognitionViewModel.RecognizedPet>>()
        result.enemyTeam.forEach { pet ->
            val formId = pet.formId
            if (formId.isBlank()) return@forEach
            if (engineEnemyFormIds.contains(formId)) return@forEach
            if (incrementalEnemyPets.any { it.formId == formId }) return@forEach
            incrementalEnemyPets.add(pet)
            queued.add(incrementalEnemyPets.lastIndex to pet)
        }
        if (queued.isEmpty()) return false

        // 累积集合整队重匹配（Map 索引与 [incrementalEnemyPets] 对齐 → 可直接取该槽配装）
        val matched = withContext(kotlinx.coroutines.Dispatchers.IO) {
            enemyConfigMatcher.matchEnemyConfigs(incrementalEnemyPets)
        }
        latestEnemyConfigs = matched

        // 逐个注入引擎敌方首个空槽（每注入一只该槽即被占用，故循环内基于本地副本重取空槽）
        var injected = 0
        var slots = engineEnemyFormIds
        for ((accIndex, pet) in queued) {
            val slot = slots.indexOfFirst { it.isEmpty() }
            if (slot < 0) {
                android.util.Log.w(
                    "LoyFloating",
                    "G4 增量注入：引擎敌方无空占位槽（size=${slots.size}）→ 本轮剩余 " +
                        "${queued.size - injected} 只不注入（占位保位协议不追加槽位）",
                )
                break
            }
            val config = matched[accIndex]
            val ok = engineManager.upsertSidePet(
                sideIdx = 1,
                petIdx = slot,
                pet = pet,
                config = config,
            )
            if (ok) {
                slots = slots.toMutableList().also { it[slot] = pet.formId }
                injected++
                android.util.Log.i(
                    "LoyFloating",
                    "G4 增量注入成功：敌方槽$slot ← ${pet.name}(formId=${pet.formId}) " +
                        "配装=${config?.source ?: "无"}",
                )
            } else {
                android.util.Log.w(
                    "LoyFloating",
                    "G4 增量注入失败：敌方槽$slot ← ${pet.name}(formId=${pet.formId})",
                )
            }
        }
        android.util.Log.i(
            "LoyFloating",
            "G4 大师以下增量识别：本帧新形态=${queued.map { it.second.formId }}，" +
                "累计已识别 ${incrementalEnemyPets.size} 只，注入成功 $injected 只，" +
                "引擎敌方槽=${slots.map { if (it.isEmpty()) "占位" else it }}",
        )
        return injected > 0
    }

    /**
     * G4 大师以下本局已识别的敌方精灵累积集合（index 与 [latestEnemyConfigs] 对齐；
     * 去重键 = formId；引擎会话复位时清空）。
     */
    private val incrementalEnemyPets =
        mutableListOf<LineupRecognitionViewModel.RecognizedPet>()

    // 批3c：`protocolEnemyRosterKey/Epoch/Job` 已随补槽逻辑迁入 BattleSessionState
    // （签名必须与补槽在同一处，否则 Activity 重建后签名丢失 ⇒ 重复匹配）。

    /**
     * **协议敌方名单晚到 → 引擎补槽 + 广场配装匹配**（2026-11-03 实机修复）。
     *
     * 症状（用户 2026-11-03）：「协议动作已经能显示敌方的精灵和技能，为什么配置和速度线
     * 那里全是未知？」——协议行有名字，但面板的配置推断/速度线（都读引擎快照）全空。
     *
     * 根因链：
     * 1. 引擎开局常常拿不到敌方名单（0x1316 敌方要到战斗开局才齐；实测开局时
     *    `lineup update: enemy=0`，几秒后才 1→6）⇒ [FloatingBattleEngineManager.startEngine]
     *    按「大师以下豁免」下发 6 个**占位槽**（`is_placeholder`，无 identity）；
     * 2. 名单随后到齐，但**没有任何补槽路径**：`ensureProtocolEngineStarted` 以
     *    `engineManager.isActive` 早退（每纪元只起一次），`maybeIncrementalEnemyMatch`
     *    在协议模式下被 `if (!protocolMode)` 显式跳过（ADR-183 批3：禁止**视觉**写身份）；
     * 3. 占位槽无 identity ⇒ 引擎算不出速度/个体信念 ⇒ 配置推断、速度线、伤害区间
     *    敌方侧恒「未知」，连带军师胜率与先手判定失真。
     *
     * 本函数补这条链：**身份只认协议**（0x1316/0x3bc 名字 → formId 反查，不引入视觉，
     * 与 ADR-183 批3 不冲突），配装走与大师以上同源的广场匹配（`EnemyConfigMatcher`），
     * 只补**仍为空**的占位槽（已有身份的槽不动，避免重建清掉运行时状态）。
     *
     * 失败策略（L1-019）：匹配请求失败 ⇒ 不写签名，下一拍重试；名字反查不到 ⇒ 跳过该槽
     * 并留痕，不猜形态。
     */
    /** ADR-298 批3c：实现已迁入 BattleSessionState（会话作用域），此处只保留转发。 */
    private fun maybeProtocolEnemyRosterFill(probe: com.loyshowdown.app.capture.ProtocolCaptureProbe.State) {
        com.loyshowdown.app.overlay.BattleSessionState.maybeProtocolEnemyRosterFill(probe)
    }

    /** G4 本局最新敌方配置缓存（大师以下增量匹配合并处；展示/注入配装来源）。 */
    private var latestEnemyConfigs: Map<Int, EnemyPetConfig>
        get() = com.loyshowdown.app.overlay.BattleSessionState.latestEnemyConfigs
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.latestEnemyConfigs = value }

    /**
     * 自动模式开局：首个 battle_* 稳定帧调 [FloatingBattleEngineManager.startEngine]。
     *
     * - 首发索引 = 识别到「当前出战」精灵（hpPercent 非空）的槽位，识别失败回退 0；
     * - 敌方缺槽占位（D3，识别不满 6 槽由引擎侧跳过/占位）；
     * - 谁先手传 null：由引擎 speed 比较决定（D4，无谁先手交互）。
     *
     * @return 引擎是否启动成功（失败等待下一稳定帧重试）
     */
    private suspend fun startAutoEngine(
        result: LineupRecognitionViewModel.RecognitionResult,
    ): Boolean {
        // ADR-032 S2b 接管守卫：引擎已被确认链路按临时首发启动、且首发已按场上
        // 头像识别校准完成 → 直接接管为 auto 推进（不重复重启引擎/敌方配置匹配）。
        if (engineManager.isActive &&
            lineupRecognitionViewModel.battleSession.data.starterCalibrated
        ) {
            autoEngineStarted = true
            android.util.Log.i("LoyFloating", "自动引擎：接管已校准的引擎会话（免重启）")
            return true
        }
        return try {
            // 2026-11-04（ADR-264 D8 多端收敛 · B40）：**播种首发优先用协议出战证据**。
            // 协议 `0x131a.on_field`（经 RoundAssembly 落 `active_slots`）是「这一帧谁真在场上」
            // 的确证；视觉 `hpPercent` 只是识别推断（首帧常缺/错位）。旧实现只用视觉 ⇒ 首发
            // 选错会让引擎首回合的伤害/军师基准整体偏移（与桌面 `da56981bf` 同一缺陷）。
            // 协议未观测 ⇒ null，回落视觉（不猜）。
            val myStarter = protocolStarterIndex("my") ?: autoStarterIndex(result.myTeam)
            val enemyStarter = protocolStarterIndex("enemy") ?: autoStarterIndex(result.enemyTeam)
            // G4 大师分流（2026-09-04）：段位由识别管线下发（result.tier）。
            // - master_above：敌方阵容可见 → 广场匹配预设（L1 整队 + L2 单精灵 + G5 未匹配预填）；
            // - master_below：敌方不预设（L7 基准），开局不匹配、待对局中识别到新精灵增量补（[maybeIncrementalEnemyMatch]）；
            // - unknown：保守按有匹配处理（与现状一致，避免段位未判定时丢失敌方配置）。
            val enemyConfigs = resolveEnemyConfigsForTier(result)
            // 我方数据源打通（2026-08-27）：优先阵容代入（协议名单精确匹配 > 已保存出战队伍），
            // 屏幕识别结果保留为对照验证对象；未代入回退识别产物。
            val savedMyTeam = resolveMyTeamForProtocol(
                result.myTeam.map { it.name },
                result.myTeam.map { it.formId },
            )
            if (savedMyTeam != null) {
                logMyTeamComparison(savedMyTeam.pets, result.myTeam)
                com.loyshowdown.app.capture.ProtocolTeamImport.publish(
                    savedMyTeam.teamName,
                    savedMyTeam.source,
                )
            }
            // 悬浮助手 §5.3：开局下传本局候选白名单（真值 = 已保存队伍 > 会话纠正），
            // 约束后继识别帧只在白名单内匹配（防混入本局未上场精灵）。
            pushRecognitionWhitelist(savedMyTeam?.pets)
            val mergedMy = mergeEngineMyPets(
                correctedMyTeam, correctedMyConfigs, savedMyTeam, result.myTeam,
            )
            val state = engineManager.startEngine(
                // v1.1 §4.3-A（r8.6 按槽合并）：面板确认产物（已内含回退与槽级合并）+ 阵容
                // 代入补空白槽（ADR-185）> 已保存队伍（回退）> 识别；敌方同字段。
                myPets = mergedMy.first,
                enemyPets = correctedEnemyTeam?.takeIf { it.isNotEmpty() } ?: result.enemyTeam,
                myStarterIndex = myStarter,
                enemyStarterIndex = enemyStarter,
                enemyConfigs = enemyConfigs,
                myConfigs = mergedMy.second,
                myWentFirst = null,
                tier = result.tier,
                // ADR-405 D6：带入队配置优先，协议 f35 兜底（未导入队伍时引擎才有共鸣/愿力）。
                myResonanceMagic = savedMyTeam?.resonanceMagic ?: ProtocolCaptureProbe.resonanceMagicName(),
            )
            if (state != null) {
                floatingService?.setEngineActive(true)
                // v1.1 §4.3-C：引擎活跃 = 对局中 → 上传闸门置位（对局结束点统一释放）
                sampleContributor.uploadSuppressed = true
                // 展示层校正（实施规范 v1 §5.2）：识别 HP/存活覆盖引擎开局快照展示值
                // 悬浮助手激活门控：仅用户主动开启后才展示浮窗（2026-08-31）
                if (isAssistantActivated) {
                    floatingService?.showBattleOverlay(
                        correctStateWithRecognition(
                            state.copy(enemyPossibleConfigs = buildEnemyPossibleConfigs(enemyConfigs)),
                            result,
                        ),
                    )
                }
                // 军师推荐由统一 collector 渲染（实时性 v2；异步完成后自动上屏）
                autoEngineStarted = true
                // 开局即用场上头像识别值 → 视为首发已校准（ADR-032 S2b）
                lineupRecognitionViewModel.battleSession.markStarterCalibrated()
                android.util.Log.i("LoyFloating", "自动引擎开局成功: 我方首发=$myStarter 敌方首发=$enemyStarter")
                true
            } else {
                android.util.Log.e("LoyFloating", "自动引擎开局失败（等待下一稳定帧重试）")
                // v1.2 诊断强化：失败原因（空队伍/异常）弹给用户可见 + 引导回首发纠正
                notifyEngineStartFailed("auto")
                false
            }
        } catch (e: Exception) {
            android.util.Log.e("LoyFloating", "自动引擎开局异常: ${e.message}", e)
            notifyEngineStartFailed("auto")
            false
        }
    }

    /**
     * D1 自动驱动：横幅事件 → 引擎动作（2026-09-07 语义修正：实测优先回写）。
     *
     * 匹配语义（「横幅实测技能 = 唯一真值」，猜测种子只作引擎启动占位，绝不当正解）：
     * - 敌方（sideIdx==1）技能槽 = EnemyConfigMatcher 聚合的猜测种子（非真值）：
     *   ① 命中「已确认真实槽」→ 直接复用（该槽已是实测/回写真值）；
     *   ② 否则**优先技能库反查 + 槽位回写**（battleReplaceRuntimeSkill 把真实技能
     *      替换进首个未确认槽），替换猜测种子，再按新槽索引推进；
     *   ③ 反查失败仅回退精确匹配（可能命中猜测种子）→ 作为推进兜底，但**不标为确认真值**，
     *      留待后续实测覆盖（防「把猜测当正解锁死」）。
     * - 我方（sideIdx==0）技能槽本就是保存队伍的真值：精确匹配优先，反查回写仅作
     *   OCR 错字修复兜底，避免回写覆盖真正的技能槽。
     *
     * - Switch → 精确 → ≤1 编辑距离匹配队伍索引；
     * - 其余（特性/逃跑/未知）→ null 不推进；
     * - 仅「确认真实技能」的槽记入 [confirmedSkillSlots]（回写时保护已确认槽不被覆盖）。
     */
    private suspend fun inferTurnAction(event: BattleBannerParserContract.BattleEvent): String? {
        val state = engineManager.overlayState.value
        val sideIdx = if (event.side == BattleBannerParserContract.Side.MY) 0 else 1
        val sidePets = if (sideIdx == 0) state.my else state.enemy
        val currentIdx = if (sideIdx == 0) state.myCurrentIdx else state.enemyCurrentIdx
        return when (event) {
            is BattleBannerParserContract.UseSkill -> {
                // OCR 横幅技能名可能缺失（skillName 可空）→ 判空后不推进（与「其余 → null」同语义）。
                val skillName = event.skillName ?: return null
                val current = sidePets.getOrNull(currentIdx) ?: return null
                val isEnemy = sideIdx == 1
                var skillIdx: Int
                var verifiedReal: Boolean
                if (isEnemy) {
                    // 敌方猜测种子路径：实测技能优先技能库反查+回写替换猜测种子。
                    val confirmed = confirmedSkillSlots["1:$currentIdx"] ?: emptySet()
                    val exact = matchSkillSlot(current.skills.map { it.name }, skillName)
                    if (exact >= 0 && exact in confirmed) {
                        skillIdx = exact
                        verifiedReal = true
                    } else {
                        val reconciled = reconcileSkillSlot(sideIdx, currentIdx, skillName)
                        if (reconciled >= 0) {
                            skillIdx = reconciled
                            verifiedReal = true
                        } else {
                            skillIdx = exact
                            verifiedReal = false
                        }
                    }
                } else {
                    // 我方真值路径：精确匹配优先，反查回写仅作 OCR 修复兜底。
                    var idx = matchSkillSlot(current.skills.map { it.name }, skillName)
                    if (idx < 0) idx = reconcileSkillSlot(sideIdx, currentIdx, skillName)
                    skillIdx = idx
                    verifiedReal = idx >= 0
                }
                if (skillIdx < 0) {
                    android.util.Log.w(
                        "LoyFloating",
                        "自动引擎：未匹配到技能槽「$skillName」" +
                            "（${sideLabel(event.side)} 当前 ${current.skills.map { it.name }}）",
                    )
                    return null
                }
                // 仅确认真实技能；猜测种子命中（verifiedReal=false）不锁定，留待实测覆盖。
                if (verifiedReal) markSlotConfirmed(sideIdx, currentIdx, skillIdx)
                """{"type":"use_skill","skill_index":$skillIdx}"""
            }
            is BattleBannerParserContract.Switch -> {
                val targetName = event.pet?.label ?: return null
                val petIdx = sidePets.indexOfFirst {
                    it.name == targetName || it.displayName == targetName ||
                        editDistanceLe1(it.label, targetName)
                }
                if (petIdx < 0) {
                    android.util.Log.w(
                        "LoyFloating",
                        "自动引擎：未匹配到换人目标「$targetName」（${sideLabel(event.side)} ${sidePets.map { it.label }}）",
                    )
                    return null
                }
                """{"type":"switch_pet","pet_index":$petIdx}"""
            }
            else -> null
        }
    }

    /**
     * 技能名匹配槽位：精确 → 归一化（去空白）→ 编辑距离 ≤1。
     * @return 技能槽索引；无匹配 -1。
     */
    private fun matchSkillSlot(slotNames: List<String>, name: String): Int {
        slotNames.forEachIndexed { i, n ->
            if (n == name) return i
        }
        val norm = { s: String -> s.replace(Regex("[\\s\\u00A0]"), "") }
        val target = norm(name)
        slotNames.forEachIndexed { i, n ->
            if (norm(n) == target) return i
        }
        slotNames.forEachIndexed { i, n ->
            if (editDistanceLe1(n, name)) return i
        }
        return -1
    }

    /**
     * 技能库反查 + 槽位回写：横幅技能名不在引擎槽时，查该精灵技能库取完整技能行，
     * 替换进首个「未确认」槽位（保护已确认槽；全确认则放弃，防覆盖真实数据）。
     * @return 回写后的槽位索引；失败 -1。
     */
    /**
     * ADR-459 P0-2：技能面「落地复检」——**不依赖协议签名变化**。
     *
     * 旧实现只在签名变化时跑一轮（`if (signature == lastProtocolSkillSignature) return`），
     * 引擎面晚一拍落地或写入被回灌时没有任何后续检查 ⇒ `skillFaceStale` 粘滞整局。
     * 复检覆盖**全部已接受面**（不只本次 applicable）：否则上一只宠未落地、本次只带
     * 另一只宠的签名时会被误清成已落地。
     */
    private fun recheckAcceptedSkillFaceLanding() {
        if (!engineManager.isActive) return
        val state = engineManager.overlayState.value
        var anyStale = false
        for ((faceKey, names) in acceptedSkillFaceNames) {
            if (names.isEmpty()) continue
            val parts = faceKey.split(":")
            val sideIdx = parts.getOrNull(0)?.toIntOrNull() ?: continue
            val petIdx = parts.getOrNull(1)?.toIntOrNull() ?: continue
            val face = (if (sideIdx == 0) state.my else state.enemy)
                .getOrNull(petIdx)?.skills?.map { it.name }.orEmpty()
            val landed = names.all { n -> face.any { sameSkillName(it, n) } }
            if (!landed) anyStale = true
        }
        engineManager.setSkillFaceStale(anyStale)
    }

    /**
     * 协议技能池 → 引擎运行时技能（ADR-181 P1 · 真值优先；ADR-253 加三道闸）。
     *
     * 实际实现效果（逐项）：
     * - **残缺面不写**：只有拿到 ≥4 技的完整面才允许覆盖（桌面 2026-11-01：2~3 技的来源
     *   写进去等于把携带面砍短，是「技能变图鉴兜底」链条起点）；
     * - **串宠防线**：目标面有 ≥2 技不在该形态学习面 ⇒ 判为换宠瞬态串到上一只宠，拒写
     *   （闸前早退不动已接受面，不触发停发）；
     * - **抖动抑制**：候选面与已接受面不同 ⇒ **连续两次一致**才接受，期间保持旧面
     *   （实机「技能每 5 秒在两组之间跳」的直接抑制）；
     * - **落地判定**：写后按「引擎面是否已含目标 4 技」维护
     *   [FloatingBattleEngineManager.setSkillFaceStale]——未落地 ⇒ 军师停发（理由 skill_sync，
     *   面落地后自愈）。
     *
     * 已知差异（2026-11-02 收口 · B27）：整面写入已接（`battle_set_carried_skills` + 三 ABI 重建），
     * 尾巴可截断；仍缺「视觉佐证选源」（桌面用技能栏 OCR 重叠数一次定源，Android 只有连续两次
     * 一致），两组候选交替时收敛慢一拍。
     */
    private suspend fun applyProtocolSkillPools(pools: List<ProtocolCaptureProbe.SkillPoolRow>) {
        if (!engineManager.isActive || pools.isEmpty()) return
        // ADR-255 D1：**技能面按「这一只」直读**（协议 `state.f12`，仅 is_equipped、pos 序）。
        // 携带面 ≥2 条即优先，替代「技能池 + 名字推断」——后者在换宠瞬态会把 B 的技能算到 A
        // 头上（2026-11-02 用户报障）。缺该字段（旧帧 / 该侧未下发）才回落技能池。
        // 两套不得同时生效：选源在 `targetsFor` 单点决定。
        val probe = ProtocolCaptureProbe.state.value
        fun carriedFor(pool: ProtocolCaptureProbe.SkillPoolRow): List<Int> {
            if (pool.slot !in 1..6) return emptyList()
            val source = if (pool.side == "my") probe.creatureCarriedMy else probe.creatureCarriedEnemy
            return source.getOrNull(pool.slot - 1).orEmpty()
        }

        fun targetsFor(pool: ProtocolCaptureProbe.SkillPoolRow): List<Int> {
            val carried = carriedFor(pool)
            return if (carried.size >= 2) carried.take(4) else pool.equippedIds.take(4)
        }

        val applicable = pools.filter {
            it.slot in 1..6 && (it.side == "my" || it.side == "enemy") && targetsFor(it).size >= 4
        }
        if (applicable.isEmpty()) return
        val signature = applicable
            .sortedWith(compareBy({ it.side }, { it.slot }))
            .joinToString("|") { "${it.side}:${it.slot}:${targetsFor(it).joinToString(",")}" }
        if (signature == lastProtocolSkillSignature) {
            // ADR-459 P0-2：同签名不再直接 return——先做落地复检（引擎面可能晚一拍生效）。
            recheckAcceptedSkillFaceLanding()
            // 已落地 ⇒ 自愈返回；仍未落地（写入失败/被回灌）⇒ 按间隔**重写一次**（幂等）。
            if (!engineManager.skillFaceStale.value ||
                System.currentTimeMillis() - lastSkillFaceWriteAtMs < 3_000
            ) {
                return
            }
        }
        lastProtocolSkillSignature = signature
        lastSkillFaceWriteAtMs = System.currentTimeMillis()
        var applied = 0
        for (pool in applicable) {
            val sideIdx = if (pool.side == "my") 0 else 1
            val petIdx = pool.slot - 1
            val carried = carriedFor(pool)
            val targets = targetsFor(pool)
            if (carried.size >= 2 && carried.take(4) != pool.equippedIds.take(4)) {
                android.util.Log.i(
                    "LoyFloating",
                    "技能面选源: ${pool.side}:${pool.slot} 携带面(${carried.joinToString(",")}) " +
                        "≠ 技能池(${pool.equippedIds.take(4).joinToString(",")}) ⇒ 采信携带面",
                )
            }
            val faceKey = "$sideIdx:$petIdx"
            // ① 抖动抑制：与已接受面不同 ⇒ 等连续两次一致。
            // **例外（B27 视觉佐证优先，桌面 `assistantAutoPoller` 同口径）**：只对我方出战宠
            // 做——候选与「战斗界面技能栏 OCR」的重叠**严格大于**已接受面 ⇒ 立即采信
            // （实机两组候选交替时，一拍即收敛到视觉读到的那组，不被先到的错组锁死）；
            // 重叠**严格小于** ⇒ 直接否决（不是「等二次确认」，否则错组连续出两拍就进来了）；
            // 相等或无视觉佐证 ⇒ 回落「连续两次一致」。
            val accepted = acceptedSkillFaces[faceKey]
            if (accepted != null && accepted != targets) {
                val verdict = visionVerdictFor(sideIdx, petIdx, candidate = targets, accepted = accepted)
                when (verdict) {
                    VisionVerdict.ACCEPT -> {
                        pendingSkillFaces.remove(faceKey)
                        android.util.Log.i(
                            "LoyFloating",
                            "技能面选源（视觉佐证）: $faceKey 候选与技能栏 OCR 重叠更大 ⇒ 立即采信",
                        )
                    }
                    VisionVerdict.VETO -> {
                        android.util.Log.i(
                            "LoyFloating",
                            "技能面选源（视觉佐证否决）: $faceKey 候选与技能栏 OCR 重叠更小 ⇒ 拒绝覆盖",
                        )
                        continue
                    }
                    VisionVerdict.NONE -> {
                        val pending = pendingSkillFaces[faceKey]
                        val strikes = if (pending?.first == targets) pending.second + 1 else 1
                        pendingSkillFaces[faceKey] = targets to strikes
                        if (strikes < 2) {
                            android.util.Log.i(
                                "LoyFloating",
                                "技能面抖动抑制: $faceKey 候选与已接受面不同 ⇒ 等二次确认（$strikes/2）",
                            )
                            continue
                        }
                    }
                }
            }
            pendingSkillFaces.remove(faceKey)
            val resolved = targets.mapNotNull { id ->
                runCatching { petRepository.getSkillById(id) }.getOrNull()
            }
            if (resolved.size < 4) {
                android.util.Log.w("LoyFloating", "技能面残缺: $faceKey 仅解析 ${resolved.size}/4 ⇒ 不写")
                continue
            }
            // ② 串宠防线：≥2 技不在该形态学习面 ⇒ 换宠瞬态串到上一只宠。
            val pet = engineManager.overlayState.value
                .let { if (sideIdx == 0) it.my else it.enemy }.getOrNull(petIdx)
            val formId = pet?.formId?.takeIf { it.isNotBlank() }
            if (formId != null) {
                val learnset = runCatching { petRepository.skillsForForm(formId) }.getOrNull()
                    ?.map { it.name }.orEmpty()
                if (learnset.isNotEmpty()) {
                    val outside = resolved.count { s -> learnset.none { sameSkillName(it, s.name) } }
                    if (outside >= 2) {
                        android.util.Log.w(
                            "LoyFloating",
                            "技能面串宠防线: $faceKey 有 $outside/4 技不在学习面 ⇒ 拒写（保留旧面）",
                        )
                        continue
                    }
                }
            }
            // ③ **整面写入优先**（ADR-253 附录 A）：面级重建会截断多余槽，清掉图鉴学习面 /
            // 进化追加尾巴；失败（旧 .so / 会话缺失）回退逐槽写，降级不中断。
            val wholeFaceWritten = engineManager.setCarriedSkills(sideIdx, petIdx, resolved)
            if (wholeFaceWritten) {
                resolved.indices.forEach { markSlotConfirmed(sideIdx, petIdx, it) }
                applied += resolved.size
            } else {
                android.util.Log.w(
                    "LoyFloating",
                    "技能面整面写入不可用（$faceKey）⇒ 回退逐槽写（本次会话可能留图鉴尾巴）",
                )
                for ((offset, skill) in resolved.withIndex()) {
                    if (engineManager.replaceRuntimeSkill(sideIdx, petIdx, offset, skill)) {
                        markSlotConfirmed(sideIdx, petIdx, offset)
                        applied++
                    }
                }
            }
            acceptedSkillFaces[faceKey] = targets
            acceptedSkillFaceNames[faceKey] = resolved.map { it.name }
            // ④ 落地判定由 [recheckAcceptedSkillFaceLanding] 统一处理（覆盖全部已接受面）。
        }
        // ADR-459 P0-2：按**全部**已接受面复检（不只本次 applicable），并据此置/清 stale。
        recheckAcceptedSkillFaceLanding()
        android.util.Log.i(
            "LoyFloating",
            "协议技能回写: ${applicable.size} 只 / $applied 槽（skillFaceStale=${engineManager.skillFaceStale.value}, signature≈${signature.take(60)}）",
        )
    }

    /** 技能名同源判定（模糊包含；与既有回写路径 line 1731 同口径）。 */
    private fun sameSkillName(a: String, b: String): Boolean =
        a == b || a.contains(b) || b.contains(a)

    /** B27 视觉佐证的三向裁决（纯函数在 [SkillFaceVisionGate]，这里只做取数与过期判定）。 */
    private enum class VisionVerdict { ACCEPT, VETO, NONE }

    /**
     * 对「候选面 vs 已接受面」做视觉佐证裁决（B27 · 桌面 `assistantAutoPoller:4028-4063` 同口径）。
     *
     * 只对**我方出战宠**生效：技能栏 OCR 读的就是场上这只的面，拿它去裁别的宠没有意义。
     * 视觉名过期（[VISION_SKILL_HINT_TTL_MS]）/ 为空 ⇒ [VisionVerdict.NONE]（回落连续两次一致）。
     */
    private suspend fun visionVerdictFor(
        sideIdx: Int,
        petIdx: Int,
        candidate: List<Int>,
        accepted: List<Int>,
    ): VisionVerdict {
        if (sideIdx != 0) return VisionVerdict.NONE
        val state = engineManager.overlayState.value
        if (state.myCurrentIdx != petIdx) return VisionVerdict.NONE
        if (visionSkillNamesHint.isEmpty()) return VisionVerdict.NONE
        if (System.currentTimeMillis() - visionSkillNamesAtMs > VISION_SKILL_HINT_TTL_MS) return VisionVerdict.NONE
        suspend fun nameOf(id: Int): String? =
            runCatching { petRepository.getSkillById(id) }.getOrNull()?.name
        val candidateNames = candidate.mapNotNull { nameOf(it) }
        val acceptedNames = accepted.mapNotNull { nameOf(it) }
        return when (
            SkillFaceVisionGate.judge(
                candidateNames = candidateNames,
                acceptedNames = acceptedNames,
                visionNames = visionSkillNamesHint,
                matches = ::sameSkillName,
            )
        ) {
            SkillFaceVisionGate.Verdict.ACCEPT -> VisionVerdict.ACCEPT
            SkillFaceVisionGate.Verdict.VETO -> VisionVerdict.VETO
            SkillFaceVisionGate.Verdict.NONE -> VisionVerdict.NONE
        }
    }

    private suspend fun reconcileSkillSlot(sideIdx: Int, petIdx: Int, skillName: String): Int {
        val pet = engineManager.overlayState.value
            .let { if (sideIdx == 0) it.my else it.enemy }.getOrNull(petIdx) ?: return -1
        val formId = pet.formId.takeIf { it.isNotBlank() } ?: return -1
        return try {
            val candidates = withContext(kotlinx.coroutines.Dispatchers.IO) {
                petRepository.skillsForForm(formId)
            }
            val skill = candidates.firstOrNull { editDistanceLe1(it.name, skillName) }
                ?: candidates.firstOrNull { it.name.contains(skillName) || skillName.contains(it.name) }
                ?: return -1
            val confirmed = confirmedSkillSlots.getOrPut("$sideIdx:$petIdx") { mutableSetOf() }
            val slotCount = pet.skills.size
            // 2026-10-31（与桌面同一缺陷族：引擎技能面出现同一技能两行）：该技**已在
            // 技能面任意槽**时不再写，直接返回既有槽（并标记已确认）。旧实现只按
            // 「首个未确认槽」写入，同名默认配装会被再写一份。
            val existingSlot = pet.skills.indexOfFirst {
                it.name == skill.name || it.name.contains(skill.name) || skill.name.contains(it.name)
            }
            if (existingSlot >= 0) {
                markSlotConfirmed(sideIdx, petIdx, existingSlot)
                return existingSlot
            }
            val targetSlot = (0 until slotCount).firstOrNull { it !in confirmed } ?: return -1
            val ok = engineManager.replaceRuntimeSkill(sideIdx, petIdx, targetSlot, skill)
            if (ok) targetSlot else -1
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "技能库反查回写失败: ${e.message}")
            -1
        }
    }

    /** 标记槽位已确认（真实技能，回写保护）。 */
    private fun markSlotConfirmed(sideIdx: Int, petIdx: Int, slotIdx: Int) {
        confirmedSkillSlots.getOrPut("$sideIdx:$petIdx") { mutableSetOf() }.add(slotIdx)
    }

    /**
     * 技能面板识别 → 我方真实技能回写引擎 + 值①实测伤害接线（2026-09-03 / 2026-09-10）。
     *
     * 实际实现效果：
     * ① 技能回写：对技能面板每个识别名按槽位序对齐——已存在于引擎槽（模糊命中）则确认
     *    该槽；不存在则技能库反查回写进「该面板槽位对应的未确认槽」（槽位号一致优先，
     *    避免乱序）。
     * ② 值①实测伤害（D1/§4.1）：同帧取该槽数字识别值（`skill_N_damage` /
     *    `battle7_skill_N_damage`，单次伤害），经
     *    [FloatingBattleEngineManager.resolveDisplayedDamage] 由引擎乘连击数、÷ 受击方
     *    max_hp 换算为百分比，写入该技能槽
     *    （[FloatingBattleEngineManager.setDisplayedDamagePercent]，缓存 + 回灌）。
     *
     * 帧间去重键 =「识别名 + 屏显伤害」拼接：技能名不变但伤害变化（新回合同一面板）
     * 时仍需刷新值①，故屏显值必须并入去重键。
     */
    private suspend fun reconcileMySkillsFromScreen(result: LineupRecognitionViewModel.RecognitionResult) {
        if (!engineManager.isActive || !autoEngineStarted) return
        val slots = mySkillPanelSlots(result.sceneType, result.regionTexts)
        if (slots.isEmpty()) return
        // B27 视觉佐证源：技能栏 OCR 读到的名字（与桌面 `field.mySkillNames` 同义）。
        // 只记录、不在此处做选源——选源单点在 `applyProtocolSkillPools`。
        visionSkillNamesHint = slots.map { it.second }
        visionSkillNamesAtMs = System.currentTimeMillis()
        val panelKey = slots.joinToString("|") {
            "${it.second}:${mySkillPanelDamage(result, it.first).orEmpty()}"
        }
        if (panelKey == lastMySkillPanelKey) return
        lastMySkillPanelKey = panelKey

        val state = engineManager.overlayState.value
        var myIdx = state.myCurrentIdx
        var current = state.my.getOrNull(myIdx) ?: return
        // ── 串宠防线（B37 前置 · 2026-11-03；与协议池闸同规则，补齐 OCR 路径缺口）──
        // 实机（ADR-259 三B-1）：回合 10 面板显示别家宠技能面。根因 = 引擎镜像
        // current_idx 滞后于协议换人时，新出战宠的 OCR 技能被写进旧宠的脸。
        // 判据（与协议池闸同源，改阈值须与桌面同步）：OCR 名字 ≥2 不在目标宠学习面
        // ⇒ 判串宠；并在 roster 内找「学习面覆盖最多」的宠作为正确写入目标
        //（把脸写到正确的宠上 = 修「不跟随」的脸层）。无候选覆盖 ⇒ 整批拒写。
        run {
            val names = slots.map { it.second }.filter { it.isNotBlank() }.distinct()
            if (names.size >= 2 && current.formId.isNotBlank()) {
                val learnset = runCatching { petRepository.skillsForForm(current.formId) }
                    .getOrNull()?.map { it.name }.orEmpty()
                val outside = if (learnset.isEmpty()) 0 else names.count { n ->
                    learnset.none { l -> sameSkillName(l, n) }
                }
                if (outside >= 2) {
                    // 在 roster 内找覆盖最多的宠（允许 1 个 OCR 误读）。
                    var bestIdx = -1
                    var bestCover = -1
                    state.my.forEachIndexed { idx, pet ->
                        if (idx == myIdx || pet.formId.isBlank()) return@forEachIndexed
                        val ls = runCatching { petRepository.skillsForForm(pet.formId) }
                            .getOrNull()?.map { it.name }.orEmpty()
                        if (ls.isEmpty()) return@forEachIndexed
                        val cover = names.count { n -> ls.any { l -> sameSkillName(l, n) } }
                        if (cover > bestCover) {
                            bestCover = cover
                            bestIdx = idx
                        }
                    }
                    if (bestIdx >= 0 && bestCover >= names.size - 1) {
                        android.util.Log.w(
                            "LoyFloating",
                            "串宠纠偏: OCR 技能面 $outside/${names.size} 项不在" +
                                "${current.displayLabel} 学习面 ⇒ 写入目标改为 #$bestIdx" +
                                "（${state.my.getOrNull(bestIdx)?.displayLabel}，覆盖 $bestCover/${names.size}）",
                        )
                        myIdx = bestIdx
                        current = state.my[bestIdx]
                    } else {
                        android.util.Log.w(
                            "LoyFloating",
                            "串宠拒写: OCR 技能面 $outside/${names.size} 项不在" +
                                "${current.displayLabel} 学习面，且无覆盖更好的候选 ⇒ 整批拒写",
                        )
                        return
                    }
                }
            }
        }
        val slotNames = current.skills.map { it.name }
        for ((panelIdx, name) in slots) {
            val displayed = mySkillPanelDamage(result, panelIdx)
            val matched = matchSkillSlot(slotNames, name)
            if (matched >= 0) {
                markSlotConfirmed(0, myIdx, matched)
                applyDisplayedDamageToSlot(myIdx, matched, displayed)
            } else {
                // 面板槽位对齐优先：目标 = 面板槽位（若未确认），否则首个未确认槽
                val confirmed = confirmedSkillSlots.getOrPut("0:$myIdx") { mutableSetOf() }
                val targetSlot = if (panelIdx < current.skills.size && panelIdx !in confirmed) {
                    panelIdx
                } else {
                    (0 until current.skills.size).firstOrNull { it !in confirmed } ?: continue
                }
                reconcileIntoSlot(0, myIdx, targetSlot, name)
                applyDisplayedDamageToSlot(myIdx, targetSlot, displayed)
            }
        }
    }

    /**
     * 我方技能面板槽位清单（0-based 槽序 → 技能名），与 [mySkillPanelNames] 同源前缀。
     *
     * 返回 0-based 槽序（区域槽号 n → n-1），供取屏显伤害 `skill_N_damage` 与引擎技能槽
     * 对齐（[mySkillPanelNames] 因过滤空白而压缩了索引，不能直接用作槽号）。
     */
    private fun mySkillPanelSlots(
        scene: String,
        regionTexts: Map<String, String>,
    ): List<Pair<Int, String>> {
        val prefix = if (scene == "battle_7skills") "battle7_skill_" else "skill_"
        val max = if (scene == "battle_7skills") 7 else 4
        return (1..max).mapNotNull { n ->
            regionTexts["$prefix${n}_name"]?.takeIf { it.isNotBlank() }?.let { (n - 1) to it }
        }
    }

    /**
     * 取面板槽位的屏显单次伤害数字（值①数据源）。
     *
     * 实际实现效果：读 [LineupRecognitionViewModel.RecognitionResult.digitValues]
     * （BattleCD 数字模板匹配产物，键与技能名同前缀：`skill_1_damage` /
     * `battle7_skill_1_damage`，值为数字串如 "379"）。
     *
     * @param panelIdx 0-based 面板槽序（区域槽号 - 1）
     */
    private fun mySkillPanelDamage(
        result: LineupRecognitionViewModel.RecognitionResult,
        panelIdx: Int,
    ): String? {
        val prefix = if (result.sceneType == "battle_7skills") "battle7_skill_" else "skill_"
        return result.digitValues["$prefix${panelIdx + 1}_damage"]
    }

    /**
     * 屏显单次伤害 → 值①（最可能实际伤害百分比）写入引擎快照（D1/§4.1）。
     *
     * 换算落 Rust（L1-018）：[FloatingBattleEngineManager.resolveDisplayedDamage] =
     * 屏显单次伤害 × 引擎连击数 ÷ 受击方当前精灵 max_hp；Kotlin 侧不参与乘算。
     * 数字缺失 / 解析失败 / 状态或防御类技能（Rust 返回 null）时静默跳过——
     * 浮窗该行显示 `—`，不报错。
     */
    private suspend fun applyDisplayedDamageToSlot(
        petIdx: Int,
        slotIdx: Int,
        displayedText: String?,
    ) {
        val displayedSingle = displayedText?.trim()?.toIntOrNull() ?: return
        if (displayedSingle <= 0) return
        val pct = engineManager.resolveDisplayedDamage(0, slotIdx, displayedSingle) ?: return
        engineManager.setDisplayedDamagePercent(0, petIdx, slotIdx, pct)
    }

    /** 技能库反查并回写指定槽位（[reconcileSkillSlot] 的定槽版本）。 */
    private suspend fun reconcileIntoSlot(sideIdx: Int, petIdx: Int, slotIdx: Int, skillName: String) {
        val pet = engineManager.overlayState.value
            .let { if (sideIdx == 0) it.my else it.enemy }.getOrNull(petIdx) ?: return
        val formId = pet.formId.takeIf { it.isNotBlank() } ?: return
        try {
            val candidates = withContext(kotlinx.coroutines.Dispatchers.IO) {
                petRepository.skillsForForm(formId)
            }
            val skill = candidates.firstOrNull { editDistanceLe1(it.name, skillName) }
                ?: candidates.firstOrNull { it.name.contains(skillName) || skillName.contains(it.name) }
                ?: return
            if (engineManager.replaceRuntimeSkill(sideIdx, petIdx, slotIdx, skill)) {
                markSlotConfirmed(sideIdx, petIdx, slotIdx)
            }
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "面板技能回写失败: ${e.message}")
        }
    }

    /**
     * 敌方当前出战精灵的横幅实测技能（时序去重；置顶展示 + 「实战」标记）。
     * 数据源 = 对局会话累积的 bannerEvents（UseSkill · 敌方侧 · 精灵名匹配当前出战）。
     */
    private fun buildEnemyObservedSkills(state: OverlayState): List<String> {
        val enemyPet = state.enemy.getOrNull(state.enemyCurrentIdx) ?: return emptyList()
        // 匹配名集合：图鉴名 + 昵称（G3 2026-09-04：OverlayPet.label 不再回退 displayName，
        // 横幅事件 PetRef.label 仍昵称优先 → 此处显式双名兜底，防实测技能漏配）
        val petMatchNames = listOfNotNull(
            enemyPet.name.takeIf { it.isNotBlank() },
            enemyPet.displayName?.takeIf { it.isNotBlank() },
        )
        val events = lineupRecognitionViewModel.battleSession.bannerEvents
        return events.filterIsInstance<BattleBannerParserContract.UseSkill>()
            .filter { it.side == BattleBannerParserContract.Side.ENEMY }
            .mapNotNull { e ->
                val petLabel = e.pet?.label
                // 横幅精灵名未识别（null）时也计入（当前出战默认）
                if (petLabel == null || petMatchNames.any { editDistanceLe1(it, petLabel) }) {
                    e.skillName
                } else {
                    null
                }
            }
            .distinct()
    }

    /**
     * 编辑距离 ≤1 判定（O(n) 双指针；用于 OCR 错字容错，与横幅解析精灵名容错同档）。
     */
    private fun editDistanceLe1(a: String, b: String): Boolean {
        if (a == b) return true
        if (kotlin.math.abs(a.length - b.length) > 1) return false
        var i = 0
        var j = 0
        var diff = false
        while (i < a.length && j < b.length) {
            if (a[i] == b[j]) { i++; j++; continue }
            if (diff) return false
            diff = true
            if (a.length == b.length) { i++; j++ } else if (a.length > b.length) i++ else j++
        }
        return true
    }

    /**
     * 暂停恢复：该侧阵亡强换，从 Switch 横幅事件取替换精灵索引 → `complete_switch`。
     *
     * - 精灵名未匹配该侧队伍 / 索引不在引擎存活替补集（[aliveIndices]）内 → 返回 null（不推进，等待下一帧）。
     * - 进化方向 / 夺目技能重选等稀有暂停语义暂不支持自动恢复（[TODO-评估]，避免错误指令）。
     */
    private fun inferRecoveryAction(
        event: BattleBannerParserContract.BattleEvent,
        aliveIndices: List<Int>,
    ): String? {
        if (event !is BattleBannerParserContract.Switch) return null
        val targetName = event.pet?.label ?: return null
        val isMy = event.side == BattleBannerParserContract.Side.MY
        val sidePets = if (isMy) engineManager.overlayState.value.my else engineManager.overlayState.value.enemy
        val petIdx = sidePets.indexOfFirst { it.name == targetName || it.displayName == targetName }
        if (petIdx < 0 || petIdx !in aliveIndices) {
            android.util.Log.w(
                "LoyFloating",
                "自动引擎：强换目标「$targetName」未匹配或不在存活替补($aliveIndices)",
            )
            return null
        }
        return """{"type":"complete_switch","pet_index":$petIdx}"""
    }

    /** 横幅侧别的中文标签（日志用）。 */
    private fun sideLabel(side: BattleBannerParserContract.Side): String =
        if (side == BattleBannerParserContract.Side.MY) "我方" else "敌方"

    /**
     * 自动模式首发索引：识别到「当前出战」精灵（hpPercent 非空）的槽位；识别失败回退 0。
     * 依据：第一回合上场的精灵即双方首发（D4 用户决策，无需选首发交互）。
     */
    private fun autoStarterIndex(pets: List<LineupRecognitionViewModel.RecognizedPet>): Int {
        val idx = pets.indexOfFirst { it.hpPercent != null }
        return if (idx >= 0) idx else 0
    }

    /**
     * 协议出战位 → 引擎首发下标（0..5）；未观测返回 `null`。
     *
     * **实际实现效果**：读采集探针的 `myActiveSlot` / `enemyActiveSlot`（1..6，由 0x1316/0x131a
     * 的 `on_field` 落到 FFI `active_slots`）；命中 1..6 才转 0-based，否则 `null` 让调用方
     * 回落视觉首发（[autoStarterIndex]）。
     *
     * 2026-11-04（ADR-264 D8 多端收敛）：协议出战位是「真在场上」的协议确证，播种用它避免
     * 「视觉首帧错位导致引擎首回合整体偏移」（桌面 `da56981bf` 同口径）。协议未到不猜。
     */
    private fun protocolStarterIndex(side: String): Int? {
        val probe = com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value
        val slot = if (side == "my") probe.myActiveSlot else probe.enemyActiveSlot
        return slot.takeIf { it in 1..6 }?.minus(1)
    }

    /**
     * 展示层校正（实施规范 v1 §5.2 混合校正·快照级先做）：识别到的 HP/存活覆盖引擎快照展示值。
     *
     * 引擎为模拟器，HP 可能随漏帧/识别精度逐渐偏离实况；识别结果的 hpPercent 非空时
     * 按索引覆盖对应槽位展示值（未倒下的精灵才覆盖，避免误覆盖阵亡标记）。
     * 引擎内部模拟态保持原样（军师建议输入快照的深度校正为增强项，[TODO-评估] Rust reconcile FFI）。
     */
    private fun correctStateWithRecognition(
        state: OverlayState,
        result: LineupRecognitionViewModel.RecognitionResult,
    ): OverlayState {
        if (result.myTeam.isEmpty() && result.enemyTeam.isEmpty()) return state
        fun patch(
            sidePets: List<OverlayPet>,
            recPets: List<LineupRecognitionViewModel.RecognizedPet>,
        ): List<OverlayPet> = sidePets.mapIndexed { i, pet ->
            val rec = recPets.getOrNull(i)
            if (rec != null && !pet.fainted) {
                val recHp = rec.hpPercent  // 用局部变量辅助智能转型（跨模块公共属性无法 smart cast）
                if (recHp != null) {
                    val correctedHp = if (pet.maxHp > 0) {
                        (pet.maxHp * recHp / 100.0).toInt().coerceIn(0, pet.maxHp)
                    } else {
                        0
                    }
                    pet.copy(
                        hp = correctedHp,
                        hpPercent = recHp,
                        displayName = rec.displayName ?: pet.displayName,
                    )
                } else {
                    pet.copy(displayName = rec.displayName ?: pet.displayName)
                }
            } else {
                pet
            }
        }
        return state.copy(
            my = patch(state.my, result.myTeam),
            enemy = patch(state.enemy, result.enemyTeam),
        )
    }

    /** 结束自动引擎会话并复位去重状态（结算 / 切手动 / 服务断开时调用）。 */
    private fun resetAutoEngine() {
        engineManager.endEngine()
        floatingService?.setEngineActive(false)
        autoEngineStarted = false
        autoLastMyBanner = null
        autoLastEnemyBanner = null
        clearTurnBuffer()
        autoAdvanceFailCount = 0
        confirmedSkillSlots.clear()
        // ADR-459 D4/P0-3：技能面接受账与协议签名**按局隔离**——旧实现从不清
        // `acceptedSkillFaces` / `lastProtocolSkillSignature`，同队重开一局时同签名直接
        // return（新引擎会话仍是推测面，整局不写回）；跨局已接受面还会压住新局候选。
        acceptedSkillFaces.clear()
        acceptedSkillFaceNames.clear()
        pendingSkillFaces.clear()
        lastProtocolSkillSignature = null
        lastSkillFaceWriteAtMs = 0
        engineManager.setSkillFaceStale(false)
        lastMySkillPanelKey = null
        // P0-1（2026-09-04）：占位/错位/降级状态随会话复位（新对局从干净状态开始）
        selectionPhaseFrames = 0
        placeholderAdvanceCount = 0
        mismatchStreak = 0
        mismatchRecoverStreak = 0
        battleDegraded = false
        // ADR-244（B26）：补位窗口随会话复位（新对局不得继承上一局的候选）。
        forcedSwitchCache = null
        // 在飞守卫随会话复位（正常由推进协程 finally 自清，此处兜底会话中断路径）
        turnAdvanceInFlight = false
        // G4（2026-09-04）：大师以下增量匹配状态随引擎会话复位
        incrementalEnemyPets.clear()
        latestEnemyConfigs = emptyMap()
        // v1.1 §4.3-A/C：会话级纠正阵容与上传闸门统一释放（对局结束闲时上传）
        releaseMatchSessionState()
        // 阵容代入标签随对局复位（下一局重新匹配/选择）。
        com.loyshowdown.app.capture.ProtocolTeamImport.clear()
        // ⑤（2026-09-17）：会话收尾统一复位浮窗展开态（下一局默认收起，对齐 Windows）
        floatingService?.resetBattleOverlayTabs()
        android.util.Log.i("LoyFloating", "自动引擎已复位")
    }

    /**
     * 对局收尾统一释放（v1.1 §4.3-A/C · 2026-09-08）：
     * - 清会话级纠正阵容（只对当前对局有效，防跨局复用旧纠正）；
     * - 上传闸门复位为 false（对局中抑制结束）并闲时 flush 一次——若队列有积压
     *   （纠正样本）且门禁开启即发送；无积压/门禁关则静默幂等。
     * 调用点：resetAutoEngine / 手动结束（onEndBattleRequested）/ 手动引擎回合结束 /
     * uiState 检测到 battle_result 收尾。
     */
    override fun releaseMatchSessionState() {
        correctedMyTeam = null
        correctedMyConfigs = emptyMap()
        correctedEnemyTeam = null
        // 悬浮助手 §5.3：识别候选白名单只对本局有效，随会话释放清空（空 = Rust 回退全量匹配）。
        recognitionService.setRecognitionWhitelist("", "")
        sampleContributor.uploadSuppressed = false
        lifecycleScope.launch { runCatching { sampleContributor.tryFlushNow() } }
        // 对局结束闲时顺带做一次远端模板检查（ADR-013 S1-1；节流在 Updater 内部，命中静默落盘）。
        lifecycleScope.launch { runCatching { remoteTemplateUpdater.checkAndApply() } }
        // 图鉴种子数据包热更（ADR-116；同触发点共用节流，静默落盘下次启动生效）。
        lifecycleScope.launch { runCatching { dataPackageUpdater.checkAndApply() } }
        // wiki 培养参考单文件热更（ADR-207；落盘后索引 invalidate，下次取数即生效）。
        lifecycleScope.launch { runCatching { trainingReferenceUpdater.checkAndApply() } }
    }

    /**
     * 构造并下传本局识别候选白名单（悬浮助手 §5.3，修「混入本局未上场精灵」现象③）。
     *
     * 真值来源（**绝不含识别产物**，否则等于「用识别结果约束识别」的循环）：
     * - 我方：[correctedMyTeam]（面板确认产物，r8.6 起为真值源）> [savedMyPets]（已保存出战队伍）；
     * - 敌方：[correctedEnemyTeam]（面板纠正）。
     * 两侧皆空 → 下传空串，Rust 侧该分区回退全量匹配（向后兼容）。
     *
     * 匹配键为 `(pet_name, form_name)`：我方旧路径（resolveSavedMyTeam）/ 面板载荷均已填
     * formName；未填时取 `displayName`。空白名槽位（随机/空位）跳过。
     *
     * 全内存写入（无 IO），可在主线程直接调用；Rust 侧为进程内全局态，对后继所有识别帧生效。
     *
     * ✅ 符合 L1-012 / L1-018
     */
    private fun pushRecognitionWhitelist(
        savedMyPets: List<LineupRecognitionViewModel.RecognizedPet>?,
    ) {
        // r8.6：面板确认产物优先（用户已确认的阵容 = 本局最可信真值），其次已保存出战队伍。
        val myPets = correctedMyTeam ?: savedMyPets.orEmpty()
        val ok = recognitionService.setRecognitionWhitelist(
            petsToWhitelistJson(myPets),
            petsToWhitelistJson(correctedEnemyTeam.orEmpty()),
        )
        android.util.Log.i(
            "LoyFloating",
            "本局候选白名单下传: ok=$ok 我方真值=${myPets.count { it.name.isNotBlank() }} " +
                "敌方真值=${correctedEnemyTeam.orEmpty().count { it.name.isNotBlank() }}",
        )
    }

    /** `(petName, formName)` 二元组列表 → JSON 数组字符串（空白名槽位跳过；空列表返回 `[]`）。 */
    private fun petsToWhitelistJson(
        pets: List<LineupRecognitionViewModel.RecognizedPet>,
    ): String {
        val arr = org.json.JSONArray()
        for (p in pets) {
            if (p.name.isBlank()) continue
            arr.put(
                org.json.JSONArray()
                    .put(p.name)
                    .put(p.formName.ifBlank { p.displayName ?: "" }),
            )
        }
        return arr.toString()
    }

    /**
     * 引擎开局失败用户提示（v1.2 诊断强化，2026-09-08）。
     *
     * 失败原因取自 [FloatingBattleEngineManager.lastStartError]（空队伍防御/异常可读文案）；
     * 悬浮助手激活时以 BriefNote 弹出并引导「识别不足 → 回首发界面纠正/补全后再开始」，
     * 使「识别错误（formId 空白）→ 引擎整链为空」的传导在用户侧可见、可操作。
     * 自动路径失败会在后续稳定帧重试，同文案 4s 防抖由 BriefNote 服务端处理，不会刷屏。
     */
    private fun notifyEngineStartFailed(where: String) {
        // L4.5（同类扫描，CORR-UI-026）：引擎原始异常串只进日志，**不上屏**。
        // 旧实现把 `lastStartError` 截断 80 字直接弹气泡（`UnsatisfiedLinkError` 之类），
        // 用户看不懂也不知道该做什么；气泡只留动作指引。
        val raw = engineManager.lastStartError?.takeIf { it.isNotBlank() }
        android.util.Log.w("LoyFloating", "引擎开局失败($where)：${raw ?: "(无原因)"}")
        if (isAssistantActivated) {
            floatingService?.showBriefNote(
                getString(R.string.overlay_engine_start_failed_note),
            )
        }
    }

    /** 队伍自动同步节流点（毫秒；onResume 频繁触发时避免打服务器）。 */
    private var lastTeamSyncAttemptMs = 0L

    /**
     * 队伍自动同步的**进程级协程作用域**（SupervisorJob）：不能用 lifecycleScope——
     * 用户切走/旋转销毁 Activity 会把同步拦腰取消（实机 2026-10-24：只有「开始自动同步」
     * 没有「完成」，切到别的 App 后整次同步丢失）。同步是后台行为，必须能跨页面跑完。
     */
    private val teamSyncScope = kotlinx.coroutines.CoroutineScope(
        kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO,
    )

    /**
     * 队伍自动同步触发（ADR-186）：启动 / 回前台 / 阵容库为空时拉云端合并。
     *
     * 语义：**静默、可失败**（未登录 / 网络失败只留日志，脏标记保留待下次），
     * 绝不阻塞 UI；用户无需任何按钮（同步入口已从 UI 移除）。
     */
    /** 精灵配置自动同步节流点（毫秒）。 */
    private var lastPetBuildSyncAttemptMs = 0L

    /**
     * 精灵配置自动同步触发（ADR-186 v1.1）：启动/回前台各拉一次合并，页面进入与保存另有触发。
     * 同样用进程级协程（切走不中断），失败静默保留脏标记。
     */
    private fun triggerPetBuildAutoSync(reason: String, minIntervalMs: Long = 60_000L) {
        val now = System.currentTimeMillis()
        if (now - lastPetBuildSyncAttemptMs < minIntervalMs) return
        lastPetBuildSyncAttemptMs = now
        teamSyncScope.launch {
            runCatching {
                EntryPointAccessors.fromApplication(
                    applicationContext,
                    ActivityEntryPoint::class.java,
                ).petBuildSyncRepository().syncNow()
            }.onFailure {
                android.util.Log.w("LoyFloating", "精灵配置自动同步失败($reason，下次重试): ${it.message}")
            }
        }
    }

    private fun triggerTeamAutoSync(reason: String, minIntervalMs: Long = 60_000L) {
        val now = System.currentTimeMillis()
        if (now - lastTeamSyncAttemptMs < minIntervalMs) return
        lastTeamSyncAttemptMs = now
        teamSyncScope.launch {
            runCatching {
                EntryPointAccessors.fromApplication(
                    applicationContext,
                    ActivityEntryPoint::class.java,
                ).teamSyncRepository().syncNow()
            }.onFailure {
                android.util.Log.w("LoyFloating", "队伍自动同步失败($reason，下次重试): ${it.message}")
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // ADR-385（2026-11-22）：发布版主界面 = 打包 Web 壳；旧 native UI 仅 debug/探针可达。
        // 深链在此映射为 Web 路由，发布版任何入口都不再进入旧 UI。
        // 2026-11-26 修正：**harvest 变体也必须走 Web 壳**——它装在同名包上（release 签名）做
        // 观战采集，若继承 debug 行为进旧 native UI，会把这台日常用机上的 App 整体退回旧版
        //（实测故障：install -r harvest 包后打开 App 是旧纯原生首页）。
        if (!BuildConfig.DEBUG || BuildConfig.BUILD_TYPE == "harvest") {
            val route = DeepLinkParser.resolve(intent)
            val webPath = when {
                route == null -> "/"
                route.startsWith("article_detail/") ->
                    "/articles/" + route.removePrefix("article_detail/")
                route.startsWith("plaza_pet_build/") ->
                    "/builds/" + route.removePrefix("plaza_pet_build/")
                route.startsWith("pets/") ->
                    "/pets/" + route.removePrefix("pets/")
                route.startsWith("lineup_scan_result?code=") ->
                    "/teams/scan?shareData=" + route.removePrefix("lineup_scan_result?code=")
                else -> "/"
            }
            startActivity(WebShellActivity.createBundledIntent(this, webPath))
            finish()
            return
        }
        enableEdgeToEdge()
        // 段位徽章取图链路（2026-11-03）：截屏服务（MediaProjection）优先，
        // 无障碍截图兜底。注册一次即可，两条载荷链（Activity / FloatingBallService）
        // 共用 TierBadgeProbe 的缓存。
        runCatching {
            val ep = EntryPointAccessors.fromApplication(
                applicationContext, ActivityEntryPoint::class.java,
            )
            com.loyshowdown.app.overlay.TierBadgeProbe.screenshotProvider = {
                ep.screenshotService().captureScreenshot()
                    ?: runCatching {
                        com.loyshowdown.app.service.ProtocolAvatarTruthCapture.takeScreenshot(2_000L)
                    }.getOrNull()
            }
        }.onFailure { android.util.Log.w("LoyFloating", "段位取图链路注册失败: ${it.message}") }
        // 技能名候选上报（2026-11-04，CORR-BATTLE-051 ①）：面板行内改名「证据校验通过」后
        // 上报服务端 → 聚合达标并入 skill_id_alias.json（单文件热更）⇒ 全体客户端自愈。
        // 只在 evidence tier 触发（见 ProtocolCaptureProbe.applySkillNameCorrection 闸）。
        runCatching {
            val ep = EntryPointAccessors.fromApplication(
                applicationContext, ActivityEntryPoint::class.java,
            )
            ProtocolCaptureProbe.skillNameCandidateUploader = { skillId, name, _ ->
                val token = ep.authRepository().getAccessTokenValue()
                if (!token.isNullOrBlank()) {
                    com.loyshowdown.app.service.SkillNameCandidateReporter.report(
                        token = token,
                        skillId = skillId,
                        name = name,
                    )
                }
            }
        }.onFailure { android.util.Log.w("LoyFloating", "技能名上报链路注册失败: ${it.message}") }
        // 队伍/精灵配置跨端同步（ADR-186）：冷启动即拉取合并（未登录内部直接跳过）。
        triggerTeamAutoSync("onCreate", minIntervalMs = 0L)
        triggerPetBuildAutoSync("onCreate", minIntervalMs = 0L)
        // P2-5：冷启动深链解析（热启动由 onNewIntent 覆盖该字段）。
        // 2026-10-26：通知栏卡片「去准备」经额外 extra 直达完整权限检查页。
        initialDeepLinkRoute = if (intent.getBooleanExtra(EXTRA_OPEN_ASSISTANT_PERMISSIONS, false)) {
            "floating_battle_test"
        } else {
            DeepLinkParser.resolve(intent)
        }
        assistantNotificationCardManager.start()

        // ADR-067：API 26~32 语言切换后手动重建（33+ 系统自动重建，不发事件）。
        // 单 Activity 架构（manifest 仅本 activity），挂此处即可覆盖全部页面。
        lifecycleScope.launch {
            LanguageManager.recreateEvents.collect {
                recreate()
            }
        }

        setContent {
            // 术语环境供给（2026-09-14 · p3-2b）：术语表（218 条 seed 静态数据）在组合根
            // 加载一次，经 LocalTerms 下发给全应用的术语富文本渲染点，供技能 / 精灵描述中的
            // `<desc_id=N>名词</>` 标记解析为可点击名词（8 处渲染点零签名改动）。
            // 置于 Activity 组合根（而非 LoyShowdownApp 内部）：LoyShowdownApp 是 NavHost
            // 唯一宿主，两者作用域等价，放此处可避免改动根文件大段缩进。
            // 加载完成前 terms 为空表 → 术语弱化不可点击（优雅降级，不崩溃）。
            val termsViewModel: TermsProviderViewModel = hiltViewModel()
            val terms by termsViewModel.terms.collectAsStateWithLifecycle()

            CompositionLocalProvider(LocalTerms provides terms) {
                LoyShowdownApp(
                    lineupRecognitionViewModel = lineupRecognitionViewModel,
                    battleAssistantViewModel = battleAssistantViewModel,
                    initialDeepLinkRoute = initialDeepLinkRoute,
                )
            }

            // 无障碍截屏引导（2026-08-27；2026-10-26 口径更新）：HyperOS 覆盖安装会静默
            // 撤销无障碍服务开关（设置页可能仍显示开启，实际 enabled_accessibility_services
            // 已移除本应用）。无障碍是唯一截图后端，不再回落 MediaProjection；
            // 用户可选择去开启，或「暂不开启（仅协议）」继续用协议真值。
            if (showA11yGuide) {
                AlertDialog(
                    onDismissRequest = { showA11yGuide = false },
                    title = { Text(stringResource(R.string.a11y_guide_title)) },
                    text = {
                        Text(stringResource(R.string.a11y_guide_message))
                    },
                    confirmButton = {
                        TextButton(
                            onClick = {
                                showA11yGuide = false
                                openA11ySettings()
                            }
                        ) { Text(stringResource(R.string.a11y_guide_confirm)) }
                    },
                    dismissButton = {
                        TextButton(
                            onClick = { showA11yGuide = false }
                        ) { Text(stringResource(R.string.a11y_guide_dismiss)) }
                    },
                )
            }
        }

        // 自动记录引擎驱动接线（实施规范 v1 §5.1，2026-08-26）：
        // 识别 VM 稳定对局帧 → 自动开局 / 推进引擎（内部自判悬浮助手激活态，2026-08-31 统一模式）
        lineupRecognitionViewModel.onAutoStableFrame = { result, scene, frameEvents ->
            driveAutoEngine(result, scene, frameEvents)
        }

        // Debug overlay 刷新接线（2026-08-28）：识别完成后通知 service 刷新 overlay
        lineupRecognitionViewModel.onDebugOverlayInvalidate = {
            floatingService?.invalidateDebugOverlay()
        }

        // 样本管线调度（ADR-028）：启动即补传积压队列，随后按远端间隔周期 flush。
        // 双重门禁（本地开关 × 远端总开关）在 SampleContributor 内部判断，全关时静默跳过。
        lifecycleScope.launch {
            try {
                sampleContributor.tryFlushNow()
            } catch (e: Exception) {
                android.util.Log.w("SampleContributor", "启动补传失败: ${e.message}")
            }
            sampleContributor.runPeriodicFlush()
        }

        // 登录成功即补传真值（与 VPN 无关）：用户常在对局后才重新登录，
        // 启动时那次 tryFlushNow 早于登录 → 不补触发就会一直「待传 1」。
        lifecycleScope.launch {
            authRepository.sessionFlow.collect { session ->
                if (session != null) {
                    runCatching { sampleContributor.flushAvatarTruth() }
                        .onFailure {
                            android.util.Log.w(
                                "SampleContributor",
                                "登录后真值补传失败: ${it.message}",
                            )
                        }
                }
            }
        }

        // 远端模板热更检查（ADR-013 S1-1）：静默容错，节流 12h；命中更新时 BriefNote 引导重启。
        lifecycleScope.launch {
            runCatching { remoteTemplateUpdater.checkAndApply() }
                .onSuccess { if (it.applied) floatingService?.showBriefNote("识别模板已更新，重启后生效") }
        }

        // 图鉴种子数据包热更检查（ADR-116）：静默容错，节流 12h；命中更新时 BriefNote 引导重启。
        lifecycleScope.launch {
            runCatching { dataPackageUpdater.checkAndApply() }
                .onSuccess { if (it.applied) floatingService?.showBriefNote("图鉴数据已更新，重启后生效") }
        }

        // wiki 培养参考热更检查（ADR-207）：静默容错，节流 24h；索引已 invalidate，**无需重启**。
        lifecycleScope.launch { runCatching { trainingReferenceUpdater.checkAndApply() } }

        // 每日登录领币（2026-08-25 接线：对齐 Flutter dailyLoginCoinsProvider）：
        // 登录态建立（显式登录 / 注册 / 冷启动会话恢复）→ POST /social/coins/daily-login。
        // 服务端幂等：当日首次 awarded=5 并弹「洛奕币 +5」轻提示；重复 awarded=0 静默。
        // 未登录 / 网络失败静默（不打扰，下次登录自动重试）。
        lifecycleScope.launch {
            authRepository.sessionFlow.collect { session ->
                if (session == null) return@collect
                try {
                    val token = authRepository.getAccessTokenValue() ?: return@collect
                    val resp = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        socialRepository.claimDailyLoginCoins(token)
                    }
                    val awarded = resp.get("awarded")?.takeIf { !it.isJsonNull }?.asInt ?: 0
                    if (awarded > 0) CoinTip.earn(this@MainActivity, awarded)
                } catch (e: Exception) {
                    // 当日已领 / 网络失败：静默（幂等端点不报错，仅记录日志）。
                    android.util.Log.d("DailyLoginCoin", "每日登录领币跳过: ${e.message}")
                }
            }
        }

        // ── ADR-298 批1：协议 collector ①自动开局 ②新局边界+结算收场 ③协议真值驱动
        // 已整体迁入 BattleSessionState（进程级作用域，随悬浮球服务终止）——Activity 销毁
        // 不再中断战斗会话（2026-11-07 实机：面板冻结 turn=12 vs 协议 turn=24 事故）。
        // 幂等：重建/重开只换 host 引用，不重复 collect。
        com.loyshowdown.app.overlay.BattleSessionState.ensureStarted(this)

        // 悬浮窗内容驱动（2026-08-23 打通「补全真实系统悬浮窗」链路）：
        // 对局会话进入进行中（STARTER_SELECT/BATTLE/RESULT）→ 显示战斗浮窗并推送实时快照；
        // 会话结束/空闲（IDLE/ENDED）→ 隐藏浮窗。识别结果每次更新都会驱动一次。
        // 额外：识别到 starter_select 场景时 → 展示首发选择面板（含队伍匹配结果）。
        lifecycleScope.launch {
            lineupRecognitionViewModel.uiState.collect { state ->
                // 异常防护（2026-08-31）：任一帧处理异常不终止 collector——
                // 否则一次异常会让本 collect 协程永久死亡，此后面板/浮窗全部不再更新
                // （「显示不出来」的潜在根因之一）。每帧独立捕获，错误不扩散到后续帧。
                try {
                val service = floatingService ?: return@collect
                // ADR-183 批1：协议模式判定（探针运行 = 协议真值主导；未开探针才回落视觉链）。
                // 阶段机是可见性的唯一门控——视觉帧只决定「画什么」，不决定「显不显」。
                val protocolCaptureRunning = ProtocolCaptureProbe.state.value.running
                val protocolPhase = ProtocolSessionPhase.state.value
                // 协议技能池 → 引擎（幂等；引擎未活跃时下一帧重试）
                runCatching {
                    applyProtocolSkillPools(ProtocolCaptureProbe.state.value.skillPools)
                }
                // 白色战斗浮窗在 starter_select 阶段让位（2026-08-27 用户反馈双框矛盾）：
                // 首发确认由黑色 LineupSelectionPanel 承载（含同一份识别结果 + 队伍匹配 +
                // 可编辑槽位），两框同显时内容源不同步、看起来像「识别出两个不同结果」。
                // 战斗/结算场景白色浮窗照常显示。
                val isStarterSelectPhase = state.result?.sceneType == "starter_select"
                val inBattle = lineupRecognitionViewModel.battleSession.inBattle
                // 对局态同步给服务：对局中点球一律弹「结束对局」确认（2026-08-30 用户拍板）。
                // 悬浮助手激活门控（2026-08-31）：未激活时 inBattleHint 保持 false，
                // 点悬浮球走截图识别流程（而非弹结束确认），确保「开启只能由主动点击」。
                if (isAssistantActivated) {
                    service.inBattleHint = inBattle
                } else {
                    service.inBattleHint = false
                }
                // 当帧驱动显示浮窗（2026-08-30 用户方案）：仅当本帧识别到战场
                // （battle_4skills / battle_7skills，即「60级」锚在场）才显示；其余场景
                // （结算 battle_result、主界面 unknown、首发、过渡动画）立即隐藏。
                // 修复「开场乱弹」与「对局结束仍残留」两类问题。inBattle 仅用于点球结束确认。
                //
                // 横幅帧隐窗（2026-08-30 用户新方案）：对局回合推进依赖「横幅（含阵亡横幅）+
                // 首次技能显示帧 + 结算界面」。旧方案以「技能面板出现/消失」驱动显隐，但操作期
                // 并不总在技能面板（还可能换人/共鸣魔法/精灵刚上场），且技能界面在一回合内可能
                // 多次闪现，加上识别有滞后 → 横幅时有时无。改为：战斗场景中识别到横幅（任一
                // 横幅区域 OCR 非空）→ 隐藏浮窗；非横幅的对战帧（技能面板/换人/共鸣魔法等
                // 操作期）保持显示。
                val scene = state.result?.sceneType
                val isBattleFrame = scene == "battle_4skills" || scene == "battle_7skills"
                val isBannerFrame = isBattleBannerFrame(state.result)
                // 战斗浮窗门控诊断（2026-08-31）：打印三个门控条件实时值，定位「战斗浮窗不显示」根因。
                android.util.Log.w(
                    "LoyFloating",
                    "浮窗门控: scene=$scene isBattleFrame=$isBattleFrame " +
                        "isBannerFrame=$isBannerFrame isAssistantActivated=$isAssistantActivated " +
                        "inBattle=${lineupRecognitionViewModel.battleSession.inBattle}",
                )
                // 悬浮助手激活门控（2026-08-31）：仅在用户主动点击悬浮球后才展示战斗浮窗；
                // 未激活时（含自动识别模式检测到对战场景）不弹窗，防止无用户意图即自动弹出。
                // 2026-10-22 用户口径（CORR-UI-009）：**对局中不再因横幅帧隐藏浮窗**——
                // 横幅只是回合内的短暂画面，旧门控会让面板频繁闪退；面板是否遮挡由用户
                // 自己拖动/收起（半透明），切出游戏才隐藏（onGameForegroundLeft）。
                // ADR-183 批1/批3：**可见性 = 阶段机单点门控**。
                // 协议模式：BATTLE 态即显示（意图闸 = 阶段机 `userEntered`——点球即意图；
                // 不依赖视觉激活标记/识别帧）；非协议模式：沿用旧视觉门控（scene 判定）。
                val shouldShowBattleCard = if (protocolCaptureRunning) {
                    (isAssistantActivated || protocolPhase.userEntered) &&
                        protocolPhase.phase == ProtocolSessionState.BATTLE
                } else {
                    isAssistantActivated && isBattleFrame
                }
                if (shouldShowBattleCard) {
                    // 军师补触发（2026-09-03 连锁修复）：技能面板帧保证军师 tab 有本回合
                    // 建议——此前军师只在引擎推进成功后重启，推进卡住 → 军师永无新版。
                    // 内部有「同回合在途/最新」守卫，逐帧调用不会打爆 CPU。
                    // P0-1 降级守卫（2026-09-04）：降级后停军师/预推（防误导），浮窗已显角标。
                    if (!battleDegraded) engineManager.ensureAdvisorFresh()
                    service.showBattleOverlay(currentOverlayState())
                } else {
                    service.hideBattleOverlay()
                }
                // 结算场景自动清除激活标记并停止跟踪轮询（结束条件之一：检测到结算）
                // ADR-183 批1：**协议模式下视觉结算帧不作结束源**（Windows 口径）——
                // 结束只认 0x132c（上方 SETTLE 漏斗）；否则视觉先识别到结算就会提前清会话。
                if (scene == "battle_result" && !protocolCaptureRunning) {
                    isAssistantActivated = false
                    // v1.1 §4.3-C：结算 = 对局收尾 → 清纠正阵容 + 释放上传闸门（闲时 flush）
                    releaseMatchSessionState()
                    // ⑤（2026-09-17）：结算即收尾 → 复位浮窗展开态（手动模式无引擎会话时的收尾出口）
                    service.resetBattleOverlayTabs()
                    // 面板本局复盘复位（2026-08-31）：结算即本局结束，允许下一局重新弹出首发面板。
                    lineupPanelShownForThisSession = false
                    disableAutoTracking()
                }
                // 识别结果被清空（对局收尾 reset，result=null）：同样复位首发面板去重标志。
                if (state.result == null) {
                    lineupPanelShownForThisSession = false
                }

                // ── 首发首帧校准（ADR-032 S2b · 2026-08-30）：实际首发以场上头像
                // 识别为准。手动/自动识别结果统一流经此处——引擎已按临时首发
                // （starter_analysis 建议值）启动且本局未校准时，首个含场上出战
                // 精灵识别的 battle 帧触发校准重启（每局一次，幂等）。
                // ADR-183 批3：协议模式下**不做视觉首发校准**——首发名/形态由 0x132c/0x3bc
                // 协议真值给出，视觉校准会把错名写进引擎（用户口径「协议优先视觉」）。
                val calibResult = state.result
                if (!protocolCaptureRunning && !state.isRecognizing && calibResult != null &&
                    (calibResult.sceneType == "battle_4skills" || calibResult.sceneType == "battle_7skills")
                ) {
                    calibrateStartersWithRecognition(calibResult)
                }

                // 首发选择面板（2026-10-23 定案 · CORR-UI-009）：
                // **探针运行中 ⇒ 视觉首发面板（自动/点击）整体禁用**。
                // 实机教训：用「名单就绪」当门槛会在「视觉先到、0x3bc 后到」的窗口期
                // 让视觉链抢弹「识别中」面板（11:01:51 视觉弹 → 11:01:55 名单才到）。
                // 门槛必须是采集状态而非数据状态；未开探针才回落视觉链保底。
                val result = state.result
                if (result != null && result.sceneType == "starter_select" &&
                    !state.isRecognizing && !lineupPanelShownForThisSession && !protocolCaptureRunning
                ) {
                    // 未开探针：回落旧视觉链整包（保底可用）。
                    lineupPanelShownForThisSession = true
                    service.showLineupPanel(buildLineupPanelPayload(result))
                } else if (!state.isRecognizing && !(result?.sceneType == "starter_select" &&
                    lineupPanelShownForThisSession)
                ) {
                    // 识别失败显式反馈（2026-08-31 用户报告「识别中…后无下文」）：
                    // 识别管线异常被 VM catch 后只写 state.error，此前的兜底分支依赖
                    // hideLineupPanelIfLoading()（大 loading 面板展示中才为 true），而
                    // 2026-08-30 后截图前不再弹大面板 → 兜底永不触发 → 用户无任何反馈。
                    // 这里在 error 非空时直接弹轻提示，让失败原因可见。
                    //
                    // ADR-183 批2（G3）：**协议模式下抑制全部视觉 brief note**——用户口径
                    // 「点球不该弹识别类提示」。仍保留 loading 兜底撤回（静默），
                    // 防极端情况卡住「识别中」浮窗。
                    val loadingCleared = service.hideLineupPanelIfLoading()
                    if (!protocolCaptureRunning) {
                        if (state.error != null) {
                            service.showBriefNote("识别失败：${state.error}")
                        } else if (loadingCleared) {
                            val reason = when {
                                result != null -> "当前画面不是首发选择（${result.sceneType}）"
                                else -> "未识别到对局画面"
                            }
                            service.showBriefNote("未弹出首发面板：$reason")
                        } else if (result != null &&
                            lineupRecognitionViewModel.battleSession.inBattle
                        ) {
                            // 对局中手动/自动识别完成反馈（对齐旧版「战场识别完成」；
                            // BriefNote 服务端 4 秒同文案防抖，状态流重复发射不闪条）
                            service.showBriefNote("战场识别完成")
                        }
                    }
                }
                } catch (e: Exception) {
                    android.util.Log.e("LoyFloating", "悬浮窗驱动帧处理异常: ${e.message}", e)
                }
            }
        }
    }

    // ── 悬浮战斗助手方法 ──────────────────────────────────────

    /** 绑定并启动悬浮服务 */
    /**
     * ADR-297 修复：Activity 重建后**补绑已运行**的悬浮球服务（自愈）。
     *
     * 症状（2026-11-06 实机一局全断）：球还活着、长按能录音，但本 Activity 的
     * `floatingService` 为 null ⇒ 战斗卡门控 / 引擎启动 / 军师建议 / 决策快照 / 结算写历史
     * **整条链路静默关闭**，日志里只有 `战斗卡门控: service=false` 反复打印。
     *
     * 约束（重要）：
     * - 用 `flags = 0`，**不用 BIND_AUTO_CREATE**——只绑已经在跑的服务，绝不因为补绑把
     *   用户关掉的球重新拉起来（ADR-235：用户意图位是单点真相）。
     * - 仍受 [com.loyshowdown.app.data.AssistantPowerStore] 意图位约束，与 onResume 同口径。
     */
    private fun ensureFloatingServiceBound() {
        if (floatingService != null) return
        if (rebindInFlight) return
        if (!com.loyshowdown.app.data.AssistantPowerStore.isEnabled(this)) return
        val running = runCatching {
            EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java)
                .floatingBallController().isRunning(this)
        }.getOrDefault(false)
        if (!running) return
        rebindInFlight = true
        runCatching {
            bindService(Intent(this, FloatingBallService::class.java), serviceConnection, 0)
            android.util.Log.i("LoyFloating", "补绑悬浮服务（Activity 重建后自愈）")
        }.onFailure {
            rebindInFlight = false
            android.util.Log.w("LoyFloating", "补绑悬浮服务失败: ${it.message}")
        }
    }

    private fun bindAndStartService() {
        if (serviceBound) return

        val intent = Intent(this, FloatingBallService::class.java)
        startForegroundService(intent)
        bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
        serviceBound = true
        // 停止按钮回调接管（2026-08-27 修复「停止无效」）：本 Activity 持有 BIND_AUTO_CREATE
        // 绑定，测试页/设置页走 controller.stop 的 stopService 不会销毁服务——统一路由到
        // stopFloatingService（解绑 + stopService + 收尾），悬浮球/浮窗随 onDestroy 移除。
        EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java)
            .floatingBallController().onStopRequested = {
                // ADR-235：这是**用户显式停止**（设置页/测试页按钮）⇒ 写意图位，
                // 否则 START_STICKY 会在进程重启后把助手与采集一起复活。
                com.loyshowdown.app.data.AssistantPowerStore.setEnabled(this, false)
                stopFloatingService()
            }
    }

    /** 停止悬浮服务 */
    private fun stopFloatingService() {
        floatingService?.stopProjection()
        if (serviceBound) {
            try {
                unbindService(serviceConnection)
            } catch (_: Exception) {
            }
            serviceBound = false
        }
        val intent = Intent(this, FloatingBallService::class.java)
        stopService(intent)
        floatingService = null
        // 引擎收尾（2026-08-27）：停止悬浮服务即终止本局全部助手状态，
        // 防止残留引擎会话（Rust 进程级单例）影响下一局。
        if (engineManager.isActive) {
            engineManager.endEngine()
        }
        autoEngineStarted = false
        disableAutoTracking()
        // 2026-11-07 用户报障「showdown 页面关不掉 VPN」：本函数是主页/设置页「停止」的
        // 唯一收口，但旧实现只解绑 + 停球，从不收敛协议采集 ⇒ 球没了、VPN 还在
        // （0.0.0.0/0 仍挂 tun0）。stop() 幂等且不依赖状态位，这里无条件收敛一次。
        ProtocolCaptureProbe.stop(this)
    }

    // ── 持续跟踪开关（2026-08-31 统一自动记录）────────────────────
    // 悬浮助手不再区分手动/自动模式：点击悬浮球开启持续跟踪（自动轮询 +
    // 引擎自动推进），结算 / 手动结束 / 停止服务时关闭。
    // 自动轮询由 FloatingBallService.setAutoRecordEnabled 控制（AutoRecordPoller
    // 按场景节奏截图 + 哨兵判定）；setAutoMode(true) 使战斗浮窗恒为只读展示。

    /**
     * ADR-214 自动开局调度（每次阶段机发信号调用一次，幂等）。
     *
     * 实际实现效果：`STARTER` 且未入场且自动开局开且本局未被抑制 ⇒ 挂一个「补足到
     * [AUTO_ENTER_MIN_INTERVAL_MS]」的协程；到点重读阶段（可能已进 BATTLE/结算）后
     * 置激活标记 + 开持续跟踪 + 走与点球相同的 `enterStarterAndShowPanel`。
     *
     * 为什么用 `starterUsec` 算剩余等待而不是固定延时：探针可能在首发界面已开了一会儿
     * 才启动（`STARTER` 初始快照），固定再等 1s 只会白等。
     */
    override fun scheduleAutoEnterStarter(snapshot: ProtocolSessionPhase.Snapshot) {
        val stillStarter = snapshot.phase == ProtocolSessionState.STARTER && !snapshot.userEntered
        if (!stillStarter) {
            autoEnterStarterJob?.cancel()
            autoEnterStarterJob = null
            return
        }
        if (snapshot.epoch == autoStartSuppressedEpoch) return
        if (!com.loyshowdown.app.overlay.AutoStartUi.isEnabled(this)) return
        if (autoEnterStarterJob?.isActive == true) return
        val elapsed = (System.currentTimeMillis() - snapshot.starterUsec / 1000L).coerceAtLeast(0L)
        val waitMs = (AUTO_ENTER_MIN_INTERVAL_MS - elapsed).coerceAtLeast(0L)
        val epoch = snapshot.epoch
        autoEnterStarterJob = lifecycleScope.launch {
            if (waitMs > 0) kotlinx.coroutines.delay(waitMs)
            val now = ProtocolSessionPhase.state.value
            if (now.phase != ProtocolSessionState.STARTER || now.userEntered ||
                now.epoch == autoStartSuppressedEpoch
            ) {
                return@launch
            }
            val service = floatingService
            if (service == null) {
                // 服务未绑定（用户关过悬浮服务）：不置激活标记、不开跟踪，等下一次点球手动开局。
                android.util.Log.i("LoyFloating", "自动开局跳过：悬浮服务未就绪（epoch=$epoch）")
                return@launch
            }
            isAssistantActivated = true
            enableAutoTracking()
            val opened = service.enterStarterAndShowPanel(
                reason = "自动开局",
                userInitiated = false,
            )
            android.util.Log.i(
                "LoyFloating",
                "自动开局：epoch=$epoch 首发面板=${if (opened) "已发起" else "未发起（窗口期已过/已收起）"}",
            )
        }
    }

    /** 开启持续跟踪：启动自动轮询（下一次目标应用前台轮询即截图识别）。 */
    private fun enableAutoTracking() {
        floatingService?.setAutoRecordEnabled(true)
        // 会话态对齐（2026-09-10）：服务重建 / 重新开启跟踪时，会话可能已在对局中，而识别侧
        // 仅在相位「翻转」时上报 → 直接按当前会话相位补齐轮询档位，避免对局中仍走 COARSE 档。
        floatingService?.setBattleActive(lineupRecognitionViewModel.battleSession.inBattle)
    }

    /** 关闭持续跟踪：停止自动轮询（恢复仅点击悬浮球事件驱动）。 */
    /**
     * 关闭自动记录（本 Activity 的三处调用点保留此名，实现已迁会话侧单点）。
     *
     * ADR-298 批3a：原实现 `floatingService?.setAutoRecordEnabled(false)` 迁入
     * [com.loyshowdown.app.overlay.BattleSessionState.setAutoRecordEnabled]，不再经 host。
     */
    private fun disableAutoTracking() {
        com.loyshowdown.app.overlay.BattleSessionState.setAutoRecordEnabled(false)
    }

    /**
     * 无障碍截屏引导（2026-08-27；2026-10-26 口径更新）。
     *
     * 实际实现效果：截屏能力缺失时只引导用户开启无障碍（10s 防抖），
     * **不再回落 MediaProjection 临时录屏授权**（用户口径：无障碍足够）。
     * API < 30 无 takeScreenshot，用悬浮球短提示告知「视觉不可用、协议真值仍可用」。
     */
    private fun maybeGuideAccessibility() {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R) {
            floatingService?.showBriefNote("当前系统不支持无障碍截屏：仅用协议实时数据")
            return
        }
        val now = System.currentTimeMillis()
        if (now - lastA11yGuideAt >= 10_000L) {
            lastA11yGuideAt = now
            showA11yGuide = true
        }
    }

    /** 跳转系统无障碍设置页（用户手动开启「洛奕对战悬浮助手（截屏）」）。 */
    private fun openA11ySettings() {
        try {
            startActivity(
                Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        } catch (e: Exception) {
            android.util.Log.e("LoyFloating", "跳转无障碍设置失败: ${e.message}")
        }
    }

    /** 请求录制专用 MediaProjection 授权（2026-08-29 · 独立 requestCode，互不干扰）。 */
    private fun requestRecordingProjectionAuth() {
        if (recordingProjectionAuthInFlight) return
        // 取消双重授权（2026-08-30 真机修复）：录制改存 app 私有目录（getExternalFilesDir，
        // 无需 MANAGE_EXTERNAL_STORAGE），不再先跳系统设置页再弹录屏授权窗——两轮弹窗期间
        // 游戏前台判定为 false、自动轮询暂停，等回游戏时首发页已过、直接识别到 battle_*，
        // 战斗助手浮窗先出现、首发识别被跳过。现在只保留一次 MediaProjection 授权窗。
        recordingProjectionAuthInFlight = true
        if (activityResumed) {
            launchRecordingProjectionAuth()
        } else {
            pendingRecordingProjectionAuth = true
            try {
                val intent = Intent(this, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                startActivity(intent)
            } catch (e: Exception) {
                pendingRecordingProjectionAuth = false
                recordingProjectionAuthInFlight = false
                android.util.Log.e("LoyFloating", "拉前台弹录制授权失败: ${e.message}")
            }
        }
    }

    /** 真正弹出录制授权页（Activity 已 RESUME 时调用，2026-08-29）。 */
    private fun launchRecordingProjectionAuth() {
        lockOrientationForAuth()
        val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as android.media.projection.MediaProjectionManager
        val intent = mgr.createScreenCaptureIntent()
        try {
            startActivityForResult(intent, RECORDING_PROJECTION_AUTH_REQUEST_CODE)
        } catch (e: Exception) {
            recordingProjectionAuthInFlight = false
            android.util.Log.e("LoyFloating", "launchRecordingProjectionAuth 失败: ${e.message}")
        }
    }

    /** 授权期间锁定屏幕方向为当前方向（防旋转取消授权页）。 */
    private fun lockOrientationForAuth() {
        try {
            val landscape = resources.configuration.orientation ==
                android.content.res.Configuration.ORIENTATION_LANDSCAPE
            requestedOrientation = if (landscape) {
                android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            }
        } catch (_: Exception) {
        }
    }

    /** 恢复屏幕方向为系统默认。 */
    private fun restoreOrientation() {
        try {
            requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        } catch (_: Exception) {
        }
    }

    @Deprecated("使用 Activity Result API 替代，但 P0 阶段先用旧 API 保持简洁")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == RECORDING_PROJECTION_AUTH_REQUEST_CODE) {
            android.util.Log.i("LoyFloating", "onActivityResult(录制): resultCode=$resultCode data=${data != null}")
            recordingProjectionAuthInFlight = false
            if (resultCode == RESULT_OK && data != null) {
                pendingRecordingProjection = resultCode to data
            } else {
                restoreOrientation()
                android.util.Log.i("LoyFloating", "录制授权被拒绝")
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        // 通知栏卡片：权限/悬浮球状态可能在别处变化，回前台重算一次。
        assistantNotificationCardManager.refresh()
        // 回到前台：静默拉取一次（≥60s 节流），把别端改动带进来。
        triggerTeamAutoSync("onResume")
        triggerPetBuildAutoSync("onResume")
        if (pendingRecordingProjectionAuth) {
            pendingRecordingProjectionAuth = false
            launchRecordingProjectionAuth()
        }
        if (floatingService == null) {
            // ADR-235 AD-2：悬浮球服务存在性 = 「用户意图开」（ADR-438 D1：资格闸已退役）。
            // resume 只做补偿——绑定已运行的服务 / 防御性停掉意图外的服务——
            // 不再无条件 startForegroundService：旧行为会把用户刚关闭的球在下一次
            // resume（切游戏返回 / 锁屏解锁 / 弹窗返回）复活（2026-10-30 实机报告）。
            when {
                !com.loyshowdown.app.data.AssistantPowerStore.isEnabled(this) -> {
                    // 意图关：服务若仍以某种方式在跑（系统 START_STICKY 重启等），防御性停掉。
                    if (EntryPointAccessors.fromApplication(
                            applicationContext,
                            ActivityEntryPoint::class.java,
                        ).floatingBallController().isRunning(this)
                    ) {
                        android.util.Log.i("LoyFloating", "onResume: 用户意图关但服务在跑 → 防御性停止（ADR-235）")
                        stopFloatingService()
                    }
                    // 实机 2026-11-02「VPN 关不掉」：旧实现这里**只停悬浮球**，协议采集（VPN）
                    // 无人收敛 ⇒ 用户关了助手、回到 App 仍看到 VPN 常驻（tun0 + 0.0.0.0/0 在路由）。
                    // 意图位是单点真相：意图关就必须连采集一起停（stop 幂等，没跑时是 no-op）。
                    ProtocolCaptureProbe.stop(this)
                }
                !serviceBound -> bindAndStartService()
                else -> {
                    val intent = Intent(this, FloatingBallService::class.java)
                    bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
                }
            }
        }

        pendingRecordingProjection?.let { (resultCode, data) ->
            android.util.Log.i("LoyFloating", "onResume: 处理 pendingRecordingProjection, service=${floatingService != null}")
            pendingRecordingProjection = null
            val ok = floatingService?.setRecordingProjectionResult(resultCode, data) == true
            android.util.Log.i("LoyFloating", "onResume: setRecordingProjectionResult=$ok")
            if (ok) {
                android.util.Log.i("LoyFloating", "录制授权成功，开始录制")
                android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                    try {
                        moveTaskToBack(true)
                        restoreOrientation()
                    } catch (_: Exception) {
                    }
                }, 300)
            } else {
                restoreOrientation()
                android.util.Log.e("LoyFloating", "录制启动失败")
                floatingService?.showBriefNote("录制启动失败：请长按悬浮球再试")
            }
        }
    }

    override fun onPause() {
        activityResumed = false
        super.onPause()
    }

    /**
     * 阵容确认后直接启动战斗引擎（2026-08-28 D4；ADR-032 S2a 2026-08-30 移入分析回调）。
     *
     * 引擎先手由 Rust Core 按 speed 内部结算（myWentFirst=null）；
     * 确认/分析后直接推进 STARTER_SELECT→BATTLE 并启动引擎。
     *（WhoFirstPanel 人工采集"谁先手"链路已于 2026-08-31 移除）
     *
     * 首发值语义（ADR-032）：默认用临时首发（starter_analysis 建议/预测 Top-1）——
     * **预测 ≠ 实际**，进入战斗后由 [calibrateStartersWithRecognition] 按场上头像
     * 识别校准（每局一次）。
     *
     * @param myWentFirst 谁先手标记；null（默认）= 交 Rust 引擎按 speed 比较决定。
     * @param myStarterIndex / enemyStarterIndex 引擎初始上场槽位（默认临时首发；
     *        校准路径传场上头像识别索引）。
     */
    private fun startBattleEngineAfterStarterSelect(
        myWentFirst: Boolean? = null,
        myStarterIndex: Int = tempMyStarterIndex,
        enemyStarterIndex: Int = tempEnemyStarterIndex,
    ) {
        // ① 推进状态机：STARTER_SELECT → BATTLE
        lineupRecognitionViewModel.battleSession.onSceneDetected("battle_4skills")
        // ② 战斗面板「先行展示」已加场景门控（2026-08-30）：首发确认瞬间识别结果仍为
        //    starter_select，直接弹战斗浮窗会盖住首发界面识别标定区导致识别被污染；
        //    改为仅在识别管线已确认 battle 场景时才展示，否则由 uiState.collect 统一延后。
        showBattleOverlayIfBattleScene()
        // ③ 启动 Rust Core 战斗引擎（补全精灵数据 → 构建 SnapBattle → battleStart）
        // engineScope：跨 Activity 重建存活（见字段注释）。
        android.util.Log.i("LoyFloating", "引擎启动链: 入队（engineScope）")
        engineScope.launch {
          // 时间上界：任何一步挂起都不允许「静默挂死」（2026-10-23 实机 5 分钟零日志）。
          val finished = kotlinx.coroutines.withTimeoutOrNull(25_000L) {
            try {
                // ADR-183 批4：协议模式下引擎输入 = **协议确认产物**（0x3bc/0x132c species+form
                // 经面板确认 → corrected*），不依赖视觉识别结果——视觉链在协议模式被降级为
                // 「形态补充」，`uiState.result` 可能为 null（用户没点球/首发帧被面板遮挡等）。
                // ADR-298 批3b：VM 读取必须容错——Activity 已销毁且 VM 从未初始化时，
                // `lineupRecognitionViewModel` 的 lazy 初始化可能抛异常；旧写法会让整条
                // 启动链一起中断（协议侧明明已有 roster 产物）。协议模式本就以
                // `protocolSyntheticResult` 为主源，VM 只是「有则优先」。
                val result = runCatching {
                    lineupRecognitionViewModel.uiState.value.result
                }.getOrNull()
                    ?: protocolSyntheticResult?.takeIf {
                        ProtocolCaptureProbe.state.value.running
                    }
                android.util.Log.i(
                    "LoyFloating",
                    "引擎启动链: 入参就绪 scene=${result?.sceneType} my=${result?.myTeam?.size} " +
                        "enemy=${result?.enemyTeam?.size}",
                )
                if (result == null) {
                    android.util.Log.w("LoyFloating", "无识别结果（且无协议确认产物），跳过引擎启动")
                    showBattleOverlayIfBattleScene()
                    return@withTimeoutOrNull
                }
                // 补全敌方阵容：v1.1 §4.3-A 会话纠正（面板确认后）> OCR 识别 > 预选敌方
                val enemyPets = correctedEnemyTeam?.takeIf { it.isNotEmpty() }
                    ?: result.enemyTeam.ifEmpty {
                    // 从预选数据恢复敌方阵容，并通过 PetRepository 反查 formId
                    // （EnemyConfigMatcher 需要 formId 非空才能匹配阵容广场配置）
                    val ctx = floatingService?.consumePendingBattleContext()
                    val enemyJson = ctx?.getString(
                        com.loyshowdown.app.overlay.FloatingBallService.EXTRA_ENEMY_PETS_JSON,
                    )
                    if (enemyJson != null) {
                        val petRepo = EntryPointAccessors.fromApplication(
                            applicationContext, ActivityEntryPoint::class.java,
                        ).petRepository()
                        val arr = org.json.JSONArray(enemyJson)
                        (0 until arr.length()).map { i ->
                            val obj = arr.getJSONObject(i)
                            val petName = obj.optString("name", "")
                            val formName = obj.optString("form", "")
                            // 通过精灵名+形态名反查 PetForm.id（formId）
                            val resolvedFormId = petRepo.findFormIdByName(petName, formName)
                            LineupRecognitionViewModel.RecognizedPet(
                                name = petName,
                                displayName = formName,
                                formId = resolvedFormId,
                                skills = emptyList(),
                                hpPercent = null,
                            )
                        }
                    } else emptyList()
                }
                // G4 大师分流（2026-09-04）：与 startAutoEngine 同一策略——段位由识别下发，
                // 大师以下不预设敌方配置（待对局中识别新精灵增量补），大师以上/unknown 广场匹配。
                // 分段计时：任一步挂起时能直接定位（2026-10-24 实机 25s 超时，需精确到调用）。
                var stepAt = System.currentTimeMillis()
                fun markStep(name: String) {
                    val now = System.currentTimeMillis()
                    android.util.Log.i("LoyFloating", "引擎启动链·步骤 $name 耗时 ${now - stepAt}ms")
                    stepAt = now
                }
                markStep("进入协程")
                // 每步限时（2026-10-24 实机：整链 25s 超时 ⇒ 引擎永不起）。任一步挂起只降级
                // 该步输入，**不得**让引擎启动陪葬：敌方配置挂 ⇒ 空表；队伍读取挂 ⇒ 用协议名单。
                // 超时收紧到 1.2s（2026-10-25 实机）：敌方配置匹配是**可选增强**，4s 会让
                // 进战斗后的首帧引擎启动拖到 2 个回合；宁可先无配置起引擎，再由协议补槽。
                val enemyConfigs = kotlinx.coroutines.withTimeoutOrNull(1_200L) {
                    resolveEnemyConfigsForTier(result)
                } ?: run {
                    android.util.Log.w("LoyFloating", "引擎启动链·敌方配置匹配超时(1.2s) ⇒ 空表降级")
                    emptyMap()
                }
                markStep("敌方配置匹配")
                // 我方数据源打通（2026-08-27）：优先阵容代入（协议名单精确匹配 > 已保存出战队伍），
                // 屏幕识别结果保留为对照验证对象（logMyTeamComparison 输出逐槽一致性）；
                // 未代入回退识别产物
                val teamStartedAt = System.currentTimeMillis()
                // **槽序对齐**是重排的前提：名字/形态必须来自同一份 6 槽列表（协议确认产物 >
                // 协议名单帧），不得把 roster/creature 的整表名字拼进下标（会错位到别的槽）。
                val protocolLineup = protocolSyntheticResult?.myTeam.orEmpty()
                val protocolLineupNames = if (protocolLineup.any { it.name.isNotBlank() }) {
                    protocolLineup.map { it.name }
                } else {
                    ProtocolCaptureProbe.state.value.myLineup
                        .split(' ')
                        .filter { it.isNotBlank() }
                }
                val protocolLineupFormIds = protocolLineup.map { it.formId }
                val savedMyTeam = kotlinx.coroutines.withTimeoutOrNull(4_000L) {
                    resolveMyTeamForProtocol(
                        protocolLineupNames,
                        protocolLineupFormIds,
                        extraMatchNames = ProtocolCaptureProbe.state.value.let { probe ->
                            probe.creatureMy + probe.myRoster.map { it.name } +
                                probe.myLineup.split(' ')
                        },
                    )
                }
                if (savedMyTeam == null) {
                    val elapsed = System.currentTimeMillis() - teamStartedAt
                    // 空 ≠ 超时（2026-10-24 实机误标教训）：withTimeoutOrNull 对「返回 null」
                    // 和「超时」都给 null——按耗时区分，只有真挂起才算超时降级。
                    if (elapsed >= 3_900) {
                        android.util.Log.w("LoyFloating", "引擎启动链·读取已保存队伍超时(${elapsed}ms) ⇒ 用协议名单")
                    } else {
                        // 真 null：未选队伍或读取失败。**阵容代入问题的关键线索**——用户配置过
                        // 队伍时此行若出现，即 resolveSavedMyTeam 内部吞错，需要看它的实现。
                        android.util.Log.w(
                            "LoyFloating",
                            "引擎启动链·无已保存队伍（${elapsed}ms 返回空）⇒ 引擎用协议名单裸跑（无个体/性格/技能配置）",
                        )
                    }
                }
                markStep("读取已保存队伍")
                if (savedMyTeam != null) {
                    logMyTeamComparison(savedMyTeam.pets, result.myTeam)
                    com.loyshowdown.app.capture.ProtocolTeamImport.publish(
                        savedMyTeam.teamName,
                        savedMyTeam.source,
                    )
                }
                markStep("队伍对照日志")
                // 悬浮助手 §5.3：确认首发路径同样下传本局候选白名单。
                if (kotlinx.coroutines.withTimeoutOrNull(2_000L) {
                        pushRecognitionWhitelist(savedMyTeam?.pets)
                    } == null
                ) {
                    android.util.Log.w("LoyFloating", "引擎启动链·下传识别白名单超时(2s) ⇒ 跳过（仅影响识别约束）")
                }
                markStep("下传识别白名单")
                // 引擎启动临时首发（ADR-032 S2b）：默认 starter_analysis 建议/预测
                // Top-1 槽位，进战斗后由场上头像识别校准覆盖；此处仅作引擎初值。
                // ADR-298 批3b-1：合并 + startEngine + 置引擎活跃/上传闸门已下沉到会话对象；
                // 这里只负责「收集入参」与随后的展示反应。
                val engineState = com.loyshowdown.app.overlay.BattleSessionState.startBattleEngine(
                    com.loyshowdown.app.overlay.BattleSessionState.StartBattleEngineRequest(
                        myPetsFallback = result.myTeam,
                        enemyPets = enemyPets,
                        enemyConfigs = enemyConfigs,
                        importedPets = savedMyTeam?.pets,
                        importedConfigs = savedMyTeam?.configs ?: emptyMap(),
                        importedResonanceMagic = savedMyTeam?.resonanceMagic ?: ProtocolCaptureProbe.resonanceMagicName(),
                        myStarterIndex = myStarterIndex,
                        enemyStarterIndex = enemyStarterIndex,
                        myWentFirst = myWentFirst,
                        tier = result.tier,
                    ),
                )
                markStep("引擎 startEngine")
                if (engineState != null) {
                    // 附加敌方「可能配置」展示（引擎状态快照只含对战数据）；
                    // 场景门控：仅在对战场景展示，避免首发放面板出现在首发界面。
                    showBattleOverlayIfBattleScene(
                        engineState.copy(enemyPossibleConfigs = buildEnemyPossibleConfigs(enemyConfigs)),
                    )
                    // 军师推荐由 onServiceConnected 的统一 collector 渲染（实时性 v2）
                    android.util.Log.i("LoyFloating", "战斗引擎启动成功，交互模式已激活")
                } else {
                    // 引擎启动失败：降级到只读模式
                    showBattleOverlayIfBattleScene()
                    android.util.Log.e("LoyFloating", "战斗引擎启动失败，降级到只读模式")
                    // v1.2 诊断强化：失败原因弹给用户可见 + 引导回首发界面纠正后再确认
                    notifyEngineStartFailed("s2a")
                }
            } catch (e: Exception) {
                android.util.Log.e("LoyFloating", "引擎启动异常: $e", e)
                showBattleOverlayIfBattleScene()
                notifyEngineStartFailed("s2a")
            }
          }
          if (finished == null) {
              // 超时（25s）：链上某一步挂起。显式失败 > 静默挂死（用户可感知、日志可查）。
              android.util.Log.e("LoyFloating", "引擎启动超时（25s）：链上存在挂起点")
              notifyEngineStartFailed("s2a-timeout")
          }
        }
    }

    /**
     * 首发首帧校准（ADR-032 S2b）：实际首发以场上头像识别为准。
     *
     * 触发条件（挂接于 uiState.collect，手动/自动识别结果统一消费点）：
     * 引擎已按临时首发（starter_analysis 建议值）启动 && 本局未校准 &&
     * battle 场景 && 识别出场上出战精灵（hpPercent 非空）。
     *
     * 实际实现效果：按场上头像识别索引**重启引擎**（一次性；
     * [TODO-评估] battleStart 后无损切换上场精灵的 FFI，替代重启）；
     * 单侧识别不到出战精灵时保留该侧临时首发。校准标记经
     * [FloatingBattleSessionContract.markStarterCalibrated] 幂等防重。
     */
    private fun calibrateStartersWithRecognition(
        result: LineupRecognitionViewModel.RecognitionResult,
    ) {
        val session = lineupRecognitionViewModel.battleSession
        if (!engineManager.isActive || session.data.starterCalibrated) return
        val myHasField = result.myTeam.any { it.hpPercent != null }
        val enemyHasField = result.enemyTeam.any { it.hpPercent != null }
        if (!myHasField && !enemyHasField) return  // 无场上识别，等下一帧
        if (!session.markStarterCalibrated()) return
        val myStarter = if (myHasField) autoStarterIndex(result.myTeam) else tempMyStarterIndex
        val enemyStarter = if (enemyHasField) autoStarterIndex(result.enemyTeam) else tempEnemyStarterIndex
        android.util.Log.i(
            "LoyFloating",
            "首发首帧校准（场上头像识别）: 我方=$myStarter 敌方=$enemyStarter" +
                "（临时值 我方=$tempMyStarterIndex 敌方=$tempEnemyStarterIndex）",
        )
        startBattleEngineAfterStarterSelect(
            myWentFirst = null,
            myStarterIndex = myStarter,
            enemyStarterIndex = enemyStarter,
        )
    }

    /** 当前识别管线最后一次识别的场景是否为对战场景（battle_* / battle_result）。
     *
     *  用于「先行展示」等补充入口；实时浮窗的主驱动已改为 uiState.collect 的「当帧驱动」
     *  （仅 battle_4skills/battle_7skills），此处保留 battle_result 以免结算快照的补充展示
     *  被此门控挡掉（结算仍由「当帧驱动」统一收尾隐藏）。 */
    private fun isBattleScene(): Boolean {
        val s = lineupRecognitionViewModel.uiState.value.result?.sceneType
        return s == "battle_4skills" || s == "battle_7skills" || s == "battle_result"
    }

    /**
     * 是否为「横幅帧」（对局正在播放横幅/动画，含阵亡横幅）。
     *
     * 判据：任一战斗横幅区域 OCR **命中 ADR-012 句式白名单**（使出了/召唤了/特性/力竭/逃跑/投降）。
     * 横幅区域 key 经 RegionConfigLoader.toPipelineId 统一为 my_/enemy_ 前缀
     * （battle7 敌方未被前缀重命名，保留 battle7_enemy_skill_banner），故三者一并判定。
     *
     * 修复（2026-08-31，P0 浮窗「0.x 秒」）：旧判据「区域文本非空即横幅」过于脆弱——banner 区域
     * 会被 v1 几何关联灌入 HP/精灵名/技能文本/军师面板等常驻 UI 文本而**恒判为横幅**，导致每一帧
     * 战斗都走 [hideBattleOverlay] 而浮窗几乎不出现（实测 battle_4skills 50 帧横幅非空 50/50=100%）。
     * 现改为命中真实横幅句式才判为横幅帧；非横幅的对战帧（技能面板/换人/共鸣魔法等操作期）保持显示。
     * 识别到横幅 → 战斗浮窗应隐藏（用户方案 2026-08-30）：横幅是回合推进时刻，属动画期。
     *
     * 繁体折叠（2026-09-17）：判定前先经 [NameNormalizer] 繁→简折叠，否则繁体横幅
     * （如换人横幅「召喚了」）在帧级即被判为噪声帧丢弃，解析器内的繁体处理无从生效
     * （映射表在 Rust Core 单一真相源，L1-016）。
     */
    private fun isBattleBannerFrame(result: LineupRecognitionViewModel.RecognitionResult?): Boolean {
        val texts = result?.regionTexts ?: return false
        fun banner(raw: String?): Boolean =
            BattleBannerParserContract.isBannerText(raw?.let { NameNormalizer.tradToSimp(it) })
        return banner(texts["my_skill_banner"]) ||
            banner(texts["enemy_skill_banner"]) ||
            banner(texts["battle7_enemy_skill_banner"])
    }

    /**
     * 取当前应上浮窗的实时快照（2026-08-30 数据源对齐；D5 2026-09-10 移除裸 OCR 降级）。
     *
     * 数据源唯一 = [FloatingBattleEngineManager.overlayState]（引擎快照，含 turn / skills /
     * weather / winner 等扩展字段）。
     *
     * D5（引擎为唯一数据源）：引擎未激活/开局失败时**不再降级为裸 OCR 快照**
     * （旧 `buildOverlayState` 路径已删除），改为返回 `ready=false` + 开局失败原因
     * （[FloatingBattleEngineManager.lastStartError]），由 [BattleOverlayPanel] 显式提示
     * 「引擎未就绪」，避免用未经验证的 OCR 精灵名/技能误导用户。
     *
     * 统一注入本局降级标记（[battleDegraded] → [OverlayState.degraded]）。
     */
    override fun currentOverlayState(): OverlayState {
        if (!engineManager.isActive) {
            val session = lineupRecognitionViewModel.battleSession
            return OverlayState(
                scene = lineupRecognitionViewModel.uiState.value.result?.sceneType ?: "unknown",
                phase = session.phase.name,
                tier = lineupRecognitionViewModel.uiState.value.result?.tier ?: "",
                confidence = lineupRecognitionViewModel.uiState.value.result?.confidence ?: 0.0,
                ready = false,
                startError = engineManager.lastStartError,
                // ADR-225 S-P2d：观战/二义局也需正确措辞（此分支引擎未起，面板多为占位，
                // 但「引擎未就绪」文案旁的侧别标签同样不该在观战局说「我方」）。
                viewMode = ProtocolCaptureProbe.state.value.viewMode,
            )
        }
        // 敌方横幅实测技能随帧注入（2026-09-03：敌技能区置顶「实战」标记数据源）
        val base = engineManager.overlayState.value.copy(
            // 合法动作全集（引擎直出；军师下方分组校对）
            legalActions = legalActionsCache,
            enemyObservedSkills = buildEnemyObservedSkills(engineManager.overlayState.value),
            // G4（2026-09-04）：大师以下增量匹配后以最新配置刷新「可能配置」展示
            // （引擎快照本身不携带 enemyPossibleConfigs，开局注入值会随引擎状态被覆盖为空）
            enemyPossibleConfigs = buildEnemyPossibleConfigs(latestEnemyConfigs),
        )
        // ADR-225 S-P2d：身份判定模式随每拍刷新（`viewMode` 变化时面板标语随之切换）。
        val withMode = base.copy(viewMode = ProtocolCaptureProbe.state.value.viewMode)
        // ADR-253：技能面未落地（协议 4 技已到但引擎面仍是图鉴/带入面）⇒ 军师停发并显式
        // 标注理由（与错位降级分列，面落地后自愈）。
        val skillStale = !battleDegraded && engineManager.skillFaceStale.value
        return if (battleDegraded) {
            withMode.copy(degraded = true, forcedSwitch = forcedSwitchCache)
        } else {
            withMode.copy(adviceSkillFaceStale = skillStale, forcedSwitch = forcedSwitchCache)
        }
    }

    // ── ADR-244（B26）：阵亡补位窗口（双源互证 + 候选估值）─────────────

    /** 最近一次补位候选（null = 当前无补位窗口）。 */
    private var forcedSwitchCache: ForcedSwitchUi?
        get() = com.loyshowdown.app.overlay.BattleSessionState.forcedSwitchCache
        set(value) { com.loyshowdown.app.overlay.BattleSessionState.forcedSwitchCache = value }
    // 批2：`protocolRecentFaint` / `forcedSwitchJob` 已随补位窗口迁入
    // BattleSessionState（会话作用域），Activity 不再保留副本。

    /**
     * 刷新补位窗口（ADR-244 D3 双源：引擎 `pending_switch` ∪ 协议阵亡）。
     *
     * - 两源都不到 ⇒ 清缓存（面板撤下，常规军师恢复）；
     * - 引擎到 ⇒ 拉候选估值（协议侧只作 deadPet 兜底与 source 标注）；
     * - 只有协议到（引擎还没开补位请求）⇒ 出「已捕捉到阵亡信号，等待引擎补位请求」。
     *
     * 只在窗口状态变化或新回合时拉取：逐帧轮询会白跑价值网。
     */
    private fun refreshForcedSwitchAsync() {
        com.loyshowdown.app.overlay.BattleSessionState.refreshForcedSwitchAsync()
    }

    /** 战斗浮窗场景门控（2026-08-30）：仅当识别管线已确认处于对战场景时才展示战斗浮窗。
     *
     *  首发确认瞬间（startBattleEngineAfterStarterSelect）识别结果仍为 starter_select，
     *  此刻直接弹战斗浮窗会盖住首发界面识别标定区
     *  （左名字 0~22%、右名字 80~100%、左右头像 ≈6%/≈90%），导致后续场景识别被污染、永远识别错。
     *  故战斗浮窗统一延后到 uiState.collect 检测到真实 battle 场景后再展示（该处已有
     *  `isBattleFrame` 守卫）；此处仅为引擎快照/识别快照的补充展示，
     *  用同一守卫约束，避免首发放面板在首发界面出现。 */
    private fun showBattleOverlayIfBattleScene(battleState: OverlayState? = null) {
        if (isBattleScene()) {
            floatingService?.showBattleOverlay(battleState ?: currentOverlayState())
        }
    }

    // ── 我方出战队伍数据源打通（2026-08-27） ──────────────────
    //
    // 此前悬浮战斗的 myTeam 仅来自屏幕识别结果（OCR+NCC），已保存队伍数据
    // （SelectedTeamStore → teams.db 的真实个体值/性格/血脉/技能配置）从未被消费，
    // 导致：①军师建议基于默认种族值而非真实配装；②无法对照验证我方识别效果。
    //
    // 打通后优先级：已保存出战队伍为权威数据源（引擎入参），屏幕识别结果保留
    // 为对照对象（[logMyTeamComparison] 输出逐槽位一致性）；未选队伍时回退识别产物。

    /** 已保存出战队伍解析产物：识别结构列表（引擎入参形状）+ 槽位配置（IV/性格/血脉/技能注入）。 */
    private data class SavedMyTeam(
        val pets: List<LineupRecognitionViewModel.RecognizedPet>,
        val configs: Map<Int, com.loyshowdown.app.overlay.EnemyPetConfig>,
        /** 队伍名（面板「阵容」行展示；自动匹配与手选都带）。 */
        val teamName: String = "",
        /** 来源标签：`自动匹配` / `已保存出战队伍`（诊断 + UI 明示，不静默）。 */
        val source: String = "",
        /**
         * 该队携带的共鸣魔法名（`愿力强化` / `进化之力` / `光合治愈`；null = 未设置）。
         *
         * 2026-11-04 用户实机：携带愿力强化但合法动作里没有「愿力冲击」——根因是
         * **共鸣魔法从未传给引擎**（Team 只存 itemId，引擎要名称/类型键）。
         */
        val resonanceMagic: String? = null,
    )

    // 批3b-2a：`lastAutoImportedTeamId` / `protocolNormName` / `loadSelectedTeam` 已迁入
    // BattleSessionState（引擎启动入参加工链），Activity 不再保留副本。

    // 批3b-2a：`convertTeamToSaved` 已迁入 BattleSessionState（改名 `convertTeamToSaved`
    // 返回 ResolvedMyTeam）；Activity 侧不再保留副本。

    /**
     * 加载 [com.loyshowdown.core.data.SelectedTeamStore] 选中的出战队伍并转换为引擎入参。
     *
     * 非协议路径的兼容入口（保持队伍槽序；协议路径走 [resolveMyTeamForProtocol] 的
     * 名单对位 + 自动匹配）。
     */
    private suspend fun resolveSavedMyTeam(): SavedMyTeam? =
        com.loyshowdown.app.overlay.BattleSessionState.resolveSavedMyTeam()?.toSavedMyTeam()

    /** 会话侧 `ResolvedMyTeam` → Activity 既有 `SavedMyTeam`（字段一一对应，无逻辑）。 */
    private fun com.loyshowdown.app.overlay.BattleSessionState.ResolvedMyTeam.toSavedMyTeam() =
        SavedMyTeam(pets, configs, teamName, source, resonanceMagic)

    /**
     * 引擎入参合并（2026-10-24 · ADR-185）：**面板确认产物优先，空白槽由阵容代入补**。
     *
     * 为什么必须补：协议面板的 `myLineup` 名字来自 `0x3bc` 昵称，`formId` 靠名字反查——
     * 玩家改过名 / 图鉴未命中时该槽 `formId` 为空 ⇒ `completeSidePet` 生成占位（不参战）；
     * 而面板产物整表压过 `savedMyTeam` ⇒ 明明有配装却「我方有效 0 只 / 精灵全空」。
     * 现在逐槽合并：面板槽有 `formId` 就用面板槽（含用户手改）；空白槽回填代入队同槽
     * （下标已由 `convertTeamToSaved` 对齐名单槽序）。
     *
     * @return (pets, configs) 同序；`configs` 只保留与最终 pets 槽 formId 一致者。
     */
    /**
     * 引擎我方入参合并（ADR-298 批3b-1：实现已迁 `BattleSessionState.mergeEngineMyPets`）。
     *
     * 保留本方法只为 `startAutoEngine` 的既有调用点（签名带 `SavedMyTeam`）；
     * 逻辑单点已在会话对象，**禁止在此再写一份**（L1-016）。
     */
    private fun mergeEngineMyPets(
        corrected: List<LineupRecognitionViewModel.RecognizedPet>?,
        correctedConfigs: Map<Int, EnemyPetConfig>,
        imported: SavedMyTeam?,
        fallbackPets: List<LineupRecognitionViewModel.RecognizedPet>,
    ): Pair<List<LineupRecognitionViewModel.RecognizedPet>, Map<Int, EnemyPetConfig>> =
        com.loyshowdown.app.overlay.BattleSessionState.mergeEngineMyPets(
            corrected = corrected,
            correctedConfigs = correctedConfigs,
            importedPets = imported?.pets,
            importedConfigs = imported?.configs ?: emptyMap(),
            fallbackPets = fallbackPets,
        )

    /**
     * 协议模式我方阵容解析（Windows `tryAutoImportTeam` + `reorderImportedByRoster` 同口径）。
     *
     * 选队阶梯（自高到低）：
     * ① 本地队伍库中**名单名集合精确命中 6/6 的唯一队** ⇒ 自动代入（用户口径「已配置阵容
     *    应自动匹配带入」，Windows ADR-132 F-95；无需每次手选）；
     * ② 同分多队 ⇒ 最近自动代入过的队 > 首支（留痕「可手动更换」）；
     * ③ 无精确命中 ⇒ 已保存出战队伍（用户手选，最近使用语义）；
     * ④ 都没有 ⇒ null（回落协议名单裸跑，留痕——不静默）。
     *
     * 命中后经 [convertTeamToSaved] 按名单槽序对位（formId > 名字）。
     *
     * @param lineupNames 名单槽序名字（昵称/形态/物种名任一来源，调用方合并）
     * @param lineupFormIds 名单槽序形态 id（空串 = 该槽未知）
     * @param extraMatchNames 仅用于**匹配打分**的额外名字来源（如 0x132c 物种名 / creature
     *   形态名）——昵称与队伍库物种名不同名时仍能命中；**不参与槽序对位**
     *   （对位只用 `lineupNames/lineupFormIds`，防整表拼接造成下标错位）。
     */
    private suspend fun resolveMyTeamForProtocol(
        lineupNames: List<String>,
        lineupFormIds: List<String>,
        extraMatchNames: List<String> = emptyList(),
    ): SavedMyTeam? =
        com.loyshowdown.app.overlay.BattleSessionState.resolveMyTeamForProtocol(
            lineupNames, lineupFormIds, extraMatchNames,
        )?.toSavedMyTeam()

    // 批3b-2a：旧的 `resolveMyTeamForProtocol` 实现已整体删除（迁入 BattleSessionState）。

    /**
     * 我方阵容对照日志：已保存出战队伍 vs 屏幕识别结果逐槽位比对。
     * 用于真机验证「我方队伍识别效果」（用户核心诉求，2026-08-27）：
     * 名字或形态名命中即算该槽一致；汇总一致率输出到 LoyFloating TAG。
     */
    private fun logMyTeamComparison(
        saved: List<LineupRecognitionViewModel.RecognizedPet>,
        recognized: List<LineupRecognitionViewModel.RecognizedPet>,
    ) {
        val recNames = recognized.map { listOfNotNull(it.name, it.displayName) }
        var matched = 0
        saved.forEachIndexed { i, sp ->
            val hitIdx = recNames.indexOfFirst { names -> names.any { it == sp.name || it == sp.displayName } }
            if (hitIdx >= 0) matched++
            android.util.Log.i(
                "LoyFloating",
                "[队伍对照] 槽$i 保存=${sp.name}${sp.displayName?.let { "/$it" }.orEmpty()} " +
                    "识别→${if (hitIdx >= 0) "槽$hitIdx ✓" else "未识别 ✗"}",
            )
        }
        android.util.Log.i("LoyFloating", "[队伍对照] 一致率 $matched/${saved.size}" +
            "（首发槽位索引以用户选择为准；未一致槽建议核对识别截图样本）")
    }

    /**
     * 构建敌方「可能配置」展示模型（2026-08-26 · 阵容广场数据匹配）。
     *
     * 从 [EnemyConfigMatcher] 产物转换：性格 / 个体加点（ivs>0 还原中文名）/
     * 血脉中文标签 / 可能携带技能（top4）。
     */
    private fun buildEnemyPossibleConfigs(
        configs: Map<Int, com.loyshowdown.app.overlay.EnemyPetConfig>,
    ): List<com.loyshowdown.app.overlay.EnemyPossibleConfig> = configs.map { (index, cfg) ->
        com.loyshowdown.app.overlay.EnemyPossibleConfig(
            petIndex = index,
            natureName = cfg.natureName,
            ivBoostedStats = IV_STAT_NAMES.filterIndexed { i, _ ->
                cfg.ivs.getOrElse(i) { 0 } > 0
            },
            bloodlineLabel = bloodlineLabelOf(cfg.bloodlineType, cfg.bloodlineElement),
            skillNames = cfg.skillNames.take(4),
            // R3-5：六维个体加点数值直出（HUD 推断行图标+数值；顺序同 EnemyPetConfig.ivs）
            ivs = cfg.ivs.toList(),
        )
    }.sortedBy { it.petIndex }

    /** 血脉英文 → 中文标签（2026-11-08 收敛：名称来自 Rust `lineupBloodTable`，ADR-317）。 */
    private fun bloodlineLabelOf(type: String?, element: String?): String? = when {
        type == "leader" -> BloodlineSemantics.nameOfElement(BloodlineSemantics.LEADER_ELEMENT)
        type == "type" && element != null -> BloodlineSemantics.nameOfElement(element)
        else -> null
    }

    // ── 首发阵容分析（ADR-032 S1/S2a · 2026-08-30 升级）────────────────

    /**
     * 面板阵容确认回调实现（两次确认第一步的宿主侧）：
     *
     * 1. 解析编辑后 12 槽 payload → [StarterAnalysisHelper.resolveForms] 反查 PetForm；
     * 2. 调 Rust FFI `starter_analysis`（四维评分 + softmax 概率，ADR-032 S1）；
     * 3. 成功 → 渲染「我方建议 Top-2 + 敌方预测 Top-3」文案回写面板 lead 态；
     *    失败 / 敌方不可见 / 阵容残缺 → 回退 [StarterAnalysisHelper.analyzeText] 速度线文案（V5 不阻断）；
     * 4. 写入引擎临时首发槽位（建议/预测 Top-1）并启动引擎（S2b：进战斗后
     *    由场上头像识别校准覆盖，此值仅为缩短白板的临时初值）。
     */
    private fun handleAnalyzeLead(payload: String) {
        // engineScope（非 lifecycleScope）：Activity 重建不得掐断确认→分析→启引擎链。
        engineScope.launch {
            val petRepo = EntryPointAccessors.fromApplication(
                applicationContext, ActivityEntryPoint::class.java,
            ).petRepository()
            val json = runCatching { org.json.JSONObject(payload) }.getOrNull()
            val enemyHidden = json?.optBoolean("enemyHidden", false) ?: false
            // v1.1 §4.3-C：确认进入对局态 → 上传闸门置位（对局中不发样本，结束点统一释放）。
            // 置位须先于下方纠正样本 capture（其内部到点 flush 由 tryFlushNow 的闸门短路）。
            sampleContributor.uploadSuppressed = true
            val myForms = json?.let {
                StarterAnalysisHelper.resolveForms(petRepo, it.optJSONArray("myLineup"))
            } ?: emptyList()
            val enemyForms = json?.let {
                StarterAnalysisHelper.resolveForms(petRepo, it.optJSONArray("enemyLineup"))
            } ?: emptyList()

            // FFI 首发分析（`analysis` 同时供下方「临时首发 Top-1」反查，不能省）。
            val analysis = if (enemyHidden) null
            else runCatching {
                StarterAnalysisHelper.analyze(petRepo, myForms, enemyForms)
            }.onFailure {
                android.util.Log.w("LoyFloating", "starter_analysis 失败，回退速度线: $it")
            }.getOrNull()

            // 2026-11-27：渲染/回退收敛到 StarterAnalysisHelper（与服务侧兜底同一实现，
            // L2-011；原 analyzeLeadText 已删除为 speedLineText）。
            val text = runCatching {
                if (analysis != null) {
                    StarterAnalysisHelper.renderText(analysis, myForms, enemyForms)
                } else {
                    StarterAnalysisHelper.speedLineText(myForms, enemyForms, enemyHidden)
                }
            }.onFailure {
                android.util.Log.e("LoyFloating", "阵容分析失败: $it", it)
            }.getOrDefault("分析暂不可用，请重试")
            floatingService?.showLineupPanel(
                org.json.JSONObject()
                    .put("state", "lead_analysis")
                    .put("analysisText", text)
                    .toString(),
            )

            // ── 改3 · 纠正后样本上报（SampleContributor 队列，ADR-028） ──
            // 面板确认 = 用户在首发页对识别结果做了人工纠偏；12 槽作为「正确标签」随
            // 样本一并上报（labels 侧/槽位与识别路径同构：side/slot/pet_name/form_id，
            // 仅多一个 correct=true 标识，供训练与识别结果对照）。
            // form_id 由纠正后 name+form 经 PetRepository 反查（对齐识别路径语义）；
            // 识别/未填槽位留空跳过。双门禁（本地开关 × 远端总开关）与 client_id 脱敏
            // 均由 SampleContributor 内部处理，此处只负责构造样本，失败静默不阻断对局。
            runCatching {
                val shot = lineupRecognitionViewModel.uiState.value.screenshot
                if (shot != null) {
                    val labels = org.json.JSONArray()
                    appendCorrectedSlots(labels, "my", json?.optJSONArray("myLineup"), petRepo)
                    appendCorrectedSlots(labels, "enemy", json?.optJSONArray("enemyLineup"), petRepo)
                    if (labels.length() > 0) {
                        val meta = org.json.JSONObject()
                            .put("client_id_hint", sampleContributor.clientIdHint())
                            .put("app_version", BuildConfig.VERSION_NAME)
                            .put("captured_at", System.currentTimeMillis())
                            .put("source", "corrected")
                        sampleContributor.captureImpl(
                            screenshotJpeg = bitmapToJpeg(shot),
                            scene = "starter_select_corrected",
                            // B 批 v1.1：bucket 与 regions_used.family_id 同源（RegionConfigLoader 单一来源），
                            // 历史 aspectBucket() 比例自算口径淘汰（修「上传 2_22 / 标定 2_33」不一致）。
                            bucket = regionConfigLoader.familyId(shot.width, shot.height),
                            platform = "android",
                            imageWidth = shot.width,
                            imageHeight = shot.height,
                            labelsJson = labels.toString(),
                            metaJson = meta.toString(),
                            regionsUsedJson = regionConfigLoader
                                .regionsUsedDetail("starter_select", shot.width, shot.height),
                            platformFamily = regionConfigLoader
                                .platformFamily(shot.width, shot.height),
                            frameRole = "representative",
                            // 与 VM 代表帧同源对局 id（开局前会话尚未 startedAt 时为空串，允许）
                            sessionId = lineupRecognitionViewModel.currentSessionId,
                        )
                        android.util.Log.i(
                            "LoyFloating",
                            "纠正样本已入队 labels=${labels.length()} " +
                                "family=${regionConfigLoader.familyId(shot.width, shot.height)} " +
                                "session=${lineupRecognitionViewModel.currentSessionId}",
                        )
                    }
                }
            }.onFailure {
                android.util.Log.w("LoyFloating", "纠正样本上报失败: ${it.message}")
            }

            // ── v1.1 §4.3-A（P0 · r8.6 按槽合并）：面板载荷 → 会话级纠正字段（引擎输入源）──
            // 引擎输入优先级：面板确认产物 > 已保存队伍（回退）> uiState 原始识别。
            // 我方按槽合并：底座 = 面板选中队伍槽级配装（载荷内嵌，myTeamSelected=true）
            // 否则已保存出战队伍；edited=true 槽以阵容广场常见配置覆盖（无数据 = 无配置）；
            // 随机/空槽保位（formId 空）→ 引擎侧以占位 is_placeholder 保留槽序，补槽时原位替换。
            val myLineup = json?.optJSONArray("myLineup")
            val myTeamSelected = json?.optBoolean("myTeamSelected", false) == true
            correctedMyTeam = buildCorrectedRosterFromPayload(petRepo, myLineup)
            correctedEnemyTeam = buildCorrectedRosterFromPayload(petRepo, json?.optJSONArray("enemyLineup"))
            // 回退底座（面板未选中队伍时）：阵容代入（名单精确匹配 > 已保存出战队伍）
            // 的槽级配装（下标对齐名单槽序，r8.6 保位 6 槽）
            val savedMyTeamForMerge = resolveMyTeamForProtocol(
                correctedMyTeam?.map { it.name }.orEmpty(),
                correctedMyTeam?.map { it.formId }.orEmpty(),
                extraMatchNames = ProtocolCaptureProbe.state.value.let { probe ->
                    probe.creatureMy + probe.myRoster.map { it.name }
                },
            )
            com.loyshowdown.app.capture.ProtocolTeamImport.publish(
                savedMyTeamForMerge?.teamName.orEmpty(),
                savedMyTeamForMerge?.source.orEmpty(),
            )
            correctedMyConfigs = buildCorrectedMyConfigs(
                petRepo, myLineup, myTeamSelected,
                if (myTeamSelected) emptyMap() else savedMyTeamForMerge?.configs ?: emptyMap(),
            )

            // v1.1 §4.3-B：临时首发 = 建议/预测 Top-1 精灵在【最终引擎输入列表】上的下标。            // 原 topSlotIndex 返回 resolveForms 压缩列表（跳过空槽）的下标，直接当引擎 pets
            // 数组下标消费——面板含随机/空槽空洞而我方走 savedMyTeam（无洞 6 槽）时必错位
            // （S2b 能兜底但首帧是错的）。现按 Top-1 formId 在引擎输入上反查，查不到回退 0。
            // 列表优先级与 startBattleEngineAfterStarterSelect 的 startEngine(myPets=…) 严格一致，
            // 否则首发下标与引擎实际名单错位。
            val myEngineList = correctedMyTeam
                ?: savedMyTeamForMerge?.pets
                ?: lineupRecognitionViewModel.uiState.value.result?.myTeam ?: emptyList()
            val enemyEngineList = correctedEnemyTeam?.takeIf { it.isNotEmpty() }
                ?: lineupRecognitionViewModel.uiState.value.result?.enemyTeam ?: emptyList()
            fun topFormId(side: String): String =
                analysis?.optJSONArray(side)?.optJSONObject(0)?.optString("id").orEmpty()
            val myTopId = topFormId("myRecommend")
            val enemyTopId = topFormId("enemyPredict")
            tempMyStarterIndex = if (myTopId.isEmpty()) 0
            else myEngineList.indexOfFirst { it.formId == myTopId }.takeIf { it >= 0 } ?: 0
            tempEnemyStarterIndex = if (enemyTopId.isEmpty()) 0
            else enemyEngineList.indexOfFirst { it.formId == enemyTopId }.takeIf { it >= 0 } ?: 0
            android.util.Log.i(
                "LoyFloating",
                "纠正写回: my=${correctedMyTeam?.size} enemy=${correctedEnemyTeam?.size} " +
                    "tempMy=$tempMyStarterIndex tempEnemy=$tempEnemyStarterIndex " +
                    "(myTop=$myTopId enemyTop=$enemyTopId)",
            )
            // ADR-183 批4：协议模式 ⇒ 用**协议确认产物**构造识别结果替身（引擎启动不依赖
            // 视觉识别结果；视觉只补形态）。敌方不可见（0x3bc 敌 <6 只）= 大师以下口径，
            // 交 master_below 让引擎允许敌方占位，待对局中由 0x132c 身份层补槽。
            if (ProtocolCaptureProbe.state.value.running) {
                val enemyHidden = json?.optBoolean("enemyHidden", false) == true
                protocolSyntheticResult = LineupRecognitionViewModel.RecognitionResult(
                    myTeam = correctedMyTeam.orEmpty(),
                    enemyTeam = correctedEnemyTeam.orEmpty(),
                    sceneType = "starter_select",
                    tier = if (enemyHidden) "master_below" else "unknown",
                    confidence = 1.0,
                    ocrText = "",
                    elapsedMs = 0,
                )
                android.util.Log.i(
                    "LoyFloating",
                    "协议确认产物已构造: my=${correctedMyTeam?.size ?: 0} " +
                        "enemy=${correctedEnemyTeam?.size ?: 0} enemyHidden=$enemyHidden",
                )
            }
            startBattleEngineAfterStarterSelect(myWentFirst = null)
        }
    }

    /**
     * 追加一侧纠正后槽位到 labels（改3 · 训练样本；v1.1 增随机槽标签）。
     *
     * 槽位 JSON 结构为面板确认载荷逐槽对象（name/form/isRandom）。
     * - 非随机槽（name 非空）：{side, slot, pet_name, form_id, correct:true}（现状）；
     * - 随机槽（isRandom=true，name 空）：{side, slot, is_random:true, correct:true}——
     *   服务端/训练侧作「随机占位」样本类，不入具体精灵类（D6）。
     * form_id 由纠正后 name+form 经仓库反查（与 [RecognitionService.resolveFormId] 同语义）。
     */
    private suspend fun appendCorrectedSlots(
        labels: org.json.JSONArray,
        side: String,
        arr: org.json.JSONArray?,
        petRepo: com.loyshowdown.core.data.repository.PetRepository,
    ) {
        if (arr == null) return
        for (i in 0 until arr.length()) {
            val s = arr.optJSONObject(i) ?: continue
            val isRandom = s.optBoolean("isRandom", false)
            val name = s.optString("name")
            if (isRandom || name.isBlank()) {
                // 随机槽（含空名占位）：仅标注随机标记，不携带具体精灵
                if (isRandom) {
                    labels.put(
                        org.json.JSONObject().apply {
                            put("side", side)
                            put("slot", i)
                            put("is_random", true)
                            put("correct", true)
                        },
                    )
                }
                continue
            }
            labels.put(
                org.json.JSONObject().apply {
                    put("side", side)
                    put("slot", i)
                    put("pet_name", name)
                    put("form_id", runCatching { petRepo.findFormIdByName(name, s.optString("form")) }.getOrDefault(""))
                    put("correct", true)
                },
            )
        }
    }

    /**
     * 面板确认载荷（每侧 ≤6 槽）→ 引擎输入用 [LineupRecognitionViewModel.RecognizedPet] 列表。
     *
     * v1.1 §4.3-A（r8.6）：优先消费载荷各槽 `formId`（r8.5 起面板选中队伍/编辑槽物化），
     * 缺失时回退 `(name, form)` 仓库反查。列表**保长 6**（空槽/随机槽以空 formId 占位），
     * 与识别结果语义对齐，避免槽位索引错位；随机/空槽在引擎侧由占位保位（`is_placeholder`）。
     *
     * @return 载荷为空（[arr] == null）返回 null，表示「无面板产物」→ 调用方回退已保存队伍。
     */
    private suspend fun buildCorrectedRosterFromPayload(
        petRepo: com.loyshowdown.core.data.repository.PetRepository,
        arr: org.json.JSONArray?,
    ): List<LineupRecognitionViewModel.RecognizedPet>? {
        if (arr == null) return null
        return (0 until SLOT_COUNT).map { i ->
            val s = arr.optJSONObject(i)
            if (s == null) {
                LineupRecognitionViewModel.RecognizedPet(
                    name = "", displayName = null, formId = "", formName = "",
                    skills = emptyList(), hpPercent = null, confidence = 0.0,
                )
            } else {
                val isRandom = s.optBoolean("isRandom", false)
                val petName = s.optString("name", "")
                val formName = s.optString("form", "")
                val resolvedFormId = if (isRandom || petName.isEmpty()) "" else
                    s.optString("formId", "").ifBlank {
                        runCatching { petRepo.findFormIdByName(petName, formName) }.getOrDefault("")
                    }
                LineupRecognitionViewModel.RecognizedPet(
                    name = petName,
                    displayName = null,
                    formId = resolvedFormId,
                    formName = formName,
                    skills = emptyList(),
                    hpPercent = null,
                    confidence = 0.0,
                )
            }
        }
    }

    /**
     * 面板确认载荷 → 我方槽级配装（v1.1 §4.3-A · r8.6 按槽合并）。
     *
     * 底座（未编辑槽 `edited=false`）：
     * - `myTeamSelected=true`：面板选中队伍的槽级配装——载荷各槽内嵌
     *   `formId/nature/ivs/skills/bloodlineType/bloodlineElement`（[LineupSelectionPanel.selectTeamMatch]
     *   物化），直接消费；
     * - `myTeamSelected=false`：回退已保存出战队伍配装 [fallbackConfigs]（下标对齐）。
     *
     * 覆盖（`edited=true` 且非随机槽）：用户手工改选的精灵配装一律以**阵容广场**常见配置带入
     * （[EnemyConfigMatcher.matchSinglePetConfig]，广场无数据返回 null = 该槽无配置，不做 G5 预填）。
     *
     * 随机槽 / 空槽：不产出配装（引擎侧以占位保位，补槽时原位替换）。
     *
     * @return 下标 = 面板槽序号的槽级配装（缺键 = 该槽无配置）。
     */
    private suspend fun buildCorrectedMyConfigs(
        petRepo: com.loyshowdown.core.data.repository.PetRepository,
        arr: org.json.JSONArray?,
        myTeamSelected: Boolean,
        fallbackConfigs: Map<Int, EnemyPetConfig>,
    ): Map<Int, EnemyPetConfig> {
        if (arr == null) return emptyMap()
        val out = mutableMapOf<Int, EnemyPetConfig>()
        for (i in 0 until minOf(SLOT_COUNT, arr.length())) {
            val s = arr.optJSONObject(i) ?: continue
            val name = s.optString("name", "")
            if (s.optBoolean("isRandom", false) || name.isBlank()) continue
            if (s.optBoolean("edited", false)) {
                // 用户改选精灵：走广场单精灵常见配置（无数据 = 无配置）
                val formId = s.optString("formId", "").ifBlank {
                    runCatching { petRepo.findFormIdByName(name, s.optString("form", "")) }
                        .getOrDefault("")
                }
                if (formId.isNotBlank()) {
                    enemyConfigMatcher.matchSinglePetConfig(formId)?.let { out[i] = it }
                }
            } else if (myTeamSelected) {
                // 未编辑槽 + 面板选中队伍：直接消费载荷内嵌的槽级配装
                val formId = s.optString("formId", "")
                if (formId.isNotBlank()) out[i] = buildConfigFromPayloadSlot(s, formId)
            } else {
                // 未编辑槽 + 无选中队伍：回退已保存出战队伍的槽级配装
                fallbackConfigs[i]?.let { out[i] = it }
            }
        }
        return out
    }

    /** 面板载荷槽对象（选中队伍底座）→ [EnemyPetConfig]（字段缺省 = 空值，引擎侧兜底）。 */
    private fun buildConfigFromPayloadSlot(
        slot: org.json.JSONObject,
        formId: String,
    ): EnemyPetConfig {
        val ivs = IntArray(6)
        slot.optJSONArray("ivs")?.let { arr ->
            for (j in 0 until minOf(6, arr.length())) ivs[j] = arr.optInt(j, 0)
        }
        val skills = mutableListOf<String>()
        slot.optJSONArray("skills")?.let { arr ->
            for (j in 0 until arr.length()) {
                arr.optString(j, "").takeIf { it.isNotBlank() }?.let { skills.add(it) }
            }
        }
        return EnemyPetConfig(
            petFormUid = formId,
            natureName = slot.optString("nature", ""),
            ivs = ivs,
            skillNames = skills,
            bloodlineType = slot.optString("bloodlineType", "").ifBlank { null },
            bloodlineElement = slot.optString("bloodlineElement", "").ifBlank { null },
        )
    }

    /** 识别帧 Bitmap → JPEG（改3 · 纠正样本截图落盘格式，quality 85 对齐识别路径）。 */
    private fun bitmapToJpeg(bitmap: Bitmap): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out)
        return out.toByteArray()
    }

    /** 速度线兜底文案（ADR-032 V5 回退路径；FFI 失败/敌方不可见/阵容残缺时使用）。 */

    /**
     * 构建首发选择面板（LineupSelectionPanel）载荷 JSON。
     *
     * 载荷结构对齐 LineupSelectionPanel.show 的 JSON 格式：
     * - state: "result"（识别完成态）
     * - myLineup / enemyLineup: 双方 6 槽精灵（name + form）
     * - petList: 全部精灵名列表（供编辑搜索过滤）
     * - tier: 段位等级（master_below/master_above/unknown）
     * - enemyHidden: 敌方阵容是否隐藏（大师以下推断）
     * - teamMatches: 我方队伍匹配结果（按置信度降序）
     * - preSelectedTeamId / preSelectedMyStarter / preSelectedEnemyStarter:
     *   从「开始对局」按钮携带的战斗预选数据（2026-08-26 · 悬浮对战链路串联），
     *   供 LineupSelectionPanel 高亮预选队伍和首发。
     *
     * ✅ 符合 L1-003（UI 仅渲染，数据转换在 Activity 层）、L1-016（隔离变化点）
     */
    /** 全量精灵名录缓存（PetForm 最细粒度条目，进程内一次加载）。 */
    private var petFormCatalogCache: List<String>? = null

    /**
     * 拉取全量精灵名录（PetForm 最细粒度，2026-08-27 用户指定）。
     *
     * 条目格式对齐 [com.loyshowdown.app.overlay.LineupSelectionPanel.splitPetForm] 的
     * 「名称（形态）」契约：formName 为空（默认形态）输出纯名称；搜索列表可按种族名或
     * 形态名命中，选中后以 {name, form} 写回槽位。
     * 此前载荷漏注入 petList 导致浮窗编辑搜索恒为空。
     */
    private suspend fun loadPetFormCatalog(): List<String> {
        petFormCatalogCache?.takeIf { it.isNotEmpty() }?.let { return it }
        val loaded = runCatching {
            EntryPointAccessors.fromApplication(applicationContext, ActivityEntryPoint::class.java)
                .petRepository()
                .getAllPets()
                .map { if (it.formName.isBlank()) it.petName else "${it.petName}（${it.formName}）" }
                .distinct()
                .sorted()
        }.onFailure {
            android.util.Log.w("MainActivity", "精灵名录加载失败(编辑搜索将不可用): ${it.message}")
        }.getOrDefault(emptyList())
        // **只在非空时缓存**（2026-10-23 修）：旧实现把失败得到的空列表也写进缓存 ⇒
        // 「Repository not initialized」一次之后整进程再也不会重试（实机：面板搜索恒空、
        // 提示「名录未就绪」）。空结果视为「暂不可得」，调用方按需重试。
        if (loaded.isNotEmpty()) petFormCatalogCache = loaded
        return loaded
    }

    /**
     * 段位徽章识别载荷（2026-11-03 用户需求）。
     *
     * 实际实现效果：拿**首发整屏截图**（识别管线本帧的 `uiState.screenshot`）裁左右两侧
     * 徽章 → 金环定位 → 取盾牌内腔色判档 → 数罗马数字 → 落盘裁剪图，返回
     * `{source, my:{...}, enemy:{...}}`。无截图（未开截屏权限）⇒ `{source:"none"}`，
     * 面板显「段位未识别」，**不猜**（L1-019）。
     *
     * 为什么放在载荷里：首发面板是用户肉眼验证的唯一入口（用户 2026-11-03 口径），
     * 同时裁剪图落盘 + index.jsonl 累积色值样本，用于把其余档位的阈值从
     * 「奖励页文字色推得」收敛成「徽章实拍标定」。
     */
    private suspend fun buildTierBadgePayload(): String {
        val epoch = ProtocolCaptureProbe.state.value.epoch
        // 协议模式下面板由 FloatingBallService 装配（另一条载荷链），两条链共用本单例缓存。
        com.loyshowdown.app.overlay.TierBadgeProbe.ensure(this, epoch)
        // ① 识别管线本帧截图（MediaProjection；未开权限时为空）——有就用它，省一次截屏
        val shot = lineupRecognitionViewModel.uiState.value.screenshot
        if (shot != null) {
            return withContext(kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    com.loyshowdown.app.overlay.TierBadgeDetector
                        .detect(this@MainActivity, shot, epoch)
                        .toJson().toString()
                }.getOrElse {
                    android.util.Log.w("LoyFloating", "段位徽章识别失败: ${it.message}")
                    org.json.JSONObject().put("source", "none").put("note", "识别异常: ${it.message}").toString()
                }
            }
        }
        // ② 无本帧截图 ⇒ 读单例（它内部走 截屏服务 → 无障碍截图 两级兜底）
        return com.loyshowdown.app.overlay.TierBadgeProbe.json(epoch)
    }

    private suspend fun buildLineupPanelPayload(
        result: LineupRecognitionViewModel.RecognitionResult,
    ): String {        val petRepo = EntryPointAccessors.fromApplication(
            applicationContext, ActivityEntryPoint::class.java,
        ).petRepository()
        /** 该种族的**唯一**非空形态名：单形态种族直接带出；多形态无法凭识别区分，留空交编辑搜索。 */
        suspend fun uniqueForm(species: String): String {
            val forms = runCatching { petRepo.formsByName(species) }.getOrDefault(emptyList())
            val result = forms.mapNotNull { f -> f.formName.takeIf { it.isNotBlank() } }.distinct().singleOrNull() ?: ""
            android.util.Log.i(
                "LoyFloating",
                "[Form反查] species=$species forms=${forms.size} " +
                    "formNames=${forms.map { it.formName }} -> result=$result",
            )
            return result
        }

        val json = org.json.JSONObject().apply {
            put("state", "result")
            put("tier", result.tier)
            put("enemyHidden", result.tier == "master_below")
            // 段位徽章（2026-11-03）：首发整屏截图 → 双方徽章颜色/小级（TierBadgeDetector）。
            // 无截屏权限时 source=none，面板显「段位未识别」——不猜（L1-019）。
            put("tierBadge", buildTierBadgePayload())
            // G7 双方分数/玩家名（2026-09-04）：首发界面识别值进载荷供面板展示；
            // 分数区域未标定 / 未识别时为空串（面板空值不渲染）。玩家名原样透传
            // （会话侧已由 VM 识别填充，此处从会话取保证与结算判定同源）。
            put("myScore", lineupRecognitionViewModel.battleSession.data.myScore)
            put("enemyScore", lineupRecognitionViewModel.battleSession.data.enemyScore)
            put("myPlayerName", lineupRecognitionViewModel.battleSession.data.myPlayerName)
            put("enemyPlayerName", lineupRecognitionViewModel.battleSession.data.enemyPlayerName)
            put("myLineup", org.json.JSONArray().apply {
                for (i in 0 until 6) {
                    val pet = result.myTeam.getOrNull(i)
                    put(org.json.JSONObject().apply {
                        put("name", pet?.name ?: "")
                        // 形态优先取识别命中的 form_name（form 级识别 2026-08-27）；
                        // 空时回退名录唯一形态反查，再空则留待编辑搜索补选
                        put("form", pet?.formName?.takeIf { it.isNotBlank() }
                            ?: if (pet?.name.isNullOrEmpty()) "" else uniqueForm(pet!!.name))
                        put("nickname", pet?.displayName ?: "")
                        // v1.1 随机信号透传（2026-09-08）：识别层问号角标判定经 pet.isRandom
                        // 进入载荷（true = 随机占位）；false = 非随机（仍可手动置位）
                        put("isRandom", pet?.isRandom == true)
                        // ADR-013 S1-2：槽位 NCC 置信度透传（面板低置信高亮「建议确认」）
                        put("confidence", pet?.confidence ?: 0.0)
                    })
                }
            })
            put("enemyLineup", org.json.JSONArray().apply {
                for (i in 0 until 6) {
                    val pet = result.enemyTeam.getOrNull(i)
                    put(org.json.JSONObject().apply {
                        put("name", pet?.name ?: "")
                        put("form", pet?.formName?.takeIf { it.isNotBlank() }
                            ?: if (pet?.name.isNullOrEmpty()) "" else uniqueForm(pet!!.name))
                        put("nickname", pet?.displayName ?: "")
                        // 随机信号敌方槽补透传（面板读取端一直支持，此前仅我方写入）：
                        // 大师以上敌方随机槽经问号角标识别后同样应显示「随机」
                        put("isRandom", pet?.isRandom == true)
                        // ADR-013 S1-2：槽位置信度透传
                        put("confidence", pet?.confidence ?: 0.0)
                    })
                }
            })
            // 队伍匹配结果（按置信度降序，供 LineupSelectionPanel 展示候选队伍列表）
            put("teamMatches", org.json.JSONArray().apply {
                result.teamMatches.forEach { match ->
                    put(org.json.JSONObject().apply {
                        // TeamMatchResult 仅暴露 teamName（契约层 DTO，无 Team.id），
                        // teamId 复用 teamName 作为唯一标识（LineupSelectionPanel 按 teamName 展示）。
                        put("teamId", match.teamName)
                        put("teamName", match.teamName)
                        put("matchCount", match.matchCount)
                        put("totalRecognized", match.totalRecognized)
                        put("confidence", match.confidence)
                        put("confidenceDisplay", match.confidenceDisplay)
                        // 共鸣魔法名称：由 TeamMatchResult.resonanceMagicItemId 反查
                        //（ResonanceMagics.byItemId；未配置/未知时为空串，面板按无共鸣渲染）
                        put("resonanceMagicName", ResonanceMagics.byItemId(match.resonanceMagicItemId)?.name ?: "")
                        // 槽级真实配装透传（2026-09-10 起替代旧的压缩 petNames 列表）：
                        // **保长 6**、下标 = 队伍槽序号；随机槽 isRandom=true（name 空）、空槽 name 空
                        // 且 isRandom=false。面板按槽对齐填充，修正「压缩列表 + 下标填充」导致的
                        // 有随机槽时其后全部槽位错位（随机槽还被强制置为非随机）的历史缺陷。
                        put("slots", org.json.JSONArray().apply {
                            match.slots.forEach { slot ->
                                put(org.json.JSONObject().apply {
                                    put("index", slot.index)
                                    put("name", slot.petName)
                                    put("form", slot.formName)
                                    put("formId", slot.formId)
                                    put("isRandom", slot.isRandom)
                                    put("nature", slot.natureName)
                                    put("ivs", org.json.JSONArray().apply {
                                        slot.ivs.forEach { put(it) }
                                    })
                                    put("skills", org.json.JSONArray().apply {
                                        slot.skillNames.forEach { put(it) }
                                    })
                                    // 血脉语义（L2-011 单一真相源解析结果）：leader / type + 元素英文名
                                    //（面板按需渲染；空串 = 无血脉）
                                    put("bloodlineType", slot.bloodlineType ?: "")
                                    put("bloodlineElement", slot.bloodlineElement ?: "")
                                })
                            }
                        })
                    })
                }
            })

            // ── 战斗预选数据注入（2026-08-26 · 悬浮对战链路串联） ──
            // 从 FloatingBallService.consumePendingBattleContext() 取出一次性预选数据，
            // 注入载荷供 LineupSelectionPanel 高亮预选队伍和首发精灵。
            // 预选数据此处只读不清（peek）——真正消费留给谁先手链路的敌方阵容重建，
            // 防双消费（2026-08-27）
            floatingService?.peekPendingBattleContext()?.let { ctx ->
                ctx.getString(com.loyshowdown.app.overlay.FloatingBallService.EXTRA_TEAM_ID)?.let {
                    put("preSelectedTeamId", it)
                }
                if (ctx.containsKey(com.loyshowdown.app.overlay.FloatingBallService.EXTRA_MY_STARTER_INDEX)) {
                    put("preSelectedMyStarter", ctx.getInt(com.loyshowdown.app.overlay.FloatingBallService.EXTRA_MY_STARTER_INDEX))
                }
                if (ctx.containsKey(com.loyshowdown.app.overlay.FloatingBallService.EXTRA_ENEMY_STARTER_INDEX)) {
                    put("preSelectedEnemyStarter", ctx.getInt(com.loyshowdown.app.overlay.FloatingBallService.EXTRA_ENEMY_STARTER_INDEX))
                }
                ctx.getString(com.loyshowdown.app.overlay.FloatingBallService.EXTRA_ENEMY_PETS_JSON)?.let {
                    put("preSelectedEnemyPets", org.json.JSONArray(it))
                }
            }

            // ── 精灵名录注入（PetForm 最细粒度「名称（形态）」条目）──
            // 浮窗槽位编辑搜索的数据源；此前声明在文档却从未写入 → 搜索恒空（2026-08-27 修复）
            put("petList", org.json.JSONArray(loadPetFormCatalog()))
        }
        // 段位判定诊断（2026-08-31）：定位「大师以下未识别」——打印识别管线下发的 tier 与敌方推断值。
        android.util.Log.w(
            "LoyFloating",
            "首发载荷: tier=${result.tier} enemyHidden=${result.tier == "master_below"} " +
                "scene=${result.sceneType}",
        )
        return json.toString()
    }

    override fun onDestroy() {
        // ADR-298 批1：会话作用域为进程级（BattleSessionState），此处不再取消——
        // 对局中 Activity 被销毁时协议驱动链继续存活（服务销毁才是会话终点）。
        // 对局不活跃时顺手摘除宿主引用（防旧实例滞留）；对局中保留（批1 已知代价）。
        ProtocolSessionPhase.state.value.let {
            if (it.phase != ProtocolSessionState.BATTLE && it.phase != ProtocolSessionState.STARTER) {
                com.loyshowdown.app.overlay.BattleSessionState.host = null
            }
        }
        if (serviceBound) {
            try {
                unbindService(serviceConnection)
            } catch (_: Exception) {
            }
            serviceBound = false
        }
        super.onDestroy()
    }

    /**
     * 深链热启动处理（P2-5，2026-09-01）。
     *
     * launchMode=singleTop + ACTION_VIEW intent-filter：App 已在栈顶时点击分享链接
     * 会走此回调而非重建 onCreate。更新 [initialDeepLinkRoute] 后由
     * LoyShowdownApp 的 `initialDeepLinkRoute` 参数驱动 NavHost 导航
     * （该参数读取为 Compose 状态，重组后经 LaunchedEffect 消费）。
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val route = if (intent.getBooleanExtra(EXTRA_OPEN_ASSISTANT_PERMISSIONS, false)) {
            "floating_battle_test"
        } else {
            DeepLinkParser.resolve(intent)
        }
        route?.let { initialDeepLinkRoute = it }
    }

    // ── 阵容分享方法 ──────────────────────────────────────────

    private fun shareImage(path: String) {
        val file = File(path)
        val uri: android.net.Uri = androidx.core.content.FileProvider.getUriForFile(
            this,
            "$packageName.fileprovider",
            file
        )

        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "image/png"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }

        startActivity(Intent.createChooser(intent, "分享阵容"))
    }
}
