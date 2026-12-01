package com.loyshowdown.app.ui.screens

import android.app.Activity
import android.content.ClipboardManager
import android.content.Intent
import android.net.VpnService
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Adjust
import androidx.compose.material.icons.filled.HelpOutline
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VpnKey
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.ui.Alignment
import com.loyshowdown.app.service.BoxPush
import com.loyshowdown.app.service.BoxPushSettings
import com.loyshowdown.app.service.BoxPushStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.components.LoyTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.app.R
import com.loyshowdown.app.capture.ProtocolCaptureHints
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.overlay.FloatingBallService
import com.loyshowdown.app.overlay.VisionCapturePrefs
import com.loyshowdown.app.ui.components.resetAssistantFirstRunGuide
import com.loyshowdown.app.viewmodel.SettingsViewModel
import com.loyshowdown.core.common.platform.PlatformCapability
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 设置二级页 · 助手与权限（B5 2026-10-28，审计 #11 修复方向 2 + §2.11「通知权限没有设置项」补齐）。
 *
 * - 悬浮战斗助手入口（权限检查页 = 唯一权限真源，ADR-201 D2）+
 *   新手引导重放 + 使用情况访问 + 通知权限 + 本地识别服务（VPN）。
 * - ADR-438 D1（2026-12-01）：资格闸退役，本页恒展示完整内容（原「无资格状态行」已删除）。
 *
 * capability 声明（语义见 [PlatformCapability]）：
 * 使用情况访问行 = UsageAccess、通知权限行 = Notification、识别服务开关 = Vpn。
 */
