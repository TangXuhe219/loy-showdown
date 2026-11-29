package com.loyshowdown.app.notifications

import android.app.Activity
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.loyshowdown.app.MainActivity
import com.loyshowdown.app.R
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.data.AssistantPowerStore
import com.loyshowdown.app.data.CapabilityGate
import com.loyshowdown.app.ui.components.openBetaApplyPage
import com.loyshowdown.app.ui.components.readAssistantGate
import com.loyshowdown.core.ui.theme.LoyShowdownTheme
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

/**
 * 通知栏卡片的确认窗（2026-10-26）。
 *
 * 设计意图：对齐其它 VPN 软件——点通知栏卡片先出本应用确认窗，确认后才走系统
 * [VpnService.prepare] 授权；避免通知栏误触直接改路由。
 *
 * 四种入口态（打开时按实时状态决定）：
 * - 已开启 → 关闭确认（点击确认才停 VPN + 悬浮球）；
 * - 未开启且权限齐备 → 开启确认（本应用 → 系统 VPN 授权）；
 * - 权限缺失 → 引导到完整权限检查页；
 * - 无内测资格 → 引导申请。
 *
 * 实现为透明 Activity + Compose AlertDialog；从通知栏点击时表现为居中确认窗，
 * 不整页切走 App。
 */
@AndroidEntryPoint
class AssistantVpnToggleActivity : ComponentActivity() {

    // B 批（2026-10-27）：非 MainActivity 的 Compose 页也要跟随应用语言（<33 需包装 Context）。
    override fun attachBaseContext(newBase: android.content.Context) {
        super.attachBaseContext(com.loyshowdown.app.service.LanguageManager.wrapContext(newBase))
    }

    @Inject
    lateinit var controller: FloatingBallController

    @Inject
    lateinit var cardManager: AssistantNotificationCardManager

    private var mode by mutableStateOf(ToggleMode.ENABLE)
    private var missingCount by mutableIntStateOf(0)

    /**
     * 「将断开其它 VPN」确认（用户 2026-11-07 拍板方案 B）。
     *
     * Android 同时只允许一个 VPN；用户可能挂着 Tailscale/加速器，开启对局识别会直接
     * 顶掉它。旧行为静默替换，对方表现为"网突然断了"却没任何说明。
     */
    private var showReplaceConfirm by mutableStateOf(false)

