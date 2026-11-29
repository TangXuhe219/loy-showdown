package com.loyshowdown.app.ui.screens

import com.loyshowdown.app.R
import androidx.compose.ui.res.stringResource
import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Article
import androidx.compose.material.icons.filled.Casino
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.CompareArrows
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.MeetingRoom
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.RadioButtonChecked
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.google.gson.JsonObject
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.feature.battleui.CustomRoomPanel
import com.loyshowdown.core.ui.components.HarmonyCard
import com.loyshowdown.core.ui.components.FilterDropdown
import com.loyshowdown.core.ui.components.PetAvatarKey
import com.loyshowdown.core.ui.components.PetAvatarRow
import com.loyshowdown.core.ui.components.MarkdownPlainText
import com.loyshowdown.core.ui.components.ResonanceMagicIcon
import com.loyshowdown.core.ui.components.SectionLabel
import com.loyshowdown.core.ui.components.UtilityCard
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.battleui.CustomRoomViewModel
import com.loyshowdown.app.viewmodel.ShowdownHubViewModel
import com.loyshowdown.app.viewmodel.HubAdCard
import com.loyshowdown.app.capture.ProtocolCaptureHints
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.di.FloatingBallEntryPoint
import com.loyshowdown.app.ui.components.ASSISTANT_GUIDE_DONE
import com.loyshowdown.app.ui.components.ASSISTANT_GUIDE_ENABLED_TIP
import com.loyshowdown.app.ui.components.ASSISTANT_GUIDE_PREFS
import com.loyshowdown.app.ui.components.AssistantEnvironment
import com.loyshowdown.app.ui.components.AssistantFirstRunSpotlight
import com.loyshowdown.app.ui.components.FloatingAssistantCard
import com.loyshowdown.app.ui.components.FloatingAssistantPreflightSheet
import com.loyshowdown.app.ui.components.FloatingAssistantVpnPill
import com.loyshowdown.app.ui.components.assistantOnboardingStepText
import com.loyshowdown.app.ui.components.openAutostartSettings
import com.loyshowdown.app.ui.components.openBetaApplyPage
import com.loyshowdown.app.ui.components.openNotificationSettings
import com.loyshowdown.app.ui.components.openOverlayPermissionSettings
import com.loyshowdown.app.ui.components.openUsageAccessSettings
import com.loyshowdown.app.ui.components.readAssistantEnvironment
import com.loyshowdown.app.ui.components.readAssistantGate
import com.loyshowdown.app.ui.components.requestIgnoreBatteryOptimization
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Showdown Hub —— 对战主入口（Tab 0），忠实复刻 Flutter ShowdownHubPage（2026-08-22 / 2026-08-23 对齐补齐）。
 *
 * 视觉对齐（逐像素复刻 Flutter）：
 * - 文章轮播占顶部弹性区（Expanded/weight(1f)），卡片 16dp 圆角 + 主色软底
 * - 固定区自上而下：左右互搏 → 悬浮战斗助手 → 全局搜索 → 模式选择+开始匹配
 *   → 当前出战阵容
 *   （2026-09-02 收敛：原手动「战斗助手」分析页下线——卡位改为权限感知的悬浮助手智能入口。
 *   2026-10-27 ADR-201 D2 起，**整卡点击 = 进「悬浮助手权限检查页」**，启停只走右侧 Switch /
 *   标题行「识别」药丸；权限缺失时开关先打开分层预检面板。
 *   2026-10-28 增：首次使用聚光灯引导（指向本卡）→ 引导态预检（每项可展开「怎么开」）→
 *   首次开启成功后的「接下来三步」提示；持久标记见 ASSISTANT_GUIDE_PREFS。）
 * - 入口卡 = HarmonyUtilityCard(tintAura)：白底 + 16dp 圆角 + 右下标准中性阴影
 *   （offset4/blur10/alpha0.10）+ 标题 titleMedium(16sp w600, -0.22sp 字距, 黑89%)
 *   + 副标题 bodySmall(12sp, -0.14sp, 黑40%) + 右侧 28dp 品牌色图标 + 按压 scale(0.96)
 * - 模式选择 = OutlinedButton（图标+标签+下拉箭头）→ 点击弹 modal bottom sheet（Radio 3 模式；
 *   自建房间模式因 Android 无联机基础设施未实现 [TODO-联机]）
 * - 开始匹配 = 胶囊形 FilledButton（flash_on 图标，与 Flutter button-primary 一致）
 * - 出战阵容卡 = UtilityCard 风格；无队伍时展示「暂未选择阵容,点击创建或选择」；
 *   加载中展示 96dp 进度卡；点击卡片弹「切换阵容」底部弹窗（单选 + 新建/编辑）
 * - 消息入口 = 信封图标 + 红底白字未读角标（99+ 上限）；未登录点击跳登录页，已登录跳消息中心
 *
 * 数据（对齐 Flutter Provider）：
 * - 文章轮播：GET /articles Top6 + 本地占位广告穿插（每 2 篇文章 1 广告循环复用）
 *   + 自动切换（文章 3s / 广告 31s 兜底）+ 手动滑动暂停 5s 恢复 + 指示器圆点
 *   （2026-09-16 对齐 Flutter article_carousel.dart，0906 P1-3 闭合；ShowdownHubViewModel）
 * - 出战阵容：DataStore 持久化选中恢复 → 内存已选 → 首支兜底
 *   （2026-09-16 对齐 Flutter selectedTeamIdProvider，0906 ②闭合；SelectedTeamStore）
 * - 消息未读角标：互动通知未读 + 私信未读 + 官方消息未读合计（未登录为 0；
 *   GET /social/notifications/unread-count + GET /social/messages/unread-count
 *   + GET /api/messages/unread-count）
 *
 * ✅ L1-003 / L1-007 / L2-007
 */
/** 首次使用引导的持久标记在 AssistantPermissionGuide.kt（与设置页「重新查看新手引导」共用同一组 key）。 */