@Composable
internal fun SettingsAssistantScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // ── 协议采集探针（ADR-181 P0）：VPN 授权 → 启停；状态由 Service 每秒回写 ──
    val probeState by ProtocolCaptureProbe.state.collectAsStateWithLifecycle()
    val vpnConsentLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            com.loyshowdown.app.data.VpnConsentStore.setGranted(context, true)
            ProtocolCaptureProbe.start(context)
        } else {
            com.loyshowdown.app.data.VpnConsentStore.setGranted(context, false)
            Toast.makeText(
                context,
                R.string.settings_protocol_capture_consent_denied,
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

    // 通知权限状态（ON_RESUME 刷新：从系统设置返回后回显最新授权态；
    // 审计 §2.11「用户关掉后无感知」缺口在此收敛）。
    var notificationsEnabled by remember {
        mutableStateOf(NotificationManagerCompat.from(context).areNotificationsEnabled())
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    SettingsSubPageScaffold(title = stringResource(R.string.settings_group_assistant), navController = navController) {
        // ── 悬浮战斗助手（对齐 Flutter「悬浮战斗助手」section：卡片内 ListTile 平铺） ──
        SettingsSection(title = stringResource(R.string.settings_floating)) {
            // 面板形态（2026-11-03 P1.4 · CORR-UI-025）：形态是**整面板**属性，
            // 只在设置里切——面板内部不再混形态、也没有第二层「验证」子页。
            // A（默认）= Windows 发版档五区单序列；B = ADR-206 三页（保留对照）。
            SettingsOptionLabel(R.string.settings_overlay_panel_form)
            Row(
                modifier = Modifier.padding(
                    horizontal = Tokens.Spacing.Lg,
                    vertical = Tokens.Spacing.Xs,
                ),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                listOf(
                    "a" to stringResource(R.string.settings_overlay_panel_form_a),
                    "b" to stringResource(R.string.settings_overlay_panel_form_b),
                    "c" to stringResource(R.string.settings_overlay_panel_form_c),
                ).forEach { (form, label) ->
                    LoyFilterPill(
                        text = label,
                        selected = uiState.overlayPanelForm == form,
                        onClick = { viewModel.setOverlayPanelForm(form) },
                    )
                }
            }
            Text(
                text = stringResource(R.string.settings_overlay_panel_form_desc),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 画面识别总开关（ADR-437 · 2026-12-01）：关闭 = 纯协议模式。
            // 用户口径：既有用户问「屏幕上黄黄的框是什么」——那是系统对「屏幕正在被捕获」
            // 的提示（各厂商表现不一：状态栏芯片 / 屏幕边框），不是本应用画的；开关关掉
            // 即释放截屏会话，提示随之消失，协议链路不受影响（顺便充当纯协议验证模式）。
            var visionCapture by remember { mutableStateOf(VisionCapturePrefs.isEnabled(context)) }
            SettingsSwitchItem(
                icon = Icons.Default.Visibility,
                title = stringResource(R.string.settings_vision_capture_title),
                subtitle = stringResource(
                    if (visionCapture) {
                        R.string.settings_vision_capture_desc_on
                    } else {
                        R.string.settings_vision_capture_desc_off
                    }
                ),
                checked = visionCapture,
                onCheckedChange = { wanted ->
                    VisionCapturePrefs.setEnabled(context, wanted)
                    visionCapture = wanted
                    // 关闭瞬间释放已建立的 MediaProjection 会话：只落盘不释放的话，
                    // 系统提示会一直挂到服务重启（用户会认为开关没生效）。
                    if (!wanted) FloatingBallService.instance?.stopProjection()
                    Toast.makeText(
                        context,
                        if (wanted) {
                            R.string.settings_vision_capture_on_toast
                        } else {
                            R.string.settings_vision_capture_off_toast
                        },
                        Toast.LENGTH_SHORT,
                    ).show()
                },
            )
            Text(
                text = stringResource(R.string.settings_vision_capture_note),
                fontSize = Tokens.Text.CaptionSize,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.55f),
                modifier = Modifier.padding(
                    horizontal = Tokens.Spacing.Lg,
                    vertical = Tokens.Spacing.Xs,
                ),
            )

            // 悬浮助手已统一为自动记录（2026-08-31 移除 manual/auto 切换）：
            // 权限检查页 = 唯一权限真源（ADR-201 D2：资格 / VPN / 通知三行 + 启停结果化）。
            SettingsListItem(
                icon = Icons.Default.Adjust,
                title = stringResource(R.string.settings_floating_test),
                subtitle = stringResource(R.string.settings_floating_test_desc),
                onClick = { navController.navigate("floating_battle_test") },
            )
            // 2026-10-28：新手引导可重放（用户反馈「缺乏真正的引导」）。
            // 仅清本机标记并回首页——聚光灯由首页的 LaunchedEffect 重新触发，
            // 不在设置页内复制一套引导 UI（引导单点 = ShowdownHubScreen）。
            SettingsListItem(
                icon = Icons.Default.HelpOutline,
                title = stringResource(R.string.assistant_onboarding_replay),
                subtitle = stringResource(R.string.assistant_onboarding_replay_desc),
                onClick = {
                    resetAssistantFirstRunGuide(context)
                    val popped = navController.popBackStack("showdown", inclusive = false)
                    if (!popped) navController.navigate("showdown")
                },
            )
            // 使用情况访问入口（2026-09-16 对齐 Flutter settings_page ADR-13）：
            // ForegroundSignal 前台信号依赖 UsageStatsManager，此处常驻入口跳系统授权页。
            // 注：悬浮球可用性不再以 UsageStats 置灰（CORR-UI-009 ⑧），本行只服务前台信号精度。
            SettingsListItem(
                icon = Icons.Default.Visibility,
                title = stringResource(R.string.settings_usage_access),
                subtitle = stringResource(R.string.settings_usage_access_desc),
                onClick = {
                    runCatching {
                        context.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                    }
                },
                capabilities = setOf(PlatformCapability.UsageAccess),
            )
            // 通知权限（B5 2026-10-28 补齐）：只跳系统设置，不代持授权——
            // 通知用于「缺权限 / 一键开启」提醒卡片与识别服务常驻（见悬浮助手权限检查页）。
            SettingsListItem(
                icon = Icons.Default.Notifications,
                title = stringResource(R.string.showdown_floating_preflight_notification),
                subtitle = if (notificationsEnabled) {
                    stringResource(R.string.settings_notification_status_on)
                } else {
                    stringResource(R.string.settings_notification_status_off)
                },
                onClick = {
                    runCatching {
                        context.startActivity(
                            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
                        )
                    }
                },
                capabilities = setOf(PlatformCapability.Notification),
            )
            // [TODO-能力] 「目标应用配置」入口仍未对齐（Flutter/Windows 有包名编辑
            // 弹窗，ADR-13）：Android 悬浮球 targetPackageName 由代码内置默认值，
            // 无用户配置 UI，待能力评估后接入。
        }

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // ── 对局识别（原「协议采集探针」，ADR-181 P0：VpnService 接管目标游戏流量 → 本机识别）──
        // 文案已按 CORR-UI-013 去协议化（键名保留历史语义）。
        SettingsSection(title = stringResource(R.string.settings_protocol_capture)) {
            SettingsSwitchItem(
                icon = Icons.Default.VpnKey,
                title = stringResource(R.string.settings_protocol_capture_title),
                subtitle = if (probeState.running) {
                    stringResource(R.string.settings_protocol_capture_running)
                } else {
                    stringResource(R.string.settings_protocol_capture_desc)
                },
                checked = probeState.running,
                onCheckedChange = { wanted ->
                    if (wanted) {
                        val consent = VpnService.prepare(context)
                        if (consent != null) {
                            vpnConsentLauncher.launch(consent)
                        } else {
                            ProtocolCaptureProbe.start(context)
                        }
                    } else {
                        ProtocolCaptureProbe.stop(context)
                    }
                },
                capabilities = setOf(PlatformCapability.Vpn),
            )
            // 采集健康提示（设置页/面板/悬浮球同源）：不再只把开关变灰，
            // 明确告诉用户「为什么没数据 + 当前对局能否救 + 下一步做什么」。
            ProtocolCaptureHints.message(
                stalled = probeState.captureStalled,
                predatesProbe = probeState.connectionsPredateProbe,
                noTraffic = probeState.noTraffic,
                protocolSilent = probeState.protocolSilent,
                protocolSilentSeconds = probeState.protocolSilentSeconds,
                error = probeState.error,
            )?.let { hint ->
                Text(
                    text = hint,
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Xs,
                    ),
                )
            }
            if (probeState.lines.isNotEmpty()) {
                Column(
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Xs,
                    ),
                ) {
                    probeState.lines.filter { it.isNotBlank() }.forEach { line ->
                        Text(
                            text = line,
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.75f),
                        )
                    }
                }
            }
            probeState.error?.let { message ->
                Text(
                    text = message,
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Xs,
                    ),
                )
            }
            Text(
                text = stringResource(R.string.settings_protocol_capture_note),
                fontSize = Tokens.Text.CaptionSize,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.55f),
                modifier = Modifier.padding(
                    horizontal = Tokens.Spacing.Lg,
                    vertical = Tokens.Spacing.Sm,
                ),
            )
        }
    }
}

