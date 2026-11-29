package com.loyshowdown.feature.battleui

import android.app.ActivityManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.navigation.NavController
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.util.UsageAccess
import kotlinx.coroutines.launch

/**
 * 悬浮战斗测试页 —— 对齐 Flutter floating_battle_test_page（2026-08-09 精简为
 * 真实权限/服务管理页，2026-08-23 Android 重构对齐）。
 *
 * 页面结构（2026-10-26 分层权限检查 · 对齐 Windows AssistantPreflightSection）：
 * - 使用步骤卡：1 悬浮窗权限（基础）→ 2 无障碍截屏（视觉增强，推荐）
 *   → 3 使用情况访问（自动化，可选）
 *   **临时录屏 / MediaProjection 授权已从权限流程移除**（用户口径：无障碍截屏足够；
 *   主动使用长按「开始录制」时才会按需弹系统录屏授权，不属于常驻权限）。
 * - 服务状态卡：当前状态 / 悬浮窗权限 / 无障碍截屏 / 识别链路 / 截图路径 / 链路错误
 * - 控制卡：真实启动/停止悬浮球服务（FloatingBallService），不再模拟
 *
 * 已删除旧版模拟器代码（2026-08-23）：模拟游戏画面 + 悬浮球预览 + X/Y 偏移滑块 +
 * 透明度滑块 + 尺寸 FilterChip + 「权限说明」模拟卡。
 *
 * 实际实现效果：
 * - 悬浮窗权限：Settings.canDrawOverlays 实时查询；「去授权」跳系统悬浮窗设置页
 * - 无障碍截屏：一次开启永久有效，悬浮球截图零授权弹窗（唯一截图后端）
 * - 使用情况访问：真实 queryEvents 实测（弃 AppOps）；「去授权」跳 Settings.ACTION_USAGE_ACCESS_SETTINGS
 * - 启停按钮：startForegroundService / stopService 真实启停悬浮球服务
 *
 * 识别链路状态（2026-08-26 真实化）：通过 [lineupRecognitionViewModel] 读取
 * 识别管线的实时状态（识别中/识别结果/错误），替代原占位文案。
 *
 * ✅ 符合 L1-003（UI 仅渲染，零业务逻辑）、L1-007（令牌化取色）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FloatingBattleTestScreen(
    navController: NavController,
    floatingBallController: FloatingBallController,
    lineupRecognitionViewModel: LineupRecognitionViewModel,
) {
    val context = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val scrollState = rememberScrollState()

    // ── 权限/服务状态（真实查询，非模拟）──
    var overlayGranted by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var usageAccessGranted by remember { mutableStateOf(hasUsageAccess(context)) }
    var serviceRunning by remember { mutableStateOf(isServiceRunning(context, floatingBallController)) }

    // ── B3（ADR-201 D2）：权限页补齐三行——使用资格 / VPN 授权 / 通知权限 ──
    var capabilityAllowed by remember { mutableStateOf(floatingBallController.isCapabilityAllowed()) }
    var vpnConsentGranted by remember { mutableStateOf(floatingBallController.isVpnConsentGranted(context)) }
    var notificationsEnabled by remember { mutableStateOf(areNotificationsEnabled(context)) }
    // VPN 授权：VpnService.prepare 返回 Intent 时弹系统确认窗，onActivityResult 后刷新状态。
    val vpnConsentLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        vpnConsentGranted = floatingBallController.isVpnConsentGranted(context)
    }
    var startPolling by remember { mutableStateOf(false) }
    // 启动结果化（B3）：start 后轮询真实服务状态最长 8s，不再乐观置 true。
    LaunchedEffect(startPolling) {
        if (!startPolling) return@LaunchedEffect
        val deadline = System.currentTimeMillis() + 8000L
        while (System.currentTimeMillis() < deadline) {
            kotlinx.coroutines.delay(500)
            if (isServiceRunning(context, floatingBallController)) {
                serviceRunning = true
                startPolling = false
                snackbarHostState.showSnackbar("悬浮球服务已启动")
                return@LaunchedEffect
            }
        }
        startPolling = false
        snackbarHostState.showSnackbar("启动未完成：请检查悬浮窗权限或使用资格")
    }

    // ── 无障碍截屏后端（唯一截图后端；API 30+ 支持 takeScreenshot）──
    var a11yCaptureEnabled by remember {
        mutableStateOf(floatingBallController.isAccessibilityCaptureAvailable())
    }
    val a11ySupported = remember { Build.VERSION.SDK_INT >= Build.VERSION_CODES.R }

    // ── 识别链路状态（从 LineupRecognitionViewModel 读取真实状态）──
    val recognitionUiState by lineupRecognitionViewModel.uiState.collectAsStateWithLifecycle()

    // ── 识别验证模式开关（实施规范 v1 §4.1，2026-08-27；debug 门禁） ──
    val isDebug = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    var verifyEnabled by remember { mutableStateOf(false) }

    // 页面可见时刷新权限状态（从系统设置页返回后同步，对齐 Flutter 3s 轮询语义）。
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                overlayGranted = Settings.canDrawOverlays(context)
                usageAccessGranted = hasUsageAccess(context)
                serviceRunning = isServiceRunning(context, floatingBallController)
                // 无障碍截屏后端状态同步（实时查询服务实例绑定态；从系统设置页开启/关闭后返回即刷新）
                a11yCaptureEnabled = floatingBallController.isAccessibilityCaptureAvailable()
                // B3：新增三行状态同步（资格缓存刷新 / 从系统 VPN、通知设置页返回）
                capabilityAllowed = floatingBallController.isCapabilityAllowed()
                vpnConsentGranted = floatingBallController.isVpnConsentGranted(context)
                notificationsEnabled = areNotificationsEnabled(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                // 2026-10-26：由「P0 测试页」转为正式权限检查页（分层检查 + 链路状态）
                title = { Text("悬浮助手权限检查") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(horizontal = Tokens.Spacing.Lg),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Lg),
        ) {
            // ── 权限检查卡（2026-10-26 分层：基础 / 视觉增强 / 自动化可选；
            //    临时录屏授权已移除，无障碍截屏为唯一截图后端）──
            FloatingTestCard(title = "权限检查") {
                Text(
                    text = "按功能深度分层：基础权限决定悬浮球可用；视觉增强决定头像/形态补全；" +
                        "自动化权限可选。识别服务由首页开关控制，不在此页。",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                    lineHeight = 18.sp,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // B3（ADR-201 D2）：权限页成为唯一权限真源——补「准入 / 协议真值 / 通知」三段。
                StepGroupLabel("准入")
                StepItem(
                    index = 1,
                    title = "使用资格",
                    granted = capabilityAllowed,
                    statusText = if (capabilityAllowed) "已获资格" else "未获资格",
                    actionText = "去申请",
                    onAction = if (capabilityAllowed) null else {
                        { navController.navigate("showdown") }
                    },
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = Tokens.Spacing.Sm))
                StepGroupLabel("基础能力")
                StepItem(
                    index = 2,
                    title = "获取悬浮窗权限",
                    granted = overlayGranted,
                    statusText = if (overlayGranted) "已授权" else "未授权",
                    actionText = "去授权",
                    onAction = if (overlayGranted) null else { { openOverlaySettings(context) } },
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = Tokens.Spacing.Sm))
                // 无障碍截屏（唯一截图后端）：一次开启永久有效，悬浮球截图零授权弹窗。
                StepGroupLabel("视觉增强（推荐）")
                StepItem(
                    index = 3,
                    title = "无障碍截屏",
                    granted = a11yCaptureEnabled,
                    statusText = when {
                        !a11ySupported -> "当前系统版本不支持"
                        a11yCaptureEnabled -> "已开启（悬浮球截图零弹窗）"
                        else -> "未开启（视觉补全不可用）"
                    },
                    actionText = "去开启",
                    onAction = if (a11yCaptureEnabled || !a11ySupported) null else {
                        { floatingBallController.openAccessibilitySettings(context) }
                    },
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = Tokens.Spacing.Sm))
                StepGroupLabel("协议真值")
                StepItem(
                    index = 4,
                    title = "VPN 采集授权",
                    granted = vpnConsentGranted,
                    statusText = when {
                        vpnConsentGranted -> "已授权（授权一次持久）"
                        !capabilityAllowed -> "需先获得使用资格"
                        else -> "未授权（回合/血量/技能真值需要）"
                    },
                    actionText = "去授权",
                    onAction = if (vpnConsentGranted || !capabilityAllowed) null else {
                        {
                            runCatching {
                                VpnService.prepare(context)?.let { intent -> vpnConsentLauncher.launch(intent) }
                            }
                        }
                    },
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = Tokens.Spacing.Sm))
                StepGroupLabel("自动化（可选）")
                StepItem(
                    index = 5,
                    title = "使用情况访问",
                    granted = usageAccessGranted,
                    statusText = if (usageAccessGranted) "已授权" else "未授权",
                    actionText = "去授权",
                    onAction = if (usageAccessGranted) null else {
                        { openUsageAccessSettings(context) }
                    },
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = Tokens.Spacing.Sm))
                StepGroupLabel("通知")
                StepItem(
                    index = 6,
                    title = "通知权限",
                    granted = notificationsEnabled,
                    statusText = if (notificationsEnabled) "已开启" else "已关闭（收不到助手通知卡片）",
                    actionText = "去开启",
                    onAction = if (notificationsEnabled) null else {
                        { openNotificationSettings(context) }
                    },
                )
                Text(
                    text = "未开启「使用情况访问」时悬浮球按窗口事件兜底，不影响对局内识别。",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    lineHeight = 16.sp,
                    modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                )
            }

            // ── 服务状态卡（对齐 Flutter _buildStatusCard）──
            FloatingTestCard(title = "服务状态") {
                StatusRow("当前状态", if (serviceRunning) "运行中（悬浮球已显示）" else "未运行")
                StatusRow("悬浮窗权限", if (overlayGranted) "已授权" else "未授权")
                StatusRow(
                    "无障碍截屏",
                    when {
                        !a11ySupported -> "系统不支持"
                        a11yCaptureEnabled -> "已开启"
                        else -> "未开启"
                    },
                )
                StatusRow("使用情况访问", if (usageAccessGranted) "已授权" else "未授权")
                // 识别链路状态（真实化，2026-08-26）：从 LineupRecognitionViewModel 读取
                val recState = recognitionUiState
                val recognitionStatus = when {
                    recState.isRecognizing -> "识别中…"
                    recState.result != null -> {
                        val result = recState.result!!
                        buildString {
                            append("${result.sceneType}（${result.elapsedMs}ms）")
                            if (result.teamMatches.isNotEmpty()) {
                                val best = result.teamMatches.first()
                                append(" | 最佳匹配: ${best.teamName} ${best.confidenceDisplay}")
                            }
                        }
                    }
                    recState.error != null -> "错误: ${recState.error}"
                    else -> "等待识别"
                }
                StatusRow("识别链路", recognitionStatus)
                StatusRow("识别场景", recognitionUiState.result?.sceneType ?: "—")
                StatusRow("队伍匹配数", "${recognitionUiState.result?.teamMatches?.size ?: 0} 支队伍")
                StatusRow("链路错误", recognitionUiState.error ?: "无")
                StatusRow("服务错误", "无")
                // 兜底停止入口（实机 2026-11-02「VPN 关不掉」）：识别服务与悬浮球是两条独立
                // 生命周期，球没了不代表采集没了；此处无条件提供强制停止（stop 已幂等）。
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                OutlinedButton(
                    onClick = {
                        floatingBallController.stopProtocolCapture(context)
                        serviceRunning = isServiceRunning(context, floatingBallController)
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("强制停止识别服务（VPN）")
                }
            }

            // ── 控制卡：真实启停悬浮球服务（对齐 Flutter _buildControlButtons）──
            FloatingTestCard(title = "控制") {
                if (!capabilityAllowed) {
                    Text(
                        text = "未获使用资格：启动不可用。请回首页申请资格。",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.Warning,
                        lineHeight = 18.sp,
                        modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    Button(
                        onClick = {
                            // B3（ADR-201 D2）启停结果化：不再乐观置 true，以真实服务回写为准
                            //（最长 8s 轮询；无资格/缺悬浮窗权限时给出失败提示）。
                            floatingBallController.start(context)
                            startPolling = true
                        },
                        enabled = !serviceRunning && !startPolling && capabilityAllowed,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = LoyThemeColors.Primary,
                        ),
                    ) {
                        Icon(
                            Icons.Filled.PlayArrow,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(if (startPolling) "启动中…" else "启动悬浮球", fontSize = Tokens.Text.BodySecondarySize)
                    }

                    OutlinedButton(
                        onClick = {
                            // B3：停止 = 悬浮球 + 协议采集（VPN）一起停，与首页 stopAssistant 同口径。
                            floatingBallController.stop(context)
                            floatingBallController.stopProtocolCapture(context)
                            serviceRunning = false
                            startPolling = false
                            scope.launch {
                                snackbarHostState.showSnackbar("悬浮球与识别采集已停止")
                            }
                        },
                        enabled = serviceRunning,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    ) {
                        Icon(
                            Icons.Filled.Stop,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text("停止", fontSize = Tokens.Text.BodySecondarySize)
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = "无障碍截屏开启后，切换到游戏，点击悬浮球即可截屏并识别战场。" +
                        "识别结果将自动匹配已保存队伍并展示首发选择面板。",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                    lineHeight = 18.sp,
                )
            }

            // ── 识别验证模式（实施规范 v1 §4.1，2026-08-27；debug 门禁，release 不可达）──
            // 开启后手动/自动识别完成时自动导出 files/recog_verify/ 样本（截图 + result.json +
            // regions_used.json + meta.json），供开发机 adb pull 后对照标注与评估。
            if (isDebug) {
                FloatingTestCard(title = "识别验证") {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("识别验证模式", fontSize = Tokens.Text.BodySmallSize)
                            Text(
                                text = "开启后识别完成自动导出 recog_verify 样本（与 sample_contrib 物理隔离），" +
                                    "开发机 adb pull 后用于对照标注与准确率评估。",
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = LoyThemeColors.TextTertiary,
                                lineHeight = 16.sp,
                            )
                        }
                        Switch(
                            checked = verifyEnabled,
                            onCheckedChange = { checked ->
                                verifyEnabled = checked
                                lineupRecognitionViewModel.verifyModeEnabled = checked
                            },
                        )
                    }
                }
            }

            // ── Debug overlay（2026-08-28 识别区域可视化调试；debug 门禁）──
            // 开启后在游戏画面上叠加识别区域矩形 + OCR 文本 + 场景信息，
            // 直观定位横幅/精灵名/技能等区域的识别问题。
            if (isDebug) {
                var debugOverlayEnabled by remember { mutableStateOf(false) }
                FloatingTestCard(title = "Debug Overlay") {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("识别区域可视化", fontSize = Tokens.Text.BodySmallSize)
                            Text(
                                text = "开启后在游戏画面上叠加识别区域矩形、OCR 文本、" +
                                    "场景类型和横幅原始文本，直观定位识别问题。",
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = LoyThemeColors.TextTertiary,
                                lineHeight = 16.sp,
                            )
                        }
                        Switch(
                            checked = debugOverlayEnabled,
                            onCheckedChange = { checked ->
                                debugOverlayEnabled = checked
                                floatingBallController.setDebugOverlayEnabled(checked)
                            },
                        )
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxxl))
        }
    }
}

// ── 子组件 ──

/** 测试页通用卡片（白底 16dp 圆角 + 右下中性阴影，对齐 HarmonyUtilityCard）。 */
@Composable
private fun FloatingTestCard(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            Text(title, fontSize = Tokens.Text.TitleMediumSize, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            content()
        }
    }
}

