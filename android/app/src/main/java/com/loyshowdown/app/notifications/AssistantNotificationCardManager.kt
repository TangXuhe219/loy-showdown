package com.loyshowdown.app.notifications

import android.content.Context
import androidx.core.app.NotificationManagerCompat
import com.loyshowdown.app.R
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.ui.components.readAssistantGate
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 通知栏卡片状态机（2026-10-26）。
 *
 * 实际实现效果：
 * - VPN 关闭：以普通通知发一张「权限已就绪/缺权限/采集异常」卡片，点击进入
 *   [AssistantVpnToggleActivity]（开启前先确认 → 系统 VPN 授权）；
 * - VPN 开启：取消普通卡片，由协议采集前台服务用同一套 RemoteViews 发常驻卡片，
 *   避免同状态出现两条重复通知；
 * - 只在「运行/错误」「beta 资格」变化时刷新；内容未变不重发（用户滑掉后不反复弹）。
 *
 * 状态查询集中在 [readAssistantGate]；本类只消费，不复制权限判定。
 *
 * ✅ L1-003（仅状态编排，不做业务计算）、L1-014（状态容器）
 */
@Singleton
class AssistantNotificationCardManager @Inject constructor(
    @ApplicationContext private val context: Context,
    private val controller: FloatingBallController,
) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val refreshMutex = Mutex()
    private var started = false
    private var lastCardKey: String? = null

    private enum class CardMode { MISSING, ERROR, READY }

    /** 启动状态订阅（幂等；进程级生命周期）。 */
    fun start() {
        if (started) return
        started = true
        scope.launch {
            ProtocolCaptureProbe.state
                .map { it.running to it.error }
                .distinctUntilChanged()
                .collect { doRefresh() }
        }
        refresh()
    }

    /** 请求一次重算/重发（异步；权限授予/页面恢复后调用）。 */
    fun refresh() {
        scope.launch { doRefresh() }
    }

    private suspend fun doRefresh() = refreshMutex.withLock {
        // 运行中：前台服务通知即卡片，撤销普通卡片。
        if (ProtocolCaptureProbe.state.value.running) {
            AssistantNotificationCardRenderer.cancelOffCard(context)
            lastCardKey = null
            return@withLock
        }
        // 通知权限关闭：不打扰。
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            AssistantNotificationCardRenderer.cancelOffCard(context)
            lastCardKey = null
            return@withLock
        }
        val gate = readAssistantGate(context, capabilityAllowed = true, controller = controller)
        val error = ProtocolCaptureProbe.state.value.error
        val mode = when {
            !gate.ready -> CardMode.MISSING
            !error.isNullOrBlank() -> CardMode.ERROR
            else -> CardMode.READY
        }
        val content = when (mode) {
            CardMode.MISSING -> AssistantNotificationCardRenderer.CardContent(
                title = context.getString(R.string.assistant_notification_missing_title),
                text = context.getString(
                    R.string.assistant_notification_missing_text,
                    gate.missingRequired,
                ),
                on = false,
            )
            CardMode.ERROR -> AssistantNotificationCardRenderer.CardContent(
                title = context.getString(R.string.assistant_notification_error_title),
                text = context.getString(R.string.assistant_notification_error_text),
                on = false,
            )
            CardMode.READY -> AssistantNotificationCardRenderer.CardContent(
                title = context.getString(R.string.assistant_notification_title),
                text = context.getString(
                    if (controller.isRunning(context)) {
                        R.string.assistant_notification_ball_only
                    } else {
                        R.string.assistant_notification_ready
                    },
                ),
                on = false,
            )
        }
        val key = "${mode.name}|${content.title}|${content.text}"
        if (key == lastCardKey) return@withLock
        lastCardKey = key
        AssistantNotificationCardRenderer.postOffCard(context, content)
    }
}