@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
internal fun ShowdownHubScreen(
    navController: NavController,
    hubViewModel: ShowdownHubViewModel = hiltViewModel(),
    roomViewModel: CustomRoomViewModel = hiltViewModel(),
) {
    val hubUiState by hubViewModel.uiState.collectAsStateWithLifecycle()
    val roomUiState by roomViewModel.uiState.collectAsStateWithLifecycle()
    var selectedMode by remember { mutableStateOf("ai") }
    var searchQuery by remember { mutableStateOf("") }
    // 切换阵容底部弹窗（对齐 Flutter _showTeamSwitcher：modal bottom sheet）。
    var showTeamSwitcher by remember { mutableStateOf(false) }
    // 自建房间浮窗（C2，2026-08-24 联机接入）。
    var showRoomPanel by remember { mutableStateOf(false) }
    // 无出战阵容提示（对齐 Flutter battle_entry SnackBar「请先选择一支出战阵容」）。
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    // i18n：onClick 非 @Composable，提前取好消息文案（ADR-010 S2）。
    val needLoginMsg = stringResource(R.string.showdown_need_login)
    val selectTeamFirstMsg = stringResource(R.string.showdown_select_team_first)
    val noTeamHintMsg = stringResource(R.string.showdown_no_team_hint)
    // 悬浮助手入口提示文案（onClick 非 @Composable，提前取好；ADR-010 S2）。
    val floatStartToast = stringResource(R.string.showdown_floating_start_toast)
    val floatStartFailed = stringResource(R.string.showdown_floating_start_failed)
    val floatStopToast = stringResource(R.string.showdown_floating_stop_toast)
    val floatVpnDenied = stringResource(R.string.showdown_floating_vpn_denied)
    // 开始匹配 / 自建房间按钮状态文案（onClick 非 @Composable，提前取好；ADR-010 S2）。
    val startMatchLabel = stringResource(R.string.showdown_start_match)
    val startSelfCombatLabel = stringResource(R.string.showdown_start_self_combat)
    val startBattleLabel = stringResource(R.string.showdown_start_battle)
    val waitingHostLabel = stringResource(R.string.showdown_waiting_host)
    val enteringBattleLabel = stringResource(R.string.showdown_entering_battle)
    val creatingRoomLabel = stringResource(R.string.showdown_creating_room)

    // ── 悬浮战斗助手入口卡状态（2026-10-26 分层权限门 + VPN 开关） ──
    // 行为：未获内测资格 → 申请页；权限未齐备 → 分层预检面板；权限已齐备 → 卡片变 VPN 开关，
    // 开启先弹本应用确认窗，再走系统 VPN 授权窗；采集中 → 卡片变色，点击关闭。
    // 控制器经 FloatingBallEntryPoint 注入（ADR-007：实现保留 app 壳，UI 层仅持契约引用）。
    val context = LocalContext.current
    val floatingEntryPoint = remember {
        EntryPointAccessors.fromApplication(
            context.applicationContext,
            FloatingBallEntryPoint::class.java,
        )
    }
    val floatingBallController = remember { floatingEntryPoint.controller() }
    val notificationCard = remember { floatingEntryPoint.assistantNotificationCard() }
    // 协议采集状态（VPN 开关的真实态）：只投影「是否运行 + 一条健康提示」，
    // 避免 Service 每秒 publish 全量 State 时整页重组（L1-011）。
    val assistantLive by remember {
        ProtocolCaptureProbe.state
            .map { s ->
                val hint = ProtocolCaptureHints.shortMessage(
                    stalled = s.running && s.captureStalled,
                    predatesProbe = s.running && s.connectionsPredateProbe,
                    noTraffic = s.running && s.noTraffic,
                    protocolSilent = s.running && s.protocolSilent,
                    protocolSilentSeconds = s.protocolSilentSeconds,
                    error = s.error,
                )
                AssistantLive(
                    running = s.running,
                    healthHint = if (s.running) hint else null,
                    // 未运行但已有错误（启动失败/FFI 异常）：回显到卡片，避免「点了没反应」。
                    errorHint = if (!s.running) hint else null,
                )
            }
            .distinctUntilChanged()
    }.collectAsStateWithLifecycle(
        initialValue = AssistantLive(running = false, healthHint = null, errorHint = null),
    )
    var ballRunning by remember { mutableStateOf(floatingBallController.isRunning(context)) }
    // 采集服务真实运行态（ActivityManager 查询；与内存态 [assistantLive] 分开，用于纠正显示）。
    var captureServiceRunning by remember {
        mutableStateOf(com.loyshowdown.app.capture.ProtocolCaptureProbe.isServiceRunning(context))
    }

    /**
     * 卡片 / 开关 / 预检页共用的「运行中」判据 = 内存态 ∪ **服务真实态**。
     *
     * 实机 2026-11-02：内存态与真实服务脱节时，UI 会一直显示「已关闭」，而 VPN 仍常驻；
     * 以真实服务兜底后，只要服务在跑，开关就显示「开」并给出关闭入口。
     */
    val assistantRunning = assistantLive.running || captureServiceRunning

    var gate by remember {
        mutableStateOf(readAssistantGate(context, hubUiState.capabilityAllowed, floatingBallController))
    }
    var vpnStarting by remember { mutableStateOf(false) }
    var showPreflight by remember { mutableStateOf(false) }
    var showVpnConfirm by remember { mutableStateOf(false) }

    // 2026-11-08 用户报障：从**通知栏**关闭后回到本页，卡片仍显示「开启 / 识别开」，
    // 再点一次开关才变「关闭」。根因：`ballRunning` / `captureServiceRunning` 是
    // `remember` 快照，只在 ON_RESUME 或本页动作时刷新；状态在页面可见期间被外部
    // 改变（通知卡、系统回收、悬浮球自己退出）时，页面没有任何刷新时机。
    // 门控同样会过期：无障碍 `isAvailable` = 服务实例非空，而实例在系统
    // `onServiceConnected` 之后才出现——onResume 早于它时读到「不可用」，此后截屏
    // 其实已经能用，UI 却一直显示失效。
    // 这里在页面可见期间按秒对齐真实状态；值不变时 state 相等，不会触发重组。
    LaunchedEffect(Unit) {
        while (true) {
            val ballNow = floatingBallController.isRunning(context)
            if (ballNow != ballRunning) ballRunning = ballNow
            val captureNow = com.loyshowdown.app.capture.ProtocolCaptureProbe
                .isServiceRunning(context)
            if (captureNow != captureServiceRunning) captureServiceRunning = captureNow
            val gateNow = readAssistantGate(context, hubUiState.capabilityAllowed, floatingBallController)
            if (gateNow != gate) gate = gateNow
            delay(1_000)
        }
    }

    // ── 2026-10-28 首次使用引导 + 环境真值（通知 / 电池优化） ──
    // 触发口径：有内测资格 + 从未完成过引导 + 入口卡已完成首帧布局（拿到锚点矩形）。
    // 「稍后再说」只在本进程内静默，下次启动仍会出现——用户反馈的核心正是「不知道要先开什么」。
    val guidePrefs = remember {
        context.getSharedPreferences(ASSISTANT_GUIDE_PREFS, Context.MODE_PRIVATE)
    }
    var environment by remember { mutableStateOf(readAssistantEnvironment(context)) }
    var assistantCardBounds by remember { mutableStateOf<Rect?>(null) }
    // 引导层所在的 Box 在窗口中的原点（用于把 boundsInWindow 换算到引导层坐标）。
    var guideOrigin by remember { mutableStateOf(Offset.Zero) }
    var guideStep by remember { mutableStateOf<Int?>(null) }
    var guideSuppressed by remember { mutableStateOf(false) }
    var guidedPreflight by remember { mutableStateOf(false) }
    var showEnabledTip by remember { mutableStateOf(false) }
    // 页面滚动状态（首次引导要先把入口卡滚进视野，聚光灯的洞才不会落在屏幕外）。
    val hubScrollState = rememberScrollState()

    // 通知栏卡片（2026-10-26）：首次获得内测资格时申请一次通知权限；授予后刷新卡片。
    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted -> if (granted) notificationCard.refresh() }
    LaunchedEffect(hubUiState.capabilityAllowed) {
        if (!hubUiState.capabilityAllowed) return@LaunchedEffect
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@LaunchedEffect
        if (ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        ) {
            return@LaunchedEffect
        }
        val prefs = context.getSharedPreferences("loy_notification", Context.MODE_PRIVATE)
        if (prefs.getBoolean("assistant_card_asked", false)) return@LaunchedEffect
        prefs.edit().putBoolean("assistant_card_asked", true).apply()
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    fun refreshAssistantGate() {
        gate = readAssistantGate(context, hubUiState.capabilityAllowed, floatingBallController)
        environment = readAssistantEnvironment(context)
        ballRunning = floatingBallController.isRunning(context)
        // 实机 2026-11-02：采集是否在跑以**服务真实状态**为准（内存态会与真实服务脱节，
        // 表现为「卡片显示已关闭、VPN 仍常驻」）。
        captureServiceRunning = com.loyshowdown.app.capture.ProtocolCaptureProbe
            .isServiceRunning(context)
    }

    fun doEnableAssistant() {
        // ADR-235 AD-5：Beta 闸预检——Probe.start 被闸拦截时不回写任何状态（静默 fail-closed），
        // 不预检会让下方「等 Service 回写」循环空转满 8s（期间开关整体点不动）。
        if (!com.loyshowdown.app.data.CapabilityGate.isAllowed()) {
            // 实机 2026-11-02「开关点不动」：requestEnableAssistant 会先把 vpnStarting 置 true
            // 再拉系统授权窗，授权回来若在此处提前 return，标志位永远不复位 ⇒ 开关变死态。
            vpnStarting = false
            scope.launch { snackbarHostState.showSnackbar(floatStartFailed) }
            return
        }
        // ADR-235 AD-1/AD-3：先落用户意图位，再拉服务（MainActivity 的 resume 收口以意图位为准）。
        com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, true)
        // 先起协议采集（Beta 闸在 Probe.start 内部 fail-closed），再起悬浮球；
        // 成功与否以 Service 回写的真实状态为准，不在点击瞬间报「已开启」。
        vpnStarting = true
        val initialError = ProtocolCaptureProbe.state.value.error
        ProtocolCaptureProbe.start(context)
        if (!floatingBallController.isRunning(context)) {
            floatingBallController.start(context)
        }
        ballRunning = floatingBallController.isRunning(context)
        refreshAssistantGate()
        scope.launch {
            // 等 Service 回写（成功 or 新错误），最多 8s。
            val deadline = System.currentTimeMillis() + 8_000L
            while (System.currentTimeMillis() < deadline) {
                val s = ProtocolCaptureProbe.state.value
                if (s.running || (s.error != null && s.error != initialError)) break
                delay(200)
            }
            if (!vpnStarting) return@launch
            vpnStarting = false
            refreshAssistantGate()
            val s = ProtocolCaptureProbe.state.value
            snackbarHostState.showSnackbar(if (s.running) floatStartToast else floatStartFailed)
            // 首次成功开启：补一张「接下来三步」提示（此前只弹一句 Toast，用户不知道下一步做什么）。
            if (s.running && !guidePrefs.getBoolean(ASSISTANT_GUIDE_ENABLED_TIP, false)) {
                showEnabledTip = true
            }
        }
    }

    // Activity Result 必须在组合期无条件注册：用户确认本应用弹窗后，若尚未授权 VPN，
    // 再拉起系统 VpnService.prepare 授权窗；OK 才真正启动。
    val vpnConsentLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            // 授权结果写缓存：门控高频刷新只读缓存，不再每次 prepare()（会踢掉其它 VPN）。
            com.loyshowdown.app.data.VpnConsentStore.setGranted(context, true)
            doEnableAssistant()
        } else {
            com.loyshowdown.app.data.VpnConsentStore.setGranted(context, false)
            vpnStarting = false
            scope.launch { snackbarHostState.showSnackbar(floatVpnDenied) }
        }
    }

    fun requestEnableAssistant() {
        val consent = runCatching { VpnService.prepare(context) }.getOrNull()
        if (consent != null) {
            vpnStarting = true
            vpnConsentLauncher.launch(consent)
        } else {
            com.loyshowdown.app.data.VpnConsentStore.setGranted(context, true)
            doEnableAssistant()
        }
    }

    fun stopAssistant() {
        vpnStarting = false
        // ADR-235 AD-3：先落用户意图位——MainActivity 的 resume / 资格订阅据此不再复活已关闭的球。
        com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, false)
        ProtocolCaptureProbe.stop(context)
        floatingBallController.stop(context)
        ballRunning = false
        refreshAssistantGate()
        scope.launch { snackbarHostState.showSnackbar(floatStopToast) }
    }

    fun toggleAssistant(wanted: Boolean) {
        if (vpnStarting) return
        when {
            !wanted -> stopAssistant()
            // B1（2026-10-27）：先判登录——未登录去申请页也拿不到资格（Web 与 App 登录态不
            // 共享），先引导登录；此前未登录用户被直接带去 Web 申请页。
            !hubUiState.capabilityAllowed -> {
                if (!hubUiState.isLoggedIn) navController.navigate("login") else openBetaApplyPage(context)
            }
            !gate.ready -> showPreflight = true
            else -> showVpnConfirm = true
        }
    }

    // 页面可见（从系统设置 / 游戏返回）时刷新权限与服务状态（复用 FloatingBattleTestScreen 模式）。
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                refreshAssistantGate()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    // Beta 资格异步加载完成后同步权限门（卡片的申请态/开关态）。
    LaunchedEffect(hubUiState.capabilityAllowed) { refreshAssistantGate() }

    // 首次使用引导：拿到内测资格、入口卡完成首帧布局后出现一次。
    // 已完成（持久标记）或本次已「稍后再说」则不打扰。
    LaunchedEffect(hubUiState.capabilityAllowed, assistantCardBounds, guideSuppressed) {
        if (guideSuppressed) return@LaunchedEffect
        if (!hubUiState.capabilityAllowed) return@LaunchedEffect
        if (guidePrefs.getBoolean(ASSISTANT_GUIDE_DONE, false)) return@LaunchedEffect
        if (guideStep != null) return@LaunchedEffect
        val anchor = assistantCardBounds ?: return@LaunchedEffect
        // 先把卡片滚到视口上部（留出浮卡空间），再显示聚光灯。
        val target = (hubScrollState.value + anchor.top - 220f).toInt().coerceAtLeast(0)
        if (kotlin.math.abs(target - hubScrollState.value) > 24) {
            hubScrollState.animateScrollTo(target)
            delay(300)
        }
        guideStep = 0
    }

    // 自建房间开始对战 → 导航在线对战（matchType=pvp_room；pvp_room 不评分不点评）。
    LaunchedEffect(roomUiState.starting) {
        if (roomUiState.starting) {
            val roomId = roomUiState.roomId
            val playerId = roomUiState.playerId
            val teamId = hubUiState.selectedTeam?.id
            roomViewModel.stop() // 停止本地轮询并复位（房间移交对战会话，服务端保留）。
            if (roomUiState.format == "draft3v3") {
                // 3v3 选秀房间（2026-10-15 D5 同流程）：先进征召页，完成后移交 online_battle
                //（pvp_room 语义不变：本地战绩照落、排除训练上传与点评）。
                navController.navigate("draft_live?roomId=$roomId&playerId=$playerId")
            } else {
                navController.navigate(
                    "online_battle?teamId=$teamId&roomId=$roomId" +
                        "&playerId=$playerId&matchType=pvp_room",
                )
            }
            showRoomPanel = false
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        modifier = Modifier.semantics { testTag = "scaffold_showdown_hub" },
    ) { padding ->
        // 内容层 + 首次引导层叠在同一个 Box：聚光灯要盖住整页并把入口卡「挖」出来，
        // 由本 Box 的窗口原点校正坐标（target 来自 boundsInWindow）。
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .onGloballyPositioned { guideOrigin = it.localToWindow(Offset.Zero) },
        ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                // 内容可超出首屏（小屏/大字号时文章专区不应被 weight 压没），整页可滚动。
                .verticalScroll(hubScrollState),
        ) {
            // ── 顶部标题行（无背景框，2026-08-22 用户要求 tab 根页不显示顶栏） ──
            // 对齐 Flutter 桌面端无 AppBar 布局：标题作为内容区首行，右侧保留操作按钮。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = Tokens.Spacing.Xl, end = Tokens.Spacing.Sm, top = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.nav_showdown),
                    // 2026-11-03 B4-8 像素级对齐批：品牌主标题由 H2Size(24)/Bold/Display
                    // 改为 tokens.json `brandTitle`（36/600/-0.5），与 Web 首页品牌标题同源。
                    fontSize = Tokens.BrandTitle.FontSize,
                    fontWeight = FontWeight(Tokens.BrandTitle.FontWeight),
                    letterSpacing = Tokens.BrandTitle.LetterSpacing,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.weight(1f))
                // 2026-10-26 用户口径：消息入口（后续可换「远行商人」）+ VPN 开关同排容纳；
                // 开关与入口卡同一状态机（缺权限→预检面板；就绪→确认窗→系统 VPN 授权）。
                FloatingAssistantVpnPill(
                    running = assistantRunning,
                    starting = vpnStarting,
                    onClick = { toggleAssistant(!assistantRunning) },
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                // 消息中心入口（对齐 Flutter _MessageEntryButton：信封图标 + 红底白字未读角标）。
                // 未读数 = 互动通知未读 + 私信未读 + 官方消息未读合计（hubUiState.unreadCount，
                // 未登录为 0）。点击按登录态分流：已登录 → 消息中心，未登录 → 登录页（对齐 Flutter）。
                // 32dp 紧凑尺寸：标题行不再被 IconButton 48dp 默认触摸区撑高。
                IconButton(
                    onClick = {
                        if (hubUiState.isLoggedIn) {
                            navController.navigate("message_center")
                        } else {
                            navController.navigate("login")
                        }
                    },
                    modifier = Modifier.size(32.dp),
                ) {
                    Box {
                        Icon(
                            Icons.Default.Mail,
                            contentDescription = stringResource(R.string.showdown_messages),
                            tint = LoyThemeColors.TextPrimary,
                            modifier = Modifier.size(18.dp),
                        )
                        if (hubUiState.unreadCount > 0) {
                            // 红底白字角标（99+ 上限；红底取 Error 状态色，对齐 Flutter AppColors.error）。
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .offset(x = 4.dp, y = (-4).dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                                    .background(LoyThemeColors.Error)
                                    .border(1.5.dp, MaterialTheme.colorScheme.surface, RoundedCornerShape(Tokens.Radius.Md))
                                    .defaultMinSize(minWidth = 16.dp, minHeight = 12.dp)
                                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = if (hubUiState.unreadCount > 99) "99+" else "${hubUiState.unreadCount}",
                                    fontSize = Tokens.Text.TinySize,
                                    fontWeight = FontWeight.W600,
                                    color = Color.White,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }

            // ── 2026-10-18 Beta 提示（用户口径：当前为测试版；建议仅供参考；
            //    Android 内测已于 2026-10-30 放开，与 Windows 同口径：需内测资格后启用） ──
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.WarningBg)
                    .border(1.dp, LoyThemeColors.Warning.copy(alpha = 0.3f), RoundedCornerShape(Tokens.Radius.Md))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "BETA",
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(LoyThemeColors.Warning)
                            .padding(horizontal = 6.dp, vertical = 1.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(R.string.beta_banner_title),
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.TextPrimary,
                    )
                }
                Spacer(Modifier.height(2.dp))
                Text(
                    text = stringResource(R.string.beta_banner_desc),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = (Tokens.Text.CaptionSecondarySize.value * Tokens.Text.CaptionSecondaryLineHeight).sp,
                )
                Text(
                    text = stringResource(R.string.beta_banner_android),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.Warning,
                    lineHeight = (Tokens.Text.CaptionSecondarySize.value * Tokens.Text.CaptionSecondaryLineHeight).sp,
                )
                // 2026-10-26：Web 功能站部署在 /app/ 下，根路径 /beta 会被反代到
                // battle-server ⇒ 裸 401。旧链接（/beta）即「点申请内测打不开」根因。
                // 已获资格的用户不再展示申请入口（入口卡已有可用状态）。
                // B1（2026-10-27）：URL 收敛 ServerConfig.BETA_APPLY_PAGE 单一常量。
                if (!hubUiState.capabilityAllowed) {
                    Text(
                        text = "申请内测 →",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                        modifier = Modifier
                            .padding(top = 4.dp)
                            .clickable {
                                if (!hubUiState.isLoggedIn) {
                                    navController.navigate("login")
                                } else {
                                    runCatching {
                                        context.startActivity(
                                            Intent(
                                                Intent.ACTION_VIEW,
                                                Uri.parse(ServerConfig.BETA_APPLY_PAGE),
                                            ),
                                        )
                                    }
                                }
                            },
                    )
                }
            }

            // ── 顶部弹性区：文章轮播（对齐 Flutter Expanded(flex:1) ArticleCarousel） ──
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    // B1 修复（2026-10-27）：根 Column 是 verticalScroll，子项 maxHeight=Infinity，
                    // 内部 ArticleCarouselSection 的 fillMaxSize + weight(1f) 被折叠成 0 高
                    // （只见标题不见卡片）。heightIn(min=220) 只约束 Box 自身、不把有界 max 传给
                    // 子级；必须给确定高度，weight 才能拿到剩余空间。
                    // 2026-11-03 B4-8：章节上间距对齐 Web `articles_section` marginTop=spacing.xxl(24)
                    // （原为 Spacing.Sm 8），高度同步 +16 避免挤压轮播内容。
                    .height(236.dp)
                    .padding(
                        start = Tokens.Spacing.Lg,
                        top = Tokens.Spacing.Xxl,
                        end = Tokens.Spacing.Lg,
                        bottom = Tokens.Spacing.Sm,
                    ),
            ) {
                ArticleCarouselSection(
                    articles = hubUiState.articles,
                    ads = hubUiState.ads,
                    isLoading = hubUiState.isLoading,
                    error = hubUiState.articlesError,
                    onRetry = { hubViewModel.loadArticles() },
                    onArticleTap = { id -> navController.navigate("article_detail/$id") },
                    onTapAll = { navController.navigate("article_zone") },
                )
            }

            // ── 固定区：悬浮战斗助手（2026-10-26 分层权限门 + VPN 开关） ──
            // 实际实现效果：权限未齐备 → 点击打开分层预检面板（含每项直达设置）；
            // 权限已齐备 → 卡片显示「权限已就绪」并变成 VPN 开关，开启前弹本应用确认窗；
            // 采集中 → 卡片主色淡底 + 描边，点击关闭（同时断开 VPN 与悬浮球）。
            // ADR-201 D2：卡片 = 入口（进「悬浮助手权限检查页」——资格/VPN/通知三行已补齐为唯一真源）；
            // 启停只走右侧独立 Switch / 标题行 VPN 药丸（确认窗逻辑保留在 toggleAssistant）。
            FloatingAssistantCard(
                gate = gate,
                capabilityAllowed = hubUiState.capabilityAllowed,
                running = assistantRunning,
                ballRunning = ballRunning,
                starting = vpnStarting,
                healthHint = assistantLive.healthHint,
                errorHint = assistantLive.errorHint,
                onToggle = { toggleAssistant(it) },
                // 2026-10-27（用户口径）：无内测资格时**不进权限页**（没意义），
                // 直接提示并自动跳 App 内申请页（申请页自动采集机型/分辨率/系统版本）。
                onOpenPage = {
                    when {
                        !hubUiState.isLoggedIn -> {
                            android.widget.Toast.makeText(
                                context,
                                "请先登录后再申请内测资格",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                            navController.navigate("login")
                        }
                        !hubUiState.capabilityAllowed -> {
                            android.widget.Toast.makeText(
                                context,
                                "暂无内测资格，正在前往申请页…",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                            navController.navigate("beta_apply")
                        }
                        else -> navController.navigate("floating_battle_test")
                    }
                },
                modifier = Modifier
                    .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Lg)
                    // 首次引导的聚光灯锚点：入口卡在窗口内的真实矩形
                    //（padding 之后再取，避免把卡片外侧留白算进洞里）。
                    .onGloballyPositioned { assistantCardBounds = it.boundsInWindow() },
            )

            // ── 固定区：全局搜索（对齐 Flutter body 搜索框，胶囊形） ──
            OutlinedTextField(
                modifier = Modifier
                    .semantics { testTag = "search_field_global" }
                    .fillMaxWidth()
                    .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Md),
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = {
                    Text(stringResource(R.string.search_hint), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                },
                leadingIcon = {
                    Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(20.dp))
                },
                singleLine = true,
                // 对齐 Flutter TextInputAction.search + onSubmitted：
                // 提交后跳 ToolsHubScreen(initialQuery)（push 的 tools_search 路由），复用跨类全局搜索结果。
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                    onSearch = {
                        val trimmed = searchQuery.trim()
                        if (trimmed.isNotEmpty()) {
                            searchQuery = ""
                            navController.navigate(
                                "tools_search?initialQuery=${android.net.Uri.encode(trimmed)}",
                            )
                        }
                    },
                ),
                shape = RoundedCornerShape(Tokens.Radius.Full),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = LoyThemeColors.Primary,
                    unfocusedBorderColor = LoyThemeColors.Divider,
                ),
            )

            // ── 赛制 × 对手 两级下拉（2026-11-05 · ADR-282，对齐 Web HomePage `battle_mode`）──
            // 原「主推玩法横幅 + 6 枚胶囊 chips（两行）」= 7 个并列入口，认知负担过重；
            // 收敛为两个下拉：左「赛制」（6v6 单打 / 3v3 选秀）、右「对手」（AI 对战 / 真人匹配 / 自建房间），
            // 3v3 选秀说明改为下拉下方提示（仅选秀时出现），不再独占一个可点击入口。
            // 模式键仍沿用扁平 [selectedMode]（ai/singles/customRoom/draft/draftPvp/draftRoom），
            // 由 (赛制, 对手) 双向映射，下游分支（开始按钮 / 房间 / 阵容区）零改动（L1-016）。
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg)) {
                val isDraftFormat = selectedMode == "draft" || selectedMode == "draftPvp" || selectedMode == "draftRoom"
                val opponentKey = when (selectedMode) {
                    "ai" -> "ai"
                    "singles", "draftPvp" -> "pvp"
                    "self" -> "self"
                    else -> "room"
                }
                // 切换模式：离开房间系时先关浮窗并释放房间，避免房间悬挂
                // （对齐 Web HomePage switchTo 的 leaveRoom 语义）。
                val applyHubMode: (String) -> Unit = { next ->
                    val wasRoom = selectedMode == "customRoom" || selectedMode == "draftRoom"
                    val willRoom = next == "customRoom" || next == "draftRoom"
                    if (wasRoom && !willRoom) {
                        roomViewModel.leave()
                        showRoomPanel = false
                    }
                    selectedMode = next
                }
                var formatExpanded by remember { mutableStateOf(false) }
                var opponentExpanded by remember { mutableStateOf(false) }
                // (赛制, 对手) → 模式键（单一映射点，两端同表；ADR-282 §2.1 / ADR-283）
                val modeFor: (Boolean, String) -> String = { draft, opp ->
                    if (draft) {
                        when (opp) {
                            "ai" -> "draft"
                            "pvp" -> "draftPvp"
                            // 左右互搏仅 66 有；3v3 列表已过滤，此处仅防御性回落
                            "self" -> "draft"
                            else -> "draftRoom"
                        }
                    } else {
                        when (opp) {
                            "ai" -> "ai"
                            "pvp" -> "singles"
                            "room" -> "customRoom"
                            else -> "self"
                        }
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    FilterDropdown(
                        label = stringResource(R.string.home_format_label),
                        selectedLabel = stringResource(
                            if (isDraftFormat) R.string.home_format_draft3v3 else R.string.home_format_singles66,
                        ),
                        expanded = formatExpanded,
                        onExpandedChange = { formatExpanded = it },
                        options = listOf(
                            "singles66" to stringResource(R.string.home_format_singles66),
                            "draft3v3" to stringResource(R.string.home_format_draft3v3),
                        ),
                        onSelect = { nextFormat ->
                            val nextDraft = nextFormat == "draft3v3"
                            // 切到 3v3 时若仍停在「左右互搏」，回落 AI（3v3 无互搏玩法）
                            val nextOpponent = if (nextDraft && opponentKey == "self") "ai" else opponentKey
                            applyHubMode(modeFor(nextDraft, nextOpponent))
                        },
                        modifier = Modifier.weight(1f),
                        selectedValue = if (isDraftFormat) "draft3v3" else "singles66",
                    )
                    FilterDropdown(
                        label = stringResource(R.string.home_opponent_label),
                        selectedLabel = stringResource(
                            when (opponentKey) {
                                "ai" -> R.string.showdown_mode_ai_battle
                                "pvp" -> R.string.home_opponent_pvp
                                "self" -> R.string.showdown_self_battle
                                else -> R.string.showdown_mode_custom_room
                            },
                        ),
                        expanded = opponentExpanded,
                        onExpandedChange = { opponentExpanded = it },
                        // 左右互搏 = 66 组第 4 个玩法（ADR-283），3v3 无对应流程故按赛制过滤
                        options = buildList {
                            add("ai" to stringResource(R.string.showdown_mode_ai_battle))
                            add("pvp" to stringResource(R.string.home_opponent_pvp))
                            add("room" to stringResource(R.string.showdown_mode_custom_room))
                            if (!isDraftFormat) add("self" to stringResource(R.string.showdown_self_battle))
                        },
                        onSelect = { nextOpponent ->
                            applyHubMode(modeFor(isDraftFormat, nextOpponent))
                        },
                        modifier = Modifier.weight(1f),
                        selectedValue = opponentKey,
                    )
                }
                // 3v3 选秀说明（原「主推玩法」横幅文案，此处仅随赛制出现）
                if (isDraftFormat) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(R.string.home_draft_promo),
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Md))

                // 开始匹配 / 开始对战（独占整行；customRoom/draftRoom 按钮由房间会话状态驱动，
                // 对齐 Flutter _buildCustomRoomStartButton 状态语义）：
                // - Starting → 禁用「正在进入对战...」；Active 房主 → 「开始对战」（对手加入才可点）
                // - Active 客端 → 禁用「等待房主开始」；创建/加入中 → 禁用「创建房间中...」
                // - 房间错误 → 禁用「开始对战」（错误恢复走浮窗，对齐 Flutter CustomRoomError）
                // - Idle → 可点「开始对战」（Android 以按钮点击为建房触发器）。
                val startEnabled: Boolean
                val startLabel: String
                val startIcon: ImageVector
                if (selectedMode == "customRoom" || selectedMode == "draftRoom") {
                    when {
                        roomUiState.starting -> {
                            startEnabled = false
                            startLabel = enteringBattleLabel
                            startIcon = Icons.Default.PlayArrow
                        }
                        roomUiState.roomActive && roomUiState.isHost -> {
                            startEnabled = roomUiState.opponentJoined
                            startLabel = startBattleLabel
                            startIcon = Icons.Default.PlayArrow
                        }
                        roomUiState.roomActive -> {
                            startEnabled = false
                            startLabel = waitingHostLabel
                            startIcon = Icons.Default.PlayArrow
                        }
                        roomUiState.isLoading -> {
                            startEnabled = false
                            startLabel = creatingRoomLabel
                            startIcon = Icons.Default.PlayArrow
                        }
                        else -> {
                            startEnabled = roomUiState.error == null
                            startLabel = startBattleLabel
                            startIcon = Icons.Default.PlayArrow
                        }
                    }
                } else if (selectedMode == "self") {
                    // 左右互搏（ADR-283）：本地双推演，无队伍 / 无登录门槛（页面内自选双方阵容）
                    startEnabled = true
                    startLabel = startSelfCombatLabel
                    startIcon = Icons.Default.CompareArrows
                } else {
                    startEnabled = true
                    startLabel = startMatchLabel
                    startIcon = Icons.Default.FlashOn
                }
                Button(
                    onClick = {
                        when (selectedMode) {
                            "ai", "singles" -> {
                                if (!hubUiState.isLoggedIn) {
                                    scope.launch {
                                        snackbarHostState.showSnackbar(needLoginMsg)
                                    }
                                    navController.navigate("login")
                                    return@Button
                                }
                                val team = hubUiState.selectedTeam
                                if (team != null) {
                                    if (selectedMode == "singles") {
                                        navController.navigate("online_battle?teamId=${team.id}&matchType=pvp_human")
                                    } else {
                                        navController.navigate("ai_battle_matchmaking?teamId=${team.id}")
                                    }
                                } else {
                                    scope.launch {
                                        snackbarHostState.showSnackbar(selectTeamFirstMsg)
                                    }
                                }
                            }
                            "customRoom", "draftRoom" -> {
                                if (roomUiState.roomActive && roomUiState.isHost) {
                                    roomViewModel.startBattle()
                                } else if (!roomUiState.roomActive) {
                                    if (!hubUiState.isLoggedIn) {
                                        scope.launch {
                                            snackbarHostState.showSnackbar(needLoginMsg)
                                        }
                                        navController.navigate("login")
                                        return@Button
                                    }
                                    val team = if (selectedMode == "draftRoom") {
                                        hubUiState.selectedTeam ?: com.loyshowdown.core.data.model.Team()
                                    } else {
                                        hubUiState.selectedTeam
                                    }
                                    if (team != null) {
                                        showRoomPanel = true
                                        roomViewModel.createRoom(
                                            team,
                                            format = if (selectedMode == "draftRoom") "draft3v3" else "singles66",
                                        )
                                    } else {
                                        scope.launch {
                                            snackbarHostState.showSnackbar(selectTeamFirstMsg)
                                        }
                                    }
                                }
                            }
                            "draft" -> {
                                if (!hubUiState.isLoggedIn) {
                                    scope.launch {
                                        snackbarHostState.showSnackbar(needLoginMsg)
                                    }
                                    navController.navigate("login")
                                } else {
                                    navController.navigate("draft_battle")
                                }
                            }
                            "draftPvp" -> {
                                if (!hubUiState.isLoggedIn) {
                                    scope.launch {
                                        snackbarHostState.showSnackbar(needLoginMsg)
                                    }
                                    navController.navigate("login")
                                } else {
                                    navController.navigate("draft_live")
                                }
                            }
                            "self" -> navController.navigate("debug_battle")
                            else -> {}
                        }
                    },
                    enabled = startEnabled,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(46.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Full),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = LoyThemeColors.Primary,
                        contentColor = Color.White,
                        disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.35f),
                        disabledContentColor = Color.White.copy(alpha = 0.8f),
                    ),
                ) {
                    Icon(startIcon, contentDescription = null, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = startLabel,
                        fontSize = Tokens.Text.TitleSmallSize,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ADR-293：对局记录集中入口（云端 PVP 三端共享 + 本机记录；「我的」统计卡保留）。
            BattleHistoryEntryCard(onClick = { navController.navigate("battle_list") })

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 固定区：当前出战阵容（对齐 Flutter _SelectedTeamSection） ──
            // 2026-10-26 用户口径：3v3 选秀是即时配队模式，不需要出战阵容（与 Web
            // needsTeam=false 同口径）；仅在 6v6（AI / 在线匹配 / 自建房间）显示。
            // 2026-11-05（ADR-283）：左右互搏在页内自选双方阵容，同样不消费 Hub 出战阵容。
            if (selectedMode != "draft" && selectedMode != "draftPvp" && selectedMode != "draftRoom" && selectedMode != "self") {
                when {
                    // 加载态：96dp 进度卡（对齐 Flutter teamsAsync.isLoading 的 SizedBox(96) + CircularProgressIndicator）。
                    hubUiState.isTeamsLoading -> {
                        TeamLoadingCard(modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                    }
                    hubUiState.selectedTeam != null -> {
                        SelectedTeamCard(
                            team = hubUiState.selectedTeam!!,
                            allPets = hubUiState.allPets,
                            // ADR-278 D3：共鸣魔法取种子库全量条目（含 icon_local_path），
                            // 不再用 3 条 mock 常量（缺 iconLocalPath → 皇冠占位）。
                            resonanceMagic = hubUiState.resonanceMagics.firstOrNull {
                                it.itemId == hubUiState.selectedTeam!!.resonanceMagicItemId
                            },
                            // 点卡片弹「切换阵容」底部弹窗（对齐 Flutter _showTeamSwitcher；
                            // 无队伍时提示创建，对齐 Flutter「暂无队伍，请先在配置中创建」）。
                            onTap = {
                                if (hubUiState.teams.isEmpty()) {
                                    scope.launch {
                                        snackbarHostState.showSnackbar(noTeamHintMsg)
                                    }
                                } else {
                                    showTeamSwitcher = true
                                }
                            },
                            onEdit = { navController.navigate("teams?teamId=${hubUiState.selectedTeam!!.id}") },
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                        )
                    }
                    else -> {
                        NoTeamCard(
                            onCreate = {
                                if (hubUiState.teams.isEmpty()) {
                                    scope.launch {
                                        snackbarHostState.showSnackbar(noTeamHintMsg)
                                    }
                                } else {
                                    showTeamSwitcher = true
                                }
                            },
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Md))
            }
        }

        // ── 首次使用引导（2026-10-28）：聚光灯指向入口卡 ──
        // 只在「有资格 + 未完成引导 + 未在打开预检/提示卡」时出现；不拦截系统返回。
        val guideScene = guideStep
        if (guideScene != null && !showPreflight && !showEnabledTip) {
            val scene = when {
                guideScene == 0 -> 0
                gate.ready -> 2
                else -> 1
            }
            val (guideTitle, guideBody, guidePrimary) = assistantOnboardingStepText(scene)
            AssistantFirstRunSpotlight(
                target = assistantCardBounds,
                origin = guideOrigin,
                title = guideTitle,
                body = guideBody,
                primaryText = guidePrimary,
                secondaryText = stringResource(
                    if (scene == 0) R.string.assistant_onboarding_step1_later
                    else R.string.assistant_onboarding_skip,
                ),
                progressText = stringResource(
                    R.string.assistant_onboarding_progress,
                    scene + 1,
                    3,
                ),
                hintText = stringResource(R.string.assistant_onboarding_target_hint),
                onPrimary = {
                    when {
                        // 第 1 步：打开「引导态」预检（每项说明默认展开）。
                        scene == 0 || !gate.ready -> {
                            guidedPreflight = true
                            showPreflight = true
                        }
                        // 第 3 步：准备完成，标记引导结束。
                        else -> {
                            guidePrefs.edit().putBoolean(ASSISTANT_GUIDE_DONE, true).apply()
                            guideStep = null
                        }
                    }
                },
                onSecondary = {
                    guideSuppressed = true
                    guideStep = null
                },
            )
        }
    }
    }

    // ── 悬浮助手分层预检（权限未齐备时；2026-10-26 / 2026-10-28 补分步引导） ──
    // 每项可展开「怎么开」；[guided] = 首次使用引导态（顶部徽标 + 缺失项默认展开）。
    if (showPreflight) {
        FloatingAssistantPreflightSheet(
            gate = gate,
            running = assistantRunning,
            environment = environment,
            guided = guidedPreflight,
            onDismiss = {
                showPreflight = false
                if (guidedPreflight) {
                    // 中途退出：回到聚光灯第 2 步（还差什么、继续准备），而不是直接判「引导完成」。
                    guidedPreflight = false
                    refreshAssistantGate()
                    guideStep = 1
                }
            },
            onRefresh = { refreshAssistantGate() },
            onOpenOverlay = { openOverlayPermissionSettings(context) },
            onOpenAccessibility = { floatingBallController.openAccessibilitySettings(context) },
            onOpenUsageAccess = { openUsageAccessSettings(context) },
            onOpenNotification = { openNotificationSettings(context) },
            onAuthorizeVpn = {
                showPreflight = false
                guidedPreflight = false
                showVpnConfirm = true
            },
            onFixBattery = { requestIgnoreBatteryOptimization(context) },
            onOpenAutostart = { openAutostartSettings(context) },
            onApplyBeta = {
                if (!hubUiState.isLoggedIn) {
                    navController.navigate("login")
                } else {
                    openBetaApplyPage(context)
                }
            },
            onOpenFullPage = {
                showPreflight = false
                guidedPreflight = false
                navController.navigate("floating_battle_test")
            },
            onEnable = {
                showPreflight = false
                guidedPreflight = false
                showVpnConfirm = true
            },
            onFinishGuide = {
                showPreflight = false
                guidedPreflight = false
                refreshAssistantGate()
                if (gate.ready) {
                    // 权限已齐：结束引导并直接进开启确认（按钮文案即「权限已就绪，开启识别服务」）。
                    guidePrefs.edit().putBoolean(ASSISTANT_GUIDE_DONE, true).apply()
                    guideStep = null
                    showVpnConfirm = true
                } else {
                    guideStep = 1
                }
            },
            onReplayGuide = {
                showPreflight = false
                guidedPreflight = false
                guideSuppressed = false
                guideStep = 0
            },
        )
    }

    // ── 首次成功开启后的「接下来这样用」（2026-10-28；只弹一次） ──
    if (showEnabledTip) {
        AlertDialog(
            onDismissRequest = {
                showEnabledTip = false
                guidePrefs.edit().putBoolean(ASSISTANT_GUIDE_ENABLED_TIP, true).apply()
            },
            title = { Text(stringResource(R.string.assistant_onboarding_enabled_title)) },
            text = { Text(stringResource(R.string.assistant_onboarding_enabled_body)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showEnabledTip = false
                        guidePrefs.edit().putBoolean(ASSISTANT_GUIDE_ENABLED_TIP, true).apply()
                    },
                ) { Text(stringResource(R.string.assistant_onboarding_enabled_ok)) }
            },
        )
    }

    // ── VPN 开启确认（对齐其它 VPN 软件：本应用确认窗 → 系统 VPN 授权窗） ──
    if (showVpnConfirm) {
        // 方案 B（用户 2026-11-07）：已有其它 VPN 在跑时，同一张弹窗直接说明"会断开它"，
        // 不再静默替换（Android 只允许一个 VPN；Tailscale/加速器会被顶掉）。
        val willReplaceVpn = com.loyshowdown.app.capture.VpnConflict.otherVpnActive(context)
        AlertDialog(
            onDismissRequest = { showVpnConfirm = false },
            title = {
                Text(
                    stringResource(
                        if (willReplaceVpn) R.string.assistant_vpn_replace_title
                        else R.string.showdown_floating_confirm_title,
                    ),
                )
            },
            text = {
                Text(
                    stringResource(
                        if (willReplaceVpn) R.string.assistant_vpn_replace_body
                        else R.string.showdown_floating_confirm_body,
                    ),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showVpnConfirm = false
                        requestEnableAssistant()
                    },
                ) {
                    Text(
                        stringResource(
                            if (willReplaceVpn) R.string.assistant_vpn_replace_ok
                            else R.string.showdown_floating_confirm_ok,
                        ),
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { showVpnConfirm = false }) {
                    Text(
                        stringResource(
                            if (willReplaceVpn) R.string.assistant_vpn_replace_cancel
                            else R.string.showdown_floating_confirm_cancel,
                        ),
                    )
                }
            },
        )
    }



    // ── 切换阵容弹窗（对齐 Flutter _showTeamSwitcher：modal bottom sheet + 单选 + 新建/编辑） ──
    if (showTeamSwitcher) {
        TeamSwitcherSheet(
            teams = hubUiState.teams,
            selectedTeamId = hubUiState.selectedTeam?.id,
            onSelect = { teamId ->
                hubViewModel.selectTeam(teamId)
                showTeamSwitcher = false
            },
            onCreate = {
                showTeamSwitcher = false
                navController.navigate("teams")
            },
            onEdit = { teamId ->
                showTeamSwitcher = false
                navController.navigate("teams?teamId=$teamId")
            },
            onDismiss = { showTeamSwitcher = false },
        )
    }

    // ── 自建房间浮窗（C2，2026-08-24 联机接入） ──
    if (showRoomPanel) {
        CustomRoomPanel(
            viewModel = roomViewModel,
            team = hubUiState.selectedTeam,
            onDismiss = {
                // 关闭浮窗 = 放弃房间（离开/销毁，避免房间悬挂）。
                roomViewModel.leave()
                showRoomPanel = false
            },
        )
    }
}