/** 权限层级分组标题（基础 / 视觉增强 / 自动化；2026-10-26）。 */
@Composable
private fun StepGroupLabel(text: String) {
    Text(
        text = text,
        fontSize = Tokens.Text.CaptionSize,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.Primary,
        modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
    )
}

/** 使用步骤单项：序号圆标 + 标题 + 状态文本 + （可选）操作按钮（对齐 Flutter _buildStepItem）。
 *
 * 2026-11-03 B4-8（实机巡检 E8）：原实现把「序号 / 标题 / 状态 / 按钮」四件塞在同一 Row，
 * 标题仅有 weight 而无行数约束、状态与按钮也无约束 ⇒ 文案最长的一行（VPN 采集授权 +
 * 「未授权（回合/血量/技能真值需要）」+ 去授权）在窄屏整体换行错乱（标题裂成「VPN」「采集」、
 * 按钮裂成「去」「授权」）。改为两列布局：左侧标题/状态上下堆叠（各自单行/双行省略）、
 * 按钮固定右侧单行 —— 与 `FloatingAssistantPreflightSheet.GateCheckRow` 同构。
 */
@Composable
private fun StepItem(
    index: Int,
    title: String,
    granted: Boolean,
    statusText: String,
    actionText: String,
    onAction: (() -> Unit)?,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(24.dp)
                .clip(CircleShape)
                .background(
                    if (granted) LoyThemeColors.Success.copy(alpha = 0.15f)
                    else LoyThemeColors.SurfaceSecondaryStrong,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = "$index",
                fontSize = Tokens.Text.CaptionSize,
                color = if (granted) LoyThemeColors.Success else LoyThemeColors.TextSecondary,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                fontSize = Tokens.Text.BodySmallSize,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = statusText,
                fontSize = Tokens.Text.CaptionSize,
                color = if (granted) LoyThemeColors.Success else LoyThemeColors.TextSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (onAction != null) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            TextButton(onClick = onAction) {
                Text(
                    text = actionText,
                    fontSize = Tokens.Text.BodySecondarySize,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

/** 服务状态行（对齐 Flutter _buildStatusRow：label 弱灰 + value）。 */
@Composable
private fun StatusRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(90.dp),
        )
        Text(
            text = value,
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

// ── 权限/服务工具函数 ──

/**
 * 使用情况访问是否已授权（单点实现：[UsageAccess.isGranted]）。
 *
 * 2026-10-22 真机修正：旧实现只捕获 `SecurityException`，而 HyperOS/MIUI 未授权时
 * **不抛异常、只返回空游标** ⇒ 本页恒绿（假绿）。现改为 AppOps + 事件流双条件。
 */
private fun hasUsageAccess(context: Context): Boolean = UsageAccess.isGranted(context)

/**
 * 悬浮球服务是否在运行。
 * getRunningServices 自 API 26 起仅返回本应用自身的服务（够用），标记弃用抑制。
 */
@Suppress("DEPRECATION")
private fun isServiceRunning(context: Context, controller: FloatingBallController): Boolean {
    return try {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        am.getRunningServices(Int.MAX_VALUE).any {
            it.service.className == controller.serviceClassName()
        }
    } catch (_: Exception) {
        false
    }
}

/** 跳转系统悬浮窗权限设置页（Settings.ACTION_MANAGE_OVERLAY_PERMISSION，API 23+；minSdk 26 恒可用）。 */
private fun openOverlaySettings(context: Context) {
    val intent = Intent(
        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
        Uri.parse("package:${context.packageName}"),
    )
    context.startActivity(intent)
}

/** 跳转使用情况访问设置页（UsageStatsManager 前台应用检测依赖，ADR-13）。 */
private fun openUsageAccessSettings(context: Context) {
    context.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
}

/** 通知是否开启（API 33+ 为 POST_NOTIFICATIONS 运行时权限；低版本经 NotificationManagerCompat）。 */
private fun areNotificationsEnabled(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.POST_NOTIFICATIONS,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    } else {
        androidx.core.app.NotificationManagerCompat.from(context).areNotificationsEnabled()
    }
}

/** 跳转本应用系统通知设置页（关闭后可在此恢复；无 ROM 差异的官方入口）。 */
private fun openNotificationSettings(context: Context) {
    runCatching {
        context.startActivity(
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }
}