    private val vpnConsentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, true)
            enableAssistant()
        } else {
            // 用户拒绝授权 ⇒ 缓存置 false，门控下次仍会引导开启（不假装已授权）。
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, false)
            Toast.makeText(
                this,
                R.string.assistant_notification_vpn_denied,
                Toast.LENGTH_SHORT,
            ).show()
            finish()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cardManager.start()
        val beta = CapabilityGate.isAllowed()
        val gate = readAssistantGate(this, beta, controller)
        mode = when {
            !beta -> ToggleMode.BETA
            // 实机 2026-11-02：判据改成**服务真实在不在**（ActivityManager），不再读内存状态位
            // ——状态位脱节时会误判成「只关球」，于是 STOP_BALL 分支把 VPN 落下（用户看到
            // 「提示已关闭」但 VPN 仍常驻）。
            ProtocolCaptureProbe.isServiceRunning(this) -> ToggleMode.STOP
            // ADR-235 AD-4：VPN 关但悬浮球在跑（ball_only）——补「关闭悬浮球」路径。
            // 旧行为落到 ENABLE/MISSING：该状态下通知卡不存在任何关闭入口，
            // 用户点确认反而会把 VPN 重新开起来（2026-10-30 实机报告「点了关不掉」）。
            controller.isRunning(this) -> ToggleMode.STOP_BALL
            !gate.ready -> {
                missingCount = gate.missingRequired
                ToggleMode.MISSING
            }
            else -> ToggleMode.ENABLE
        }
        setContent {
            LoyShowdownTheme {
                val dismiss: () -> Unit = { finish() }
                when (mode) {
                    ToggleMode.ENABLE -> if (showReplaceConfirm) {
                        AlertDialog(
                            onDismissRequest = dismiss,
                            title = { Text(stringResource(R.string.assistant_vpn_replace_title)) },
                            text = { Text(stringResource(R.string.assistant_vpn_replace_body)) },
                            confirmButton = {
                                TextButton(onClick = {
                                    showReplaceConfirm = false
                                    proceedEnable()
                                }) {
                                    Text(stringResource(R.string.assistant_vpn_replace_ok))
                                }
                            },
                            dismissButton = {
                                TextButton(onClick = dismiss) {
                                    Text(stringResource(R.string.assistant_vpn_replace_cancel))
                                }
                            },
                        )
                    } else {
                        AlertDialog(
                            onDismissRequest = dismiss,
                            title = { Text(stringResource(R.string.showdown_floating_confirm_title)) },
                            text = { Text(stringResource(R.string.assistant_notification_enable_body)) },
                            confirmButton = {
                                TextButton(onClick = { requestEnable() }) {
                                    Text(stringResource(R.string.showdown_floating_confirm_ok))
                                }
                            },
                            dismissButton = {
                                TextButton(onClick = dismiss) {
                                    Text(stringResource(R.string.showdown_floating_confirm_cancel))
                                }
                            },
                        )
                    }

                    ToggleMode.STOP -> AlertDialog(
                        onDismissRequest = dismiss,
                        title = { Text(stringResource(R.string.assistant_notification_stop_title)) },
                        text = { Text(stringResource(R.string.assistant_notification_stop_body)) },
                        confirmButton = {
                            TextButton(onClick = { stopAssistant() }) {
                                Text(stringResource(R.string.assistant_notification_stop_ok))
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = dismiss) {
                                Text(stringResource(R.string.assistant_notification_cancel))
                            }
                        },
                    )

                    // ADR-235 AD-4：ball_only 态（识别服务未开、仅悬浮球在跑）的关闭确认窗。
                    ToggleMode.STOP_BALL -> AlertDialog(
                        onDismissRequest = dismiss,
                        title = { Text(stringResource(R.string.assistant_notification_stop_ball_title)) },
                        text = { Text(stringResource(R.string.assistant_notification_stop_ball_body)) },
                        confirmButton = {
                            TextButton(onClick = { stopBallOnly() }) {
                                Text(stringResource(R.string.assistant_notification_stop_ball_ok))
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = dismiss) {
                                Text(stringResource(R.string.assistant_notification_cancel))
                            }
                        },
                    )

                    ToggleMode.MISSING -> AlertDialog(
                        onDismissRequest = dismiss,
                        title = { Text(stringResource(R.string.assistant_notification_missing_title)) },
                        text = {
                            Text(
                                stringResource(
                                    R.string.assistant_notification_missing_body,
                                    missingCount,
                                ),
                            )
                        },
                        confirmButton = {
                            TextButton(onClick = { openPermissionPage() }) {
                                Text(stringResource(R.string.assistant_notification_missing_ok))
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = dismiss) {
                                Text(stringResource(R.string.assistant_notification_cancel))
                            }
                        },
                    )

                    ToggleMode.BETA -> AlertDialog(
                        onDismissRequest = dismiss,
                        title = { Text(stringResource(R.string.assistant_notification_beta_title)) },
                        text = { Text(stringResource(R.string.assistant_notification_beta_body)) },
                        confirmButton = {
                            TextButton(
                                onClick = {
                                    openBetaApplyPage(this@AssistantVpnToggleActivity)
                                    finish()
                                },
                            ) {
                                Text(stringResource(R.string.assistant_notification_beta_ok))
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = dismiss) {
                                Text(stringResource(R.string.assistant_notification_cancel))
                            }
                        },
                    )
                }
            }
        }
    }

    private fun requestEnable() {
        // 方案 B（用户 2026-11-07）：有其它 VPN 在跑 ⇒ 先明确告知"会断开它"，确认后再开。
        if (com.loyshowdown.app.capture.VpnConflict.otherVpnActive(this)) {
            showReplaceConfirm = true
            return
        }
        proceedEnable()
    }

    /** 真正的开启流程（系统授权 → 起采集/球）；被 [requestEnable] 与替换确认共用。 */
    private fun proceedEnable() {
        val consent = runCatching { VpnService.prepare(this) }.getOrNull()
        if (consent == null) {
            // 已授权：写缓存，之后门控只读缓存，不再每次调 prepare()（会踢掉其它 VPN）。
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, true)
            enableAssistant()
        } else {
            vpnConsentLauncher.launch(consent)
        }
    }

    private fun enableAssistant() {
        // ADR-235 AD-3：先落用户意图位，再拉服务（MainActivity 的 resume 收口以意图位为准）。
        AssistantPowerStore.setEnabled(this, true)
        ProtocolCaptureProbe.start(this)
        if (!controller.isRunning(this)) {
            controller.start(this)
        }
        finish()
    }

    private fun stopAssistant() {
        // ADR-235 AD-3：意图位 = false，resume / 资格订阅不再复活已关闭的球。
        AssistantPowerStore.setEnabled(this, false)
        ProtocolCaptureProbe.stop(this)
        controller.stop(this)
        finish()
    }

    /** ADR-235 AD-4：只关悬浮球（识别服务此时本就未运行），不动协议采集。 */
    private fun stopBallOnly() {
        AssistantPowerStore.setEnabled(this, false)
        controller.stop(this)
        // 实机 2026-11-02：本分支前提「采集未运行」来自内存状态位；一旦脱节
        // （UI 说已关、VPN 还在跑），这里就是**唯一把 VPN 落下**的出口。
        // stop 已幂等（stopService，没跑时 no-op），无条件再收敛一次。
        com.loyshowdown.app.capture.ProtocolCaptureProbe.stop(this)
        finish()
    }

    private fun openPermissionPage() {
        startActivity(
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(MainActivity.EXTRA_OPEN_ASSISTANT_PERMISSIONS, true)
            },
        )
        finish()
    }

    private enum class ToggleMode { ENABLE, STOP, STOP_BALL, MISSING, BETA }
}