/** 模式 key → 中文标签（对齐 Flutter BattleMode.label；i18n 资源 ADR-010 S2）。 */
@Composable
private fun modeLabel(mode: String): String = when (mode) {
    "singles" -> stringResource(R.string.showdown_mode_66_single)
    "doubles" -> stringResource(R.string.showdown_mode_66_double)
    "customRoom" -> stringResource(R.string.showdown_mode_custom_room)
    // ADR-113 选秀挑战（显示名沿用 ADR §2.1-9 拟定名）。
    "draft" -> stringResource(R.string.showdown_mode_draft)
    "draftPvp" -> stringResource(R.string.home_mode_draft_pvp)
    "draftRoom" -> stringResource(R.string.home_mode_draft_room)
    else -> stringResource(R.string.showdown_mode_ai_battle)
}

// ─────────────────────────────────────────────────────────────
// 文章轮播（对齐 Flutter ArticleCarousel：顶部弹性区）
// ─────────────────────────────────────────────────────────────

/** 轮播项（文章 / 广告），对齐 Flutter _CarouselItem sealed class。 */
private sealed interface CarouselItem {
    /** 文章轮播项（json 为 GET /articles 单条响应）。 */
    data class Article(val json: JsonObject) : CarouselItem

    /** 广告轮播项。 */
    data class Ad(val ad: HubAdCard) : CarouselItem
}