/**
 * 第二屏（盒子）配置（ADR-426 D3.5）：地址 + 配对 token，手填或粘贴二维码文本。
 *
 * 只负责「配置与状态呈现」；真正的推送在 [com.loyshowdown.app.service.BoxPush]
 * （采集侧每帧 offer，后台单飞节流 POST），本页不做任何网络请求。
 */
@Composable
internal fun BoxPushSection() {
    val context = LocalContext.current
    val initial = remember { BoxPushSettings.load(context) }
    var enabled by remember { mutableStateOf(initial.enabled) }
    var address by remember { mutableStateOf(initial.baseUrl) }
    var token by remember { mutableStateOf(initial.token) }
    var message by remember { mutableStateOf("") }
    var pairingToken by remember { mutableStateOf("") }
    var confirmCode by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val pushState by BoxPushStatus.state.collectAsStateWithLifecycle()

    SettingsSection(title = "第二屏（盒子）") {
        Column(
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Lg,
                vertical = Tokens.Spacing.Sm,
            ),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Switch(checked = enabled, onCheckedChange = { enabled = it })
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "对战时把面板推给盒子（浏览器打开 /battle 观看）",
                    fontSize = Tokens.Text.BodySecondarySize,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            LoyTextField(
                value = address,
                onValueChange = { address = it },
                label = "盒子地址（如 192.168.0.12:49777）",
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            LoyTextField(
                value = token,
                onValueChange = { token = it },
                label = "配对 token（盒子页配对后生成）",
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                Button(onClick = {
                    BoxPushSettings.save(context, BoxPushSettings.Config(enabled, address, token))
                    val saved = BoxPushSettings.load(context)
                    address = saved.baseUrl
                    token = saved.token
                    message = "已保存"
                }) { Text("保存") }
                TextButton(onClick = {
                    val clip = context.getSystemService(ClipboardManager::class.java)
                    val text = clip?.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
                    val parsed = BoxPushSettings.parseQr(text)
                    if (parsed != null) {
                        enabled = parsed.enabled
                        address = parsed.baseUrl
                        token = parsed.token
                        BoxPushSettings.save(context, parsed)
                        message = "已从剪贴板导入二维码"
                    } else {
                        message = "剪贴板不是盒子二维码文本（loybox://…）"
                    }
                }) { Text("粘贴二维码") }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                OutlinedButton(
                    enabled = !busy,
                    onClick = {
                        if (address.isBlank()) {
                            message = "先填盒子地址"
                            return@OutlinedButton
                        }
                        busy = true
                        message = ""
                        scope.launch {
                            val result = withContext(Dispatchers.IO) { BoxPush.pairRequest(address) }
                            busy = false
                            result.onSuccess { token ->
                                pairingToken = token
                                message = "已请求配对：把盒子控制台显示的 6 位确认码填到下面"
                            }.onFailure { error ->
                                message = error.message ?: "请求配对失败"
                            }
                        }
                    },
                ) { Text("请求配对") }
                if (pairingToken.isNotBlank()) {
                    LoyTextField(
                        value = confirmCode,
                        onValueChange = { confirmCode = it },
                        label = "6 位确认码",
                        singleLine = true,
                        modifier = Modifier.width(150.dp),
                    )
                    Button(
                        enabled = !busy && confirmCode.trim().length == 6,
                        onClick = {
                            busy = true
                            message = ""
                            scope.launch {
                                val result = withContext(Dispatchers.IO) {
                                    BoxPush.pairExchange(address, pairingToken, confirmCode)
                                }
                                busy = false
                                result.onSuccess { key ->
                                    val cfg = BoxPushSettings.Config(true, address, key)
                                    BoxPushSettings.save(context, cfg)
                                    enabled = true
                                    address = BoxPushSettings.normalize(address)
                                    token = key
                                    confirmCode = ""
                                    pairingToken = ""
                                    message = "配对成功，已保存 token"
                                }.onFailure { error ->
                                    message = error.message ?: "配对失败"
                                }
                            }
                        },
                    ) { Text("确认") }
                }
            }
            val status = when {
                !enabled -> "未启用"
                pushState == null -> "等待对局数据…"
                pushState?.lastOk == true -> "已推送：" + (pushState?.baseUrl ?: "")
                else -> "推送失败：检查地址 / token / 盒子是否运行"
            }
            Text(
                text = status,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (message.isNotBlank()) {
                Text(text = message, fontSize = Tokens.Text.CaptionSecondarySize)
            }
        }
    }
}
