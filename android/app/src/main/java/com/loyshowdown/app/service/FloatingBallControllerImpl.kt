package com.loyshowdown.app.service

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 悬浮球服务控制器契约实现（ADR-007 · P0a 预拆边界收口，2026-08-26）。
 *
 * 封装 app 壳悬浮球服务（前台服务 + MediaProjection 截屏）的启停、投影授权注入与运行态查询，
 * 使 battle-ui 的悬浮助手相关屏幕不依赖具体 Service 实现。
 *
 * P0a 收口：通过注入服务类名字符串替代直接引用 FloatingBallService，
 * 消除 service → overlay 的反向引用，使依赖方向仅向下（契约 → 实现）。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）、L2-017（非阻塞）
 */
@Singleton
class FloatingBallControllerImpl @Inject constructor(
    @ApplicationContext private val context: Context,
    /** 悬浮球服务类名（由 DI 注入，隔离对 overlay 包的直接引用）。 */
    private val serviceClassName: String,
) : FloatingBallController {

    /** 停止请求回调（宿主赋值；见契约注释——绑定存在时须由宿主完整停止）。 */
    override var onStopRequested: (() -> Unit)? = null

    override fun start(context: Context) {
        // 2026-10-25 Beta 启动闸：未确认内测资格不拉起悬浮助手（fail-closed）。
        if (!com.loyshowdown.app.data.CapabilityGate.isAllowed()) {
            android.util.Log.i("LoyBeta", "FloatingBallController.start: 无内测资格，忽略")
            return
        }
        context.startForegroundService(buildIntent(context))
    }

    /**
     * 启动并绑定悬浮球服务（2026-08-26 · 悬浮对战链路串联）。
     *
     * 实际效果：startForegroundService(intent+extras) + bindService(BIND_AUTO_CREATE)。
     * extras 中携带战斗预选数据（队伍 ID、双方首发索引、敌方阵容），
     * 供 FloatingBallService.onStartCommand 读取并在识别完成后增强 LineupSelectionPanel 载荷。
     *
     * 返回的 ServiceConnection 供调用方持有；调用方负责在适当时机 unbindService。
     */
    override fun startWithBattleData(context: Context, battleContextExtras: android.os.Bundle) {
        // 2026-10-25 Beta 启动闸：同 [start]（对局带入路径也不得绕过）。
        if (!com.loyshowdown.app.data.CapabilityGate.isAllowed()) {
            android.util.Log.i("LoyBeta", "FloatingBallController.startWithBattleData: 无内测资格，忽略")
            return
        }
        val intent = buildIntent(context).apply {
            putExtras(battleContextExtras)
        }
        context.startForegroundService(intent)
        // 同时 bindService，确保 onServiceConnected 触发、回调被注册。
        // BIND_AUTO_CREATE：服务未运行时自动创建。
        context.bindService(
            intent,
            object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                    // 绑定成功后立即解绑——后续回调由 MainActivity 的 serviceConnection 管理。
                    // 这里仅确保首次启动时 onServiceConnected 链路被触发。
                    try {
                        context.unbindService(this)
                    } catch (_: Exception) {
                        // 已解绑或服务已停止，忽略。
                    }
                }

                override fun onServiceDisconnected(name: ComponentName?) = Unit
            },
            Context.BIND_AUTO_CREATE,
        )
    }

    override fun stop(context: Context) {
        context.stopService(buildIntent(context))
        // 绑定存在时 stopService 不销毁服务——交由宿主执行解绑+停止完整流程
        onStopRequested?.invoke()
    }

    override fun serviceClassName(): String = serviceClassName

    /** 悬浮球服务是否运行中（getRunningServices 自 API 26 起仅返回本应用自身服务，够用）。 */
    @Suppress("DEPRECATION")
    override fun isRunning(context: Context): Boolean {
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            am.getRunningServices(Int.MAX_VALUE).any {
                it.service.className == serviceClassName
            }
        } catch (_: Exception) {
            false
        }
    }

    /** 构建指向悬浮球服务的 Intent（通过类名字符串避免直接引用 overlay 包类）。 */
    private fun buildIntent(context: Context): Intent {
        return Intent().apply {
            setClassName(context, serviceClassName)
        }
    }

    /** 无障碍截屏是否可用（转发 overlay 层单例状态；未开启时悬浮球走投影兜底）。 */
    override fun isAccessibilityCaptureAvailable(): Boolean {
        return com.loyshowdown.app.overlay.AccessibilityCaptureService.isAvailable
    }

    // ── B3（2026-10-27 · ADR-201 D2）：权限页「唯一真源」实现 ──

    /** 能力资格（转发 app 壳 CapabilityGate，fail-closed）。 */
    override fun isCapabilityAllowed(): Boolean = com.loyshowdown.app.data.CapabilityGate.isAllowed()

    /**
     * VPN 采集授权（读缓存；**不再调 `VpnService.prepare()`**）。
     *
     * 2026-11-08 实机事故：`prepare()` 会「准备建立新 VPN」，HyperOS 上任何应用调用它都会
     * 收掉当前活跃 VPN（Tailscale）——本方法被门控/通知卡/设置页高频调用，等于持续踢用户
     * 网络。授权状态改由 [com.loyshowdown.app.data.VpnConsentStore] 在用户显式开启流程里写。
     */
    override fun isVpnConsentGranted(context: Context): Boolean =
        com.loyshowdown.app.data.VpnConsentStore.isGranted(context)

    /** 停止协议采集探针（VPN；与首页 stopAssistant 同口径）。 */
    override fun stopProtocolCapture(context: Context) {
        try {
            com.loyshowdown.app.capture.ProtocolCaptureProbe.stop(context)
        } catch (_: Exception) {
        }
    }

    /** 跳转系统无障碍设置页（用户手动开启截屏服务；失败静默——无对应页面的 ROM 极少见）。 */
    override fun openAccessibilitySettings(context: Context) {
        try {
            context.startActivity(
                Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        } catch (_: Exception) {
            // 个别 ROM 无标准无障碍设置入口：忽略，页面状态保持「未开启」
        }
    }

    /**
     * 开启/关闭 debug overlay（2026-08-28）。
     *
     * 通过 bindService 获取 FloatingBallService 实例后调用 setDebugOverlayEnabled。
     * bind 后立即解绑（仅需一次性调用）。
     */
    override fun setDebugOverlayEnabled(enabled: Boolean) {
        try {
            context.bindService(
                buildIntent(context),
                object : ServiceConnection {
                    override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                        try {
                            val binder = service as? com.loyshowdown.app.overlay.FloatingBallService.LocalBinder
                            binder?.getService()?.setDebugOverlayEnabled(enabled)
                        } finally {
                            try { context.unbindService(this) } catch (_: Exception) {}
                        }
                    }
                    override fun onServiceDisconnected(name: ComponentName?) = Unit
                },
                Context.BIND_AUTO_CREATE,
            )
        } catch (_: Exception) {}
    }
}