/** 文章自动切换间隔（3 秒，对齐 Flutter _articleInterval）。 */
private const val ARTICLE_INTERVAL_MS = 3_000L

/** 用户手动滑动后恢复自动轮播的延迟（5 秒，对齐 Flutter _resumeDelay）。 */
private const val CAROUSEL_RESUME_DELAY_MS = 5_000L

/** 轮播最多展示的文章数量（对齐 Flutter _maxArticles）。 */
private const val CAROUSEL_MAX_ARTICLES = 6

/** 每多少篇文章穿插一个广告（对齐 Flutter _adInterval）。 */
private const val CAROUSEL_AD_INTERVAL = 2

/**
 * 构建穿插排列的轮播项（对齐 Flutter _buildInterleavedItems，用户确认 2026-07-26）：
 * 排列模式 A1, A2, Ad1, A3, A4, Ad2 ...；广告数量不足时循环复用；无广告时仅展示文章。
 */
private fun buildInterleavedCarouselItems(
    articles: List<JsonObject>,
    ads: List<HubAdCard>,
): List<CarouselItem> {
    val limitedArticles = articles.take(CAROUSEL_MAX_ARTICLES)
    if (ads.isEmpty()) {
        return limitedArticles.map { CarouselItem.Article(it) }
    }
    val result = mutableListOf<CarouselItem>()
    var adIndex = 0
    limitedArticles.forEachIndexed { index, article ->
        result += CarouselItem.Article(article)
        if ((index + 1) % CAROUSEL_AD_INTERVAL == 0) {
            result += CarouselItem.Ad(ads[adIndex % ads.size])
            adIndex++
        }
    }
    return result
}

