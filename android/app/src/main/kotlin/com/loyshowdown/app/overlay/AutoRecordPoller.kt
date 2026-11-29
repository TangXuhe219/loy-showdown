package com.loyshowdown.app.overlay

import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * 自动记录轮询节奏控制器（全自动记录模式，2026-08-23；实时性 v2 改造 2026-08-28）。
 *
 * 职责：接管「自动记录」的触发节奏——仅在目标应用前台时按档位间隔回调 [onPollTick]
 * 触发一次「截图 + 帧签名比对（哨兵）」，画面变化时才进入识别。
 *
 * 设计要点（实时性 v2 §5 阶段 C′，对局内从 ~4.5s/帧 提到 200ms 档）：
 * - **三态 tick 结果**（[TickResult]）：
 *   - [TickResult.ENTERED] —— 本轮已发出截图/进入识别流程（[tickInFlight] 置位，
 *     等识别侧 [notifyRecognitionDone] 或 [notifyFrameSkipped] 复位并调度下一轮）；
 *   - [TickResult.FRAME_SKIPPED] —— 哨兵判定画面无变化，跳过识别 → 按**哨兵档**
 *     （对局内 200ms）快速调度下一轮（[notifyFrameSkipped] 同义，供异步回调路径）；
 *   - [TickResult.CAPTURE_UNAVAILABLE] —— 截图后端暂不可用（未授权/前台未就绪）→
 *     按 [COARSE_INTERVAL_MS] 慢速重试，不弹授权打扰用户；
 * - **对局内恒定哨兵档（会话态驱动，2026-09-10）**：[setBattleActive] 由识别侧的
 *   [FloatingBattleSessionContract.inBattle] 会话态直接驱动——对局中（首发/对战/结算）
 *   恒定 [SENTINEL_INTERVAL_MS] 200ms 轮询，**不进任何降频**（哨兵只用于去重，
 *   不用于降频）。原因：横幅/技能面板仅在动画瞬间可见，档位一旦被单帧误判坠到
 *   3s/8s，动画窗口整段漏拍 → 回合推不动（真机实测自动帧间隔 8~16s）。
 * - **场景自适应节奏（仅对局外）**：`notifyRecognitionDone(detectedBattle)` 决定下一轮
 *   档位——对局外 → [COARSE_INTERVAL_MS]；连续 [MAX_CONSECUTIVE_IDLE] 次未识别到对局
 *   → [IDLE_BACKOFF_MS]（省电 + 防作弊暴露面）。帧未变化跳过路径同样遵守该降频
 *   （[notifyFrameSkipped]），但对局中不降频。
 * - 防重入：识别/比对在途时 [tickInFlight] 置位，不叠加下一次截图。
 * - 目标应用前台才轮询：[setForeground] 由 FloatingBallService 的 UsageStats 轮询
 *   转发；离开前台立即暂停，非前台不截图。
 *
 * 与识别管线解耦：本类不持有截图/OCR/签名，仅控制节奏；「截图 + 哨兵比对 + 识别」
 * 由 [FloatingBallService]/[LineupRecognitionViewModel] 在 [onPollTick] 及其回调内执行。
 *
 * ✅ 符合 L1-003（纯逻辑无 UI）、L2-004（可单测）、L2-010（复用空闲冻结语义）
 */
