package com.loyshowdown.app.capture

import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.core.app.ServiceCompat
import com.loyshowdown.app.di.ProtocolCaptureEntryPoint
import com.loyshowdown.app.overlay.FloatingBallService
import com.loyshowdown.app.notifications.AssistantNotificationCardRenderer
import com.loyshowdown.app.service.AvatarTruthStore
import com.loyshowdown.app.service.BoxPush
import com.loyshowdown.app.service.ProtocolAvatarTruthCapture
import dagger.hilt.android.EntryPointAccessors
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import com.loyshowdown.app.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.FfiAndroidCapture
import java.net.Inet4Address

/**
 * 协议采集探针（ADR-181 P0）。
 *
 * 实际实现效果：
 * - 用 [VpnService] 建立 TUN，并用 `addAllowedApplication` **只接管目标游戏**的流量；
 *   本 App 自身及其出口 socket 不在 VPN 内 ⇒ 不会自环（ADR-181 AD-3）。
 * - TUN 的 fd 交给 Rust 侧 `FfiAndroidCapture`：`tun2proxy` 直连转发，
 *   `TeeDevice` 逐包抄录后喂给既有 `FfiFlowCollector`（解析全在 Rust，Kotlin 不做协议解析）。
 * - 前台服务常驻，避免采集被系统回收；状态写入 [ProtocolCaptureProbe.state] 供设置页读取。
 *
 * 探针阶段只验证「采得到、解得开、游戏能正常打」，不消费到浮窗。
 */
/**
 * 采集线程状态摘要（Rust `stats_json` 的 `exit` / `stop` 块；停止失败取证用）。
 *
 * **为什么是文件级函数而不是 Service 成员**：关闭后的三拍审计闭包要持有它 12s，
 * 若它是成员，闭包会连带持有已销毁的 Service 实例；文件级只持有句柄本身。
 *
 * `stop` 块回答「线程有没有在界内退出」（joined/wait_ms/thread_exited），
 * `exit/exit_at_ms` 回答「最终何时退出」——2026-11-25「球关了 VPN 还在」就靠这两项定因。
 */
private fun captureStatsBriefOf(handle: FfiAndroidCapture?): String {
    if (handle == null) return "无句柄"
    val json = runCatching { handle.statsJson() }.getOrDefault("")
    return if (json.length <= 900) json else json.take(900) + "…（截断）"
}

class ProtocolCaptureVpnService : VpnService() {

    companion object {
        const val ACTION_START = "com.loyshowdown.app.capture.START"
        const val ACTION_STOP = "com.loyshowdown.app.capture.STOP"
        const val EXTRA_TARGET_PACKAGE = "target_package"

        /** 与 `VpnService.Builder.setMtu` 和 Rust `start(mtu)` 必须一致。 */
        const val MTU = 1500

        /** 目标应用默认包名（与悬浮球 `targetPackageName` 同源；配置 UI 仍为 [TODO-能力]）。 */
        const val DEFAULT_TARGET_PACKAGE = "com.tencent.nrc"

        /**
         * 当前运行中的服务实例（同进程；[onCreate] 置入 / [onDestroy] 清除）。
         *
         * 2026-11-07 用户报障「showdown 页面/通知栏关不掉 VPN，只有退后台才行」：
         * 停止路径原用 `ActivityManager.getRunningServices` 判断服务是否在跑，只在
         * 「查到在跑」时才发 `ACTION_STOP`；而 VpnService 建立后**系统会持有绑定**，
         * 绑定未释放时 `stopService` 只清 started 状态、不销毁服务 ⇒ tun 不拆、VPN 常驻。
         * 改为实例直调：只要服务还活着就一定调得到 `stopCapture()` + `stopSelf()`，
         * 不依赖任何系统查询结果（L1-019：不要用一个可能失真的外部查询当唯一判据）。
         */
        @Volatile
        var instance: ProtocolCaptureVpnService? = null
            private set

        private const val TAG = "LoyProtocolCapture"
        private const val NOTIFICATION_ID = 0x4C595001
        /**
         * 取数节奏（**对齐 Windows 的「秒级内」体验**）。
         *
         * Windows = 事件推送（Rust 解出即经 Tauri event bus 推前端，几十毫秒）；
         * Android 的 UniFFI 是同步查询接口，取数只能轮询 ⇒ 轮询间隔就是额外延迟上限。
         * 旧值 1000ms 在「事件→探针状态→观察者→窗口」多级流水上叠加，实机表现为整体
         * 比 Windows 慢 10s+；200ms = 5Hz，视觉上等同即时（每次 tick 只是几份小 JSON 的
         * 序列化 + 一次 StateFlow 换值，开销可忽略）。
         * [TODO-结构] 彻底消除该延迟需 Rust→Kotlin 回调（uniffi callback interface，
         * 捕获线程解出事件即推送），届时本轮询可退化为兜底心跳。
         */
        /**
         * 兜底心跳间隔（**推送为主**：Rust 消费线程经 `CaptureActivityListener` 立即唤醒；
         * 本间隔只保证停滞检测/结算落盘/心跳日志仍然按拍走，以及推送丢失时的自愈）。
         */
        private const val POLL_INTERVAL_MS = 1_000L

        /** A4：无流量/协议静默时的自适应兜底心跳（推送仍即时唤醒，不增加对局延迟）。 */
        private const val IDLE_POLL_INTERVAL_MS = 5_000L
        private const val SILENT_POLL_INTERVAL_MS = 2_000L

        /**
         * ADR-333 P1：身份观测节流间隔。
         *
         * 档案 `0x0102` 只在开精灵盒子时下发（不是每局都有），故 60s 一次足够；
         * 观测器内部另有「同 uid+昵称只报一次」去重与失败上限，本值只是防每拍触发。
         */
        private const val PLAYER_IDENTITY_PROBE_INTERVAL_MS = 60_000L

        /**
         * A2 · Android 静默离局阈值：协议 5 分钟无新事实 ⇒ 关闭助手（与 Windows
         * `PROTOCOL_SILENT_LEAVE_MS` 同口径）。只在 BATTLE 且通道未 stall 时计时；
         * 关闭动作走悬浮球同一收尾入口，避免两套退出路径。
         */
        private const val SILENT_LEAVE_SECONDS = 300

        /**
         * 停止链路：关 tun 之前的**宽限期**（2026-11-25 首轮监控实测后收紧）。
         *
         * 实测（09:25 观战局）：Rust stop 等满 1516ms（`joined=false`，但 `thread_exited=true`
         * ——采集循环早已结束，卡在 tokio runtime 析构），而 Kotlin 等完才关 tun ⇒ 用户点关闭后
         * **1.5~2s 状态栏 VPN 钥匙才消失**；页面 800ms 回读时 VPN 仍在 ⇒ 开关弹回「开」⇒ 再点一次。
         * 现只给 400ms 宽限：正常路径线程在宽限内退出（尾批不丢）；超界立即强拆 tun（接口立刻断），
         * 再等线程收尾。
         */
        private const val STOP_GRACE_BEFORE_TUN_CLOSE_MS = 400L

        /** 强拆 tun 之后再等采集线程的时间（fd 关闭后 epoll 会报错退出，通常 <200ms）。 */
        private const val STOP_AFTER_TUN_CLOSE_WAIT_MS = 900L

        /** 结算名单落盘文件（应用私有；只记录不呈现，ADR-183 批7）。 */
        private const val SETTLE_ROSTER_FILE = "protocol_settle_roster.jsonl"

        /** 结算名单保留局数上限（有界，防无界增长——DBT-DATA-043 同类纪律）。 */
        private const val MAX_SETTLE_ROSTER_LINES = 500

        /** ADR-308 D7：语料层 B 落盘根目录（应用私有；`<root>/<game_uid>/{frames.jsonl,meta.json}`）。 */
        private const val BATTLE_REPLAY_DIR = "battle_replay"

        /** ADR-308 D7：本机保留局数上限（有界；超限按最旧删除整局目录）。 */
        private const val MAX_BATTLE_REPLAY_GAMES = 60

        /**
         * ADR-308 D7：一局语料的帧数下限。
         *
         * 真对局是数百~数千条协议消息；低于此值只可能是「封存时机错了」。
         * 低于下限**不写盘**但**必须留日志**（L1-019：不静默吞）。
         */
        private const val MIN_BATTLE_REPLAY_FRAMES = 20

        /** TUN 接口 IPv4 地址；**同时是协议方向锚**（ADR-181 AD-4 v1.1）。 */
        private val TUN_ADDRESS = byteArrayOf(10, 10, 0, 2)

        /**
         * TUN 接口 IPv6 地址（双栈接管；ADR-190 IPv6 战斗流量）。
         *
         * 背景：手机的 5G/Wi-Fi 普遍双栈，游戏登录/首发可能走 IPv4，而**对战连接切 IPv6**；
         * 旧 VpnService 只 `addAddress(10.10.0.2/32)` + `addRoute(0.0.0.0/0)`，IPv6 根本
         * 不进 TUN ⇒ 战斗帧进不来（starter 后 packets 冻结、0x132c 永不到）。
         * 这里同时是 Rust 侧 `FlowKey` 的 IPv6 方向锚（TUN 内源地址 = 本地址）。
         */
        private const val TUN_ADDRESS_V6 = "fd00::2"

        /** IPv6 锚的 16 字节裸地址（fd00::2；静态字面量，避免 InetAddress 解析/异常）。 */
        private val TUN_ADDRESS_V6_BYTES: ByteArray = byteArrayOf(
            0xfd.toByte(), 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 2,
        )

        /** 首发就绪轮询间隔（协议 0x3bc 只是布防；动画完成才可截）。 */
        private const val STARTER_POLL_INTERVAL_MS = 500L

        /** 首发就绪轮询超时：超时放弃本局真值（宁缺毋滥，L1-019）。 */
        private const val STARTER_READY_TIMEOUT_MS = 12_000L

        /** 整帧稳定阈值（48x27 灰度签名两拍平均差，0..255）。 */
        private const val FRAME_STABLE_MAX_DIFF = 3.0f
    }

    private var capture: FfiAndroidCapture? = null
    private var tunnel: ParcelFileDescriptor? = null
    private var pollJob: Job? = null
    /** 真值上传串行 Job（服务侧兜底；避免启动/周期/结算多处并发拉起）。 */
    private var truthUploadJob: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** 头像采集 DI 入口（首发复用 RecognitionService；门禁复用 SampleContributor）。 */
    private val captureEntryPoint by lazy {
        EntryPointAccessors.fromApplication(applicationContext, ProtocolCaptureEntryPoint::class.java)
    }

    /** 头像采集串行闸（首发 OCR 与局内截图不并发；拿不到就跳过本拍，下一拍重试）。 */
    private val avatarCaptureGate = AtomicBoolean(false)
    private var lastStarterCaptureEpoch = -1L
    private var lastBattleCaptureKey = ""
    private var lastBattleCaptureAtMs = 0L

    /** 推送唤醒通道（Rust 每消费一批 trySend；合并语义 = CONFLATED，取数幂等）。 */
    private val wakeChannel = kotlinx.coroutines.channels.Channel<Unit>(
        kotlinx.coroutines.channels.Channel.CONFLATED,
    )

    /**
     * 推送回调实现（**在 Rust 采集线程被调用**）：只做投递，立即返回。
     */
    private inner class ActivityListener : uniffi.loy_showdown_ffi.CaptureActivityListener {
        override fun onCaptureActivity() {
            wakeChannel.trySend(Unit)
        }
    }

    /**
     * 当前采集线程启动时的墙钟（ms）；Rust `t_wall_usec` 是相对采集起点的单调微秒，
     * 必须加上本值才能与 `AvatarTruthStore` 的 epoch ms 对齐（P0 配对根因）。
     */
    private var captureStartWallMs: Long = 0L

    /**
     * 已落盘的最后一条**墙钟**结算时间戳（epoch micros；跨服务重启增量游标）。
     *
     * 旧实现存的是 Rust 相对微秒 `t_wall_usec`：服务重启后相对钟归零，新结算永远
     * `<=` 旧游标 ⇒ 结算名单不落盘、头像 crop 永不配对（2026-10-26 实机根因）。
     */
    private var lastSettleWallUsec: Long = 0L

    /**
     * ADR-246 D14：已触发 `pvp-battle-records` 上传的结算纪元（-1 = 本进程未触发）。
     *
     * 每局一次（结算拍触发）；上传器的持久化游标负责跨进程去重，本字段只避免每拍重复
     * 序列化结算 JSON（200ms 轮询下会是 5 次/秒的无谓开销）。
     */
    private var pvpRecordUploadEpoch: Long = -1L

    /**
     * ADR-333 P2：已触发 `battle-replay-facts` 上传的结算纪元（-1 = 本进程未触发）。
     *
     * 与 [pvpRecordUploadEpoch] 同拍去重语义；上传幂等键在服务端 `(account_id, battle_id)`。
     */
    private var replayFactsUploadEpoch: Long = -1L

    /**
     * ADR-333 P2：逐回合累计快照收集器（回合收束记行 / 结算 FFI 组装）。
     *
     * 只被采集轮询协程触达；新局边界由轮询循环的 epoch 块调 `resetForEpoch`。
     */
    private val replayFactsCollector = ProtocolReplayFactsCollector()

    /**
     * ADR-333 P1：上次身份观测触发的墙钟毫秒（0 = 本进程未触发）。
     *
     * 低频（[PLAYER_IDENTITY_PROBE_INTERVAL_MS]）而非每拍：档案 `0x0102` 只在开精灵盒子
     * 时下发，200ms 轮询里反复触发只会白烧 CPU + 打服务端。
     */
    private var lastPlayerIdentityProbeMs: Long = 0L

    /** 系统 START_STICKY 重启的一次性可操作提示；新局 0x3bc（epoch>0）到达后清除。 */
    @Volatile
    private var restartNotice: String? = null

    /** 停止串行锁：onRevoke / onDestroy / ACTION_STOP 可能并发触发。 */
    private val stopMutex = Any()

    /** 停止序号（日志前缀 `#N`）：用户连点两次时按序号读交错日志，不再靠时间戳猜。 */
    private val stopSeq = java.util.concurrent.atomic.AtomicInteger(0)

    override fun onCreate() {
        // ADR-426 D3.5：第二屏推送入口（未配置则内部空转，不产生流量）。
        BoxPush.attach(this)
        super.onCreate()
        // 实例单点：停止路径据此直调（见 companion.instance 注释）。
        instance = this
        AssistantLog.bind(this)
        AssistantLog.event("START", "服务 onCreate")
        // 语料镜像（ADR-409 批，**仅 harvest 构建**）：把内部 battle_replay 补镜像到外部
        // （含已存在的历史局，幂等）——release 包 run-as 被拒、内部目录 adb 不可达，
        // 语料采集必须有外部落点。public 变体此函数直接早退（与 HarvestReceiver 同口径）。
        Thread { mirrorBattleReplayToExternal() }.start()
    }

    /**
     * 外部请求自我停止（同进程直调；与 `ACTION_STOP` 分支等价）。
     *
     * 唯一停止实现（页面 / 通知栏 ACTION_STOP / onRevoke / onDestroy 共用）：
     * 后台线程跑 `stopCapture()`，只等 [STOP_GRACE_BEFORE_TUN_CLOSE_MS]；超界即**先强拆 tun**
     * （接口立刻断，这是用户可见的「VPN 已关」），再等线程收尾，最后 `stopSelf()` + 系统面审计。
     * 返回是否确实发出了停止（false = 服务已不在）。
     */
    internal fun requestSelfStop(): Boolean {
        val t0 = android.os.SystemClock.elapsedRealtime()
        val seq = stopSeq.incrementAndGet()
        // 现场快照：stopCapture 会在别的线程把 capture/tunnel 置 null，诊断只能认这里的引用。
        val handleAtStop = capture
        val tunnelAtStop = tunnel
        AssistantLog.event(
            "STOP",
            "#$seq requestSelfStop 收到（实例直调）tunnelFd=${tunnelAtStop?.fd ?: -1} " +
                "captureHandle=${if (handleAtStop != null) "有" else "无"}",
        )
        // 顺序关键（2026-11-08 实机事故）：**必须先关 tun，再 stopSelf**。
        // 反过来的话：VpnService 被系统持有时 stopSelf 只清 started 状态、不销毁服务，
        // 而 stopCapture 若卡住（join 采集线程）就永远不关 tun ⇒ VPN 常驻。
        Thread {
            val worker = Thread {
                runCatching { stopCapture() }
                    .onFailure {
                        AssistantLog.event("STOP", "#$seq stopCapture 异常: ${it.javaClass.simpleName}: ${it.message}")
                    }
            }.apply {
                isDaemon = true
                name = "loy-stop-capture-$seq"
            }
            worker.start()

            // ① 宽限窗口：正常路径采集线程在此内退出（Rust 侧 cancel 已生效，尾批能刷完）。
            runCatching { worker.join(STOP_GRACE_BEFORE_TUN_CLOSE_MS) }
            val exitedInGrace = !worker.isAlive
            AssistantLog.event(
                "STOP",
                "#$seq 阶段1 宽限 ${STOP_GRACE_BEFORE_TUN_CLOSE_MS}ms 内" +
                    if (exitedInGrace) {
                        "已退出（耗时 ${android.os.SystemClock.elapsedRealtime() - t0}ms）"
                    } else {
                        "未退出 ⇒ 先强拆 tun（${android.os.SystemClock.elapsedRealtime() - t0}ms）"
                    },
            )
            if (!exitedInGrace) {
                // 现场取证：joined/thread_exited/runtime 析构耗时（见 core/ffi stats_json 的 stop 块）。
                AssistantLog.event("STOP", "#$seq 阶段1 现场 stats=${captureStatsBriefOf(handleAtStop)}")
                // ② 强拆 tun：接口只认 fd 关闭；线程没退也必须先让用户看到「VPN 已断」。
                closeTunnel(tunnelAtStop, "#$seq 宽限超时强拆")
                if (!worker.isAlive) {
                    AssistantLog.event("STOP", "#$seq 强拆 tun 后采集线程已退出")
                } else {
                    runCatching { worker.join(STOP_AFTER_TUN_CLOSE_WAIT_MS) }
                    AssistantLog.event(
                        "STOP",
                        if (worker.isAlive) {
                            "#$seq 关 tun 后再等 ${STOP_AFTER_TUN_CLOSE_WAIT_MS}ms 采集线程仍未退出" +
                                "（放弃 join；线程仍持有 epoll/tun 注册 ⇒ 见审计行）"
                        } else {
                            "#$seq 关 tun 后采集线程退出（${android.os.SystemClock.elapsedRealtime() - t0}ms）"
                        },
                    )
                    AssistantLog.event("STOP", "#$seq 阶段2 现场 stats=${captureStatsBriefOf(handleAtStop)}")
                }
            } else {
                // 正常收尾：stopCapture 已关 tun；幂等再兜一次（防 capture 早退分支漏关）。
                closeTunnel(tunnelAtStop, "#$seq 正常收尾")
            }
            // ③ 无论采集线程是否退出，都必须收掉前台与服务：
            //    后台服务留下的唯一后果就是「球关了 VPN 还在」。
            runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
            stopSelf()
            AssistantLog.event(
                "STOP",
                "#$seq stopSelf 已调用（总耗时 ${android.os.SystemClock.elapsedRealtime() - t0}ms，" +
                    "采集线程=${if (worker.isAlive) "仍在运行" else "已退出"}）",
            )
            // ④ 系统面审计：上面的日志回答「我们做了什么」，审计回答「系统侧真的断了吗」。
            //    服务销毁后审计仍要跑（Handler 挂主线程，与 Service 生命周期解耦）。
            ProtocolCaptureProbe.auditVpnDown(
                applicationContext,
                reason = "#$seq " + if (exitedInGrace) "stop-grace" else "stop-forced",
                captureStats = { captureStatsBriefOf(handleAtStop) },
            )
        }.apply {
            isDaemon = true
            name = "loy-request-self-stop-$seq"
        }.start()
        return true
    }
    /**
     * 关闭 tun（幂等）+ 关闭后校验（fd 是否真的没了）。
     *
     * `close()` 被 `runCatching` 吞掉是历史写法，这里把结果与「关闭后 fd 是否仍存在」
     * 一起落盘：若 `仍存在=true`，说明还有别的引用（epoll 注册/dup）在持有接口，
     * 这正是「服务销毁了但系统 VPN 网络还在」的候选解释，必须留下证据。
     */
    private fun closeTunnel(pfd: android.os.ParcelFileDescriptor?, reason: String) {
        if (pfd == null) {
            AssistantLog.event("STOP", "tun 已关闭（$reason; 无句柄，幂等跳过）")
            return
        }
        val fd = runCatching { pfd.fd }.getOrDefault(-1)
        val closeError = runCatching { pfd.close() }.exceptionOrNull()
        // 关闭后 `/proc/self/fd/N` 仍存在有两种可能：①有别的引用持有同一文件（真残留）；
        // ②fd 号被其它线程复用（误报）。把链接目标一并记下才能区分（2026-11-25 实测
        // 出现过 `仍存在=true` 但系统侧 VPN 已消失的情形，正是复用）。
        val fdPath = java.io.File("/proc/self/fd/$fd")
        val stillOpen = fd >= 0 && runCatching { fdPath.exists() }.getOrDefault(false)
        val fdTarget = if (stillOpen) {
            runCatching { java.nio.file.Files.readSymbolicLink(fdPath.toPath()).toString() }.getOrNull() ?: "?"
        } else {
            "-"
        }
        if (tunnel === pfd) tunnel = null
        AssistantLog.event(
            "STOP",
            "tun 已关闭（$reason; fd=$fd close=${if (closeError == null) "ok" else closeError.javaClass.simpleName} " +
                "关闭后fd仍存在=$stillOpen target=$fdTarget）",
        )
    }

    // ── 网络切换事实位（L1.1）─────────────────────────────────────────
    //
    // 为什么要它：切网（Wi-Fi ↔ 移动数据）会让游戏与服务器的长连接重建，本局协议流
    // 大概率直接中断。此时 `captureStalled` 30s 后也会亮，但那是**现象**，用户会去
    // 关开识别服务——救不了已断的局。有了这个事实位，横幅能直接给正确动作：
    // 「本局已不可恢复，结束本局→完全关闭游戏→重开」。
    //
    // `registerDefaultNetworkCallback` 注册时会**立即**回调一次当前网络，第一次必须
    // 跳过，否则每次启动都误报「本局网络已切换」。

    private var networkCallbackSkipInitial = true

    /** 切换发生时的对局纪元（-1 = 未发生）；只在同一 epoch 内上报告警。 */
    @Volatile
    private var networkChangedEpoch: Long = -1L