/**
 * 文章 + 广告混合轮播（对齐 Flutter ArticleCarousel）。
 *
 * 实际实现效果：
 * - 标题栏「文章专区」+「查看全部」（整行可点，对齐 _buildHeader；加载/错误/空态下标题栏常驻）
 * - 四分支（对齐 articlesAsync.when / adsAsync.when）：
 *   加载中 → 20dp 小 spinner；文章加载失败 → 分区错误文案 + 重试；
 *   无内容 → 「还没有人发布文章」空态；有数据 → HorizontalPager 混合轮播
 *   （文章卡：分类/标签/标题/摘要/点击提示；广告卡：品牌渐变/标签/CTA）
 * - 自动轮播：文章停 3s、广告停 ad.durationSeconds（31s 兜底）后切下一页，循环
 * - 用户手动拖动期间暂停自动轮播，松手 5s 后恢复（对齐 _onUserScroll/_resumeDelay）
 * - 底部指示器圆点：当前页 16dp 胶囊高亮品牌色（对齐 _buildIndicator）
 */
@Composable
private fun ArticleCarouselSection(
    articles: List<JsonObject>,
    ads: List<HubAdCard>,
    isLoading: Boolean,
    error: String?,
    onRetry: () -> Unit,
    onArticleTap: (String) -> Unit,
    onTapAll: () -> Unit,
) {
    val items = remember(articles, ads) { buildInterleavedCarouselItems(articles, ads) }
    Column(modifier = Modifier.fillMaxSize()) {
        // ── 章节标题「文章专区」（2026-11-03 B4-8 像素级对齐批：改 SectionLabel）
        // 视觉规范与 Web HomePage PanelLabel 同源（tokens.json sectionLabel）：
        // 1.5dp 顶线 + 16 上内距 + 22sp/600/-0.3；原实现无顶线、16sp 标题，两端观感不一致。
        SectionLabel(
            text = stringResource(R.string.showdown_article_zone_title),
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onTapAll)
                .padding(horizontal = Tokens.Spacing.Lg),
            trailing = {
                Text(
                    text = stringResource(R.string.view_all),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
                Icon(
                    Icons.Default.ChevronRight,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(16.dp),
                )
            },
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // ── 内容区分支（对齐 Flutter articlesAsync.when / adsAsync.when） ──
        when {
            isLoading -> {
                // 加载中：20dp 小 spinner（对齐 Flutter CircularProgressIndicator strokeWidth 2）。
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(
                        color = LoyThemeColors.Primary,
                        modifier = Modifier.size(20.dp),
                        strokeWidth = 2.dp,
                    )
                }
            }
            error != null -> {
                // 文章加载失败：分区错误文案 + 重试（对齐 Flutter「文章加载失败」+ 补重试入口；
                // 广告为本地占位无加载链路，无广告错误分支）。
                Column(
                    modifier = Modifier.fillMaxSize(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(
                        stringResource(R.string.showdown_article_load_failed),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                    )
                    TextButton(onClick = onRetry, contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm)) {
                        Text(stringResource(R.string.retry), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Primary)
                    }
                }
            }
            items.isEmpty() -> {
                // 无内容时保持弹性占位（对齐 Flutter 空态「还没有人发布文章」）。
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(stringResource(R.string.showdown_no_articles), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                }
            }
            else -> CarouselPager(
                items = items,
                onArticleTap = onArticleTap,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/** 轮播主体（HorizontalPager + 自动轮播 + 指示器；拆出使上方分支结构清晰）。 */
@Composable
private fun CarouselPager(
    items: List<CarouselItem>,
    onArticleTap: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val pagerState = rememberPagerState(pageCount = { items.size })
    // 最近一次用户拖动时间戳：DragInteraction 仅由用户手势产生（程序化 animateScrollToPage
    // 不产生），故自动轮播不会自我暂停（对齐 Flutter ScrollUpdateNotification 判定 depth==0）。
    var lastUserDragAtMs by remember { mutableLongStateOf(0L) }
    LaunchedEffect(pagerState) {
        pagerState.interactionSource.interactions.collect { interaction ->
            if (interaction is DragInteraction.Start ||
                interaction is DragInteraction.Stop ||
                interaction is DragInteraction.Cancel
            ) {
                lastUserDragAtMs = System.currentTimeMillis()
            }
        }
    }
    // 自动轮播：页 settle 后按当前项类型等待时长再切下一页；拖动后 5s 内不切换。
    LaunchedEffect(pagerState, items) {
        snapshotFlow { pagerState.settledPage }.collectLatest { page ->
            while (System.currentTimeMillis() - lastUserDragAtMs < CAROUSEL_RESUME_DELAY_MS) {
                delay(100)
            }
            val durationMs = (items.getOrNull(page) as? CarouselItem.Ad)
                ?.ad?.durationSeconds?.toLong()?.times(1000) ?: ARTICLE_INTERVAL_MS
            delay(durationMs)
            pagerState.animateScrollToPage((page + 1) % items.size)
        }
    }
    Column(modifier = modifier.fillMaxSize()) {
        // ── 横向轮播区（文章卡 / 广告卡） ──
        HorizontalPager(
            state = pagerState,
            pageSpacing = Tokens.Spacing.Sm,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
        ) { page ->
            when (val item = items.getOrNull(page)) {
                is CarouselItem.Ad -> AdCarouselCard(ad = item.ad)
                is CarouselItem.Article -> ArticleCarouselCard(
                    article = item.json,
                    onClick = {
                        val id = item.json.get("id")?.takeIf { it.isJsonPrimitive }?.asString
                        if (id != null) onArticleTap(id)
                    },
                )
                else -> {}
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        // ── 指示器圆点（对齐 Flutter _buildIndicator：当前页 16dp 胶囊高亮品牌色） ──
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.Center,
        ) {
            items.forEachIndexed { index, _ ->
                val isActive = index == pagerState.currentPage
                Box(
                    modifier = Modifier
                        .padding(horizontal = Tokens.Spacing.Micro)
                        .size(width = if (isActive) 16.dp else 6.dp, height = 6.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .background(
                            if (isActive) {
                                LoyThemeColors.Primary
                            } else {
                                LoyThemeColors.SurfaceSecondaryStrong
                            },
                        ),
                )
            }
        }
    }
}

/**
 * 文章轮播卡（对齐 Flutter _ArticleCarouselCard：横向单页，聚焦标签/标题/摘要/正文提示）。
 */
@Composable
private fun ArticleCarouselCard(
    article: JsonObject,
    onClick: () -> Unit,
) {
    val title = article.get("title")?.takeIf { it.isJsonPrimitive }?.asString
        ?: stringResource(R.string.showdown_no_title)
    val summary = article.get("summary")?.takeIf { it.isJsonPrimitive }?.asString.orEmpty()
    val category = article.get("category")?.takeIf { it.isJsonPrimitive }?.asString
    val tags = article.get("tags")?.takeIf { it.isJsonArray }
        ?.asJsonArray
        ?.mapNotNull { element -> element.takeIf { it.isJsonPrimitive }?.asString }
        ?.take(3)
        .orEmpty()
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = LoyThemeColors.PrimarySoft),
        modifier = Modifier.fillMaxSize(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(Tokens.Spacing.Lg),
        ) {
            // ── 第 1 行：分类标签 + 标签列表（有则展示，对齐 _CategoryBadge/_TagChip） ──
            if (category != null || tags.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    if (category != null) {
                        CarouselTagChip(
                            label = category,
                            container = LoyThemeColors.Primary.copy(alpha = 0.1f),
                            content = LoyThemeColors.Primary,
                        )
                    }
                    tags.forEach { tag ->
                        CarouselTagChip(
                            label = "#$tag",
                            container = LoyThemeColors.SurfaceSecondary,
                            content = LoyThemeColors.TextSecondary,
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
            // ── 第 2 行：标题（2 行截断，对齐 Flutter maxLines:2） ──
            Text(
                text = title,
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            // ── 第 3 行：摘要（2 行截断；2026-11-03 B4-8：剥 markdown 标记再展示） ──
            if (summary.isNotBlank()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = MarkdownPlainText.strip(summary),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.weight(1f))
            // ── 第 4 行：底部提示（对齐 Flutter「点击查看正文」+ touch_app 图标） ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Default.TouchApp,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.showdown_article_read_hint),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/** 轮播标签 chip（分类徽标 / #标签 通用，对齐 Flutter _CategoryBadge / _TagChip）。 */
@Composable
private fun CarouselTagChip(
    label: String,
    container: Color,
    content: Color,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(container)
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Text(text = label, fontSize = Tokens.Text.LabelMediumSize, fontWeight = FontWeight.Medium, color = content)
    }
}

/**
 * 广告轮播卡（对齐 Flutter _AdCarouselCard：品牌色渐变背景 + 边框与文章卡视觉区分，
 * 标签/标题/副标题/摘要/CTA 按数据有则展示；targetUrl 为 null 时点击无跳转——纯展示卡）。
 */
@Composable
private fun AdCarouselCard(ad: HubAdCard) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(
                Brush.linearGradient(
                    listOf(
                        LoyThemeColors.Primary.copy(alpha = 0.08f),
                        LoyThemeColors.Primary.copy(alpha = 0.03f),
                    ),
                ),
            )
            .border(1.dp, LoyThemeColors.Primary.copy(alpha = 0.2f), RoundedCornerShape(Tokens.Radius.Xl))
            .padding(Tokens.Spacing.Lg),
    ) {
        // ── 第 1 行：广告标签（品牌 15% 底 + 品牌字） ──
        if (ad.tags.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                ad.tags.forEach { tag ->
                    CarouselTagChip(
                        label = tag,
                        container = LoyThemeColors.Primary.copy(alpha = 0.15f),
                        content = LoyThemeColors.Primary,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        // ── 第 2 行：主标题（1 行截断，w700） ──
        Text(
            text = ad.title,
            fontSize = Tokens.Text.TitleMediumSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        // ── 第 3 行：副标题（品牌色 w500，1 行） ──
        if (ad.subtitle != null) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = ad.subtitle,
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.Primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        // ── 第 4 行：摘要（3 行截断） ──
        if (!ad.summary.isNullOrBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = ad.summary,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.weight(1f))
        // ── 第 5 行：CTA 按钮（右下胶囊，品牌底白字） ──
        if (ad.ctaLabel != null) {
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .background(LoyThemeColors.Primary)
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = ad.ctaLabel,
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    )
                }
            }
        }
    }
}

// ─────────────────────────────────────────────────────────────
// Utility 入口卡（忠实复刻 HarmonyUtilityCard tintAura）
// ─────────────────────────────────────────────────────────────

@Composable
private fun UtilityEntryCard(
    icon: ImageVector,
    title: String,
    desc: String,
    iconTint: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // 卡片壳统一走共享 UtilityCard（令牌化阴影/圆角/按压缩放，2026-08-31 对齐检查表 U4）。
    UtilityCard(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
    ) {
        // 2026-10-27（ADR-201 D1 · 视觉基准 Web HomePage 工具行）：
        // 左 36dp 圆角图标块 + 主/副标题两行 + 右侧箭头（原「左文右裸图标」改为 Web 行式）。
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Lg))
                    .background(LoyThemeColors.PrimarySoft),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    icon,
                    contentDescription = null,
                    tint = iconTint,
                    modifier = Modifier.size(20.dp),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = desc,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Icon(
                Icons.Default.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

// ─────────────────────────────────────────────────────────────
// 悬浮助手状态投影
// ─────────────────────────────────────────────────────────────

/** 协议采集状态的 UI 投影（只含开关与健康/错误提示，避免每秒全量 State 重组）。 */
private data class AssistantLive(
    val running: Boolean,
    val healthHint: String?,
    val errorHint: String?,
)

// ─────────────────────────────────────────────────────────────
// 模式选择弹窗（对齐 Flutter _showModePicker）
// ─────────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
// ─────────────────────────────────────────────────────────────
// 当前出战阵容（对齐 Flutter _SelectedTeamSection / _NoTeamCard）
// ─────────────────────────────────────────────────────────────

@Composable
private fun SelectedTeamCard(
    team: Team,
    allPets: List<PetForm>,
    onTap: () -> Unit,
    onEdit: () -> Unit,
    modifier: Modifier = Modifier,
    resonanceMagic: ResonanceMagic? = null,
) {
    // 随机槽位占位名（Composable 上下文取资源；remember 内不可调 stringResource）。
    val randomPetName = stringResource(R.string.showdown_random_pet)
    // 已配置槽位 → 头像 key 列表（未配置槽位不传，PetAvatarRow 内部自动补空占位到 6 格；
    // 随机槽位：无绑定精灵 → 小爪子占位 + 指定属性图标，与队伍列表卡一致）。
    val members = remember(team, allPets) {
        // 2026-10-27：按原槽位下标逐一映射（含显式空槽），禁止 mapNotNull 把空位删掉导致
        // 后续精灵前移——随机槽/空槽必须留在原位。
        team.slots.map { slot ->
            when {
                slot.slotType == "random" -> PetAvatarKey(
                    petName = randomPetName,
                    isRandom = true,
                    randomType = slot.randomType,
                )
                slot.petFormId != null -> slot.petFormId
                    ?.let { id -> allPets.firstOrNull { it.id == id } }
                    ?.let { PetAvatarKey.fromPetForm(it) }
                    ?: PetAvatarKey(petName = "", isEmpty = true)
                else -> PetAvatarKey(petName = "", isEmpty = true)
            }
        }
    }
    // 卡壳统一走共享 UtilityCard（可点击形态；令牌化阴影/圆角，2026-08-31 检查表 U4 / ADR-072 收编）。
    UtilityCard(
        onClick = onTap,
        modifier = modifier.fillMaxWidth(),
    ) {
        // 对齐 Flutter TeamCard：第 1 行队名 + 编辑按钮；第 2 行 6 头像 + 共鸣魔法图标。
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    // 2026-10-27（对齐 Web HomePage）：caption「当前出战阵容」+ 队名。
                    Text(
                        text = stringResource(R.string.showdown_current_lineup),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Text(
                        text = team.name.ifBlank { stringResource(R.string.showdown_unnamed_team) },
                        fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = onEdit,
                    modifier = Modifier.size(32.dp),
                ) {
                    Icon(
                        Icons.Default.Edit,
                        contentDescription = stringResource(R.string.showdown_edit_team),
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            // 底部头像行 + 共鸣魔法图标（对齐 Flutter TeamCard LayoutBuilder 布局；
            // 36dp 紧凑尺寸规避窄屏溢出，与队伍列表卡 LocalTeamCard 一致）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                PetAvatarRow(
                    members = members,
                    // 36dp + 不换行：6 槽 + 共鸣图标在 360dp 宽内单行放下
                    // （此前 44dp + wrap=true 导致第 6 只掉到第二行）。
                    slotSize = 36.dp,
                    wrap = false,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                // 共鸣魔法图标（真实 webp；null = 未携带，空占位）
                ResonanceMagicIcon(magic = resonanceMagic, size = 40.dp)
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))
            // 「切换队伍」按钮（对齐 Web HomePage team_slots 尾部 56dp 方块；onTap 语义 = 切换）。
            OutlinedButton(
                onClick = onTap,
                modifier = Modifier.fillMaxWidth().height(40.dp),
                shape = RoundedCornerShape(Tokens.Radius.Lg),
                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md),
            ) {
                Text(stringResource(R.string.showdown_switch_team), fontSize = Tokens.Text.CaptionSize)
            }
        }
    }
}

/**
 * 出战阵容加载态卡片（对齐 Flutter teamsAsync.isLoading：
 * HarmonyUtilityCard + SizedBox(height:96) + Center(CircularProgressIndicator)）。
 */
@Composable
private fun TeamLoadingCard(modifier: Modifier = Modifier) {
    // 静态卡壳统一走共享 HarmonyCard（ADR-072 收编；contentPadding 归零保持原 96dp 高度形态）。
    HarmonyCard(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(0.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(96.dp),
            contentAlignment = Alignment.Center,
        ) {
            CircularProgressIndicator(
                color = LoyThemeColors.Primary,
                modifier = Modifier.size(24.dp),
            )
        }
    }
}

/**
 * 切换阵容底部弹窗（对齐 Flutter _showTeamSwitcher：modal bottom sheet）。
 *
 * 实际实现效果：
 * - 标题「切换阵容」+ 右侧「新建」入口（→ teams 无参路由 = TeamEditPage 新建）
 * - 队伍列表：radio 单选（选中主色）+ 队名 + 「N只精灵 · 共鸣魔法」副标题 + 编辑按钮
 * - 点击行 → onSelect(teamId)（SelectedTeamStore 内存镜像同步 + DataStore 异步持久化，
 *   启动经 ShowdownHubViewModel.loadTeams → restore 恢复，对齐 Flutter selectedTeamIdProvider）
 * - 共鸣魔法：team.resonanceMagicItemId 反查 ResonanceMagics.byItemId（2026-08-23 修复，
 *   由 TeamRepository prefs 补充存储读回，不再固定「无共鸣魔法」）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TeamSwitcherSheet(
    teams: List<Team>,
    selectedTeamId: String?,
    onSelect: (String) -> Unit,
    onCreate: () -> Unit,
    onEdit: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.showdown_switch_team),
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = onCreate,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(stringResource(R.string.showdown_new_team), fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.Primary)
                }
            }
            HorizontalDivider(color = LoyThemeColors.Divider)
            teams.forEach { team ->
                val isSelected = team.id == selectedTeamId
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onSelect(team.id) }
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // 单选标记（radio_button_checked / unchecked，对齐 Flutter RadioListTile leading）。
                    Icon(
                        imageVector = if (isSelected) {
                            Icons.Default.RadioButtonChecked
                        } else {
                            Icons.Default.RadioButtonUnchecked
                        },
                        contentDescription = null,
                        tint = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = team.name.ifBlank { stringResource(R.string.showdown_unnamed_team) },
                            fontSize = Tokens.Text.BodySmallSize,
                            color = LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            // 共鸣魔法：team.resonanceMagicItemId 反查名称（TeamRepository prefs
                            // 补充存储已合并到 Team；null → 「无共鸣魔法」，对齐 Flutter TeamSwitcher）。
                            text = stringResource(
                                R.string.showdown_pet_count_format,
                                team.slots.count { it.petFormId != null },
                                ResonanceMagics.byItemId(team.resonanceMagicItemId)?.name
                                    ?.let { stringResource(R.string.showdown_resonance_format, it) }
                                    ?: stringResource(R.string.showdown_no_resonance),
                            ),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                    IconButton(
                        onClick = { onEdit(team.id) },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(
                            Icons.Default.Edit,
                            contentDescription = stringResource(R.string.showdown_edit_team),
                            tint = LoyThemeColors.Primary,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}

@Composable
private fun NoTeamCard(
    onCreate: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // 卡壳统一走共享 UtilityCard（可点击形态；ADR-072 收编）。
    UtilityCard(
        onClick = onCreate,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Default.AddCircle,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(24.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.showdown_no_team),
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.weight(1f),
            )
            Icon(
                Icons.Default.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/**
 * 对局记录入口卡（ADR-293）。
 *
 * 为什么放 Showdown 首页：对局记录是**集中入口**（云端 PVP 三端共享 + 本机各玩法），
 * 原先只能从「我的」统计卡进入，发现性差；统计卡保留不动。
 */
@Composable
private fun BattleHistoryEntryCard(onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg),
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Default.History,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "对局记录",
                    fontSize = Tokens.Text.BodySize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    text = "各端共享的实战记录 + 本机对战",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            Icon(
                Icons.Default.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}