class AutoRecordPoller(
    private val mainHandler: Handler = Handler(Looper.getMainLooper()),
) {

    companion object {
        private const val TAG = "AutoRecordPoller"

        /**
         * 哨兵档间隔（实时性 v2：用户拍板场景识别可提速至 200ms/次）。
         * 仅对局内生效；单次哨兵只做截图 + 像素签名比对（不 OCR），成本 ≤20~50ms。
         */
        const val SENTINEL_INTERVAL_MS = 200L

        /** 对局外/截图不可用档间隔（原粗判轮询间隔）。 */
        const val COARSE_INTERVAL_MS = 3000L

        /** 连续空转（未识别到对局场景）上限，超过则降频。 */
        const val MAX_CONSECUTIVE_IDLE = 5

        /** 空闲降频间隔（连续空转后拉大，省电 + 防作弊）。 */
        const val IDLE_BACKOFF_MS = 8000L

        /**
         * 单轮看门狗上限（超时自愈，2026-08-30）。
         *
         * 背景：截图→哨兵→识别→回调复位这条异步链上，任一环回调丢失（真机 HyperOS
         * 会静默丢截屏回调、投影偶发无帧）时 [notifyFrameSkipped]/[notifyRecognitionDone]
         * 不触发 → [tickInFlight] 永久置位 → [scheduleNext] 静默丢弃后续 tick，轮询
         * 永久停摆（实测一次对局 186s 仅 2 帧自动识别）。
         *
         * 自愈语义（对齐 F9 错误上限）：进入 [TickResult.ENTERED] 即启动本计器，
         * 超时仍未收到复位信号 → 强制清除 [tickInFlight] 并调度下一轮，保证轮询永不静默。
         * 取值高于正常识别耗时（实测 ~0.5s）与 a11y 丢帧兜底（4s），正常路径不误触发。
         */
        const val MAX_TICK_MS = 4_000L
    }

    /** 单次轮询触发结果（实时性 v2 三态化）。 */
    enum class TickResult {
        /** 已发出截图/进入识别流程（等待 notifyRecognitionDone / notifyFrameSkipped）。 */
        ENTERED,
        /** 哨兵判定画面无变化，跳过识别 → 哨兵档快速调度下一轮。 */
        FRAME_SKIPPED,
        /** 截图后端暂不可用 → COARSE 档慢速重试。 */
        CAPTURE_UNAVAILABLE,
    }

    /** 单次轮询触发回调；返回本轮处理结果（见 [TickResult]）。 */
    var onPollTick: (() -> TickResult)? = null

    private var running = false
    private var active = false       // 目标应用是否前台
    private var tickInFlight = false // 防重入：本轮截图/识别未完成
    private var consecutiveIdle = 0

    /**
     * 是否处于对局中（会话态驱动，2026-09-10）。
     *
     * 由识别侧的 [FloatingBattleSessionContract.inBattle]（phase ∈ STARTER_SELECT/BATTLE/RESULT）
     * 经 [setBattleActive] 直接驱动：为 true 时**永不降频**、恒定 [SENTINEL_INTERVAL_MS] 200ms。
     * 与 [consecutiveIdle] 解耦——后者只用于对局外的省电降频（避免单帧误判把档位坠到 3s/8s）。
     */
    private var battleActive = false

    /** 是否正在轮询（目标前台 + 已启动）。 */
    val isPolling: Boolean get() = running && active

    /**
     * 启用轮询（记录模式设为自动 & 服务运行时调用）。
     *
     * 实际实现效果（2026-08-31 修复·问题B根因）：
     * 用户在游戏内【点击悬浮球启用】自动记录时，即视为「已在游戏中」——
     * 强制 [active]=true 并立即调度首帧，不再依赖浮球轮询的 UsageStats 前台判定。
     *
     * 背景：UsageStats 前台判定（30s 事件窗口 + 迟滞）在用户长时间驻留游戏、窗口内
     * 无新事件时会误判为非前台，导致 [scheduleNext] 的 `active` 守卫把轮询永久挡死
     * （start() 后从未真正轮询）→ 战斗场景永不自动识别 → 战斗浮窗不显示。
     */
    fun start() {
        if (running) return
        running = true
        active = true
        mainHandler.removeCallbacksAndMessages(null)
        tickInFlight = false
        consecutiveIdle = 0
        Log.i(TAG, "auto poller start（激活前台，立即开始场景轮询）")
        scheduleNext(0)
    }

    /** 停止轮询并清除挂起回调（服务销毁 / 切回手动模式时调用）。 */
    fun stop() {
        running = false
        active = false
        mainHandler.removeCallbacksAndMessages(null)
        tickInFlight = false
        consecutiveIdle = 0
        Log.i(TAG, "auto poller stop")
    }

    /**
     * 目标应用前台状态变化（由 FloatingBallService 的 UsageStats 轮询转发）。
     * 进入前台 → 立即触发一次轮询；离开前台 → 暂停并清除挂起回调。
     */
    fun setForeground(foreground: Boolean) {
        if (active == foreground) return
        active = foreground
        mainHandler.removeCallbacksAndMessages(null)
        tickInFlight = false
        consecutiveIdle = 0
        if (running && foreground) {
            Log.i(TAG, "目标应用进入前台，开始场景轮询")
            scheduleNext(0)
        } else {
            Log.i(TAG, "目标应用离开前台，暂停场景轮询")
        }
    }

    /**
     * 会话态驱动轮询档位（2026-09-10）：由识别侧 [FloatingBattleSessionContract.inBattle]
     * 直报「是否在对局中」。
     *
     * 实际实现效果：
     * - 进入对局（true）：复位 [consecutiveIdle]（对局外降频计数作废），若本轮无在途识别
     *   则立即提速（delay=0 触发下一轮），此后 [idleAwareInterval] 恒返回
     *   [SENTINEL_INTERVAL_MS] 200ms，**不再受 scene 单帧误判降频**；
     * - 退出对局（false）：复位 [consecutiveIdle]，按对局外档位（COARSE）重排下一轮。
     *
     * 与 [notifyRecognitionDone] 的关系：本方法只掌「对局内/外」这一硬开关，识别完成回调
     * 只负责复位防重入；两者共用 [idleAwareInterval]，故先后调用不会互相覆盖语义
     * （对局中无论 [consecutiveIdle] 如何都恒 200ms）。
     */
    fun setBattleActive(battleActive: Boolean) {
        if (this.battleActive == battleActive) return
        this.battleActive = battleActive
        consecutiveIdle = 0
        Log.i(
            TAG,
            "对局态变更: battleActive=$battleActive（对局中恒定 ${SENTINEL_INTERVAL_MS}ms，不降频）",
        )
        if (!running || !active || tickInFlight) return
        mainHandler.removeCallbacks(tickRunnable)
        scheduleNext(if (battleActive) 0L else COARSE_INTERVAL_MS)
    }

    private val tickRunnable = object : Runnable {
        override fun run() {
            if (!running || !active) return
            when (onPollTick?.invoke() ?: TickResult.CAPTURE_UNAVAILABLE) {
                TickResult.ENTERED -> {
                    // 截图/识别在途：置防重入，启动看门狗，等待识别侧 notifyRecognitionDone /
                    // 哨兵侧 notifyFrameSkipped 复位并调度下一轮。
                    tickInFlight = true
                    mainHandler.removeCallbacks(watchdogRunnable)
                    mainHandler.postDelayed(watchdogRunnable, MAX_TICK_MS)
                }
                TickResult.FRAME_SKIPPED -> scheduleNext(idleAwareInterval())
                TickResult.CAPTURE_UNAVAILABLE -> scheduleNext(COARSE_INTERVAL_MS)
            }
        }
    }

    /**
     * 看门狗（超时自愈，2026-08-30）：本轮进入 [TickResult.ENTERED] 后开启计时，
     * [MAX_TICK_MS] 内未收到复位信号（识别/哨兵回调丢失，真机 HyperOS 会静默丢
     * 截屏回调、投影偶发无帧）→ 强制清除 [tickInFlight] 并调度下一轮，保证轮询
     * 永不静默（对齐 F9 错误上限）。
     */
    private val watchdogRunnable = object : Runnable {
        override fun run() {
            mainHandler.removeCallbacks(this)
            if (!running || !active) return
            // 已正常复位（未被本轮在途）则不干预，避免重复调度。
            if (!tickInFlight) return
            Log.w(TAG, "看门狗超时：识别回调丢失，强制复位防重入并调度下一轮")
            tickInFlight = false
            scheduleNext(idleAwareInterval())
        }
    }

    /**
     * 识别完成后由识别侧调用（真正复位防重入 + 决定下一轮节奏）。
     *
     * [detectedBattle] 是否识别到对局场景（starter_select、battle_4skills、battle_7skills、
     * battle_result）。自 2026-09-10 会话态改造后，该参数**仅影响对局外的空转降频计数**
     * （[consecutiveIdle]）；对局内档位由 [setBattleActive] 的会话态决定（恒 200ms），
     * 不再由单帧 detectedBattle 结果控制（防误判降频）。
     */
    fun notifyRecognitionDone(detectedBattle: Boolean) {
        if (!running) return
        mainHandler.removeCallbacks(watchdogRunnable)
        tickInFlight = false
        consecutiveIdle = if (detectedBattle) 0 else consecutiveIdle + 1
        val nextInterval = idleAwareInterval()
        Log.i(TAG, "识别完成: detectedBattle=$detectedBattle consecutiveIdle=$consecutiveIdle nextInterval=$nextInterval")
        scheduleNext(nextInterval)
    }

    /**
     * 哨兵跳过回调（实时性 v2）：截图已返回但画面无变化，跳过识别。
     *
     * 复位防重入并按场景档位快速调度下一轮，不计入空转（[consecutiveIdle] 不变）：
     * - 对局中（[battleActive]）：恒定 200ms，画面静止也持续以哨兵档轮询，一旦出现
     *   动画/面板变化立即捕获（横幅仅在动画瞬间可见，不能因静止而降频）；
     * - 对局外：按空转计数走 COARSE / IDLE 降频。
     */
    fun notifyFrameSkipped() {
        if (!running) return
        mainHandler.removeCallbacks(watchdogRunnable)
        tickInFlight = false
        scheduleNext(idleAwareInterval())
    }

    /**
     * 当前场景档位间隔。
     *
     * 会话态优先级最高（2026-09-10 改造）：**对局中恒定 [SENTINEL_INTERVAL_MS] 200ms，
     * 永不降频**——不再由 detectedBattle 单帧结果决定，避免横幅/技能面板首帧偶发未识别
     * 就把档位坠到 3s/8s（动画段整段漏拍 → 回合推不动）。
     * 对局外才走空转降频：超过 [MAX_CONSECUTIVE_IDLE] 次未识别到对局 → [IDLE_BACKOFF_MS]；
     * 其余情况（含首帧、对局刚结束）→ [COARSE_INTERVAL_MS]。
     */
    private fun idleAwareInterval(): Long = when {
        battleActive -> SENTINEL_INTERVAL_MS
        consecutiveIdle > MAX_CONSECUTIVE_IDLE -> IDLE_BACKOFF_MS
        else -> COARSE_INTERVAL_MS
    }

    private fun scheduleNext(delayMs: Long) {
        if (!running || !active || tickInFlight) return
        mainHandler.removeCallbacks(tickRunnable)
        mainHandler.postDelayed(tickRunnable, delayMs)
    }
}