    /** 已收到切换但还没落进某一拍（由下一拍心跳消费并绑定当时 epoch）。 */
    @Volatile
    private var networkChangePending = false

    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                // 复用带看门狗的停止实现（2026-11-25）：
                // 旧实现 `scope.launch { stopCapture(); stopSelf() }` 一旦 Rust stop 卡住
                // 就永不 stopSelf ⇒ 服务与 VPN 一起常驻；而通知栏/外部停止走的正是本分支。
                requestSelfStop()
                return START_NOT_STICKY
            }
            ACTION_START, null -> {
                // 实机 2026-11-02：START_STICKY 重启（intent=null）会把**用户已经关掉**的
                // 采集重新拉起来 ⇒ tun0 常驻、界面显示"识别中"却零数据，且无入口可停。
                // 意图位是单点真相：意图关时直接停自己，不留僵尸 VPN。
                if (intent == null &&
                    !com.loyshowdown.app.data.AssistantPowerStore.isEnabled(this)
                ) {
                    Log.i(TAG, "系统重启采集服务，但用户意图已关 ⇒ 立即停止（不复活 VPN）")
                    stopSelf()
                    return START_NOT_STICKY
                }
                // START_STICKY 重启（intent=null）⇒ 上一局连接已随进程死亡中断；给可操作
                // 提示并保留到新局 0x3bc。用户手动 START 则清掉旧提示。
                restartNotice = if (intent == null) {
                    "采集服务已由系统重启；上一局连接已中断，本局无法续采。" +
                        "请结束本局 → 完全关闭游戏 → 保持探针 → 重新打开游戏。"
                } else {
                    null
                }
                if (intent == null) {
                    Log.w(TAG, "系统重启采集服务：上一局连接已中断")
                }
                // 必须先落前台，再 establish：否则 5s 内未 startForeground 会被系统判 ANR
                startForegroundCompat()
                val target = intent?.getStringExtra(EXTRA_TARGET_PACKAGE)
                    ?: DEFAULT_TARGET_PACKAGE
                startCapture(target)
            }
        }
        // 2026-11-07（用户口径）：「只有 VPN 开启的时候才需要保活，正常关闭的情况下其实
        // 是不需要的」。START_STICKY 的语义是**系统杀掉进程后自动复活服务**——对本服务
        // 等于「用户没点任何东西，VPN 自己又起来了」，而且 Android 只允许一个 VPN，
        // 复活会直接把用户正在用的 Tailscale/加速器顶掉（实机报障「打开 app 就被抢 VPN」）。
        //
        // 改为 START_NOT_STICKY：进程被杀 = 本次采集到此为止，由用户下一次显式开启
        // （通知开关 / 设置页）重新建立。这与「对局中进程被杀，本局本来也续不上」的
        // 既有事实一致（游戏长连接先于探针，`connectionsPredateProbe` 同源）。
        return START_NOT_STICKY
    }

    override fun onRevoke() {
        // 用户/系统撤销 VPN 授权（或在其它 App 里切走了 VPN）。
        // 先把「当前对局无法续采 + 可操作步骤」写进状态，再异步停采集：
        // 旧实现同步 stopCapture（join 采集线程）会阻塞主线程，且用户只看到开关变灰。
        Log.i(TAG, "onRevoke: VPN 被撤销，停止采集")
        ProtocolCaptureProbe.publish(
            running = false,
            lines = listOf("VPN 授权被撤销，采集已中断"),
            error = "VPN 授权被撤销：当前对局无法继续采集；请结束本局后按顺序重开" +
                "（完全关闭游戏 → 保持探针 → 重新打开游戏并登录）。",
        )
        // 2026-11-25：撤销也是「停止入口」之一——同样要有看门狗，否则 Rust stop 卡住时
        // 这里只停采集线程无界等待，服务不退出、tun 不拆，用户看到的就是「VPN 还在」。
        requestSelfStop()
        super.onRevoke()
    }

    override fun onDestroy() {
        // 诊断留痕：确认服务真的被销毁（对应 stop() 的日志，二者成对出现才算拆掉）。
        Log.i(TAG, "采集服务 onDestroy：开始拆除 VPN / 停止采集线程")
        AssistantLog.event("STOP", "服务 onDestroy（拆除 VPN）")
        if (instance === this) instance = null
        // **先同步强拆 tun**（2026-11-25 追加）：onDestroy 的触发路径不止一条
        // （通知栏 stopService / 系统回收 / 资格收回 / requestSelfStop）。旧实现把「关 tun」
        // 交给后台线程里的 stopCapture，一旦采集线程卡住就永远不拆——服务没了、系统里
        // VPN 接口还在。这里先按 fd 关掉（幂等），再让后台线程去 join 采集线程。
        closeTunnel(tunnel, "onDestroy 同步强拆")
        // 🔴 必须在此把运行态置 false（2026-11-09 用户报障定论）：
        // 通知栏停止 / 系统回收等**不经过 stopCapture()** 的销毁路径不会走到下面的
        // `publish(running=false)`，内存态 `ProtocolCaptureProbe.state.running` 会永远停在 true
        // ⇒ 主页仍显示「识别开/识别中」、点开关又走关闭分支并反复弹「悬浮助手已关闭」，
        // 用户只能退后台（进程被杀后内存态才归零）。
        // 这里与 stopCapture() 内的 publish 幂等，重复置 false 无副作用。
        runCatching {
            val cur = ProtocolCaptureProbe.state.value
            if (cur.running) {
                ProtocolSessionPhase.reset()
                ProtocolCaptureProbe.publish(
                    running = false,
                    lines = cur.lines,
                    error = cur.error,
                    turn = cur.turn,
                    roundNo = cur.roundNo,
                    creatureMy = cur.creatureMy,
                    creatureEnemy = cur.creatureEnemy,
                )
                AssistantLog.event("STOP", "onDestroy: 运行态已置 false（防 UI 假在线）")
            }
        }.onFailure { Log.w(TAG, "onDestroy 重置运行态失败: ${it.message}") }
        // 停采集内部 join 采集线程（Rust stop 有界 1.5s），移出主线程；用独立 daemon 线程
        // 保证 onDestroy 返回后 handle.stop() 仍能跑完（scope.cancel 会取消协程 job）。
        Thread {
            runCatching { stopCapture() }
        }.apply { isDaemon = true }.start()
        scope.cancel()
        super.onDestroy()
    }

    // ── 启动 / 停止 ────────────────────────────────────────────

    private fun startCapture(targetPackage: String) {
        if (capture != null) {
            Log.i(TAG, "采集已在进行，忽略重复启动")
            return
        }

        // ADR-181 AD-4 v1.1：方向锚 = **TUN 自己的地址**（10.10.0.2）。
        // 实测（2026-10-22 首局）：游戏流量在 TUN 内以 VPN 接口地址为源（应用绑定的是
        // VPN 网络的地址），用底层网卡 IPv4（192.168.x.x）当锚 ⇒ 所有帧方向未知 ⇒ 事件恒 0。
        // 底层 IPv4 仅作日志诊断，不再参与判定。
        val localIp = byteArrayOf(TUN_ADDRESS[0], TUN_ADDRESS[1], TUN_ADDRESS[2], TUN_ADDRESS[3])
        val underlyingIp = activeIpv4()?.joinToString(".") { (it.toInt() and 0xFF).toString() }
            ?: "unknown"

        val builder = try {
            Builder()
                .setSession("LoyShowdown 协议采集（实验）")
                .setMtu(MTU)
                .addAddress("10.10.0.2", 32)
                .addRoute("0.0.0.0", 0)
                // 双栈：IPv6 也进 TUN（否则游戏的对战 IPv6 连接绕过探针；见常量注释）。
                .addAddress(TUN_ADDRESS_V6, 64)
                .addRoute("::", 0)
        } catch (e: Exception) {
            fail("VPN 双栈配置失败：${e.message}")
            return
        }
        try {
            // 只接管目标游戏：本 App 出口 socket 天然豁免 ⇒ 不需要逐 socket protect()
            builder.addAllowedApplication(targetPackage)
        } catch (e: Exception) {
            fail("目标应用不可用：$targetPackage（未安装或包名不符）")
            return
        }

        val descriptor = try {
            builder.establish()
        } catch (e: Exception) {
            fail("VPN 建立异常：${e.message}")
            return
        }
        if (descriptor == null) {
            // 授权已失效（用户撤销 / 被系统清理）⇒ 清缓存，下次开启重新走系统授权；
            // 不清的话门控会一直显示「已授权」，用户点开启却没反应（L1-019：不假装还在）。
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, false)
            AssistantLog.event("CAP", "VPN 建立失败：descriptor=null target=$targetPackage")
            fail("VPN 建立失败：授权可能已失效（或被其它 VPN 占用），请重新开启并允许授权")
            return
        }
        AssistantLog.event("CAP", "VPN 建立成功 target=$targetPackage")

        val handle = try {
            // closeFdOnDrop=false：fd 所有权仍归本 Service，停止时由 tunnel.close() 释放
            FfiAndroidCapture.start(
                descriptor.fd,
                MTU.toUShort(),
                false,
                localIp,
                null,
            )
        } catch (e: Exception) {
            runCatching { descriptor.close() }
            fail("采集启动失败：${e.message}")
            return
        }

        tunnel = descriptor
        capture = handle
        // ADR-295：精灵盒子快照 provider —— 注释早已声明「Service 启动时安装」，但实现里
        // 只有 stopCapture 的卸载、从未安装，导致 ProtocolCaptureProbe.petBoxJson() 恒空、
        // 盒子页与「从盒子选择」恒为空态（L1-019 静默断裂）。
        // 按需拉取（打开盒子页时一次，见 PetBoxViewModel 在 Dispatchers.IO 调用），
        // 不进 1Hz 心跳状态，避免每拍序列化几十~几百 KB。
        ProtocolCaptureProbe.installPetBoxProvider {
            runCatching { handle.protocolPetBoxJson() }.getOrDefault("")
        }
        ProtocolCaptureProbe.installPetBoxResetProvider {
            runCatching { handle.protocolPetBoxReset() }
        }
        // 每次起采重置切换事实位（新会话从「未切换」开始；注册时的首次回调由
        // `networkCallbackSkipInitial` 吞掉，不误报）。
        networkCallbackSkipInitial = true
        networkChangePending = false
        networkChangedEpoch = -1L
        registerNetworkCallback()
        // IPv6 方向锚：TUN 内游戏 socket 的源地址是 VPN 接口 IPv6（fd00::2）；不注入
        // ⇒ IPv6 流方向恒 Unknown 被跳过（新旧版本衔接期日志可直接看出）。
        runCatching { handle.setLocalIpv6(TUN_ADDRESS_V6_BYTES) }
            .onFailure { Log.w(TAG, "IPv6 方向锚注入失败：${it.message}") }
        // 人工修正钩子（ADR-187 G20）：UI 长按行 → 服务调用 FFI 修改回合桶。
        // 2026-10-25：UniFFI 绑定已重生成（`protocolRoundEdit(epoch, round, index, op, text)`）；
        // FFI 调用与采集线程共用锁 ⇒ 必须在 IO 线程执行（L2-017），成功后唤醒轮询立即刷新。
        ProtocolCaptureProbe.roundEditor = { epoch, round, index, op, text ->
            withContext(Dispatchers.IO) {
                val ok = runCatching {
                    handle.protocolRoundEdit(
                        epoch.toULong(),
                        round.toUInt(),
                        index.toUInt(),
                        op,
                        text,
                    )
                }.getOrElse { error ->
                    Log.w(TAG, "[ADR-187 G20] 行级修正失败：${error.message}")
                    false
                }
                if (ok) wakeChannel.trySend(Unit)
                ok
            }
        }
        // **跨局展示修正**（ADR-189）：Service 启动即从应用私有目录加载；闭集校验/持久化/
        // 审计全在 Rust，Kotlin 只传路径与调用。只改显示名，不写协议真值/引擎/账本/统计。
        val correctionPath = java.io.File(filesDir, "protocol_corrections.json").absolutePath
        val correctionCount = runCatching {
            handle.protocolLoadSkillNameCorrections(correctionPath)
        }.getOrElse { error ->
            Log.w(TAG, "[ADR-189] 跨局展示修正加载失败：${error.message}")
            0u
        }
        Log.i(TAG, "[ADR-189] 跨局展示修正加载：$correctionCount 条（$correctionPath）")
        // **跨端共享名字表**（ADR-212）：与桌面同一份 skill_id_alias.json（热更缓存；
        // 无缓存 = 0 条，显示回退种子库原名）。优先级低于用户修正。
        val aliasPath = com.loyshowdown.app.service.TrainingReferenceUpdater
            .skillAliasFile(this)
            .absolutePath
        val aliasCount = runCatching {
            handle.protocolLoadSkillNames(aliasPath)
        }.getOrElse { error ->
            Log.w(TAG, "[ADR-212] 共享名字表加载失败：${error.message}")
            0u
        }
        Log.i(TAG, "[ADR-212] 共享名字表加载：$aliasCount 条（$aliasPath）")
        ProtocolCaptureProbe.skillNameCorrector = { skillId, name, evidenceJson ->
            withContext(Dispatchers.IO) {
                runCatching {
                    // ADR-211：带横幅证据写入；tier 由 Rust 写侧派生（客户端不能自称 evidence）。
                    val tier = handle.protocolSetSkillNameCorrectionWithEvidence(
                        skillId.toULong(),
                        name,
                        evidenceJson,
                    )
                    if (tier == "evidence") {
                        "已保存（证据校验通过：同名技能以后都显示此名）"
                    } else {
                        "已保存（未验证：仅本机显示，不上传）"
                    }
                }.getOrElse { error -> error.message ?: "校验失败" }
            }
        }
        ProtocolCaptureProbe.skillNameCorrectionClearer = { skillId ->
            withContext(Dispatchers.IO) {
                runCatching {
                    handle.protocolClearSkillNameCorrection(skillId.toULong())
                }.getOrDefault(false)
            }
        }
        // 推送通道：Rust 消费线程解完一批立即回调（Kotlin 侧只投递，取数在轮询循环里做）。
        runCatching { handle.setListener(ActivityListener()) }
        // ADR-306 W1：场景提示喂送入口（识别侧 → Rust 通道健康；平台信号，非真值）。
        ProtocolCaptureProbe.sceneFeeder = { inBattle -> handle.captureHealthScene(inBattle) }
        // 跨局身份锚：上一局学到的本机 player_id 先注入（开局第一帧即可定侧）。
        val restoredIdentity = ProtocolIdentityStore.load(this)
        if (restoredIdentity > 0L) {
            runCatching { handle.protocolSetMyIdentity(restoredIdentity.toULong()) }
            Log.i(TAG, "身份锚恢复：myPlayerId=$restoredIdentity（跨局持久）")
        }
        // 采集起点墙钟 + 墙钟游标：跨服务重启时相对微秒归零也不会漏结算/错配 crop。
        captureStartWallMs = System.currentTimeMillis()
        lastSettleWallUsec = lastPersistedSettleWallUsec()
        // 上一次安装/重启前已结算但未配对的 crop（旧版本相对钟 bug 遗留）：启动时补一次。
        recoverLastSettleTruth()
        // 服务启动即触发一次真值上传：不依赖 Activity 存活/周期 Flush（后台时 Activity
        // 的 periodic 协程可能已取消，旧实现因此「待传」永远不动）。
        flushTruthUpload()
        Log.i(
            TAG,
            "采集已启动 build=adr190-ipv6 target=$targetPackage " +
                "tunIp=10.10.0.2/32,$TUN_ADDRESS_V6/64 underlying=$underlyingIp",
        )
        ProtocolCaptureProbe.publish(
            running = true,
            lines = listOf("已启动，等待游戏流量…"),
            error = restartNotice,
        )
        pollJob = scope.launch { pollLoop(handle) }
    }

    /** 注册默认网络回调（只关心「切换」这一事实，不做自动重建）。 */
    private fun registerNetworkCallback() {
        if (networkCallback != null) return
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: android.net.Network) {
                // 注册后立即回调一次「当前网络」——不是切换，跳过。
                if (networkCallbackSkipInitial) {
                    networkCallbackSkipInitial = false
                    return
                }
                networkChangePending = true
                Log.i(
                    TAG,
                    "网络已切换（$network）：本局游戏长连接已重建，协议流可能中断",
                )
            }
        }
        runCatching { manager.registerDefaultNetworkCallback(callback) }
            .onSuccess { networkCallback = callback }
            .onFailure { Log.w(TAG, "注册网络回调失败：${it.javaClass.simpleName}: ${it.message}") }
    }

    private fun unregisterNetworkCallback() {
        val cb = networkCallback ?: return
        networkCallback = null
        runCatching {
            getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb)
        }
    }

    private fun stopCapture() {
        // 串行化：onRevoke / onDestroy(daemon thread) / ACTION_STOP 可能并发触发；
        // 第二次进入时 capture/tunnel 已为 null，不会重复 stop 同一句柄。
        synchronized(stopMutex) {
        unregisterNetworkCallback()
        pollJob?.cancel()
        pollJob = null
        ProtocolCaptureProbe.roundEditor = null
        ProtocolCaptureProbe.sceneFeeder = null
        ProtocolCaptureProbe.skillNameCorrector = null
        ProtocolCaptureProbe.skillNameCorrectionClearer = null
        ProtocolCaptureProbe.installPetBoxProvider(null)
        ProtocolCaptureProbe.installPetBoxResetProvider(null)
        // 现场快照 + Rust 侧停止耗时/退出原因落盘（2026-11-25）：
        // `stats.exit/stop` 是「采集线程到底退没退」的唯一可读证据。
        val handle = capture
        if (handle != null) {
            val stopT0 = android.os.SystemClock.elapsedRealtime()
            runCatching { handle.stop() }
            AssistantLog.event(
                "CAP",
                "Rust stop 返回（${android.os.SystemClock.elapsedRealtime() - stopT0}ms）" +
                    "stats=${captureStatsBriefOf(handle)}",
            )
        }
        capture = null
        closeTunnel(tunnel, "stopCapture")
        tunnel = null
        runCatching {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        }
        val current = ProtocolCaptureProbe.state.value
        // ADR-183 批1：探针停止 = 阶段机全量复位（纪元归零；下一轮探针从 IDLE 重新开始）。
        ProtocolSessionPhase.reset()
        ProtocolCaptureProbe.publish(
            running = false,
            lines = current.lines,
            error = current.error,
            turn = current.turn,
            roundNo = current.roundNo,
            creatureMy = current.creatureMy,
            creatureEnemy = current.creatureEnemy,
            creatureCarriedMy = current.creatureCarriedMy,
            creatureCarriedEnemy = current.creatureCarriedEnemy,
            effects = current.effects,
            buffPets = current.buffPets,
            epoch = current.epoch,
            myLineup = current.myLineup,
            enemyLineup = current.enemyLineup,
            opponentNickname = current.opponentNickname,
            myActiveSlot = current.myActiveSlot,
            enemyActiveSlot = current.enemyActiveSlot,
            protocolActions = current.protocolActions,
            protocolRounds = current.protocolRounds,
            myRoster = current.myRoster,
            enemyRoster = current.enemyRoster,
            skillPools = current.skillPools,
            liveHp = current.liveHp,
            captureStalled = current.captureStalled,
            connectionsPredateProbe = current.connectionsPredateProbe,
            noTraffic = current.noTraffic,
            protocolSilent = false,
            protocolSilentSeconds = 0,
            myPlayerId = current.myPlayerId,
            myClusterBase = current.myClusterBase,
            identityRule = current.identityRule,
        )
        }
    }

    private fun fail(message: String) {
        Log.w(TAG, "采集启动失败：$message")
        ProtocolCaptureProbe.publish(running = false, lines = listOf(message), error = message)
        stopSelf()
    }

    // ── 轮询状态 ───────────────────────────────────────────────

    /**
     * ADR-225 AD-2（2026-10-29 · 欠账 B22）：**二义局的角标裁决**（异步）。
     *
     * 调用前提：Rust 判定为 `needsBadgeProbe=true`（锚点不在名单两侧 = 观战 ∨ 换号），
     * 且本局尚未裁决过（调用方按 epoch 去重）。
     *
     * 流程：取 ROI（FFI 单源 badge_roi.json）→ 无损截屏 + 裁剪 → ML Kit OCR 原文 →
     * 回灌 Rust `protocol_judge_badge` 定案 → 参战则刷新锚点（source=badge）。
     *
     * 失败一律**保持 unknown**（不猜，L1-019）：截图不可用 / ROI 缺失 / OCR 空 / 命令异常。
     * 角标是可选证据，不为它拉投影授权打扰用户，也不重试（每局一次）。
     */
    private fun launchBadgeVerdict(
        handle: FfiAndroidCapture,
        anchor: Long,
        epoch: Long,
        onMode: (String) -> Unit,
    ) {
        scope.launch {
            try {
                val roi = ProtocolBadgeProbe.parseRoi(handle.protocolBadgeRoiJson("android"))
                if (roi == null) {
                    Log.w(TAG, "角标 ROI 标定缺失（badge_roi.json android 段）——本局不裁决，保持 unknown")
                    return@launch
                }
                val text = ProtocolBadgeProbe.readBadgeText(roi)
                if (text == null) {
                    Log.i(TAG, "角标读不出（无障碍截屏不可用 / OCR 空）——本局保持 unknown（不猜）")
                    return@launch
                }
                val verdict = JSONObject(handle.protocolJudgeBadge(anchor.toULong(), text))
                val mode = verdict.optString("mode")
                val myPlayerId = verdict.optLong("myPlayerId")
                // `unknown` 不覆盖既有 display 状态（裁决失败 = 与未裁决同义）。
                if (mode.isNotBlank() && mode != "unknown") onMode(mode)
                Log.i(
                    TAG,
                    "角标裁决（ADR-225 AD-2）：原文=\"$text\" mode=$mode " +
                        "myPlayerId=$myPlayerId anchor=$anchor epoch=$epoch",
                )
                if (mode == "participate" && myPlayerId > 0L && myPlayerId != anchor) {
                    // ADR-225 AD-3：角标是用户可见真值，可刷新锚点（Windows 侧同款 source=badge；
                    // 差异仅在 Windows 有 manual 更高优先，Android 暂无手动入口故直接覆盖 name_*）。
                    ProtocolIdentityStore.save(this@ProtocolCaptureVpnService, myPlayerId, "badge")
                    Log.i(TAG, "换号参战：锚点 $anchor → $myPlayerId（source=badge）")
                }
            } catch (e: Exception) {
                Log.w(TAG, "角标裁决失败（本局保持 unknown）：${e.message}")
            }
        }
    }

    private suspend fun pollLoop(handle: FfiAndroidCapture) {
        var eventCount = 0
        var lastEvent = "—"
        var lineupSeen = false
        var lastTurn = 0
        var myLineup = ""
        var enemyLineup = ""
        /** 对手昵称（0x3bc 帧带；新局边界清空，避免上一局昵称跨局残留）。 */
        var opponentNickname = ""
        /** 已处理的纪元（新局边界检测：epoch 变化即清对手昵称）。 */
        var lastEpoch = 0L
        // msg_type 直方图：定位 0x1316 / 0x131a 是否真的出现在解出的帧里（诊断用）
        val msgTypeCounts = HashMap<Int, Int>()
        var lastHeartbeatMs = 0L
        /** 头像真值状态行的上一拍值（非心跳拍沿用，避免设置页每 5s 闪一下又消失）。 */
        var lastAvatarTruthStatus: String? = null
        /** 服务侧真值上传兜底节流（启动/结算之外的周期重试）。 */
        var lastTruthUploadAttemptMs = 0L
        /** 晚到批诊断日志去重键（同一批只打一次）。 */
        var lastLoggedBatchKey = ""
        /**
         * ADR-225 AD-1：每局身份判定的去重纪元（同一纪元只判一次）。
         *
         * 判定实现在 Rust（`protocol_judge_identity`，与 Windows 桌面端同一份代码）；
         * 本处只做「每局一次」的调用节流与结果发布，**不做任何身份推断**（L1-016 禁各端复制）。
         */
        var lastIdentityJudgeEpoch = 0L
        /** ADR-225 AD-1：本局判定模式（`participate` / `spectate` / `unknown`；空串 = 尚未判定）。 */
        var identityMode = ""
        /**
         * ADR-414 AD-3：本局是否命中 `0x130b` 锁招帧（参与正证）。
         *
         * `declared_buf`（Rust `my_declared_skills` 条数）内部只保留 60s 窗口 ⇒ 直接下发会在
         * 参战方长时间思考后回落到 0；因此在这里**按纪元 latch**（一旦 >0 本局不再复位，
         * 换局由 epoch 变化清零）。观战流没有本机 c2s `0x130b`，本值恒 false。
         */
        var lockInSeenEpoch = -1L
        var lockInSeen = false
        /** ADR-199：buff 归一诊断日志去重键（未归一 id 集合 / 天气，变化才打）。 */
        var lastBuffDiagKey = ""
        /** 最近一次协议自检结果行（设置页直接展示；ADR-183 验收辅助）。 */
        var selfCheckLines: List<String> = emptyList()
        // 采集停滞检测（2026-10-23 实机根因）：TUN 计数 ≥30s 不增 = 游戏流量没进 VPN
        //（典型：游戏把对战 socket 绑定到物理网络绕过 VPN / MIUI 网络加速双通道）。
        var lastTotalPackets = -1L
        var lastProgressMs = 0L
        var captureStalled = false
        var connectionsPredateProbe = false
        var noTraffic = false
        // 协议静默（2026-10-25 实机「打一半断了」）：TUN 仍有流量，但对局阶段 ≥30s 没有
        // 新协议动作/回合。与 captureStalled（无流量）分开，提示「可能绕过 VPN/换连接/IPv6」。
        var lastProtocolProgressMs = System.currentTimeMillis()
        var lastProtocolProgressKey = -1L
        var protocolSilent = false
        var protocolSilentSeconds = 0
        /** A2：静默离局只触发一次（服务随关闭退出；防每拍重复 startService）。 */
        var silentLeaveFired = false
        val pollStartedMs = System.currentTimeMillis()
        // A4：探针单拍耗时有界（p95 <500ms）——环形 128 拍，每 60 拍打一条日志；
        // 不常驻大数组、不上报 UI，避免观测本身成为开销。
        val probeTickMsRing = LongArray(128)
        var probeTickCursor = 0
        var probeTickCount = 0

        while (currentCoroutineContext().isActive) {
            try {
                val tickStartNs = System.nanoTime()
                val fresh = handle.pollSessionEvents()
                val events = JSONArray(fresh)
                eventCount += events.length()
                for (index in 0 until events.length()) {
                    val event = events.optJSONObject(index) ?: continue
                    val msgType = if (event.isNull("msg_type")) -1 else event.optInt("msg_type")
                    msgTypeCounts[msgType] = (msgTypeCounts[msgType] ?: 0) + 1
                    if (!event.isNull("turn")) {
                        lastTurn = event.optInt("turn")
                    }
                }
                for (index in events.length() - 1 downTo 0) {
                    val event = events.optJSONObject(index) ?: continue
                    val msgType = if (event.isNull("msg_type")) "null"
                    else "0x%04x".format(event.optInt("msg_type"))
                    lastEvent = "op=${event.optString("op_hex")} msg=$msgType"
                    break
                }
                val whitelist = handle.pollLineupWhitelist()
                if (whitelist != null) {
                    lineupSeen = true
                    val newMy = parseWhitelistNames(whitelist.myWhitelistJson)
                    val newEnemy = parseWhitelistNames(whitelist.enemyWhitelistJson)
                    // 对手昵称：0x3bc f1.f2.f3 与 0x1316 f6.6.1.2 都可给（ADR-476）；
                    // Rust 侧已做「换名单不丢对手资料」。本处仍取 whitelist 的 0x3bc 口径，
                    // 0x1316 昵称经 session 的 battle_players 暴露。
                    val newOpponent = whitelist.opponentNickname.takeIf { it.isNotBlank() } ?: opponentNickname
                    opponentNickname = newOpponent
                    // 0x1316 开局会多帧下发（敌方逐步揭示）：**每次变化都留痕**，
                    // 禁止用首帧的敌方数量下结论（首帧常见只有 1 只）。
                    if (newMy != myLineup || newEnemy != enemyLineup) {
                        myLineup = newMy
                        enemyLineup = newEnemy
                        val myCount = myLineup.split(' ').count { it.isNotBlank() }
                        val enemyCount = enemyLineup.split(' ').count { it.isNotBlank() }
                        Log.i(
                            TAG,
                            "lineup update: my=$myCount enemy=$enemyCount " +
                                "walk_exact=${whitelist.walkExact} note=${whitelist.note} " +
                                "names_my=[$myLineup] names_enemy=[$enemyLineup]",
                        )
                    }
                    whitelist.turnHint?.let { lastTurn = it.toInt() }
                }
                // 协议身份层（0x132c）：物种/形态/HP/簇 id 按槽位（前 6 敌、后 6 我）
                val (myRoster, enemyRoster) = parseRoster(handle.protocolRosterJson())
                val skillPools = parseSkillPools(handle.protocolSkillPoolsJson())
                val liveHp = parseLiveHp(handle.protocolHpJson())
                // ADR-313 P1：双方出战血脉（creature f47）——我方用于愿力冲击系别，
                // 敌方**只入统计/排除判定，禁止上屏**（D5 红线）。
                ProtocolCaptureProbe.noteActiveBlood(
                    runCatching { handle.protocolActiveBloodJson() }.getOrNull(),
                )

                // ADR-183 批1：对局边界事实 → 显示阶段机（**先推进阶段再 publish**：
                // 面板观察者由 `ProtocolCaptureProbe.state` 驱动，若阶段晚于数据落值，
                // 观察者会用旧阶段判门控 ⇒ 结算帧到了仍开面板一次）。
                val session = JSONObject(handle.protocolSessionJson())
                val epoch = session.optLong("epoch")
                // ADR-414 AD-3：参与正证之一 = `0x130b` 锁招帧（按纪元 latch，见 [lockInSeen]）。
                if (epoch != lockInSeenEpoch) {
                    lockInSeenEpoch = epoch
                    lockInSeen = false
                }
                if (session.optInt("declared_buf") > 0) lockInSeen = true
                // 参与正证之二 = `0x3bc` 首发帧（session `starter_usec` 非空；Rust 每局复位）。
                val starterSeen = session.optLongOrNull("starter_usec") != null
                // ADR-405 D6：协议共鸣（f35）与 creature 全量（血脉/性格/种子/技能池/动态态）。
                // 引擎播种回退 + 上传原料兜底；缺失 = 保持上一拍（不拿 null 覆盖已有观测）。
                ProtocolCaptureProbe.noteResonanceSkillId(
                    session.optJSONObject("resonance")
                        ?.optInt("skillId", 0)
                        ?.takeIf { it > 0 },
                )
                session.optJSONObject("creatureFull")?.let {
                    ProtocolCaptureProbe.noteCreatureFull(it.toString())
                }

                // ADR-225 AD-1（2026-10-29）：**每局身份判定**（锚点 × roster）。
                //
                // 判定在 Rust（`protocol_judge_identity` = Windows/Android 同一份实现）。本处只做
                // 每局一次（按纪元去重）的调用与发布；**不在 Kotlin 侧二次推断**（L1-016）。
                // `unknown` = 二义（观战 ∨ 锚点过期），按 ADR-221 显示口径如实降级、**不得当作观战**。
                // 二义局的裁决 = 角标探测（ADR-225 AD-2 / 欠账 B22，见下方 launch 块）。
                if (epoch > 0L &&
                    epoch != lastIdentityJudgeEpoch &&
                    (myRoster.isNotEmpty() || enemyRoster.isNotEmpty())
                ) {
                    lastIdentityJudgeEpoch = epoch
                    // 锚点存的是有符号 Long（SharedPreferences），FFI 入参是 ULong —— 传前转换；
                    // `load()` 已保证非负（不可信来源一律返回 0），故转换不会溢出。
                    val anchor = ProtocolIdentityStore.load(this)
                    runCatching {
                        val verdict = JSONObject(handle.protocolJudgeIdentity(anchor.toULong()))
                        identityMode = verdict.optString("mode")
                        Log.i(
                            TAG,
                            "身份判定（ADR-225）：mode=$identityMode anchor=$anchor " +
                                "myPlayerId=${verdict.optLong("myPlayerId")} " +
                                "sides=${verdict.optString("sidePlayerIds")} " +
                                "needsBadgeProbe=${verdict.optBoolean("needsBadgeProbe")} epoch=$epoch",
                        )
                        if (verdict.optBoolean("needsBadgeProbe")) {
                            // ADR-225 AD-2（B22）：二义局读一次角标定案。
                            // **异步**：截图 + OCR 不阻塞协议 poll（角标是静态 UI，晚 1-2s 无妨）。
                            // 每局至多一次（本块已被 epoch 去重包住）。
                            launchBadgeVerdict(
                                handle = handle,
                                anchor = anchor,
                                epoch = epoch,
                                onMode = { mode -> identityMode = mode },
                            )
                        }
                    }.onFailure { e ->
                        identityMode = ""
                        Log.w(TAG, "身份判定失败（本局按未判定处理）：${e.message}")
                    }
                }
                // 晚到批诊断（ADR-189）：动作数 / 墙钟跨度 / 3s 窗口拆分次数。
                val batchActions = session.optInt("batch_actions")
                val batchSpanMs = session.optLong("batch_span_ms")
                val windowSplits = session.optInt("window_splits")
                val batchKey = "$batchActions/$batchSpanMs/$windowSplits"
                if (batchActions > 0 && batchSpanMs >= 3_000L && batchKey != lastLoggedBatchKey) {
                    lastLoggedBatchKey = batchKey
                    Log.w(
                        TAG,
                        "晚到协议批：actions=$batchActions span=${batchSpanMs}ms " +
                            "windowSplits=$windowSplits（ADR-189 自动拆回合）",
                    )
                }
                // 0x132c 诊断（2026-10-23：整局 roster 为空但 0x1316/0x131a 正常）
                val rosterFrames = session.optLong("roster_frames")
                val rosterLastLen = session.optLong("roster_last_len")
                // 身份/侧别（2026-10-24）：账号 pid + 簇段基 + 判定来源。
                val myPlayerId = session.optLong("my_player_id")
                val myClusterBase = session.optLong("my_cluster_base")
                val identityRule = session.optString("identity_rule")
                if (myPlayerId > 0L) ProtocolIdentityStore.save(this, myPlayerId, identityRule)
                // ADR-411 M1c：**对手 uin 局中出口**——双端联动的 B 端目标来源。
                // `enemy_player_id` 由 FFI 在 0x1316 落校准（f6.6.1.1；对手恒为另一侧，
                // 观战/参战同义），局中即有、不必等结算落盘；经 probe 暴露给采集导航。
                // ADR-476：`my_player_id` 只在协议明确参战（`is_observer=false`）时由
                // 0x1316 补，观战帧 f5 不写账号身份（ADR-454 D7）。
                val enemyPlayerId = session.optLong("enemy_player_id")
                if (enemyPlayerId > 0L) {
                    ProtocolCaptureProbe.noteEnemyPlayerId(enemyPlayerId)
                }
                // creature 形态级名单（名单链第二优先级；**按槽序保位**名字数组）。
                // **必须保位**（2026-10-24 修）：旧实现 filter 掉空名 ⇒ 数组左移，
                // 消费端按 `slot-1` 取名字时整体错位（回合动态精灵名错位/错只的直接来源）。
                // ADR-217：`pet_name` = conf（creature `.15`）反查图鉴名——改名改不掉、开局即达；
                // `name` 是帧内昵称（玩家可任意改）。槽级命名优先 pet_name，缺失才回落 name。
                fun namesOf(key: String): List<String> {
                    val arr = if (session.isNull(key)) null else session.optJSONArray(key)
                    return arr?.let { rows ->
                        (0 until rows.length()).map { i ->
                            val row = rows.optJSONObject(i)
                            // JSON null 在 org.json 里 optString 会返回字面量 "null" ⇒ 显式判空。
                            val confName = row
                                ?.takeIf { it.has("pet_name") && !it.isNull("pet_name") }
                                ?.optString("pet_name")
                                .orEmpty()
                            confName.ifBlank { row?.optString("name").orEmpty() }
                        }
                    } ?: emptyList()
                }
                val creatureMy = namesOf("creature_my")
                val creatureEnemy = namesOf("creature_enemy")
                // ADR-255 D1：**每只宠自己的携带技能**（协议 `state.f12`，仅 is_equipped，pos 序）。
                // 与 `creatureMy/creatureEnemy` **下标对齐**（同样的槽序保位规则）；空列表 =
                // 该帧没带 f12 ⇒ 消费端回落 `0x131a` 技能池推断（不猜）。
                fun carriedOf(key: String): List<List<Int>> {
                    val arr = if (session.isNull(key)) null else session.optJSONArray(key)
                    return arr?.let { rows ->
                        (0 until rows.length()).map { i ->
                            val row = rows.optJSONObject(i) ?: return@map emptyList()
                            val ids = if (row.isNull("carried_skill_ids")) null
                            else row.optJSONArray("carried_skill_ids")
                            ids?.let { a ->
                                (0 until a.length()).mapNotNull { j ->
                                    a.optLong(j, 0L).takeIf { it in 1..Int.MAX_VALUE.toLong() }
                                        ?.toInt()
                                }
                            }.orEmpty()
                        }
                    } ?: emptyList()
                }
                val creatureCarriedMy = carriedOf("creature_my")
                val creatureCarriedEnemy = carriedOf("creature_enemy")
                // 簇 → 名字单源（Rust 计算：roster > 0x3bc 段槽数学 > creature；ADR-187 G10）
                val clusterNames: Map<Long, String> = runCatching {
                    val obj = if (session.isNull("cluster_names")) null else session.optJSONObject("cluster_names")
                    obj?.let { o ->
                        o.keys().asSequence().mapNotNull { key ->
                            val cluster = key.toLongOrNull() ?: return@mapNotNull null
                            val name = o.optString(key, "")
                            if (name.isBlank()) null else cluster to name
                        }.toMap()
                    } ?: emptyMap()
                }.getOrDefault(emptyMap())
                // 动作行解析放在 creature 之后（行名字链需要 creature 簇序名）
                // 原始 JSON 同时留存（ADR-267：信念观测需要结构化字段，显示行是纯文案）。
                val protocolActionsRaw = handle.protocolActionsJson()
                val protocolActions = parseProtocolActions(
                    protocolActionsRaw,
                    myLineup,
                    enemyLineup,
                    myRoster + enemyRoster,
                    creatureMy = creatureMy,
                    creatureEnemy = creatureEnemy,
                    clusterNamesAll = clusterNames,
                )
                // **按回合分组**（ADR-187 G1/G3）：已收束回合 + 本回合，新在上由显示层决定。
                // ADR-351 P3 B6：显示文案已上收 Rust（快照 rounds 单点成文）——本层只解析
                // 结构化行；原始 JSON 随拍透传给装配点（PanelInput.rounds 零改写直塞）。
                val protocolRoundsRaw = handle.protocolRoundsJson()
                val protocolRounds = buildProtocolRounds(protocolRoundsRaw)
                // 生效效果账（et=2；簇 → 效果名）
                val effects = if (session.isNull("effects")) emptyList() else {
                    val arr = session.optJSONArray("effects")
                    (0 until (arr?.length() ?: 0)).mapNotNull { i ->
                        val o = arr?.optJSONObject(i) ?: return@mapNotNull null
                        ProtocolCaptureProbe.EffectRow(
                            clusterId = o.optLong("cluster_id"),
                            effectId = o.optLong("effect_id"),
                            name = o.optString("name"),
                            stacks = o.optInt("stacks").takeIf { it > 0 } ?: 1,
                            side = o.optString("side"),
                            slot = if (o.isNull("slot")) 0 else o.optInt("slot"),
                        )
                    }
                }
                // ADR-198：协议 buff 状态账（Rust BuffLedger → JSON；快照+增量+特性）。
                // 解析失败 = 空表（不猜、不中断轮询）；消费端以「空 = 无观测」处理。
                val buffsRaw = runCatching { handle.protocolBuffsJson() }.getOrDefault("")
                val buffPets: List<ProtocolCaptureProbe.BuffPetRow> = runCatching {
                    val obj = JSONObject(buffsRaw)
                    val pets = obj.optJSONArray("pets") ?: JSONArray()
                    (0 until pets.length()).mapNotNull { i ->
                        val p = pets.optJSONObject(i) ?: return@mapNotNull null
                        val cluster = p.optLong("petId")
                        if (cluster <= 0L) return@mapNotNull null
                        val rows = p.optJSONArray("buffs")
                        val buffs = if (rows == null) emptyList() else {
                            (0 until rows.length()).mapNotNull { j ->
                                val b = rows.optJSONObject(j) ?: return@mapNotNull null
                                val id = b.optLong("buffId")
                                if (id <= 0L) return@mapNotNull null
                                ProtocolCaptureProbe.BuffRow(
                                    clusterId = cluster,
                                    buffId = id,
                                    name = b.optString("name", ""),
                                    category = b.optString("category", "unknown"),
                                    stacks = b.optInt("stacks", 1).coerceAtLeast(1),
                                    leftRound = if (b.isNull("leftRound")) 0 else b.optInt("leftRound"),
                                    hidden = b.optBoolean("hidden", false),
                                    // ADR-255 D3：显示策略/样式由 Rust 单源给出（缺键 ⇒ 旧服务端，
                                    // 走保守兜底：有名字才显示、按类别判样式）。
                                    displayable = if (b.isNull("displayable")) {
                                        b.optString("name", "").isNotBlank() &&
                                            !b.optBoolean("hidden", false)
                                    } else {
                                        b.optBoolean("displayable", false)
                                    },
                                    displayStyle = if (b.isNull("displayStyle")) {
                                        if (b.optString("category", "") == "stat_buff") {
                                            "stat_level"
                                        } else {
                                            "stack"
                                        }
                                    } else {
                                        b.optString("displayStyle", "stack")
                                    },
                                )
                            }
                        }
                        ProtocolCaptureProbe.BuffPetRow(
                            clusterId = cluster,
                            traitId = if (p.isNull("traitId")) 0L else p.optLong("traitId"),
                            traitName = p.optString("traitName", ""),
                            buffs = buffs,
                        )
                    }
                }.getOrDefault(emptyList())
                // ADR-429 批2：天气真值透出（账本 weather 块；空/缺键 = 本局未观测）。
                // 消费点 = ProtocolTruthInjector 顶层 weather 键 → Rust apply_weather_truth。
                val (weatherKey, weatherExpire) = runCatching {
                    val w = JSONObject(buffsRaw).optJSONObject("weather")
                    if (w == null || w.optString("key", "").isBlank()) {
                        "" to -1L
                    } else {
                        w.optString("key") to
                            (if (w.isNull("expireRound")) -1L else w.optLong("expireRound"))
                    }
                }.getOrDefault("" to -1L)
                // ADR-199：归一诊断只进日志（用户口径：面板不铺推算/映射信息）。
                runCatching {
                    val obj = JSONObject(buffsRaw)
                    val diag = obj.optJSONObject("diagnostics")
                    val unmappedCount = diag?.optInt("unmappedCount", 0) ?: 0
                    val weather = obj.optJSONObject("weather")
                    val key = "$unmappedCount|${weather?.optInt("id", -1) ?: -1}"
                    if ((unmappedCount > 0 || weather != null) && key != lastBuffDiagKey) {
                        lastBuffDiagKey = key
                        Log.i(
                            TAG,
                            "协议状态归一：未归一 buff=$unmappedCount 个" +
                                (if (unmappedCount > 0) {
                                    " ids=${diag?.optJSONArray("unmappedIds")?.toString() ?: "[]"}"
                                } else "") +
                                (weather?.let {
                                    " 天气 id=${it.optInt("id")} key=${it.optString("key", "-")}" +
                                        " 到期=${if (it.isNull("expireRound")) "-" else it.optInt("expireRound")}"
                                } ?: "") +
                                "（仅日志，不上屏）",
                        )
                        // ADR-199 §4.4：自动汇总（同指纹 5 分钟去重，服务端按 fingerprint 聚合）。
                        runCatching {
                            val reporter = captureEntryPoint.diagnosticReporter()
                            if (unmappedCount > 0) {
                                reporter.report(
                                    event = "protocol_buff_unmapped",
                                    level = "warning",
                                    summary = "未归一 buff $unmappedCount 个：" +
                                        (diag?.optJSONArray("unmappedIds")?.toString() ?: "[]"),
                                    context = mapOf(
                                        "unmapped_count" to unmappedCount,
                                        "platform" to "android",
                                    ),
                                )
                            }
                            if (weather != null && weather.isNull("key")) {
                                reporter.report(
                                    event = "protocol_weather_unmapped",
                                    level = "info",
                                    summary = "未建模天气 id=${weather.optInt("id")}",
                                    context = mapOf(
                                        "weather_id" to weather.optInt("id"),
                                        "platform" to "android",
                                    ),
                                )
                            }
                        }
                    }
                }
                // 回合号（ADR-094 收束计数；-1 = 尚未收束过，但 0 也是合法值 ⇒ 用 has 判定）
                val roundNo = if (session.has("round_no") && !session.isNull("round_no")) {
                    session.optInt("round_no")
                } else {
                    -1
                }
                // 协议出战位（0x131a on_field → roster 槽位；null = 未观测 ⇒ 0）
                // ADR-270：on_field 缺席时用动作行推导兜底（弱证据，保留来源标记）。
                val myActiveTruth = session.optLongOrNull("my_active_slot")?.toInt() ?: 0
                val enemyActiveTruth = session.optLongOrNull("enemy_active_slot")?.toInt() ?: 0
                val derivedActive = deriveActiveSlots(protocolActionsRaw, myClusterBase)
                val myActiveSlot = if (myActiveTruth in 1..6) myActiveTruth else derivedActive.first
                val enemyActiveSlot =
                    if (enemyActiveTruth in 1..6) enemyActiveTruth else derivedActive.second
                val myActiveSrc = if (myActiveTruth in 1..6) "on_field" else "action_row"
                val enemyActiveSrc = if (enemyActiveTruth in 1..6) "on_field" else "action_row"
                val prevProbe = ProtocolCaptureProbe.state.value
                if (myActiveSlot != prevProbe.myActiveSlot ||
                    enemyActiveSlot != prevProbe.enemyActiveSlot
                ) {
                    Log.i(
                        TAG,
                        "[OVW#ACTIVE] 我=$myActiveSlot($myActiveSrc) 敌=$enemyActiveSlot($enemyActiveSrc) " +
                            "（truth=$myActiveTruth/$enemyActiveTruth）",
                    )
                }
                if (epoch != lastEpoch) {
                    // 新局边界：对手昵称属于上一局，必须清（Rust 侧 `latest_lineup` 同步清空）。
                    lastEpoch = epoch
                    opponentNickname = ""
                    // ADR-268：手动模式覆盖随局失效（Windows `resetViewModeForNewBattle` 同义）——
                    // 上一局「我在看」不能自动延续到下一局（下一局可能自己上场）。
                    ProtocolCaptureProbe.setViewModeOverride(null)
                    // ADR-293：上一局 battleId 不得延续到新局（本机记录会错 join 云端记录）。
                    ProtocolCaptureProbe.clearSettleBattleId()
                    // ADR-302 D8：上一局随机位同样随局失效（结算拍重写，边界兜底清空）。
                    ProtocolCaptureProbe.clearMyRandomSlots()
                    // ADR-302 D12：上一局 stats 名单同理随局失效（防跨局串名单）。
                    ProtocolCaptureProbe.clearMyRosterNames()
                    ProtocolCaptureProbe.clearActiveBlood()
                    // ADR-405 D6：共鸣与 creature 全量快照同随局失效（防跨局串配置）。
                    ProtocolCaptureProbe.clearResonanceSkillId()
                    ProtocolCaptureProbe.clearCreatureFull()
                    // ADR-333 P2：回放事实收集随局复位（上一局回合快照不得串入本局）。
                    replayFactsCollector.resetForEpoch(epoch)
                    // 新局 0x3bc 已到 ⇒ 「上一局已中断」提示完成使命。
                    if (epoch > 0L) restartNotice = null
                }
                // 一次性取证：回合动态「技能/归属不对」时，需要原始行字段（turn/side/slot/
                // skill_id/skill_name/target/damage）才能判定是「解析错」还是「映射错」。
                if (ProtocolSessionPhase.stepSettleOnce(epoch)) {
                    val raw = handle.protocolActionsJson()
                    Log.i(TAG, "动作行取证（结算，共${protocolActions.size}条显示行）: ${raw.take(6000)}")
                }
                ProtocolSessionPhase.onProtocolFacts(
                    epoch = epoch,
                    starterUsec = session.optLongOrNull("starter_usec"),
                    battleUsec = session.optLongOrNull("battle_usec"),
                    settleUsec = session.optLongOrNull("settle_usec"),
                )
                // ADR-188 P0 修复：探针模式禁用视觉面板 ⇒ 采集改由协议阶段触发（与面板无关）。
                val battleSeen = session.optLongOrNull("battle_usec")?.let { it > 0 } == true
                maybeCaptureAvatars(
                    epoch = epoch,
                    roundNo = roundNo,
                    turn = lastTurn,
                    myActiveSlot = myActiveSlot,
                    enemyActiveSlot = enemyActiveSlot,
                    battleSeen = battleSeen,
                )

                // ADR-183 批7（最小步）：结算 12 只形态真值落盘 —— **只记录不呈现**
                // （用户 2026-10-23 口径）。采集器内存队列有界 4 局，App 重启即丢；
                // 这里按 `t_wall_usec` 增量追加到应用私有目录，供事后形态对账/回放校准。
                // ADR-302 D13 修复：改吃 `protocolSettleJson()`（每条含 settle/init_slots/roster
                // 三键）——此前 `protocolSettleRosterJson()` 每条只有 {t_wall_usec, roster}，
                // 函数内的 battleId 探针（ADR-293）/随机位 stash（D8）/名单 stash（D12）
                // 读 `settle`/`init_slots` 恒 null，三条 stash 全挂空。
                val settleJson = handle.protocolSettleJson()
                val newSettle = persistSettleRosterIfNew(settleJson)

                // ADR-308 D7：**只在新结算**时封存本局语料并落盘。
                // 必须挂在 `newSettle` 上：结算 JSON 在轮询里持续非空，无条件封存会把同一局
                // 反复切成空语料（2026-11-08 实机事故：60 秒内 60 个 1~5 帧的废目录）。
                // ADR-414 AD-4：meta 需带 battle_mode / battle_view ⇒ 复用本拍已取的结算 JSON
                // （不再二次 FFI）与既有身份判定结果（`identityMode`，含角标裁决回写）。
                if (newSettle) persistBattleReplay(handle, lastTurn, settleJson, identityMode)

                // ADR-333 P2：逐回合累计快照收集（与 publish 同周期；回合收束记行，
                // 阵亡证据累计——diff 由 FFI 单点做，本处只观测累计，L1-016）。
                replayFactsCollector.observePoll(
                    epoch = epoch,
                    roundNo = roundNo,
                    lastTurn = lastTurn,
                    liveHp = liveHp,
                    actionsRaw = protocolActionsRaw,
                    myActiveSlot = myActiveSlot,
                    enemyActiveSlot = enemyActiveSlot,
                )

                // ADR-246 D14：结算记录 → `pvp-battle-records`（pvp_frames 数据集供给）。
                // best-effort：失败只日志；观战/未归属由服务端 `attribution_status` 单源裁决。
                maybeUploadPvpRecord(handle)

                // ADR-333 P2：结算拍 → `battle-replay-facts`（FFI 组装 + 上传，幂等）。
                // 必须在 persistSettleRosterIfNew 之后：battleId 探针（ADR-293）由它写入。
                // best-effort：失败只日志，不影响结算主链。
                maybeUploadReplayFacts(
                    lastTurn = lastTurn,
                    roundNo = roundNo,
                    liveHp = liveHp,
                    myActiveSlot = myActiveSlot,
                    enemyActiveSlot = enemyActiveSlot,
                )

                // ADR-333 P1：无感身份观测（协议 0x0102 档案 → player_identity）。
                // 与对局无关（开盒子即下发），故独立低频节流、不依赖结算拍。
                maybeObservePlayerIdentity()

                val stats = JSONObject(handle.statsJson())
                val status = handle.degradedStatus()
                val exit = if (stats.isNull("exit")) "" else stats.optString("exit")
                val ingestError = if (stats.isNull("ingest_error")) "" else stats.optString("ingest_error")
                val sampleC2s = if (stats.isNull("sample_c2s")) "" else stats.optString("sample_c2s")
                val sampleS2c = if (stats.isNull("sample_s2c")) "" else stats.optString("sample_s2c")
                val lastBatch = if (stats.isNull("last_batch")) "" else stats.optString("last_batch")

                // 5s 心跳：视觉链日志量大，探针状态必须有独立可查行（否则缓冲区一滚就丢现场）。
                val nowMs = System.currentTimeMillis()
                // 停滞检测：计数推进即刷新 lastProgressMs；≥30s 无推进 = 停滞。
                val totalPackets = stats.optLong("read_packets") + stats.optLong("write_packets")
                if (totalPackets != lastTotalPackets) {
                    lastTotalPackets = totalPackets
                    lastProgressMs = nowMs
                }
                // 阈值与注释/自检文案统一为 30s（旧代码 60s，文档写 30s ⇒ 实机提示迟到）。
                captureStalled = lastProgressMs > 0 && nowMs - lastProgressMs >= 30_000L
                // 零流量盲区：lastProgressMs 只在「出现过包」后更新，0 包永远不判停滞。
                // 单独用 noTraffic（游戏未开 / 流量没进 VPN），文案与停滞区分。
                noTraffic = totalPackets == 0L && nowMs - pollStartedMs >= 90_000L
                // 「游戏连接早于探针」检测：有流量、运行够久、却一帧名单都没见（epoch=0）
                connectionsPredateProbe = nowMs - pollStartedMs >= 90_000L &&
                    epoch == 0L && totalPackets > 3000
                // 服务侧上传兜底：每 30s 检查一次未上传 truth；不依赖 Activity 存活。
                if (nowMs - lastTruthUploadAttemptMs >= 30_000L) {
                    lastTruthUploadAttemptMs = nowMs
                    if (AvatarTruthStore.listUnuploadedTruth(filesDir).isNotEmpty()) {
                        flushTruthUpload()
                    }
                }
                var avatarTruthStatus: String? = lastAvatarTruthStatus
                if (nowMs - lastHeartbeatMs >= 5_000L) {
                    lastHeartbeatMs = nowMs
                    // ADR-411 M1b：「真进对局」协议判据的心跳——**只在确有战斗事实时**打
                    //（turn/actions/rounds 任一 >0）。挂在每拍心跳上会把「采集在跑」当成「在局内」，
                    // 导致观战确认后判据恒真（2026-11-26 实测踩到）。
                    if (lastTurn > 0 || protocolActions.isNotEmpty() ||
                        protocolRounds.any { !it.current }
                    ) {
                        ProtocolCaptureProbe.noteBattleFrameSeen()
                    }
                    avatarTruthStatus = runCatching {
                        "头像真值 待传 ${AvatarTruthStore.listUnuploadedTruth(filesDir).size}" +
                            " · 局内待配 ${AvatarTruthStore.battlePendingCount(filesDir)}"
                    }.getOrNull()
                    lastAvatarTruthStatus = avatarTruthStatus
                    Log.i(
                        TAG,
                        "status packets=${stats.optLong("read_packets")}/${stats.optLong("write_packets")} " +
                            "events=$eventCount turn=$lastTurn lineup=$lineupSeen " +
                            "epoch=$epoch phase=${ProtocolSessionPhase.phase()} " +
                            "actions=${protocolActions.size} " +
                            // 身份/名单诊断（2026-10-24）：一次「错」的对局取证必须能直接看出
                            // pid/段基/来源是否成立、roster 是否到了（帧数/条数）。
                            "roster=${myRoster.size}/${enemyRoster.size} rf=$rosterFrames/${rosterLastLen} " +
                            "pid=$myPlayerId epid=$enemyPlayerId base=$myClusterBase rule=${identityRule.ifBlank { "-" }} " +
                            // 声明缓冲：0 = 0x130b 没解出技能 id/没收到；>0 但 rule 空 = 没对上施放。
                            "decl=${session.optInt("declared_buf")} " +
                            // 未定侧延迟队列 + 已收束回合数（回合动态「加载不出来」时看这两项）
                            "pend=${session.optInt("pending_perform")} " +
                            "rounds=${protocolRounds.count { !it.current }} " +
                            "pools=${skillPools.size} cm=${creatureMy.count { it.isNotBlank() }}/" +
                            "${creatureEnemy.count { it.isNotBlank() }} " +
                            // 面板真值缺口数（P2.3）：>0 = 面板会显示「未知·原因」的字段数，
                            // 实机排查「为什么全是未知」时先看这一项（不是解析失败才叫问题）。
                            "pd=${runCatching {
                                org.json.JSONObject(ProtocolCaptureProbe.state.value.panelSnapshotJson)
                                    .optJSONArray("gaps")?.length() ?: 0
                            }.getOrDefault(-1)} " +
                            "ipv6=${stats.optLong("ipv6")} nonip=${stats.optLong("non_ipv4")} " +
                            "rejected=${stats.optLong("rejected_total")} " +
                            // 2026-11-28：消费线程慢 ingest（>2s，含锁等待）会写到 ingest_error——
                            // 「采集跑一段 freeze」时这一项是直接判据（旧版无此字段只能猜）。
                            "ierr=${stats.optString("ingest_error").take(80).ifBlank { "-" }} " +
                            "kdiag=${stats.optJSONObject("key_diag")?.let { "key=${it.optBoolean("key_ready")} pend=${it.optInt("pending_key_packets")} drop=${it.optInt("pending_dropped_total")}" } ?: "-"} " +
                            "exit=${exit.ifBlank { "-" }} " +
                            (if (captureStalled) "STALLED " else "") +
                            (if (noTraffic) "NO_TRAFFIC " else "") +
                            (if (protocolSilent) "PROTO_SILENT(${protocolSilentSeconds}s) " else "") +
                            (if (batchActions > 0) {
                                "abatch=$batchActions/${batchSpanMs}ms split=$windowSplits "
                            } else "") +
                            (if (lastBatch.isNotBlank()) "batch=$lastBatch" else ""),
                    )
                    // 2026-11-28 真机（「进对局无面板」深水区）：采集侧必须能自答「帧进来没有、
                    // 对战族消息解出没有」。capture_health 快照含 total_frames /
                    // battle_scope_frames / state / reason —— battle_scope_frames=0 即
                    // 「网络帧在但零对战帧」（解密/协议不匹配），与「包没进 TUN」可一眼区分。
                    runCatching { capture?.captureHealthJson() }.getOrNull()?.let { h ->
                        Log.i(TAG, "health $h")
                    }
                    // 协议自检（ADR-183 验收辅助）：不变量一次性核对，结论进设置页与日志。
                    val check = ProtocolSelfCheck.run(
                        phase = ProtocolSessionPhase.phase(),
                        epoch = epoch,
                        starterSeen = ProtocolSessionPhase.state.value.starterUsec > 0,
                        myRoster = myRoster,
                        enemyRoster = enemyRoster,
                        liveHp = liveHp,
                        actionLines = protocolActions,
                        settleRecordLines = settleRosterLineCount(),
                        settledThisEpoch = ProtocolSessionPhase.state.value.settleUsec > 0,
                        captureStalled = captureStalled,
                    )
                    selfCheckLines = check.lines
                    Log.i(
                        TAG,
                        "自检 ${if (check.ok) "全绿" else "有失败"}：" +
                            check.lines.joinToString(" | "),
                    )
                }

                val lines = buildList {
                    add(
                        "包 c2s=${stats.optLong("read_packets")} / " +
                            "s2c=${stats.optLong("write_packets")} · 批 ${stats.optLong("batches")}"
                    )
                    add("事件 $eventCount · 最近 $lastEvent")
                    if (msgTypeCounts.isNotEmpty()) {
                        val summary = msgTypeCounts.entries
                            .sortedByDescending { it.value }
                            .take(8)
                            .joinToString(" ") { (type, count) ->
                                if (type < 0) "null:$count" else "0x%04x:%d".format(type, count)
                            }
                        add("类型 $summary")
                    }
                    add(
                        "密钥 " + when (status.status) {
                            "running" -> "就绪"
                            "degraded" -> "降级(${status.degradedReason ?: "unknown"})"
                            else -> "未就绪(${status.status})"
                        }
                    )
                    add("名单 " + if (lineupSeen) "已获取（0x1316）" else "未收到 0x1316")
                    // 0x132c 诊断（roster 是物种名/HP上限/出战位的唯一来源）
                    add("身份层 0x132c 帧=$rosterFrames 条=${rosterLastLen}")
                    if (myPlayerId > 0L || myClusterBase > 0L) {
                        add(
                            "身份锚 pid=${myPlayerId.takeIf { it > 0 } ?: "—"} " +
                                "段基=${myClusterBase.takeIf { it > 0 } ?: "—"} " +
                                "来源=${identityRule.ifBlank { "—" }}"
                        )
                    }
                    add("阶段 ${ProtocolSessionPhase.phase()} · 纪元 $epoch")
                    if (lastTurn > 0) add("协议回合 $lastTurn")
                    if (myLineup.isNotBlank()) add("我方名单 $myLineup")
                    if (enemyLineup.isNotBlank()) add("敌方名单 $enemyLineup")
                    if (opponentNickname.isNotBlank()) add("对手 $opponentNickname")
                    if (myActiveSlot in 1..6 || enemyActiveSlot in 1..6) {
                        add("协议出战位 我${myActiveSlot.ifZeroDash()}/敌${enemyActiveSlot.ifZeroDash()}")
                    }
                    // 协议自检结论（5s 刷新）：设置页一眼可辨「这一局真值链是否自洽」。
                    if (connectionsPredateProbe) {
                        add("⚠ 疑似游戏早于探针：对局连接绕过VPN（杀游戏→探针保持→重开游戏）")
                    }
                    // 第二局起 epoch>0 后旧启发式不再触发；首发阶段 TUN 停滞同样说明本局
                    // 大概率沿用了上一局连接（实机「上一局敌方 + 战斗窗口不出」根因）。
                    if (captureStalled && ProtocolSessionPhase.phase() == ProtocolSessionState.STARTER) {
                        add("⚠ 首发阶段已停滞：本局多半沿用上一局连接；请强行停止游戏（不是切后台）→ 保持探针 → 重开")
                    }
                    vpnLockdownHint()?.let { add(it) }
                    selfCheckLines.forEach { add(it) }
                    if (protocolActions.isNotEmpty()) add("协议动作 ${protocolActions.size} 条")
                    if (batchActions > 0 && batchSpanMs >= 3_000L) {
                        add("协议批 $batchActions 动作 / ${batchSpanMs}ms / 拆窗 $windowSplits")
                    }
                    if (myRoster.isNotEmpty() || enemyRoster.isNotEmpty()) {
                        add("协议名单 我方${myRoster.size}/敌方${enemyRoster.size}")
                    }
                    if (skillPools.isNotEmpty()) add("协议技能池 ${skillPools.size} 只")
                    avatarTruthStatus?.let { add(it) }
                    add(
                        "未采到 ${stats.optLong("rejected_total")}" +
                            "（IPv6 已收 ${stats.optLong("ipv6")} · 非IP ${stats.optLong("non_ipv4")}" +
                            " · 截断 ${stats.optLong("runts")} · 超长 ${stats.optLong("oversize")}）" +
                            " · 通道丢弃 ${stats.optLong("dropped_packets")}"
                    )
                    if (exit.isNotBlank()) add("退出：$exit")
                    if (sampleC2s.isNotBlank()) add("样例 c2s $sampleC2s")
                    if (sampleS2c.isNotBlank()) add("样例 s2c $sampleS2c")
                }
                // 协议静默：以「动作数/回合数/回合号/hint」合成进度键；只有真的没有新
                // 协议事实才计时，避免普通 tick 把计时刷掉。
                val progressKey = protocolActions.size.toLong() +
                    protocolRounds.size.toLong() * 1_000L +
                    roundNo.toLong() * 1_000_000L +
                    lastTurn.toLong() * 1_000_000_000L
                if (progressKey != lastProtocolProgressKey) {
                    lastProtocolProgressKey = progressKey
                    lastProtocolProgressMs = nowMs
                }
                val inBattle = ProtocolSessionPhase.phase() == ProtocolSessionState.BATTLE
                protocolSilent = inBattle && !captureStalled && totalPackets > 0 &&
                    nowMs - lastProtocolProgressMs >= 30_000L
                protocolSilentSeconds = if (protocolSilent) {
                    ((nowMs - lastProtocolProgressMs) / 1000L).toInt()
                } else {
                    0
                }
                // A2 · 静默离局：5 分钟无新协议事实 ⇒ 走悬浮球同一收尾入口关闭助手。
                // 不在 captureStalled（无流量）时触发——那是采集故障，交给健康横幅提示，
                // 不能把「通道断了」误判成「人走了」。
                if (inBattle && protocolSilent && protocolSilentSeconds >= SILENT_LEAVE_SECONDS &&
                    !silentLeaveFired
                ) {
                    silentLeaveFired = true
                    Log.i(
                        TAG,
                        "A2 静默离局：协议 ${protocolSilentSeconds}s 无新事实（阈值 ${SILENT_LEAVE_SECONDS}s）⇒ 关闭助手",
                    )
                    runCatching {
                        startService(
                            Intent(this@ProtocolCaptureVpnService, FloatingBallService::class.java)
                                .setAction(FloatingBallService.ACTION_STOP_ASSISTANT),
                        )
                    }.onFailure {
                        Log.w(TAG, "A2 静默离局关闭助手失败：${it.javaClass.simpleName}: ${it.message}")
                    }
                }
                // 网络切换绑定「发生时」的对局纪元：只有同 epoch 才告警。
                // 开局前切换（epoch=0）不算本局故障，避免新局一开就误报。
                if (networkChangePending) {
                    networkChangePending = false
                    networkChangedEpoch = epoch
                }
                val networkChanged = epoch > 0L && networkChangedEpoch == epoch
                // ADR-288 §八：野怪卡快照（小对象，每拍拉一次；失败不阻断采集）。
                val wildJson = runCatching { handle.protocolWildUnitsJson() }.getOrDefault("")
                ProtocolCaptureProbe.publish(
                    running = exit.isBlank(),
                    lines = lines,
                    error = ingestError.takeIf { it.isNotBlank() }
                        ?: exit.takeIf { it.isNotBlank() }?.let { "采集停止：$it" }
                            ?: restartNotice,
                    turn = lastTurn,
                    roundNo = roundNo,
                    creatureMy = creatureMy,
                    creatureEnemy = creatureEnemy,
                    creatureCarriedMy = creatureCarriedMy,
                    creatureCarriedEnemy = creatureCarriedEnemy,
                    effects = effects,
                    buffPets = buffPets,
                    weatherKey = weatherKey,
                    weatherExpireRound = weatherExpire,
                    epoch = epoch,
                    myLineup = myLineup,
                    enemyLineup = enemyLineup,
                    opponentNickname = opponentNickname,
                    myActiveSlot = myActiveSlot,
                    enemyActiveSlot = enemyActiveSlot,
                    protocolActions = protocolActions,
                    protocolActionsRaw = protocolActionsRaw,
                    protocolRounds = protocolRounds,
                    protocolRoundsRaw = protocolRoundsRaw,
                    clusterNames = clusterNames,
                    myRoster = myRoster,
                    enemyRoster = enemyRoster,
                    skillPools = skillPools,
                    liveHp = liveHp,
                    captureStalled = captureStalled,
                    networkChanged = networkChanged,
                    connectionsPredateProbe = connectionsPredateProbe,
                    noTraffic = noTraffic,
                    protocolSilent = protocolSilent,
                    protocolSilentSeconds = protocolSilentSeconds,
                    myPlayerId = myPlayerId,
                    myClusterBase = myClusterBase,
                    identityRule = identityRule,
                    // ADR-433 D1（三端收敛，展示层口径与 Windows assistantViewMode.getViewMode 同义）：
                    // Rust `protocol_judge_identity` 只回答「锚点 × roster」的**侧别**结论；本局
                    // 是否参战在展示层按「正证位 → 负向置信」收口：
                    //   ① 已判 participate ⇒ participate；
                    //   ② 0x3bc / 0x130b 正证 ⇒ participate（即使锚点缺失/换号未决）；
                    //   ③ 无任何正证且已出现 ≥2 个回合桶 ⇒ spectate（ADR-414 ② 负向置信）；
                    //   ④ 其余 ⇒ unknown（不猜）。
                    // 角标「不等」不再直接判观战（ADR-433 D1）——否则单字符误读会把整局锁成观战。
                    // ADR-268：手动覆盖优先级最高；identityMode 仍照常留日志。
                    viewMode = ProtocolCaptureProbe.viewModeOverride() ?: run {
                        val autoMode = when {
                            identityMode == "participate" -> "participate"
                            starterSeen || lockInSeen -> "participate"
                            protocolRounds.size >= 2 -> "spectate"
                            else -> identityMode.ifBlank { "unknown" }
                        }
                        if (autoMode != identityMode && autoMode == "spectate") {
                            Log.i(
                                TAG,
                                "身份展示口径（ADR-433 D1）：Rust=$identityMode 无正证 + 回合桶=${protocolRounds.size} ⇒ spectate",
                            )
                        }
                        autoMode
                    },
                    viewModeOverride = ProtocolCaptureProbe.viewModeOverride(),
                    sessionStartMs = captureStartWallMs,
                    starterSeen = starterSeen,
                    lockInSeen = lockInSeen,
                    // ADR-306 W1：通道健康三态（Rust 单点判定；本拍快照透传给面板）。
                    channelHealthJson = runCatching { handle.captureHealthJson() }.getOrDefault(""),
                    // ★ ADR-423 D1：伤害账 JSON（`DamageLedger::to_json`）。
                    damageLedgerJson = runCatching { handle.damageLedgerJson() }.getOrDefault(""),
                    capabilityJson = runCatching { handle.capabilityJson() }.getOrDefault(""),
                )
                // A4：单拍耗时（不含 1s 兜底等待）；每 60 拍汇总一次 p50/p95/max。
                probeTickMsRing[probeTickCursor] =
                    (System.nanoTime() - tickStartNs) / 1_000_000L
                probeTickCursor = (probeTickCursor + 1) % probeTickMsRing.size
                probeTickCount++
                if (probeTickCount % 60 == 0 && probeTickCount >= probeTickMsRing.size) {
                    val sorted = probeTickMsRing.sorted()
                    val p50 = sorted[sorted.size / 2]
                    val p95 = sorted[(sorted.size * 95) / 100]
                    Log.i(
                        TAG,
                        "A4 探针耗时 p50=${p50}ms p95=${p95}ms max=${sorted.last()}ms n=60",
                    )
                }
                // 每 30 秒落一条状态摘要（持久化日志，供离线取证：先开助手再开游戏失败时
                // 用来区分「一个包都没进 TUN」与「进了包但协议零帧/密钥未采纳」）。
                if (probeTickCount % 30 == 0) {
                    AssistantLog.event(
                        "STATE",
                        "epoch=$epoch turn=$lastTurn " +
                            "pkt=${stats.optLong("read_packets")}/${stats.optLong("write_packets")} " +
                            "stalled=$captureStalled predates=$connectionsPredateProbe " +
                            "noTraffic=$noTraffic silent=${protocolSilent}s$protocolSilentSeconds",
                    )
                }
                if (exit.isNotBlank()) {
                    stopSelf()
                    return
                }
            } catch (e: Throwable) {
                // 协程取消 / OOM 必须继续抛；其余（含 UnsatisfiedLinkError 等 LinkageError）
                // 不再让进程直接死——记录可读错误并停服务，至少 VPN 是「优雅断开」而非崩溃。
                if (e is kotlinx.coroutines.CancellationException ||
                    e is VirtualMachineError
                ) {
                    throw e
                }
                ProtocolCaptureProbe.publish(
                    running = true,
                    lines = listOf("轮询异常：${e.message}"),
                    error = "采集轮询异常：${e.message ?: e::class.java.simpleName}",
                    turn = lastTurn,
                    epoch = ProtocolCaptureProbe.state.value.epoch,
                    myLineup = myLineup,
                    enemyLineup = enemyLineup,
                    opponentNickname = opponentNickname,
                    myActiveSlot = ProtocolCaptureProbe.state.value.myActiveSlot,
                    enemyActiveSlot = ProtocolCaptureProbe.state.value.enemyActiveSlot,
                    protocolActions = ProtocolCaptureProbe.state.value.protocolActions,
                    protocolActionsRaw = ProtocolCaptureProbe.state.value.protocolActionsRaw,
                    protocolRounds = ProtocolCaptureProbe.state.value.protocolRounds,
                    protocolRoundsRaw = ProtocolCaptureProbe.state.value.protocolRoundsRaw,
                    clusterNames = ProtocolCaptureProbe.state.value.clusterNames,
                    myRoster = ProtocolCaptureProbe.state.value.myRoster,
                    enemyRoster = ProtocolCaptureProbe.state.value.enemyRoster,
                    skillPools = ProtocolCaptureProbe.state.value.skillPools,
                    liveHp = ProtocolCaptureProbe.state.value.liveHp,
                    buffPets = ProtocolCaptureProbe.state.value.buffPets,
                    captureStalled = captureStalled,
                    connectionsPredateProbe = connectionsPredateProbe,
                    noTraffic = noTraffic,
                    protocolSilent = protocolSilent,
                    protocolSilentSeconds = protocolSilentSeconds,
                    myPlayerId = ProtocolCaptureProbe.state.value.myPlayerId,
                    myClusterBase = ProtocolCaptureProbe.state.value.myClusterBase,
                    identityRule = ProtocolCaptureProbe.state.value.identityRule,
                    viewMode = ProtocolCaptureProbe.state.value.viewMode,
                    viewModeOverride = ProtocolCaptureProbe.state.value.viewModeOverride,
                    // ADR-414 AD-3：异常拍沿用本局已观测到的参与正证（latch 在 pollLoop 局部），
                    // 避免一次轮询异常把「本局已确证参战」的证据位闪成 false。
                    sessionStartMs = ProtocolCaptureProbe.state.value.sessionStartMs,
                    starterSeen = ProtocolCaptureProbe.state.value.starterSeen,
                    lockInSeen = lockInSeen || ProtocolCaptureProbe.state.value.lockInSeen,
                )
                // 绑定/动态库错误继续轮询只会反复抛同错；停服务让用户看到可读错误后重试。
                if (e is LinkageError) {
                    stopSelf()
                    return
                }
            }
            // A4 自适应兜底：无流量 5s、协议静默 2s、正常 1s；推送到达仍立即唤醒。
            val heartbeatMs = when {
                noTraffic -> IDLE_POLL_INTERVAL_MS
                protocolSilent -> SILENT_POLL_INTERVAL_MS
                else -> POLL_INTERVAL_MS
            }
            kotlinx.coroutines.withTimeoutOrNull(heartbeatMs) {
                wakeChannel.receive()
            }
        }
    }

    // ── 平台配套 ───────────────────────────────────────────────

    /**
     * JSON 可选数值（`null` 与「键缺失」都返回 `null`）。
     *
     * 为什么不用 `optLong`：它对 `null` 返回 0，会把「本局尚未结算」读成「结算于 0 微秒」，
     * 阶段机会据此误判 SETTLE（L1-019 禁止静默兜底）。
     */
    private fun JSONObject.optLongOrNull(key: String): Long? =
        if (!has(key) || isNull(key)) null else optLong(key)

    /** 槽号 0（未观测）显示为 `—`，避免和真实槽位混淆。 */
    private fun Int.ifZeroDash(): String = if (this in 1..6) toString() else "—"

    /** 白名单 JSON（`[[pet_name, form_name], ...]`）→ 空格分隔的精灵名（原样承载，不去重）。 */
    private fun parseWhitelistNames(json: String): String = try {
        val array = JSONArray(json)
        (0 until array.length()).mapNotNull { index ->
            array.optJSONArray(index)?.optString(0)?.takeIf { it.isNotBlank() }
        }.joinToString(" ")
    } catch (e: Exception) {
        ""
    }

    /**
     * 协议回合 JSON（`protocol_rounds_json`）→ 回合分组（**结构解析**，ADR-351 P3 B6）。
     *
     * 为什么按回合分组：回合号由 Rust 的收束事件**冻结**（行不再在插入时写死），显示层必须
     * 按「已收束回合 / 本回合」分开呈现——平铺动作串无法表达归属（ADR-187 G1/G3）。
     *
     * **文案已上收 Rust**：cast/damage/switch/death 句式、名字回退链（cluster_names >
     * roster > creature > 名单）、空回合留痕全部由快照 `rounds.cards` 逐行直出
     * （`panel_display::format_row` / `build_rounds_view` 单点）；本函数只保留**结构化行**
     * （kind/skillId/tWallUsec/横幅证据/target 字段——跨局改名与补位窗口消费），
     * `text` 由 [publish] 拍用快照逐行回填（[fillRoundTexts]）。本地 `format`/`nameOf`
     * 文案推导副本已删（L1-016）。
     */
    private fun buildProtocolRounds(json: String): List<ProtocolCaptureProbe.RoundUi> = try {
        fun rowUi(item: JSONObject, idx: Int): ProtocolCaptureProbe.RoundRowUi {
            val kind = item.optString("kind")
            val tWallUsec = if (item.isNull("t_wall_usec")) 0L else item.optLong("t_wall_usec")
            // ADR-211：cast 行按施放时刻冻结最近横幅证据（用户数秒后才长按改名，横幅早已过期）。
            val evidence = if (kind == "cast" && tWallUsec > 0L) {
                BannerEvidenceRing.evidenceNear(tWallUsec)
            } else {
                null
            }
            return ProtocolCaptureProbe.RoundRowUi(
                index = if (item.isNull("index")) idx else item.optInt("index"),
                text = "", // 快照回填（fillRoundTexts）；本地不再拼文案
                kind = kind,
                special = if (item.isNull("special")) null else item.optString("special"),
                skillId = if (item.isNull("skill_id")) null
                else item.optLong("skill_id").takeIf { it > 0 },
                skillName = if (item.isNull("skill_name")) null
                else item.optString("skill_name").takeIf { it.isNotBlank() },
                describe = if (item.isNull("describe")) null
                else item.optString("describe").takeIf { it.isNotBlank() },
                tWallUsec = tWallUsec,
                bannerEvidence = evidence,
                // 结构化侧别/簇（B6：阵亡补位窗口按结构判定，不再从文案反解）。
                targetSide = if (item.isNull("target_side")) "" else item.optString("target_side"),
                targetCluster = if (item.isNull("target_cluster")) 0L else item.optLong("target_cluster"),
            )
        }

        val root = JSONObject(json)
        val rounds = mutableListOf<ProtocolCaptureProbe.RoundUi>()
        root.optJSONArray("closed")?.let { arr ->
            for (i in 0 until arr.length()) {
                val bucket = arr.optJSONObject(i) ?: continue
                val rows = bucket.optJSONArray("rows") ?: JSONArray()
                val parsed = (0 until rows.length()).mapNotNull { idx ->
                    val item = rows.optJSONObject(idx) ?: return@mapNotNull null
                    rowUi(item, idx)
                }
                // 空回合**显式留痕**（ADR-243；Rust 侧同款留痕行，回填时逐行对位）。
                val displayRows = if (parsed.isEmpty()) {
                    listOf(
                        ProtocolCaptureProbe.RoundRowUi(
                            index = 0,
                            text = "",
                            kind = "note",
                        ),
                    )
                } else {
                    parsed
                }
                rounds.add(
                    ProtocolCaptureProbe.RoundUi(
                        bucket.optInt("round"),
                        displayRows,
                        current = false,
                    ),
                )
            }
        }
        val currentRows = root.optJSONArray("current")
        if (currentRows != null) {
            val parsed = (0 until currentRows.length()).mapNotNull { idx ->
                val item = currentRows.optJSONObject(idx) ?: return@mapNotNull null
                rowUi(item, idx)
            }
            if (parsed.isNotEmpty()) {
                rounds.add(
                    ProtocolCaptureProbe.RoundUi(
                        root.optInt("round_no") + 1,
                        parsed,
                        current = true,
                    ),
                )
            }
        }
        rounds.takeLast(12)
    } catch (e: Exception) {
        emptyList()
    }

    /**
     * 协议动作 JSON → 平铺文案（旧消费面/诊断兜底；回合分组见 [buildProtocolRounds]）。
     *
     * ADR-351 P3 B6：文案推导**不再本地实现**——把行数组暂装成 `rounds.current` 交
     * Rust `panel_snapshot_json` 单点成文（与回合动态同一句式单源，L1-016），取首卡
     * 逐行；行内自带 `turn` 时补 `R$turn` 前缀（旧契约）。
     */
    private fun parseProtocolActions(
        json: String,
        myLineup: String,
        enemyLineup: String,
        roster: List<ProtocolCaptureProbe.RosterRow>,
        creatureMy: List<String> = emptyList(),
        creatureEnemy: List<String> = emptyList(),
        clusterNamesAll: Map<Long, String> = emptyMap(),
    ): List<String> {
        return try {
            val arr = JSONArray(json)
            if (arr.length() == 0) return emptyList()
            val roundsFact = PanelTruthAdapter.roundsFactJson(
                roundsRaw = JSONObject()
                    .put("closed", JSONArray())
                    .put("current", arr)
                    .put("round_no", 0)
                    .toString(),
                clusterNames = clusterNamesAll,
                myRoster = roster.filter { it.side == "my" },
                enemyRoster = roster.filter { it.side == "enemy" },
                creatureMy = creatureMy,
                creatureEnemy = creatureEnemy,
                myLineup = myLineup,
                enemyLineup = enemyLineup,
            ) ?: return emptyList()
            val input = JSONObject()
                .put("epoch", 0L)
                .put("engineActive", false)
                .put("my", JSONArray())
                .put("enemy", JSONArray())
                .put("rounds", roundsFact)
            val snap = runCatching {
                uniffi.loy_showdown_ffi.panelSnapshotJson(input.toString())
            }.getOrDefault("")
            val lines = com.loyshowdown.app.overlay.PanelSnapshotCodes.rounds(snap)
                ?.firstOrNull()?.lines.orEmpty()
            val turns = (0 until arr.length()).mapNotNull { i ->
                arr.optJSONObject(i)?.let { if (it.isNull("turn")) 0 else it.optInt("turn") }
            }
            lines.mapIndexed { index, line ->
                val turn = turns.getOrNull(index) ?: 0
                if (turn > 0) "R$turn $line" else line
            }.takeLast(12)
        } catch (e: Exception) {
            emptyList()
        }
    }

    /**
     * 从动作行**推导**出战位（ADR-270 · 弱证据兜底）。
     *
     * 背景（实机 2026-11-04）：`0x131a on_field` 未产出槽位 ⇒ `my_active_slot` 恒空，
     * 换人后引擎仍按旧宠算伤害/技能（信念报 `skill not carried by attacker`）。
     *
     * 语义与边界（ADR-453 D2 修订）：
     * - `switch.to_cluster` / `cast` / `death` 的 cluster **不是固定 1..6=我**：
     *   每局随机一侧 1..6、另一侧 401..406；侧别以 `my_cluster_base` 为准。
     *   `my_cluster_base=0`（未知）才退回旧「低=我 / 高=敌」并保留来源缺失语义；
     * - `cast` / `death` 的 `actor_cluster` = 当时在场宠；
     * - 取**最后一条**命中行的结果（行按到达序）；
     * - 这是**弱证据**：只在协议真值缺席时兜底，返回 0 = 未推导出。调用方必须保留
     *   来源标记（`action_row`）供诊断区分，禁止当作 on_field 真值（L1-019）。
     */
    private fun deriveActiveSlots(actionsRaw: String, myClusterBase: Long): Pair<Int, Int> {
        if (actionsRaw.isBlank()) return 0 to 0
        val arr = runCatching { org.json.JSONArray(actionsRaw) }.getOrNull() ?: return 0 to 0
        var my = 0
        var enemy = 0
        // ADR-453 D2：侧别按本局段基解；未知（0）才退回旧低/高假设。
        val myBase = when (myClusterBase) {
            1L -> 1L
            401L -> 401L
            else -> 1L
        }
        val enemyBase = if (myBase == 1L) 401L else 1L
        fun slotOf(cluster: Long, base: Long): Int =
            if (cluster in base..(base + 5L)) (cluster - base + 1L).toInt() else 0
        for (i in 0 until arr.length()) {
            val row = arr.optJSONObject(i) ?: continue
            val kind = row.optString("kind")
            val actor = row.optLong("actor_cluster", -1L)
            val to = row.optLong("to_cluster", -1L)
            if (kind == "switch") {
                slotOf(to, myBase).let { if (it > 0) my = it }
                slotOf(to, enemyBase).let { if (it > 0) enemy = it }
            }
            if (kind == "cast" || kind == "death") {
                slotOf(actor, myBase).let { if (it > 0) my = it }
                slotOf(actor, enemyBase).let { if (it > 0) enemy = it }
            }
        }
        return my to enemy
    }

    /** 协议身份层名单 JSON → 按槽位排序的双方列表（`0x132c`：前 6 敌、后 6 我）。 */
    private fun parseRoster(
        json: String,
    ): Pair<List<ProtocolCaptureProbe.RosterRow>, List<ProtocolCaptureProbe.RosterRow>> {
        val my = mutableListOf<ProtocolCaptureProbe.RosterRow>()
        val enemy = mutableListOf<ProtocolCaptureProbe.RosterRow>()
        try {
            val array = JSONArray(json)
            for (index in 0 until array.length()) {
                val item = array.optJSONObject(index) ?: continue
                val row = ProtocolCaptureProbe.RosterRow(
                    side = item.optString("side"),
                    slot = item.optInt("slot"),
                    clusterId = item.optLong("cluster_id"),
                    name = item.optString("name"),
                    form = item.optString("form"),
                    types = item.optJSONArray("types")?.let { rows ->
                        (0 until rows.length())
                            .map { rows.optString(it) }
                            .filter { it.isNotBlank() }
                    } ?: emptyList(),
                    hp = item.optInt("hp"),
                    hpMax = item.optInt("hp_max"),
                    state = item.optInt("state"),
                )
                if (row.side == "my") my.add(row) else enemy.add(row)
            }
        } catch (_: Exception) {
            // 解析失败保持空表（不猜、不回退旧值）
        }
        return my.sortedBy { it.slot } to enemy.sortedBy { it.slot }
    }

    /** 协议技能池 JSON（`0x131a`）→ 按槽位的真实携带技能名。 */
    private fun parseSkillPools(json: String): List<ProtocolCaptureProbe.SkillPoolRow> = try {
        val array = JSONArray(json)
        (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            // **保位对齐**（2026-10-23 修）：`equipped_names` 与 `equipped_ids` 逐位对应
            // （Rust 侧已不再丢弃无名项）；名字缺失时用 `技能#id` 占位。
            // 关键：ids 与 names **必须成对过滤**——旧实现先过滤 ids（丢 0 槽）再按新下标
            // 取名字，会让名字相对槽位左移（「技能名整体错位」的显示层根因）。
            val idsArray = item.optJSONArray("equipped_ids")
            val namesArray = item.optJSONArray("equipped_names")
            val pairs = idsArray?.let { rows ->
                (0 until rows.length())
                    .map { i -> rows.optLong(i).toInt() to namesArray?.optString(i).orEmpty() }
                    .filter { (id, _) -> id > 0 }
            } ?: emptyList()
            ProtocolCaptureProbe.SkillPoolRow(
                slot = item.optInt("slot"),
                side = item.optString("side"),
                name = item.optString("name"),
                equippedIds = pairs.map { it.first },
                equippedNames = pairs.map { (id, name) -> name.ifBlank { "技能#$id" } },
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** 实时 HP JSON（`0x1324 et=4`）→ 按槽位的血量真值。 */
    private fun parseLiveHp(json: String): List<ProtocolCaptureProbe.LiveHpRow> = try {
        val array = JSONArray(json)
        (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            ProtocolCaptureProbe.LiveHpRow(
                slot = item.optInt("slot"),
                side = item.optString("side"),
                name = item.optString("name"),
                hp = if (item.isNull("hp")) null else item.optInt("hp"),
                hpMax = item.optInt("hp_max"),
                energy = if (item.isNull("energy")) null else item.optInt("energy"),
                // ADR-338：当前有效等级（state.f91；roster entity 联表可得时才有值）。
                level = if (item.isNull("level")) null else item.optInt("level").takeIf { it > 0 },
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    /**
     * 协议阶段触发的头像采集（ADR-188 P0）。
     *
     * 实际实现效果：
     * - `STARTER` + 新纪元 ⇒ 取一帧整屏喂 `RecognitionService.recognizeLineupFromBitmap`，
     *   内部复用视觉两遍管线：Pass1 判 tier、Pass2 裁 12 头像并 `recordStarterAvatarTruth`
     *   （我方恒采；敌方仅 `master_above`，与 CORR-RECOG-001 一致）；
     * - `BATTLE` + 回合/出战位变化（≥3s 节流）⇒ 采双方场上头像 + 本人待出战/背包栏，
     *   全部 `supplementary`，结算时才挂到 `match.json`；
     * - 采集串行（[avatarCaptureGate]），不阻塞协议轮询；失败不重试本拍，下一变化点再试。
     */
    private fun maybeCaptureAvatars(
        epoch: Long,
        roundNo: Int,
        turn: Int,
        myActiveSlot: Int,
        enemyActiveSlot: Int,
        battleSeen: Boolean,
    ) {
        if (epoch <= 0L) return
        val phase = ProtocolSessionPhase.phase()
        val now = System.currentTimeMillis()
        // 首发：phase STARTER（0x3bc）即采；采集闸忙则本拍不占位，下一拍再试。
        if (phase == ProtocolSessionState.STARTER && lastStarterCaptureEpoch != epoch) {
            if (avatarCaptureGate.get()) return
            lastStarterCaptureEpoch = epoch
            launchAvatarCapture("starter-$epoch") { captureStarter(epoch) }
            return
        }
        // 结算后不再采：结算界面没有战斗头像，采到会污染局内补充素材。
        if (phase == ProtocolSessionState.SETTLE) return
        // 局内：用 battle_usec（不依赖用户点球/phase）——用户未点球时也要采图。
        if (!battleSeen) return
        val key = "$epoch/$roundNo/$turn/$myActiveSlot/$enemyActiveSlot"
        if (key == lastBattleCaptureKey) return
        if (now - lastBattleCaptureAtMs < 3_000L) return
        if (avatarCaptureGate.get()) return
        lastBattleCaptureKey = key
        lastBattleCaptureAtMs = now
        launchAvatarCapture("battle-$key") { captureBattle(epoch) }
    }

    private fun launchAvatarCapture(label: String, block: suspend () -> Unit) {
        if (!avatarCaptureGate.compareAndSet(false, true)) {
            Log.d(TAG, "头像采集进行中，跳过 $label")
            return
        }
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                Log.w(TAG, "头像采集失败 $label: ${e.message}")
            } finally {
                avatarCaptureGate.set(false)
            }
        }
    }

    private suspend fun captureStarter(epoch: Long) {
        val contributor = runCatching { captureEntryPoint.sampleContributor() }.getOrNull() ?: return
        if (!contributor.isAvatarTruthEnabled()) {
            Log.i(TAG, "头像真值未开启（SERVER 目的地关闭），跳过首发采集")
            return
        }
        val recognition = runCatching { captureEntryPoint.recognitionService() }.getOrNull() ?: return
        // 0x3bc 只是**布防信号**：协议下发早于首发界面动画完成（历史 training_roi 出现过
        // 12 张纯色首发帧即此问题）。就绪门控三重判据，同时满足才落帧：
        // ① 整帧稳定：48x27 灰度签名两拍平均差 < 阈值（转场/头像滑入动画中差值大；
        //    倒计时数字这类小面积变化被整帧均值稀释）；
        // ② Pass1 场景确认 = starter_select（只在稳定帧上跑，省 OCR）；
        // ③ phase 仍是 STARTER（新 0x3bc / 进战斗 ⇒ 本轮作废）。
        // 超时放弃本局——残缺帧当真值比少一局更糟（L1-019）。
        val deadline = System.currentTimeMillis() + STARTER_READY_TIMEOUT_MS
        val startedAt = System.currentTimeMillis()
        var prevSig: FloatArray? = null
        var polls = 0
        while (
            System.currentTimeMillis() < deadline &&
                ProtocolSessionPhase.phase() == ProtocolSessionState.STARTER
        ) {
            polls++
            val bitmap = ProtocolAvatarTruthCapture.takeScreenshot() ?: run {
                Log.w(TAG, "首发截图为空（无障碍未开/超时），跳过 epoch=$epoch")
                return
            }
            try {
                val sig = ProtocolAvatarTruthCapture.frameSignature(bitmap)
                val stable = sig != null && prevSig != null &&
                    ProtocolAvatarTruthCapture.meanDiff(sig, prevSig) < FRAME_STABLE_MAX_DIFF
                prevSig = sig
                if (!stable) {
                    kotlinx.coroutines.delay(STARTER_POLL_INTERVAL_MS)
                    continue
                }
                val scene = runCatching {
                    recognition.recognizeSceneFromBitmap(bitmap, inBattle = false)
                }.getOrDefault("unknown")
                if (scene != "starter_select") {
                    Log.i(TAG, "首发采集稳定帧场景=$scene（第 $polls 拍），继续等首发界面")
                    kotlinx.coroutines.delay(STARTER_POLL_INTERVAL_MS)
                    continue
                }
                val result = recognition.captureStarterTruth(bitmap)
                if (result == null) {
                    // 终止性失败（roi_enabled=false / 无标定档加载器——12s 内不会自愈）：
                    // 立即放弃本局真值，不继续空轮询；残缺帧当真值比少一局更糟（L1-019）。
                    Log.w(TAG, "首发真值采集返回空（roi_enabled=false / 无标定档）⇒ 放弃 epoch=$epoch")
                } else {
                    Log.i(
                        TAG,
                        "首发头像就绪落帧 epoch=$epoch 第 $polls 拍/${System.currentTimeMillis() - startedAt}ms " +
                            "scene=${result.sceneType} tier=${result.tier} " +
                            "my=${result.myTeam.size} enemy=${result.enemyTeam.size}",
                    )
                }
                return
            } finally {
                bitmap.recycle()
            }
        }
        Log.w(
            TAG,
            "首发就绪门控未满足（$polls 拍/${System.currentTimeMillis() - startedAt}ms），跳过 epoch=$epoch",
        )
    }

    private suspend fun captureBattle(epoch: Long) {
        val contributor = runCatching { captureEntryPoint.sampleContributor() }.getOrNull() ?: return
        if (!contributor.isAvatarTruthEnabled()) return
        // 战斗帧到达与进场动画/面板切换可能有数百毫秒错位；等稳定再截。
        kotlinx.coroutines.delay(400L)
        val ok = ProtocolAvatarTruthCapture.captureBattle(this, enabled = true)
        Log.i(TAG, "局内头像采集 epoch=$epoch ok=$ok")
    }

    /**
     * ADR-246 D14：结算拍触发 PVP 记录上传（每局一次）。
     *
     * 实际实现效果：从阶段机取 `settleUsec`（`0x132c` 结算块 = 唯一结束事实），按
     * `epoch` 每局触发一次 `PvpRecordUploader.uploadSettledRecords(protocolSettleJson)`；
     * 上传器负责契约组装、持久化游标与失败重试。本函数不解协议、不判归属。
     */
    private fun maybeUploadPvpRecord(handle: FfiAndroidCapture) {
        val snapshot = ProtocolSessionPhase.state.value
        if (snapshot.settleUsec <= 0L) return
        val epoch = snapshot.epoch
        if (epoch == pvpRecordUploadEpoch) return
        pvpRecordUploadEpoch = epoch
        try {
            captureEntryPoint.pvpRecordUploader().uploadSettledRecords(handle.protocolSettleJson())
        } catch (t: Throwable) {
            Log.w(TAG, "PVP 记录上传触发失败（结算记录仍已落盘）: ${t.message}")
        }
    }

    /**
     * ADR-333 P2：结算拍触发对局回放事实上传（每局一次，与 [maybeUploadPvpRecord] 同闸）。
     *
     * 实际实现效果：收集器补末回合行 → FFI `buildReplayFactsJson`（单一实现，
     * `replay_facts/v1`）→ `POST battle-replay-facts`（幂等键 `(account_id, battle_id)`，
     * 401 刷新重试一次；失败只日志不影响结算主链）。
     * 空 battleId / 无可用回合 ⇒ 不上传（FFI 与收集器双重拦截，不造空记录，L1-019）。
     */
    private fun maybeUploadReplayFacts(
        lastTurn: Int,
        roundNo: Int,
        liveHp: List<ProtocolCaptureProbe.LiveHpRow>,
        myActiveSlot: Int,
        enemyActiveSlot: Int,
    ) {
        val snapshot = ProtocolSessionPhase.state.value
        if (snapshot.settleUsec <= 0L) return
        if (snapshot.epoch == replayFactsUploadEpoch) return
        replayFactsUploadEpoch = snapshot.epoch
        try {
            val battleId = ProtocolCaptureProbe.lastSettleBattleId().orEmpty()
            val factsJson = replayFactsCollector.buildFactsJsonOnSettle(
                battleId = battleId,
                lastTurn = lastTurn,
                roundNo = roundNo,
                liveHp = liveHp,
                myActiveSlot = myActiveSlot,
                enemyActiveSlot = enemyActiveSlot,
            ) ?: return
            captureEntryPoint.replayFactsUploader().uploadFacts(factsJson)
            Log.i(
                TAG,
                "回放事实已触发上传: epoch=${snapshot.epoch} rows=${replayFactsCollector.rowCount()} " +
                    "battle=${battleId.ifBlank { "-" }}",
            )
        } catch (t: Throwable) {
            Log.w(TAG, "回放事实上传触发失败（不影响结算）: ${t.message}")
        }
    }

    /**
     * ADR-333 P1：无感身份观测（协议 `0x0102` 档案 → `POST /player-identity/observe`）。
     *
     * 实际实现效果：每 [PLAYER_IDENTITY_PROBE_INTERVAL_MS] 最多触发一次；观测器自行读取
     * 精灵盒子快照的 `game{uid,name}`、去重、失败上限（3 次）。本函数不解协议、不判归属、
     * 不写任何界面；失败只日志（身份是旁路，不得影响采集/对局主链）。
     */
    private fun maybeObservePlayerIdentity() {
        val nowMs = System.currentTimeMillis()
        if (nowMs - lastPlayerIdentityProbeMs < PLAYER_IDENTITY_PROBE_INTERVAL_MS) return
        lastPlayerIdentityProbeMs = nowMs
        try {
            captureEntryPoint.playerIdentityObserver().observeFromPetBoxSnapshot()
        } catch (t: Throwable) {
            Log.w(TAG, "身份观测触发失败: ${t.message}")
        }
    }

    /**
     * 结算名单落盘（ADR-183 批7 最小步 · DBT-PROTO-023）。
     *
     * 实际实现效果：Rust 采集器每次结算都会在内存队列尾追加一条记录（有界 4 局），
     * 本函数按 `t_wall_usec` **增量**追加到 `filesDir/protocol_settle_roster.jsonl`：
     * - 同一记录只写一次（跨服务重启用「文件末条 t_wall」做游标，不会重复）；
     * - 文件有界（保留最近 [MAX_SETTLE_ROSTER_LINES] 局），不随对局数无界增长；
     * - **只记录不呈现**：任何面板/浮窗都不消费该文件（用户口径）。
     */
    private fun persistSettleRosterIfNew(json: String): Boolean {
        try {
            val array = JSONArray(json)
            if (array.length() == 0) return false
            val latest = array.optJSONObject(array.length() - 1) ?: return false
            // Rust t_wall_usec = 相对采集起点；换算成墙钟 micros 才能与 crop 的 epoch ms 配对。
            val relativeUsec = latest.optLong("t_wall_usec")
            val startWallMs = captureStartWallMs.takeIf { it > 0L } ?: System.currentTimeMillis()
            val settleWallUsec = startWallMs * 1_000L + relativeUsec
            if (settleWallUsec <= lastSettleWallUsec) return false
            // ADR-293：记录本局 battleId（统一对局记录与云端精确 join；新局边界清空）。
            runCatching {
                latest.optJSONObject("settle")?.optString("battleId")?.let {
                    ProtocolCaptureProbe.noteSettleBattleId(it)
                }
            }
            // ADR-302 D8：结算拍写**协议源**随机位（stats spec 顶层契约；每局 set-or-clear 防串局）。
            runCatching {
                val slots = com.loyshowdown.core.data.repository.PvpRandomSlots.statsSpecSlots(
                    latest.optJSONObject("init_slots"),
                )
                ProtocolCaptureProbe.noteMyRandomSlots(slots?.toString())
            }.onFailure { Log.w(TAG, "随机位统计快照失败（不影响结算落盘）: ${it.message}") }
            // ADR-302 D12：结算拍写**协议源**我方 stats 名单（黑号修复；随机位排除、全标签名）。
            runCatching {
                val names = com.loyshowdown.core.data.repository.SettleRosterStatsNames.myNames(
                    latest.optJSONArray("roster")?.toString(),
                )
                ProtocolCaptureProbe.noteMyRosterNames(names)
            }.onFailure { Log.w(TAG, "stats 名单快照失败（不影响结算落盘）: ${it.message}") }
            val prevWallUsec = lastSettleWallUsec
            val stored = JSONObject(latest.toString()).put("settle_wall_usec", settleWallUsec)
            val file = java.io.File(filesDir, SETTLE_ROSTER_FILE)
            file.appendText(stored.toString() + "\n")
            lastSettleWallUsec = settleWallUsec
            // 有界裁剪：超上限只保留最近 N 局（整文件重写，代价 = 单次 <100KB）
            val lines = file.readLines()
            if (lines.size > MAX_SETTLE_ROSTER_LINES) {
                file.writeText(lines.takeLast(MAX_SETTLE_ROSTER_LINES).joinToString("\n") + "\n")
            }
            // ADR-188 P0：把「上次结算..本次结算」墙钟窗口内的首发 crop 与本次 12 只名单配对。
            // 纯本地文件操作（无网络），失败不影响结算落盘；局内 crop 不进入。
            runCatching {
                AvatarTruthStore.joinSettle(filesDir, stored, prevWallUsec)
            }.onFailure { Log.w(TAG, "头像真值配对失败（不影响结算落盘）: ${it.message}") }
            // 结算后立即尝试上传（Activity 可能已回收；Service 自己兜底）。
            flushTruthUpload()
            Log.i(
                TAG,
                "结算名单已落盘: relativeUsec=$relativeUsec wallUsec=$settleWallUsec " +
                    "局数=${(latest.optJSONArray("roster")?.length() ?: 0)}",
            )
            // 返回 true 的唯一语义 = 「这是一次新的结算」。
            // 语料封存必须挂在这个返回值上：结算 JSON 在轮询里会一直非空，
            // 无条件调用会把同一局反复封存（2026-11-08 实机 60 秒内建了 60 个空局目录）。
            return true
        } catch (e: Exception) {
            // 落盘失败不影响采集（下次结算再试）；不静默——留日志可追。
            Log.w(TAG, "结算名单落盘失败: ${e.message}")
            return false
        }
    }

    /**
     * **开发者模式 · 协议采集导出**（仅 `harvest` 构建的 `HarvestReceiver` 调用；羁绊排行采集
     * 已迁出主应用，见 ADR-431）。
     *
     * 语义：把当前录制缓冲**封存并按 `battle_replay/v1` 格式**写到外部私有目录
     * `Android/data/<pkg>/files/harvest/<时间>_<label>.jsonl`，并写 `.meta.json`（帧数 / 是否截断）。
     * 与 [persistBattleReplay] 的区别：**不限对局、不做最短帧数过滤**——排行榜这类
     * 「非对局页面」的帧本来就是几十帧量级。
     *
     * 口径（L1-019）：`dropped > 0` 表示环形缓冲已截断，必须写进 meta 并回显。
     *
     * @return 写出的文件绝对路径；无采集 / 无帧 / 失败时返回 `ERR:<原因>`。
     */
    fun exportReplaySnapshot(label: String): String {
        val handle = capture ?: return "ERR:NO_CAPTURE"
        return try {
            handle.battleReplayCloseGame()
            // 顺序要紧：stats 必须在 take **之前**读——take 会清空封存槽，之后 dropped 恒 0。
            val stats = runCatching { JSONObject(handle.battleReplayStatsJson()) }.getOrNull()
            val jsonl = handle.battleReplayTakeArchiveJsonl()
            if (jsonl.isBlank()) return "ERR:NO_FRAMES"
            val frames = jsonl.lineSequence().count { it.isNotBlank() }
            val dropped = stats?.optLong("archived_dropped", 0L) ?: 0L
            val dir = java.io.File(getExternalFilesDir(null), "harvest")
            if (!dir.exists() && !dir.mkdirs()) return "ERR:NO_DIR"
            val stamp = java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US)
                .format(java.util.Date())
            val base = "${stamp}_${label.ifBlank { "auto" }}"
            val out = java.io.File(dir, "$base.jsonl")
            out.writeText(jsonl)
            java.io.File(dir, "$base.meta.json").writeText(
                JSONObject()
                    .put("schema", "harvest_replay/v1")
                    .put("label", label)
                    .put("frames", frames)
                    .put("dropped", dropped)
                    .put("captured_at", java.time.Instant.now().toString())
                    .toString()
            )
            Log.i(TAG, "协议采集导出: $base frames=$frames dropped=$dropped")
            out.absolutePath
        } catch (e: Exception) {
            Log.w(TAG, "协议采集导出失败: ${e.message}")
            "ERR:${e.message}"
        }
    }

    /**
     * 排行榜列表响应（`0x0492`）的**累计条数**（单调，不随导出复位）。
     *
     * 用途：「羁绊排行采集」的事件驱动节拍——点一格后轮询此值，+1 即代表服务端已回榜，
     * 再点下一格；超时未增即判「这一击没落上」。返回 -1 表示采集未就绪（不冒充 0）。
     */
    fun rankResponseCount(): Long {
        val handle = capture ?: return -1L
        return runCatching {
            JSONObject(handle.battleReplayStatsJson()).optLong("rank_responses", -1L)
        }.getOrDefault(-1L)
    }

    /**
     * 语料镜像（ADR-409 批，**仅 harvest 构建**）：内部 `battle_replay/<uid>/` 镜像到
     * `Android/data/<pkg>/files/battle_replay/<uid>/`，供 adb 直拉。
     *
     * 为什么需要：1.0.30 起发布版为 release 包（`run-as` 被拒），而 `persistBattleReplay`
     * 写的是**内部** filesDir ——双观战/语料采集在真机上取不到帧。harvest 构建
     * （debug 行为 + release 签名，可 -r 原位覆盖不丢登录态）是既有载体；
     * public 变体不含任何导出入口（与 `src/harvest` 的 HarvestReceiver 同口径）。
     *
     * 实际实现效果：逐局目录整目录拷贝 frames.jsonl/meta.json（覆盖写，幂等）；
     * 服务 onCreate 触发一次（补历史局）+ 每次 settle 落盘后触发（增量）。
     */
    private fun mirrorBattleReplayToExternal() {
        if (BuildConfig.BUILD_TYPE != "harvest") return
        runCatching {
            val base = java.io.File(filesDir, BATTLE_REPLAY_DIR)
            val games = base.listFiles { f -> f.isDirectory } ?: return
            if (games.isEmpty()) return
            val outRoot = java.io.File(getExternalFilesDir(null), BATTLE_REPLAY_DIR)
            var copied = 0
            for (game in games) {
                val out = java.io.File(outRoot, game.name)
                if (!out.exists() && !out.mkdirs()) continue
                for (name in listOf("frames.jsonl", "meta.json")) {
                    val src = java.io.File(game, name)
                    if (src.exists()) {
                        src.copyTo(java.io.File(out, name), overwrite = true)
                        copied++
                    }
                }
            }
            if (copied > 0) {
                Log.i(TAG, "语料已镜像到外部: $copied 文件 ⇒ ${outRoot.absolutePath}")
            }
        }.onFailure { Log.w(TAG, "语料镜像失败（不影响采集）: ${it.message}") }
    }

    /**
     * ADR-308 D7 + ADR-414 AD-4：把本局语料（`battle_replay/v1`）封存落盘。
     *
     * 实际实现效果：
     * - 触发 = 结算点（在 `persistSettleRosterIfNew` 之后），每局至多一次；
     * - 产出 = `<filesDir>/battle_replay/<uid>/{frames.jsonl, meta.json}`；
     * - `meta.json` 只写**可自证的事实**——帧数/丢帧数/起止时刻/回合覆盖数，以及
     *   **对局类型标签 `battle_mode` + `battle_view`**（ADR-414 AD-4，口径见 [BattleReplayMeta]）；
     *   `trust` 恒 `observed`，归属字段留空（归属由入库工具复核后写，采集端不猜，L1-019）；
     * - `redacted=false`：明文可能含账号/昵称，本函数**不做脱敏**，上传侧必须据此拒绝外发
     *   （ADR-308 D8）；
     * - 有界：最多保留 [MAX_BATTLE_REPLAY_GAMES] 局，超限按最旧删整局目录。
     *
     * @param settleJson 本拍 `protocolSettleJson()` 原文（供 `battle_mode` 取 `battleConfId`；
     *   调用方已取过一次，避免二次 FFI）
     * @param judgeMode 本局既有身份判定结果（`participate` / `spectate` / `unknown` / 空串），
     *   供 `battle_view`；**不在本函数重算**判定（L1-016，ADR-409 AD-2 view 单源）
     */
    private fun persistBattleReplay(
        handle: FfiAndroidCapture,
        turnsObserved: Int,
        settleJson: String = "",
        judgeMode: String = "",
    ) {
        try {
            handle.battleReplayCloseGame()
            // 顺序要紧：stats 必须在 take **之前**读——take 会把封存槽取空，
            // 之后再读 archived_dropped 恒 0，会把「已截断」伪装成完整语料（L1-019）。
            val stats = runCatching { JSONObject(handle.battleReplayStatsJson()) }.getOrNull()
            val jsonl = handle.battleReplayTakeArchiveJsonl()
            if (jsonl.isBlank()) return
            val dropped = stats?.optLong("archived_dropped", 0L) ?: 0L
            val lines = jsonl.lineSequence().filter { it.isNotBlank() }.toList()
            val frames = lines.size
            // 真对局的协议消息量级是数百~数千条；低于下限只可能是封存时机错了
            // （实测事故：同一结算被轮询反复封存 ⇒ 每局 1~5 帧）。不写盘但留日志（L1-019）。
            if (frames < MIN_BATTLE_REPLAY_FRAMES) {
                Log.w(
                    TAG,
                    "语料过短已跳过: frames=$frames (< $MIN_BATTLE_REPLAY_FRAMES)，疑似封存时机异常",
                )
                return
            }
            // `t_usec` 是**相对采集起点**的微秒 ⇒ 换算成墙钟，得到本局起止（不是采集起点）。
            val baseMs = captureStartWallMs.takeIf { it > 0L }
            val firstUsec = frameUsecOf(lines.first())
            val lastUsec = frameUsecOf(lines.last())
            val startedMs = baseMs?.let { it + (firstUsec ?: 0L) / 1_000L }
                ?: System.currentTimeMillis()
            val endedMs = baseMs?.let { it + (lastUsec ?: 0L) / 1_000L } ?: startedMs
            val uid = sha256Hex("$startedMs|$endedMs|$frames").take(32)
            val dir = java.io.File(java.io.File(filesDir, BATTLE_REPLAY_DIR), uid)
            if (!dir.exists() && !dir.mkdirs()) {
                Log.w(TAG, "语料落盘失败：目录创建失败 ${dir.absolutePath}")
                return
            }
            java.io.File(dir, "frames.jsonl").writeText(jsonl)

            // 丢帧 ⇒ C 级（截断）；Android VpnService 是全通道流 ⇒ 否则 A 级。
            val fidelity = if (dropped > 0L) "C" else "A"
            val meta = JSONObject()
                .put("schema", "battle_replay/v1")
                .put("game_uid", "sha256:$uid")
                .put("source", "real_match")
                .put("fidelity", fidelity)
                .put("trust", "observed")
                .put("holdout", false)
                .put("frames", frames)
                .put("dropped", dropped)
                // 长度维度的唯一来源（ADR-308 D5.1）；0 = 未观测到，不猜。
                .put("turns_observed", turnsObserved.coerceAtLeast(0))
                // ADR-414 AD-4 / ADR-409 AD-3：**对局类型二元标签**（谁看的、什么类型的局）。
                // 判据同 ADR-409 AD-2 `battle_kind`：mode = 结算块 battleConfId（缺 = unknown，
                // 不拿 realPvp/matched 冒充）；view = 既有身份判定结果（缺 = unknown）。
                // 近似债已在 BattleReplayMeta 注释里显性登记（DBT-PROTO-082：未知 id ⇒ pve）。
                .put("battle_mode", BattleReplayMeta.modeOfSettleJson(settleJson))
                .put("battle_view", BattleReplayMeta.viewOf(judgeMode))
                .put("started_at", java.time.Instant.ofEpochMilli(startedMs).toString())
                .put("redacted", false)
            // 引擎规则指纹本机拿不到（它是 battle-core 源码 hash，运行时无此概念）⇒
            // 不写该字段。覆盖矩阵会把 version 记成 unknown，这是如实的缺口，
            // 不是一个需要编造的字段（L1-019）。
            java.io.File(dir, "meta.json").writeText(meta.toString())

            pruneBattleReplayDirs()
            // harvest 构建：增量镜像到外部（public 变体内部早退）。
            mirrorBattleReplayToExternal()
            Log.i(
                TAG,
                "语料已落盘: uid=$uid frames=$frames dropped=$dropped fidelity=$fidelity " +
                    "mode=${meta.optString("battle_mode")} view=${meta.optString("battle_view")}",
            )
        } catch (e: Exception) {
            // 落盘失败不影响采集（下局再试）；不静默——留日志可追。
            Log.w(TAG, "语料落盘失败: ${e.message}")
        }
    }

    /** ADR-308 D7：只保留最近 [MAX_BATTLE_REPLAY_GAMES] 局（按目录修改时间）。 */    private fun pruneBattleReplayDirs() {
        runCatching {
            val root = java.io.File(filesDir, BATTLE_REPLAY_DIR)
            val dirs = root.listFiles { f -> f.isDirectory }
                ?.sortedByDescending { it.lastModified() }
                ?: return
            dirs.drop(MAX_BATTLE_REPLAY_GAMES).forEach { it.deleteRecursively() }
        }.onFailure { Log.w(TAG, "语料目录裁剪失败（不影响落盘）: ${it.message}") }
    }

    /** 从一行语料里取 `t_usec`（相对采集起点的微秒）；解析失败返回 null（不猜）。 */
    private fun frameUsecOf(line: String): Long? {
        val key = "\"t_usec\":"
        val idx = line.indexOf(key)
        if (idx < 0) return null
        var end = idx + key.length
        while (end < line.length && line[end].isDigit()) end++
        return line.substring(idx + key.length, end).toLongOrNull()
    }

    /** 短哈希（只作局标识，不作安全用途）。 */
    private fun sha256Hex(text: String): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        return digest.digest(text.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }

    /**
     * 启动恢复：上次结算已落盘但 crop 尚未配对（旧版相对钟/服务被杀导致）。
     *
     * 只用最后一条**带墙钟**的结算记录；`prev=0` 让 `joinSettle` 取窗口内最新 starter，
     * 不会把「当前局（晚于结算）的新 starter」配给上一局。失败只记日志，不影响采集。
     */
    private fun recoverLastSettleTruth() {
        try {
            val file = java.io.File(filesDir, SETTLE_ROSTER_FILE)
            if (!file.exists()) return
            val last = file.readLines().lastOrNull { it.isNotBlank() } ?: return
            val settle = JSONObject(last)
            if (settle.optLong("settle_wall_usec", 0L) <= 0L) return
            if (AvatarTruthStore.listPendingBatches(filesDir).isEmpty()) return
            val dir = AvatarTruthStore.joinSettle(filesDir, settle, 0L)
            Log.i(TAG, "启动恢复结算真值配对: ${dir?.name ?: "无匹配"}")
        } catch (e: Exception) {
            Log.w(TAG, "启动恢复结算真值配对失败（不影响采集）: ${e.message}")
        }
    }

    /**
     * 服务侧真值上传兜底：`flushAvatarTruth` 只走 SERVER、成功即删本地。
     *
     * 触发点：服务启动（恢复旧 truth）+ 每次结算配对后。失败保留目录，下一次触发重试。
     * 与 Activity 的周期 flush 共用 `SampleContributor.truthFlushing` 互斥，不会重复上传。
     */
    private fun flushTruthUpload() {
        if (truthUploadJob?.isActive == true) return
        truthUploadJob = scope.launch {
            try {
                val pending = AvatarTruthStore.listUnuploadedTruth(filesDir).size
                if (pending == 0) return@launch
                val contributor = captureEntryPoint.sampleContributor()
                Log.i(TAG, "头像真值上传: 开始 pending=$pending")
                // 打包/鉴权/网络任一环节卡住都不能无限占 Job；超时后周期重试。
                val ok = kotlinx.coroutines.withTimeoutOrNull(120_000L) {
                    contributor.flushAvatarTruth()
                }
                Log.i(
                    TAG,
                    "头像真值上传: 结束 ok=$ok" +
                        (if (ok == null) "（120s 超时，保留本地重试）" else ""),
                )
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "头像真值上传触发失败（保留本地重试）: ${e.message}")
            }
        }
    }

    /** 结算名单文件行数（自检用；文件不存在 = 0）。 */
    private fun settleRosterLineCount(): Int = try {
        val file = java.io.File(filesDir, SETTLE_ROSTER_FILE)
        if (file.exists()) file.readLines().count { it.isNotBlank() } else 0
    } catch (_: Exception) {
        0
    }

    /**
     * 读已落盘的最后一条**墙钟**结算时间戳（跨服务重启的增量游标；无文件/旧格式 = 0）。
     *
     * 旧格式只有相对 `t_wall_usec`，不能当跨进程游标；返回 0 让下一次结算重新建立
     * 墙钟基准（旧 pending crop 会在配对后按窗口清理）。
     */
    private fun lastPersistedSettleWallUsec(): Long = try {
        val file = java.io.File(filesDir, SETTLE_ROSTER_FILE)
        if (!file.exists()) {
            0L
        } else {
            file.readLines().lastOrNull()
                ?.let { JSONObject(it).optLong("settle_wall_usec", 0L) }
                ?: 0L
        }
    } catch (_: Exception) {
        0L
    }

    /**
     * 系统级 VPN 锁定提示（Android「始终开启 VPN + 阻止无 VPN 连接」）。
     *
     * 这是唯一能阻止应用把 socket 绑到物理网络/其它网络的系统机制；App 不能静默开启。
     * 未开启时不阻塞探针（IPv6 双栈 + 按包名接管已覆盖大部分场景），只给可操作提示。
     */
    private fun vpnLockdownHint(): String? = try {
        val cr = contentResolver
        val alwaysOnApp = android.provider.Settings.Secure.getString(
            cr,
            "always_on_vpn_app",
        )
        val lockdown = android.provider.Settings.Secure.getInt(
            cr,
            "always_on_vpn_lockdown",
            0,
        ) == 1
        val self = packageName
        if (alwaysOnApp == self && lockdown) {
            "系统VPN锁定：已开启（游戏无法绕过）"
        } else {
            "⚠ 系统VPN未锁定：设置→VPN→始终开启+阻止无VPN连接（防游戏绑物理网络/加速器）"
        }
    } catch (_: Exception) {
        null
    }

    /** 底层网络 IPv4（**仅日志诊断**；方向锚是 TUN 地址 10.10.0.2，见 ADR-181 AD-4 v1.1）。 */
    private fun activeIpv4(): ByteArray? {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return null
        val network = manager.activeNetwork ?: return null
        val properties = manager.getLinkProperties(network) ?: return null
        return properties.linkAddresses
            .map { it.address }
            .filterIsInstance<Inet4Address>()
            .firstOrNull { !it.isLoopbackAddress && !it.isLinkLocalAddress }
            ?.address
    }

    private fun startForegroundCompat() {
        // 2026-10-26：前台通知即「通知栏卡片」开启态；与关闭态普通通知复用同一套 RemoteViews。
        AssistantNotificationCardRenderer.ensureChannel(this)
        AssistantNotificationCardRenderer.cancelOffCard(this)
        val notification = AssistantNotificationCardRenderer.buildOnCard(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }
}

/**
 * 探针状态（设置页 ↔ Service 的单一通道）。
 *
 * [PENDING] 探针转正式功能时改为 Hilt 注入的仓库（当前用单例避免为一个实验开关扩散 DI）。
 */
object ProtocolCaptureProbe {

    /**
     * ADR-293：最近一局 `0x132c` 结算的 `battleId`（十进制字符串）。
     *
     * 用途 = 本机对局记录与云端记录**精确合并**（同一局不在统一列表里出现两次）。
     * 生命周期 = 结算帧写入、**新局 0x3bc 边界清空**（不做时间窗判断——CORR-BATTLE-051）；
     * 未拿到（旧壳/非协议局）为 null，调用方如实缺省（L1-019）。
     */
    @Volatile
    private var lastSettleBattleIdValue: String? = null

    fun lastSettleBattleId(): String? = lastSettleBattleIdValue

    /**
     * ADR-302 D8：最近一局**协议源**我方随机位（stats spec 顶层 `random_slots` 契约 JSON）。
     *
     * 数据源 = `0x1316` init slots（[com.loyshowdown.core.data.repository.PvpRandomSlots.statsSpecSlots]，
     * 判据 `petType==3` / `confId==20000000`）；结算拍写入、**新局 0x3bc 边界清空**
     * （与 [lastSettleBattleIdValue] 同生命周期）。视觉 `RandomSlotRecord` 零权级（L1-020），
     * 禁止进入统计链。null = 本局无随机位 / 旧壳无 0x1316（调用方如实缺省，L1-019）。
     */
    @Volatile
    private var lastMyRandomSlotsValue: String? = null

    fun myRandomSlotsJson(): String? = lastMyRandomSlotsValue

    fun noteMyRandomSlots(json: String?) {
        lastMyRandomSlotsValue = json?.takeIf { it.isNotBlank() }
    }

    fun clearMyRandomSlots() {
        lastMyRandomSlotsValue = null
    }

    /**
     * ADR-302 D12：最近一局**协议源**我方 stats 名单（settle roster → 全标签名「物种名（形态名）」，
     * 随机位排除——由 [com.loyshowdown.core.data.repository.SettleRosterStatsNames] 纯函数构建）。
     *
     * 修复黑号：悬浮助手 stats 上传此前不带 `my_team_spec_json` 被服务端白名单整条拒收
     * （Android 悬浮统计从未进入 uploaded 数据集）；本名单经 `BattleRecordData.myPetNames` →
     * `buildSpecOrNames` 名字兜底路径构成最小 spec。生命周期 = 结算拍写入、新局 0x3bc
     * 边界清空（与 [lastSettleBattleIdValue] 同拍）。
     */
    @Volatile
    private var lastMyRosterNamesValue: List<String>? = null

    fun myRosterNames(): List<String> = lastMyRosterNamesValue ?: emptyList()

    fun noteMyRosterNames(names: List<String>?) {
        lastMyRosterNamesValue = names?.takeIf { it.isNotEmpty() }
    }

    fun clearMyRosterNames() {
        lastMyRosterNamesValue = null
    }

    /**
     * ADR-313 P1：双方**当前出战**血脉系别（`0x131a` creature `f47` → 元素英文名）。
     *
     * 契约：`{"my":"fire"|null,"enemy":"ice"|null}`；生命周期 = 心跳拍写入、新局边界清空。
     * ⚠ 可观测 ≠ 可呈现（D5）：`enemy` 只允许进统计/语料与排除判定，**禁止上屏**。
     */
    @Volatile
    private var activeBloodValue: String? = null

    fun activeBloodJson(): String? = activeBloodValue

    /**
     * 最近一次**战斗帧**处理时刻（墙钟毫秒；ADR-411 M1b 用）。
     *
     * 用途：观战导航的「**真进对局**」判据必须走协议，不用 OCR（用户 2026-11-26 口径）：
     * 确认「传送并观战」后若协议侧仍在持续收到战斗帧，即证明客户端真的进了对局。
     * 判据口径 = `now - lastBattleFrameAtMs() < 15s`（见 collect 服务 [protocolBattleActive]）。
     */
    @Volatile
    private var lastBattleFrameAtMsValue: Long = 0L

    fun noteBattleFrameSeen() {
        lastBattleFrameAtMsValue = System.currentTimeMillis()
    }

    /**
     * ADR-411 M1c：当前局**对手 uin**（`side_calibration.enemy_player_id`）。
     *
     * ADR-476 起由 FFI 在 `0x1316` 直接落校准（`f6.6.1.1`；对手恒为另一侧，观战/参战同义），
     * 局中即有。双端联动里 A 端（主视角）把它转成 `STATE OPPONENT uin=…` 回执，编排器据此
     * 命令 B 端（副视角）传送观战对手。0 = 本局尚未解析出（如实缺省，L1-019）。
     */
    @Volatile
    private var enemyPlayerIdValue: Long = 0L

    fun noteEnemyPlayerId(uin: Long) {
        enemyPlayerIdValue = uin
    }

    fun enemyPlayerId(): Long = enemyPlayerIdValue

    fun lastBattleFrameAtMs(): Long = lastBattleFrameAtMsValue

    fun noteActiveBlood(json: String?) {
        activeBloodValue = json?.takeIf { it.isNotBlank() && it != "null" }
    }

    fun clearActiveBlood() {
        activeBloodValue = null
    }

    /**
     * ADR-405 D6：我方队伍共鸣魔法（`0x132c f35` → `skill_id`）。
     *
     * 用途 = 引擎播种的**协议回退源**：未导入队伍时 `resolvedMyTeam.resonanceMagic` 为空，
     * 引擎 `has_resonance_magic()` 恒 false ⇒ 合法动作里永远没有愿力冲击
     * （Windows 2026-11-04 同款修复，Android 侧补齐）。
     * 生命周期 = 心跳拍写入、新局边界清空；null = 本局未观测（不猜）。
     */
    @Volatile
    private var resonanceSkillIdValue: Int? = null

    fun resonanceSkillId(): Int? = resonanceSkillIdValue

    /** 协议共鸣魔法名（`bySkillId` 表外 ⇒ null；调用方如实缺省）。 */
    fun resonanceMagicName(): String? =
        com.loyshowdown.core.data.model.ResonanceMagics.bySkillId(resonanceSkillIdValue)?.name

    fun noteResonanceSkillId(skillId: Int?) {
        resonanceSkillIdValue = skillId?.takeIf { it > 0 }
    }

    fun clearResonanceSkillId() {
        resonanceSkillIdValue = null
    }

    /**
     * ADR-405 D6：creature 全量 JSON（`{lineup,round}`；血脉/性格/种子/六维/技能池/动态回合态）。
     *
     * 用途 = 浮窗/调试读面与上传原料兜底；**不扩 UniFFI record**（避免绑定与 `.so` 同批重生成）。
     * 生命周期 = 心跳拍写入、新局边界清空。
     */
    @Volatile
    private var creatureFullValue: String? = null

    fun creatureFullJson(): String? = creatureFullValue

    fun noteCreatureFull(json: String?) {
        creatureFullValue = json?.takeIf { it.isNotBlank() && it != "null" }
    }

    fun clearCreatureFull() {
        creatureFullValue = null
    }

    /**
     * ADR-295：精灵盒子快照提供者（Service 启动时安装，停止时卸载）。
     *
     * 为什么不塞进 [State]：快照通常是几十~几百 KB 的文档，放进 1Hz 心跳状态会
     * 每拍序列化一次；这里改成**按需拉取**（打开盒子页时一次）。
     */
    @Volatile
    private var petBoxProvider: (() -> String)? = null

    fun installPetBoxProvider(provider: (() -> String)?) {
        petBoxProvider = provider
    }

    /** 精灵盒子快照 JSON；空串 = 采集未运行或本进程还没采到（调用方据此显示空态）。 */
    fun petBoxJson(): String = runCatching { petBoxProvider?.invoke().orEmpty() }.getOrDefault("")

    /**
     * B56 / ADR-333 D1：我方**协议昵称**（`0x0102` player.profile → PetBoxSnapshot `game.name`）。
     *
     * 实际实现效果：按需拉取一次快照取 `game.name`（协议档案没采到时 Rust 侧该键为 null）；
     * 空 / 缺失 / 解析失败 ⇒ null（不猜，L1-019）。协议昵称是「我方」显示名的**首选源**
     * （D1：协议唯一来源），OCR 名只作本机展示兜底（L1-020）。纯 Kotlin 消费既有
     * `protocolPetBoxJson` FFI 导出——不重建 `.so`、不新增 FFI 面。
     */
    fun ownNickname(): String? = ownNicknameFromPetBoxJson(petBoxJson())

    /** [ownNickname] 的纯解析函数（JVM 单测直接喂 JSON，不依赖 provider 安装）。 */
    fun ownNicknameFromPetBoxJson(snapshotJson: String): String? {
        if (snapshotJson.isBlank()) return null
        return runCatching {
            JSONObject(snapshotJson)
                .optJSONObject("game")
                ?.optString("name", "")
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
        }.getOrNull()
    }

    /** 清空精灵盒子累积器（重采前调用；由 Service 安装）。 */
    @Volatile
    private var petBoxResetProvider: (() -> Unit)? = null

    fun installPetBoxResetProvider(provider: (() -> Unit)?) {
        petBoxResetProvider = provider
    }

    fun resetPetBox() {
        runCatching { petBoxResetProvider?.invoke() }
    }

    fun noteSettleBattleId(battleId: String?) {
        val trimmed = battleId?.trim().orEmpty()
        if (trimmed.isNotEmpty()) lastSettleBattleIdValue = trimmed
    }

    fun clearSettleBattleId() {
        lastSettleBattleIdValue = null
    }

    /** 协议 `0x132c` 名单条目（身份层：物种/形态来自 confId 解析）。 */
    data class RosterRow(
        val side: String,
        val slot: Int,
        /** 簇 id（0x1324 dead_info / 换人 from/to 同体系，用于名字映射）。 */
        val clusterId: Long,
        val name: String,
        val form: String,
        /** 协议属性（confId→图鉴；主属性在前）。 */
        val types: List<String>,
        val hp: Int,
        val hpMax: Int,
        val state: Int,
    )

    /** 协议 `0x131a` 技能池条目（真实携带技能）。 */
    data class SkillPoolRow(
        val slot: Int,
        val side: String,
        val name: String,
        val equippedIds: List<Int>,
        val equippedNames: List<String>,
    )

    /** 协议实时血能真值（只含已有观测的槽；hp/energy 至少一个非空）。 */
    data class LiveHpRow(
        val slot: Int,
        val side: String,
        val name: String,
        val hp: Int?,
        val hpMax: Int,
        val energy: Int?,
        /** ADR-338：当前有效等级（`0x131a state.f91`；null = 未观测/roster 联表缺席）。 */
        val level: Int? = null,
    )

    /** 回合动态的一行（`index` = Rust 侧显示下标；`text` = 快照回填的显示文案）。 */
    data class RoundRowUi(
        val index: Int,
        val text: String,
        /** 行类型：cast / switch / damage / death / note / magic。 */
        val kind: String = "",
        /** 特性行 = trait；阵亡强换 = forced。 */
        val special: String? = null,
        /** 技能/特性 id（跨局展示修正键；仅 cast 行有值）。 */
        val skillId: Long? = null,
        /** 协议解析名（可能已被跨局修正；跨局编辑预填用）。 */
        val skillName: String? = null,
        /** 协议 describe（跨局修正后的显示名；预填兜底）。 */
        val describe: String? = null,
        /** 协议施放时刻（µs epoch；ADR-211 证据按此时刻取近）。 */
        val tWallUsec: Long = 0L,
        /** 该行推入时刻冻结的横幅证据（ADR-211；仅 cast 行，无证据为 null）。 */
        val bannerEvidence: BannerEvidenceRing.Evidence? = null,
        /** 受击侧（`my`/`enemy`；B6 结构化字段——阵亡补位窗口按此判定，不解析文案）。 */
        val targetSide: String = "",
        /** 受击簇（0 = 行未携带；侧别判定缺证据时的 roster 回退键）。 */
        val targetCluster: Long = 0L,
    )

    /** 一个回合的展示分组（ADR-187 G3；`current=true` = 本回合尚未收束）。 */
    data class RoundUi(val round: Int, val rows: List<RoundRowUi>, val current: Boolean) {
        /** 兼容旧消费面（纯文案）。 */
        val lines: List<String> get() = rows.map { it.text }
    }

    /** 生效效果条目（协议 et=2 账；层数未解析 = 恒 1，DBT-PROTO-026）。 */
    data class EffectRow(
        val clusterId: Long,
        val effectId: Long,
        val name: String,
        val stacks: Int,
        /** 归属侧（`my`/`enemy`；Rust 侧别阶梯给出，roster 缺席也可得）。 */
        val side: String = "",
        /** 归属槽位 1..6（0 = 未解出）。 */
        val slot: Int = 0,
    )

    /**
     * ADR-198：协议 buff 条目（层数 / 剩余回合 / 分类 / 隐藏**全部来自帧**）。
     *
     * `category` = 协议 `buff_type` 映射：`stat_buff`(1 能力等级) / `debuff`(2) /
     * `buff`(3) / `mark`(4 印记·场地) / `special_stack`(5) / `unknown`。
     * 分类不做名称启发（实机 36/36 与配置 `type` 一致）。
     */
    data class BuffRow(
        val clusterId: Long,
        val buffId: Long,
        val name: String,
        val category: String,
        val stacks: Int,
        /** 剩余回合（0 = 协议未携带）。 */
        val leftRound: Int = 0,
        /** 协议声明「不对外展示」的隐藏位。 */
        val hidden: Boolean = false,
        /**
         * ADR-255 D3：**是否上屏**（Rust `buff_state::is_displayable_status` 单源判定）。
         * false = 元素印记 / 免疫 / 内部跟踪器等噪音条目——整条丢弃，不做「看起来正确」的占位。
         */
        val displayable: Boolean = true,
        /**
         * ADR-255 D3：层数语义——`stat_level`（能力等级族，`±N` 净层数差）/
         * `stack`（其余，`×N` 层数）。
         */
        val displayStyle: String = "stack",
    )

    /** ADR-198：一只精灵的协议状态（簇 id 为键；特性名由 Rust 查表给出）。 */
    data class BuffPetRow(
        val clusterId: Long,
        val traitId: Long = 0L,
        val traitName: String = "",
        val buffs: List<BuffRow> = emptyList(),
    )

    data class State(
        val running: Boolean = false,
        val lines: List<String> = emptyList(),
        val error: String? = null,
        /** 协议回合计数值（ADR-094 收束计数；-1 = 未就绪）。 */
        val roundNo: Int = -1,
        /** 生效效果（et=2 增删账；簇 → 效果）。 */
        val effects: List<EffectRow> = emptyList(),
        /**
         * ADR-198：协议 buff 状态账（快照 + 增量 + 特性）——**协议 = 真值**。
         * 与 [effects] 的关系：本账带层数 / 剩余回合 / 分类 / 隐藏，且以全量快照为准；
         * [effects] 为 et=2 精简账（层数恒 1），仅作兜底。
         */
        val buffPets: List<BuffPetRow> = emptyList(),
        /** ADR-429 批2：天气真值（账本 weather 块的引擎键；空 = 本局未观测）。 */
        val weatherKey: String = "",
        /** 天气到期回合（协议 expireRound；-1 = 账本未带）。 */
        val weatherExpireRound: Long = -1L,
        /** creature 形态级名单（0x1316/0x131a；按槽序名字，名单链第二优先级）。 */
        val creatureMy: List<String> = emptyList(),
        val creatureEnemy: List<String> = emptyList(),
        /**
         * ADR-255 D1：每只宠自己的携带技能 id（协议 `state.f12`，仅 `is_equipped`、pos 序）。
         * 与 [creatureMy]/[creatureEnemy] **下标对齐**；空 = 帧内无该字段 ⇒ 回落技能池推断。
         */
        val creatureCarriedMy: List<List<Int>> = emptyList(),
        val creatureCarriedEnemy: List<List<Int>> = emptyList(),
        /** 协议回合号（0 = 未到）。 */
        val turn: Int = 0,
        /** 对局纪元（0 = 尚无对局；新局边界 +1，来自 Rust 采集器；ADR-183 批1）。 */
        val epoch: Long = 0L,
        /** 协议名单（0x1316 原样名，空格分隔）。 */
        val myLineup: String = "",
        val enemyLineup: String = "",
        /** 对手昵称（0x3bc `f1.f2.f3`；空 = 未获得，不猜）。 */
        val opponentNickname: String = "",
        /** 协议出战位（0x131a `on_field` → roster 槽位；0 = 未观测）。 */
        val myActiveSlot: Int = 0,
        val enemyActiveSlot: Int = 0,
        /** 协议动作行（旧平铺口径，最近 12 条；回合分组见 [protocolRounds]）。 */
        val protocolActions: List<String> = emptyList(),
        /**
         * 动作行**原始 JSON**（ADR-267）：显示行是纯文案，信念观测需要结构化字段
         * （actor_cluster / target_cluster / damage / skill_name）。只读透传，不改语义。
         */
        val protocolActionsRaw: String = "",
        /** 按回合分组的动作（ADR-187 G3；已收束回合 + 本回合；文案 = 快照回填）。 */
        val protocolRounds: List<RoundUi> = emptyList(),
        /**
         * 回合动态**原始 JSON**（ADR-351 P3 B6）：`protocol_rounds_json` 原样透传，
         * 装配点零改写直塞 `PanelInput.rounds`（行字段与 Rust `RoundRowFact` 逐字同名）。
         */
        val protocolRoundsRaw: String = "",
        /**
         * 簇→名表（ADR-351 P3 B6）：Rust 单源 `cluster_names`（roster > 0x3bc 段槽数学 >
         * creature）；回合动态名字回退链的输入之一。
         */
        val clusterNames: Map<Long, String> = emptyMap(),
        /** 协议身份层名单（0x132c；物种/形态/HP，按槽位排序）。 */
        val myRoster: List<RosterRow> = emptyList(),
        val enemyRoster: List<RosterRow> = emptyList(),
        /** 协议真实技能池（0x131a；按槽位）。 */
        val skillPools: List<SkillPoolRow> = emptyList(),
        /** 实时 HP 真值（0x1324 et=4；只含有观测的槽）。 */
        val liveHp: List<LiveHpRow> = emptyList(),
        /**
         * 采集停滞（TUN 计数 ≥30s 不增）：游戏流量没进 VPN——典型原因 = 游戏把对战
         * socket 绑定到物理网络绕过 VPN，或 MIUI 网络加速双通道。此时一切「没数据」
         * 的表象（无名单/无回合/IDLE）都不是解析问题（2026-10-23 实机定案）。
         */
        val captureStalled: Boolean = false,
        /**
         * ADR-288 §八 / B44：**PVE 野怪卡快照**（跨端同契约 JSON）。
         *
         * `{"current":[...],"previous":[...]}`；空串 = 尚未采到；两个数组都空 = 本局
         * 没有野怪（PVP）。数据源 = `0x131a` 数据提取区的 `extract_wild_units`（与桌面同一
         * 函数）；新局边界清空。**本层只保证事实可取**，卡片渲染在 L4。
         */
        val wildJson: String = "",
        /**
         * **本局内发生过网络切换**（Wi-Fi ↔ 移动数据等）。
         *
         * 语义（L1-019）：游戏与服务器之间的长连接已随切换重建，本局的协议流**大概率
         * 已经中断**——这是平台事实，不是解析问题。与 [captureStalled] 的区别：
         * 后者是「30s 无游戏数据」的现象，本字段给的是**原因**，引导文案因此不同
         * （重开网络救不了本局，必须重开游戏）。
         *
         * 只在「切换发生在当前对局内」为 true：开局前切换不影响本局，不误报。
         */
        val networkChanged: Boolean = false,
        /**
         * 「游戏连接早于探针」疑似（2026-10-24 两局零 0x3bc 定案）：探针运行 >90s、
         * 有流量（>3000 包）、但 epoch 仍为 0（一帧名单都没见）⇒ 游戏的长连接建于
         * 探针之前，VpnService 接管不到（平台约束；Windows 内核流量采集无此问题）。
         */
        val connectionsPredateProbe: Boolean = false,
        /**
         * 探针运行 ≥90s 但 TUN 累计包数仍为 0：连游戏流量都没进 VPN（游戏未开 /
         * 系统把流量交给其它 VPN / 权限被撤销）。与 [captureStalled] 分开，引导文案不同。
         */
        val noTraffic: Boolean = false,
        /** 协议静默：对局阶段 TUN 有流量但 ≥30s 无新协议动作/回合。 */
        val protocolSilent: Boolean = false,
        val protocolSilentSeconds: Int = 0,
        /**
         * 本机账号 player_id（协议身份锚；跨局持久——账号级稳定值，见
         * `ProtocolIdentityStore`）。0 = 未知。
         */
        val myPlayerId: Long = 0L,
        /** 我方簇段基（1 / 401；0 = 未知）。决定 `0x1324` 施放簇的敌我归属。 */
        val myClusterBase: Long = 0L,
        /** 身份判定来源（roster / declared / pool / persisted / heuristic；诊断用）。 */
        val identityRule: String = "",
        /**
         * ADR-225 AD-1：本局身份判定模式（`participate` / `spectate` / `unknown`；空串 = 未判定）。
         *
         * 判定在 Rust（锚点 × roster，与 Windows 同一实现）；**`unknown` 是二义态不是观战**，
         * 消费方按 ADR-221 显示口径如实降级，禁止当作 spectate 关功能或写统计。
         */
        val viewMode: String = "",
        /**
         * 手动模式覆盖（ADR-268）：`null` = 自动判定；`participate` / `spectate` = 用户钉住。
         *
         * 语义对齐 Windows `viewModeOverride`（OverlayRoot:1348）：判据不可能 100%，
         * 用户一锤定音；**随新局失效**（Windows `resetViewModeForNewBattle` 同义）。
         */
        val viewModeOverride: String? = null,
        /**
         * ADR-414 AD-3：本局是否命中 `0x3bc` 首发帧（**参与正证**；来自 session `starter_usec`）。
         *
         * 语义 = 「本局收到过首发名单帧」。观战流没有 `0x3bc`（ADR-409 AD-1 实测
         * `0x3bc命中=0`），故它是纯正的参与证据；Rust 每局边界把它复位（epoch 推进即清零）。
         * 只供显示层 [com.loyshowdown.app.overlay.BattleViewModeMachine] 判定，**不是真值字段**
         * （不写任何游戏数据，L1-020 无关；也不是新的判权来源）。
         */
        /**
         * 采集**会话**标识（采集起点墙钟毫秒；0 = 未启动）。
         *
         * ADR-414 AD-3（R-03 真 bug 修复）：VpnService 重启后 `epoch` 从 1 重计，仅按 epoch
         * 复位会把上一会话单局的 participate 粘滞带进新会话的观战局。显示层以本字段 +
         * `epoch` 作记忆键（[com.loyshowdown.app.overlay.BattleViewModeMachine]）。
         */
        val sessionStartMs: Long = 0L,
        val starterSeen: Boolean = false,
        /**
         * ADR-414 AD-3：本局是否命中 `0x130b` 锁招帧（**参与正证**；本局 latch、换局复位）。
         *
         * 来源 = session `declared_buf`（Rust `my_declared_skills` 条数，0x130b 技能选择累积；
         * 内部保留 60s 窗口）⇒ 一旦 >0 即 latch 为 true，本局不再回落——参战方长时间思考
         * （>60s 未锁招）不会把证据抹掉。观战流没有本机 c2s `0x130b`（不是参战方）。
         */
        val lockInSeen: Boolean = false,
        /**
         * 面板呈现真值（`panel_snapshot/v1` JSON，P2.3）。
         *
         * 由 [PanelTruthAdapter] 把本帧事实折算后交 Rust `panel_snapshot_json()` 产出；
         * **展示层只允许渲染它**，禁止再自行合并协议/引擎/OCR 多源（L1-016）。
         */
        val panelSnapshotJson: String = "",
        /** ★ ADR-423 D1：伤害账 JSON（`DamageLedger::to_json` = `{total,rows,latest}`）。 */
        val damageLedgerJson: String = "",
        /** ★ ADR-423 D2：能力矩阵 JSON（`CapabilityMatrix::to_json`）。 */
        val capabilityJson: String = "",
        /**
         * **通道健康快照（ADR-306 W1）**：`protocol_wire::capture_health` 的三态 + 原因码
         * （JSON）。判定在 Rust 单点（与 Windows 同一份实现），本字段只做透传。
         *
         * 消费纪律：`dead` 态下禁止渲染「对账：无差异」这类平凡真；`degraded` 必须标注。
         */
        val channelHealthJson: String = "",
    )

    /**
     * 人工修正宿主钩子（服务启动时注入；ADR-187 G20）。
     * 入参 `(epoch, round, index, op, text)`，`round=0` = 本回合；返回是否已应用。
     * **suspend**：FFI 调用会与采集线程抢同一把锁，必须在 IO 线程执行（L2-017）。
     */
    @Volatile
    var roundEditor: (suspend (Long, Long, Int, String, String?) -> Boolean)? = null

    /** 应用一次行修正（删除/上移/下移/改文案）；未注入直接返回 false。 */
    suspend fun applyRoundEdit(
        epoch: Long,
        round: Long,
        index: Int,
        op: String,
        text: String? = null,
    ): Boolean = roundEditor?.invoke(epoch, round, index, op, text) ?: false

    /**
     * **跨局展示修正**钩子（ADR-189 / ADR-211）：只改本机显示名，校验在 Rust 侧。
     * 返回**状态文案**：成功以「已」开头（含 tier 结果），失败为拒绝原因。
     */
    @Volatile
    var skillNameCorrector: (suspend (Long, String, String) -> String)? = null

    /** 清除一条跨局展示修正；返回是否确有条目被清除。 */
    @Volatile
    var skillNameCorrectionClearer: (suspend (Long) -> Boolean)? = null

    /**
     * 保存跨局展示修正（ADR-211）。`evidenceJson` = 该行冻结的横幅原文
     * `{"tail":…,"raw":…,"observedAt":…}`；无证据传空串 ⇒ tier=manual（仅本机显示）。
     */
    /**
     * 技能名候选上报出口（2026-11-04，CORR-BATTLE-051 ①）。
     *
     * 本机修正成功后调用一次；实现方（MainActivity）负责鉴权与网络。
     * 失败静默（改名本身已在本机生效，上报只是「让别人也自愈」的尽力而为）。
     */
    @Volatile
    var skillNameCandidateUploader: (suspend (skillId: Long, name: String, evidenceJson: String) -> Unit)? = null

    suspend fun applySkillNameCorrection(
        skillId: Long,
        name: String,
        evidenceJson: String = "",
    ): String {
        val status = skillNameCorrector?.invoke(skillId, name, evidenceJson) ?: "探针未运行"
        // 只有「证据校验通过」才会上传（未验证的改名仍是本机语义，上传会把猜测扩散给全体，
        // 违反 L1-019）。文案由 corrector 返回，前缀匹配保持单点。
        if (status.startsWith("已保存（证据校验通过")) {
            runCatching { skillNameCandidateUploader?.invoke(skillId, name, evidenceJson) }
        }
        return status
    }

    suspend fun clearSkillNameCorrection(skillId: Long): Boolean =
        skillNameCorrectionClearer?.invoke(skillId) ?: false

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    // ── 手动模式覆盖（自动判定的逃生门；ADR-268 原口径）────────────────────
    //
    // ADR-414 AD-3 三砍③（2026-11-26）：**面板内的人工锁定/仲裁入口已移除**（改由显示层
    // `BattleViewModeMachine` 稳定自动识别）。本单源保留：诊断/取证侧若要人工钉住模式，
    // 仍从这里写（下一拍 `viewMode` 即按覆盖值下发），不在面板标题条恢复仲裁 UI。

    /**
     * `null` = 自动；`participate` = 我在打这局；`spectate` = 我在看这局。
     *
     * 只影响「谁是主控」的语义面（侧别措辞、观战简化面板、账本上传闸），
     * **不改任何协议真值**；随新局边界清空（对齐 Windows `resetViewModeForNewBattle`）。
     */
    /**
     * **对局场景提示喂送器**（ADR-306 W1）：服务启动时注入 `handle.captureHealthScene`。
     *
     * 输入是**平台信号**（识别侧 detectedBattle），只用于「该不该报警」（L1-020 零权级：
     * 不写任何游戏字段）。未注入 ⇒ 不喂，通道健康退化为「无场景 ⇒ 不判死」（诚实：没有证据）。
     */
    @Volatile
    var sceneFeeder: ((Boolean) -> Unit)? = null

    /** 喂一次对局场景提示（识别侧完成一轮时调用；`true` = 首发/对战/结算场景）。 */
    fun feedBattleScene(inBattle: Boolean) {
        runCatching { sceneFeeder?.invoke(inBattle) }
    }

    @Volatile
    private var viewModeOverrideValue: String? = null

    fun viewModeOverride(): String? = viewModeOverrideValue

    /** 设置/清除手动模式；非法值一律视为「自动」。 */
    fun setViewModeOverride(mode: String?) {
        val normalized = when (mode) {
            "participate", "spectate" -> mode
            else -> null
        }
        viewModeOverrideValue = normalized
        android.util.Log.i(
            "LoyProtocolCapture",
            "[OVW#MODE] 手动模式 → ${normalized ?: "自动"}（下一拍生效）",
        )
    }

    internal fun publish(
        running: Boolean,
        lines: List<String>,
        error: String?,
        turn: Int = 0,
        damageLedgerJson: String = "",
        capabilityJson: String = "",
        roundNo: Int = -1,
        creatureMy: List<String> = emptyList(),
        creatureEnemy: List<String> = emptyList(),
        /** ADR-255 D1：每只宠自己的携带技能 id（与 creature 列表下标对齐）。 */
        creatureCarriedMy: List<List<Int>> = emptyList(),
        creatureCarriedEnemy: List<List<Int>> = emptyList(),
        effects: List<EffectRow> = emptyList(),
        /** ADR-198：协议 buff 状态账（Rust `protocol_buffs_json` 解析结果）。 */
        buffPets: List<BuffPetRow> = emptyList(),
        /** ADR-429 批2：天气真值（账本 weather 块的引擎键；空 = 本局未观测）。 */
        weatherKey: String = "",
        weatherExpireRound: Long = -1L,
        epoch: Long = 0L,
        myLineup: String = "",
        enemyLineup: String = "",
        opponentNickname: String = "",
        myActiveSlot: Int = 0,
        enemyActiveSlot: Int = 0,
        protocolActions: List<String> = emptyList(),
        protocolActionsRaw: String = "",
        protocolRounds: List<RoundUi> = emptyList(),
        /** B6（ADR-351 P3）：回合动态原始 JSON（PanelInput.rounds 零改写直塞用）。 */
        protocolRoundsRaw: String = "",
        /** B6（ADR-351 P3）：簇→名表（Rust 单源 cluster_names；回合名字回退链输入）。 */
        clusterNames: Map<Long, String> = emptyMap(),
        myRoster: List<RosterRow> = emptyList(),
        enemyRoster: List<RosterRow> = emptyList(),
        skillPools: List<SkillPoolRow> = emptyList(),
        liveHp: List<LiveHpRow> = emptyList(),
        captureStalled: Boolean = false,
        /** ADR-288 §八：野怪卡快照 JSON（见 [State.wildJson]）。 */
        wildJson: String = "",
        /** 本局内发生过网络切换（见 [State.networkChanged]）。 */
        networkChanged: Boolean = false,
        connectionsPredateProbe: Boolean = false,
        noTraffic: Boolean = false,
        protocolSilent: Boolean = false,
        protocolSilentSeconds: Int = 0,
        myPlayerId: Long = 0L,
        myClusterBase: Long = 0L,
        identityRule: String = "",
        viewMode: String = "",
        viewModeOverride: String? = null,
        /** 采集会话标识（见 [State.sessionStartMs]）。 */
        sessionStartMs: Long = 0L,
        /** ADR-414 AD-3：参与正证（0x3bc 首发帧 / 0x130b 锁招帧）——见 [State.starterSeen]。 */
        starterSeen: Boolean = false,
        lockInSeen: Boolean = false,
        channelHealthJson: String = "",
    ) {
        val next = State(
            running = running,
            lines = lines,
            error = error,
            turn = turn,
            roundNo = roundNo,
            creatureMy = creatureMy,
            creatureEnemy = creatureEnemy,
            creatureCarriedMy = creatureCarriedMy,
            creatureCarriedEnemy = creatureCarriedEnemy,
            effects = effects,
            buffPets = buffPets,
            weatherKey = weatherKey,
            weatherExpireRound = weatherExpireRound,
            epoch = epoch,
            myLineup = myLineup,
            enemyLineup = enemyLineup,
            opponentNickname = opponentNickname,
            myActiveSlot = myActiveSlot,
            enemyActiveSlot = enemyActiveSlot,
            protocolActions = protocolActions,
            protocolActionsRaw = protocolActionsRaw,
            protocolRounds = protocolRounds,
            protocolRoundsRaw = protocolRoundsRaw,
            clusterNames = clusterNames,
            myRoster = myRoster,
            enemyRoster = enemyRoster,
            skillPools = skillPools,
            liveHp = liveHp,
            captureStalled = captureStalled,
            wildJson = wildJson,
            networkChanged = networkChanged,
            connectionsPredateProbe = connectionsPredateProbe,
            noTraffic = noTraffic,
            protocolSilent = protocolSilent,
            protocolSilentSeconds = protocolSilentSeconds,
            myPlayerId = myPlayerId,
            myClusterBase = myClusterBase,
            identityRule = identityRule,
            viewMode = viewMode,
            viewModeOverride = viewModeOverride,
            sessionStartMs = sessionStartMs,
            starterSeen = starterSeen,
            lockInSeen = lockInSeen,
            channelHealthJson = channelHealthJson,
        )
        // 面板真值（P2.3）：把本帧事实交 Rust 单点判定后随状态下发；失败不阻断采集
        //（`panelSnapshotJson` 留空 ⇒ 展示层按「模型不可用」处理，不回落裸 OCR）。
        // B6（ADR-351 P3）：回合动态显示文案 = 快照 `rounds` 逐行串（本地 format 副本已删）。
        val updated = try {
            val snap = panelSnapshotJson(next)
            next.copy(
                panelSnapshotJson = snap,
                damageLedgerJson = damageLedgerJson,
                capabilityJson = capabilityJson,
                protocolRounds = fillRoundTexts(next.protocolRounds, snap),
            )
        } catch (e: Throwable) {
            android.util.Log.w("LoyProtocolCapture", "panel_snapshot 生成失败: ${e.message}")
            next
        }
        // ADR-426 D3.5：把面板真值推给第二屏（未配置/关闭 => BoxPush 内部直接不发）。
        if (updated.panelSnapshotJson.isNotBlank()) {
            BoxPush.offer(updated.panelSnapshotJson)
        }
        _state.value = updated
    }

    /**
     * B6（ADR-351 P3）：用快照 `rounds.cards` 逐行回填 [RoundUi] 文案。
     *
     * 对位契约：采集侧 `buildProtocolRounds` 与 Rust `build_rounds_view` 消费**同一份
     * 原始 JSON** 且桶构造规则一致（closed 全量 + current 非空才追加 + 取尾 12）⇒ 卡序
     * 与桶序一一对应；按 (round, current) 校验后逐行取值，行数不齐 ⇒ 该行 `—`
     * （缺证留痕，D5-③）。快照缺席（旧 .so/装配失败）⇒ 整组 `—`，不回落本地文案
     * （副本已删，L1-016）。
     *
     * 用户可见微变（ADR-351 分歧登记表 B6，权威端 TS，有意变更）：① cast 句「使用了 【X】」
     * 的多余空格消除；② cast 行前导空格消除；③ 未揭示目标 `敌方N（未揭示）` 链
     * （旧「目标」占位）；④ switch 前缀 `我方 A → B`（旧 `我方A → B`）；⑤ 溢出后缀
     * 两端一致不带（rounds 行契约无 overflow 字段，不造）。
     */
    private fun fillRoundTexts(
        rounds: List<RoundUi>,
        snapshotJson: String,
    ): List<RoundUi> {
        if (rounds.isEmpty()) return rounds
        val cards = com.loyshowdown.app.overlay.PanelSnapshotCodes.rounds(snapshotJson)
        return rounds.mapIndexed { i, bucket ->
            val card = cards?.getOrNull(i)
            if (card == null || card.round != bucket.round || card.current != bucket.current) {
                bucket.copy(rows = bucket.rows.map { it.copy(text = "—") })
            } else {
                bucket.copy(rows = bucket.rows.mapIndexed { j, row ->
                    row.copy(text = card.lines.getOrElse(j) { "—" })
                })
            }
        }
    }

    /** 调 Rust `panel_snapshot_json`（纯函数，1Hz 一次；失败返回空串）。 */
    private fun panelSnapshotJson(state: State): String = runCatching {
        uniffi.loy_showdown_ffi.panelSnapshotJson(PanelTruthAdapter.buildInputJson(state))
    }.getOrDefault("")

    /** 启动（调用前须已取得 VPN 授权，见 [VpnService.prepare]）。 */
    fun start(context: Context, targetPackage: String = ProtocolCaptureVpnService.DEFAULT_TARGET_PACKAGE) {
        // ADR-438 D1：协议采集属平台能力，恒可用（beta 资格闸已退役，不再 fail-closed）。
        val intent = Intent(context, ProtocolCaptureVpnService::class.java)
            .setAction(ProtocolCaptureVpnService.ACTION_START)
            .putExtra(ProtocolCaptureVpnService.EXTRA_TARGET_PACKAGE, targetPackage)
        context.startForegroundService(intent)
    }

    /**
     * 停止协议采集（幂等：没在跑时是 no-op，**绝不会把服务拉起来**）。
     *
     * 实机事故（2026-11-02）：用户「关闭显示助手」后悬浮球停了，但 VPN 仍在前台服务里跑，
     * 界面上再也关不掉。根因两层：
     * ① 旧实现走 `startService(ACTION_STOP)` —— 后台限制下可能启动失败；
     * ② 调用方普遍先判 `state.value.running` 再调本方法，**状态位一失真整段停止就被跳过**
     *    （实机日志：采集线程健康，球停之后却无任何服务停止记录）。
     *
     * 现改为只用 `stopService`：不依赖任何内存状态位、不会创建服务；
     * 服务 `onDestroy` 里已有 `stopCapture()`（daemon 线程 join 采集线程 + 关 tun + 停 Rust 采集），
     * 优雅收尾能力不变。
     */
    fun stop(context: Context) {
        // 诊断留痕（2026-11-02 实机排查「提示已关闭但 VPN 仍常驻」）：确认是否真的被调用。
        android.util.Log.i("LoyProtocolCapture", "ProtocolCaptureProbe.stop(): 请求停止采集服务")
        // ① **优雅停止（必须）**：ACTION_STOP → stopCapture()（关 tun / 停 Rust 采集）+ stopSelf()。
        //
        // 为什么只有 stopService 不够（2026-11-02 实机定论）：VpnService 建立后**系统会持有绑定**
        // （dumpsys：`IntentBindRecord{act=android.net.VpnService}, hasBound=true`），
        // 绑定未释放前 stopService 只清掉 started 状态、**不销毁服务** ⇒ onDestroy 不跑、tun 不拆，
        // 现象就是「stop() 日志有、onDestroy 日志没有、VPN 一直 CONNECTED」。
        // 能真正拆 VPN 的只有服务自己 stopSelf（关 tun → 系统释放绑定 → 服务销毁）。
        // ① **首选：同进程实例直调**（2026-11-07 用户报障「关不掉 VPN，只有退后台才行」）。
        //
        // 旧实现先 `isServiceRunning(context)`（ActivityManager 查询）再决定是否发
        // ACTION_STOP；一旦该查询返回 false（服务被系统持有绑定时并不总在 running 列表），
        // 只剩下面 ② 的 stopService —— 绑定未释放时它**不销毁服务** ⇒ tun 不拆、VPN 常驻。
        // 用户随后切后台再回来，onResume 的「意图关 ⇒ 连采集一起停」才会兜到，于是表现为
        // 「只有退后台才行」。实例直调不依赖任何系统查询。
        val stoppedByInstance = ProtocolCaptureVpnService.instance
            ?.let { inst -> runCatching { inst.requestSelfStop() }.getOrDefault(false) } == true
        if (stoppedByInstance) {
            android.util.Log.i("LoyProtocolCapture", "stop(): 已请求服务自我停止（实例直调）")
        } else {
            // ② 兜底：实例不可用（多进程/已被回收等）时走 ACTION_STOP。
            //
            // 🔴 不再用 `isServiceRunning()` 做前置门（2026-11-09 用户报障「页面关不掉 VPN」）：
            // VpnService 建连后系统持绑定，`getRunningServices` 可能不把它算进 running 列表
            // ⇒ 旧写法两路都不走，只剩 stopService，而绑定未释放时它不销毁服务、tun 不拆
            // ⇒ VPN 常驻，只有退后台才被兜到（与 2026-11-07 同类事故同根）。
            // ACTION_STOP 是幂等指令：服务不在时不会把它创建起来（handler 内立即 stopSelf）。
            runCatching {
                context.startService(
                    Intent(context, ProtocolCaptureVpnService::class.java)
                        .setAction(ProtocolCaptureVpnService.ACTION_STOP),
                )
            }.onFailure {
                android.util.Log.w("LoyProtocolCapture", "stop(): 发送 ACTION_STOP 失败: $it")
            }
        }
        // ② 兜底撤销 started 状态（服务没在跑时是 no-op，不会把服务拉起来）。
        runCatching {
            context.stopService(Intent(context, ProtocolCaptureVpnService::class.java))
        }.onFailure {
            android.util.Log.w("LoyProtocolCapture", "stop(): stopService 异常: $it")
        }
        // ③ 系统面审计（2026-11-25）：实例直调路径由服务自己排审计（带 Rust 停止现场）；
        //    只有「实例不可用 ⇒ 走了 ACTION_STOP」这条盲路才在这里补一轮，
        //    否则同一轮停止排两套审计（5s 去重会吞掉带 stats 的那一套）。
        if (!stoppedByInstance) {
            auditVpnDown(context, reason = "probe-stop-no-instance") { "" }
        }
    }

    // ── 关闭后系统面审计（2026-11-25 追加）────────────────────────────

    /** 最近一轮关后审计结论（状态面/诊断页回读；null = 本次进程还没审计过）。 */
    @Volatile
    var lastVpnAudit: String? = null
        private set

    /** 审计去重：一次停止会被多个入口重复触发（控制器/探针/资格收回），5s 内只排一轮。 */
    private val auditLock = Any()

    @Volatile
    private var auditScheduledAt = 0L

    /** 泄漏自动重试节流（**60s 最多一次**）：审计与重试互相触发会自激，必须有上界。 */
    @Volatile
    private var lastLeakRetryAt = 0L

    /**
     * 本应用在系统里仍存在的 VPN 网络摘要（**系统真值**，不读内存态）。
     *
     * 判据来源：`ConnectivityManager.allNetworks()` 里 `TRANSPORT_VPN` 且
     * `getNetworkOwnerInfo().ownerUid == 本进程 uid`（API 31+）。API < 31 无法归属，
     * 只列出并标注 `unattributed`，**不冒充**「本应用 VPN 是否还在」。
     *
     * 为什么要这条真值：`ProtocolCaptureVpnService.instance != null` 只回答「服务对象还在不在」，
     * 回答不了「系统侧 VPN 接口还在不在」——2026-11-25 用户报障正是「球关了、服务没了，
     * 状态栏 VPN 钥匙还在」。关闭是否成功必须以系统侧为准（L1-019：不拿近似当结论）。
     */
    fun ownVpnNetworkSummary(context: Context): String = runCatching {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return ""
        val myUid = android.os.Process.myUid()
        val sdk = android.os.Build.VERSION.SDK_INT
        cm.allNetworks.mapNotNull { network: android.net.Network ->
            val caps = cm.getNetworkCapabilities(network) ?: return@mapNotNull null
            if (!caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) return@mapNotNull null
            // 归属 UID 在 NetworkCapabilities.ownerUid（API 31+；API <31 无法归属）。
            val ownerUid = if (sdk >= android.os.Build.VERSION_CODES.S) caps.ownerUid else -1
            val iface = runCatching { cm.getLinkProperties(network)?.interfaceName }.getOrNull() ?: "?"
            // netId 在 SDK 里是 @hide；公开等价物 = networkHandle（API 23+，日志里仅做区分）。
            "net${network.networkHandle}:$iface:owner=$ownerUid" + if (ownerUid == myUid) ":own" else ""
        }.joinToString(" ")
    }.getOrDefault("")

    /** 系统侧是否仍有**本应用**的 VPN 网络（关闭成功与否的唯一硬判据）。 */
    fun ownVpnUp(context: Context): Boolean = runCatching {
        // API < 31 无法按 ownerUid 归属 ⇒ 返回 false 并留给调用方按 instance 兜底，
        // 不拿「有任意 VPN」冒充「我们的 VPN」（Clash 等同装应用会被误算）。
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.S) return false
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val myUid = android.os.Process.myUid()
        cm.allNetworks.any { network: android.net.Network ->
            val caps = cm.getNetworkCapabilities(network) ?: return@any false
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN) &&
                caps.ownerUid == myUid
        }
    }.getOrDefault(false)

    /**
     * 关闭后系统面审计：+2s / +6s / +12s 三拍确认「系统里本应用 VPN 真的没了」。
     *
     * 三拍的分工：
     * - +2s：正常拆解应已完成；仍在 ⇒ 记录第一现场（含 Rust `stats.stop`）；
     * - +6s：**允许自动重试一次**（等价于用户手动「重开再关」，但不需要用户操作）；
     * - +12s：终局结论 `VPN_LEAK`（仍是没断 ⇒ 下次复现直接看这一行）。
     *
     * 审计挂在主线程 Handler 上、与应用 Context 绑定，**与 Service 生命周期解耦**：
     * 服务销毁后审计照样跑（那正是需要证据的时刻）。
     */
    fun auditVpnDown(context: Context, reason: String, captureStats: () -> String) {
        val app = context.applicationContext
        val now = android.os.SystemClock.elapsedRealtime()
        synchronized(auditLock) {
            if (now - auditScheduledAt < 5_000L) return
            auditScheduledAt = now
        }
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        // 消失时刻（第一拍读到空即记）：用户可感的「点关闭 → VPN 钥匙消失」延迟就靠它量化。
        var downAtMs: Long = -1L
        fun check(atMs: Long, allowRetry: Boolean) {
            handler.postDelayed({
                val fired = android.os.SystemClock.elapsedRealtime()
                val nets = ownVpnNetworkSummary(app)
                val instAlive = ProtocolCaptureVpnService.instance != null
                val stats = runCatching { captureStats() }.getOrDefault("")
                if (nets.isBlank() && downAtMs < 0L) downAtMs = fired - now
                val latency = if (downAtMs >= 0L) " vpnDownAt=+${downAtMs}ms" else ""
                val line = "audit+${atMs}ms reason=$reason vpn=[$nets] " +
                    "instanceAlive=$instAlive$latency stats=$stats"
                lastVpnAudit = line
                AssistantLog.event(if (nets.isNotBlank()) "VPN_LEAK" else "VPN", line)
                if (nets.isNotBlank() && allowRetry) {
                    val retryNow = android.os.SystemClock.elapsedRealtime()
                    if (retryNow - lastLeakRetryAt < 60_000L) {
                        AssistantLog.event(
                            "VPN_LEAK",
                            "audit+${atMs}ms 系统侧仍有本应用 VPN，但 60s 内已重试过 ⇒ 本次不重复" +
                                "（避免审计↔重试自激；仍残留请看下一拍终局结论）",
                        )
                        return@postDelayed
                    }
                    lastLeakRetryAt = retryNow
                    AssistantLog.event(
                        "VPN_LEAK",
                        "audit+${atMs}ms 系统侧仍有本应用 VPN ⇒ 自动重试停止" +
                            "（等价于手动重开再关；用户 2026-11-25 报障的自愈路径）",
                    )
                    // 只发原始停止指令：重试本身不再排新一轮审计（防自激）。
                    val inst = ProtocolCaptureVpnService.instance
                    val retried = inst?.let { runCatching { it.requestSelfStop() }.getOrDefault(false) } == true
                    if (!retried) {
                        runCatching {
                            app.startService(
                                Intent(app, ProtocolCaptureVpnService::class.java)
                                    .setAction(ProtocolCaptureVpnService.ACTION_STOP),
                            )
                        }
                    }
                }
            }, atMs)
        }
        // 2026-11-25 首轮实测：+2s 那拍已读不到 VPN，无法量化「消失延迟」⇒ 加密前两拍。
        check(500L, allowRetry = false)
        check(1_500L, allowRetry = false)
        check(4_000L, allowRetry = true)
        check(8_000L, allowRetry = false)
        check(12_000L, allowRetry = false)
    }

    /**
     * **服务是否真的在跑**（ActivityManager 真实查询，不读内存状态位）。
     *
     * 实机 2026-11-02：界面「显示已关闭 + 提示关闭」但 VPN 仍常驻——因为 UI 的 running
     * 取自 [state]（内存态），一旦状态位与真实服务脱节，UI 就永远说「已关闭」，
     * 关闭入口也据此判成「只关球」而跳过采集。凡涉及「要不要停」的判断一律用本方法。
     */
    fun isServiceRunning(context: Context): Boolean {
        return runCatching {
            @Suppress("DEPRECATION")
            val services = (context.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager)
                .getRunningServices(Int.MAX_VALUE)
            services.any {
                it.service.packageName == context.packageName &&
                    it.service.className == ProtocolCaptureVpnService::class.java.name
            }
        }.getOrDefault(false)
    }
}
