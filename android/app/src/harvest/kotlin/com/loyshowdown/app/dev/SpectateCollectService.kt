package com.loyshowdown.app.dev

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.IBinder
import android.util.Log
import com.loyshowdown.app.overlay.AccessibilityCaptureService
import com.loyshowdown.app.service.OcrService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import kotlin.coroutines.resume

/**
 * 观战自动采集 · 导航服务（ADR-411 M1b，**仅 harvest 构建**）。
 *
 * 职责：按用户实机录制校准的流程，用无障碍注入完成「搜 uin → 传送并观战 → 点战报 → 等结算」。
 * 控制面：`SpectateCollectReceiver` 广播 START(uin)/STOP；坐标可运行时用 SET_COORD 覆写（免重编译校准）。
 * 回执：logcat TAG [TAG]，行格式 `STATE <name> [k=v ...]`，编排器 `logcat -d` 轮询。
 *
 * 坐标口径（2670x1200 横屏，2026-11-25 实机 `input tap` 逐点复测）：
 *  进入世界(1334,921) / 左上头像(247,100) / 好友(394,587) / 搜索好友页签(216,521) /
 *  搜索框(1000,230) / 搜索按钮(2350,227) / 收键盘空白处(1808,82) / 结果行右圆钮(2374,378) /
 *  弹窗「传送并观战」(1544,1084) / 右侧战报=OCR 标签上方 44px（兜底 2436,824）/ 结算点画面(1257,774)
 *
 * 判定步一律「等 OCR 看到目标文本再动作」，看不到就重试/超时 FAIL，不盲连点（L1-019）。
 * 前置条件：VPN 协议采集必须在跑（[ensureCapture]）——否则观战帧不落盘、结算也无新目录，
 * 整局等于白观战（2026-11-25 实测：手动进观战全程无新 battle_replay 目录即因采集没起）。
 * 已知边界：结果行右侧按钮无文字（只能按坐标点，第一次可能不弹窗 ⇒ 重试点两次）；
 * 结算页无按钮（点画面任意处返回）。
 */
class SpectateCollectService : Service() {

    companion object {
        private const val TAG = "LoySpectateCollect"
        const val ACTION_START = "spectate_start"
        const val ACTION_STOP = "spectate_stop"
        const val ACTION_SET_COORD = "spectate_set_coord"
        const val ACTION_OCR_PROBE = "spectate_ocr_probe"
        const val EXTRA_UIN = "uin"
        /** 连续监控开关（`--ez continuous true`）：一局结束自动回主界面、再搜同一个号继续观战。 */
        const val EXTRA_CONTINUOUS = "continuous"
        /** 监控模式复查间隔秒（`--ei recheck_sec 60`）：>0 时「不在打」改短复查而非 60min 暂停。 */
        const val EXTRA_RECHECK_SEC = "recheck_sec"
        /** 连续失败上限（F9 错误上限：不无限重试，达到即停并回报原因）。 */
        private const val MAX_CONSECUTIVE_FAILS = 3
        /** 连续模式硬上限（防跑飞；正常由编排器/人工 STOP）。 */
        private const val MAX_CONTINUOUS_ROUNDS = 50
        /**
         * 目标游戏包名（2026-11-25 实机定案：**`com.tencent.nrc`** = 「洛克王国：世界」
         * v1.112.0.116，MOREFUN/腾讯；`resolve-activity` 得启动页 MSDKPolicyV3Activity）。
         * 注意：`com.roco.roco_flutter` 是「ROCO Wiki」第三方攻略 App，**不是游戏**（曾误认）。
         * 服务端要能 `getLaunchIntentForPackage` ⇒ manifest 需声明 `<queries>`（Android 11+ 包可见性）。
         */
        private val GAME_PKGS = listOf("com.tencent.nrc")
        /** 采集服务控制面（与 [com.loyshowdown.app.capture.HarvestVpnConsentActivity] 同口径）。 */
        private const val CAPTURE_ACTION_START = "com.loyshowdown.app.capture.START"
        private const val CAPTURE_EXTRA_TARGET = "target_package"
        private const val CHANNEL_ID = "spectate_collect"
        private const val NOTIFICATION_ID = 0x53C1

        /**
         * 默认坐标（2670x1200 横屏）。
         *
         * 2026-11-25 实机逐项复测值（`adb shell input tap` 逐点验证：头像→主菜单、好友→好友列表、
         * 放大镜→好友推荐、搜索框/搜索键、结果行右圆钮→传送并观战弹窗、弹窗按钮均一次命中）。
         * 战报不在本表：改为盲点（见 [REPORT_X] / [REPORT_YS]），不做视觉判定。
         */
        private val DEFAULT_COORDS = mapOf(
            "enter_world" to (1334f to 921f),
            "avatar" to (247f to 100f),
            "menu_friend" to (394f to 587f),
            "tab_search_friend" to (216f to 521f),
            "search_input" to (1000f to 230f),
            "btn_search" to (2350f to 227f),
            "clear_input" to (2089f to 227f),
            "row_watch" to (2374f to 378f),
            "dialog_watch" to (1544f to 1084f),
            // 战报：单点盲点（实测命中过两次；只验证过这一个点，不要再臆断其他位置）
            "report" to (2433f to 824f),
            "tap_center" to (1257f to 774f),
        )

        /**
         * 战报盲点：**单点**（2670x1200）。实测命中两次的唯一坐标 (2433,824)；
         * 不做纵向轮转（早前「图标随技能栏漂移 ±45px」是我从两张截图臆断的机制，未成立）。
         * 需要重校时用 `SPECTATE_SET_COORD --es name report --ef x .. --ef y ..` 覆写，不要改代码。
         */
        /** 单次确认后等协议战斗帧的时长。用户 2026-11-26 口径：正常 1~2s 内就有入局协议，
         *  抓不到多因「敌方区域拥挤」⇒ 记 deferred 换号，不在这里长等死磕（第二轮再试）。 */
        private const val JOIN_PROTOCOL_WAIT_MS = 30_000L
        /** 确认后快速判「是否离开好友面板」的窗口（留在面板 = 服务端没受理，立刻换号）。 */
        private const val LEAVE_PANEL_WAIT_MS = 7_000L
        /** 协议侧「正在对局」的新鲜度窗口：15s 内有战斗帧心跳即视为在局内观战。 */
        private const val PROTOCOL_BATTLE_FRESH_MS = 15_000L
        /** 弹窗出现后等入场动画结束再点确认（1s 内点会命中背景把窗关掉、不传送）。 */
        private const val DIALOG_SETTLE_MS = 2_200L
        /** 号池没有号在打时的暂停时长（分钟，用户 2026-11-26 口径：暂停 1 小时）。 */
        private const val PAUSE_NO_TARGET_MIN = 60
        /** 结算后回主界面的「点空白-验锚点」次数上限（单点一次不够，实测会停在结算页）。 */
        private const val WORLD_TAP_TRIES = 10
        /** 世界 HUD 判据：左下角图标条抽样区域与亮像素阈值（实测见 [isWorldScreen]）。 */
        private const val WORLD_BOX_LEFT = 195
        private const val WORLD_BOX_TOP = 1085
        private const val WORLD_BOX_RIGHT = 500
        private const val WORLD_BOX_BOTTOM = 1180
        private const val WORLD_BRIGHT_MIN = 0.06
        /** 加载/入场+观战首段的密集盲点次数（40×1.5s≈60s，覆盖传送加载与进场；之后停手）。 */
        private const val REPORT_BURST_TAPS = 40

        /**
         * 结果行右圆钮的「点-验」重试参数（2026-11-25 实测）：新搜索结果的行，第一次点经常被吞
         * （30s 无弹窗），同一行再点一次 5s 内就弹；弹窗出现后必须立即停手（盲点会把窗点掉）。
         */
        private const val ROW_TAP_TRIES = 6
        private const val ROW_TAP_VERIFY_MS = 4_000L

        /** 连续截屏失败上限（≈15 次 × 0.9s）：超过即判无障碍截屏能力失效，显式失败不空转。 */
        private const val MAX_SCREENSHOT_NULLS = 15

        /** 单次 OCR 识别超时：ML Kit Task 在极端状态下可能永不回调，必须自己兜底。 */
        private const val OCR_TIMEOUT_MS = 6_000L
        private const val PREFS = "spectate_collect_coords"
        /** 上次成功进观战的 uin（粘性监控；见 [stickyPool]）。 */
        private const val KEY_LAST_OK_UIN = "last_ok_uin"

        fun coords(context: Context): Map<String, Pair<Float, Float>> {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return DEFAULT_COORDS.mapValues { (k, def) ->
                val x = prefs.getFloat("${k}_x", def.first)
                val y = prefs.getFloat("${k}_y", def.second)
                x to y
            }
        }

        fun saveCoord(context: Context, name: String, x: Float, y: Float) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putFloat("${name}_x", x)
                .putFloat("${name}_y", y)
                .apply()
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var job: Job? = null
    /** 监控模式复查间隔（秒；>0 = 不在打改短复查，0 = 号池 60min 长暂停）。 */
    @Volatile private var recheckSec: Int = 0

    /** 上一轮的失败原因（连续模式据此决定「暂停 1 小时」还是计入失败）。 */
    @Volatile private var lastFailReason: String? = null
    private val ocr by lazy { OcrService() }
    /** 点击节奏抖动用（**非加密用途**：只做 ±15ms 的人味抖动，无需 SecureRandom）。 */
    private val random = java.util.Random()
    private lateinit var coords: Map<String, Pair<Float, Float>>

    override fun onCreate() {
        super.onCreate()
        coords = coords(this)
        startForegroundCompat("观战采集待命")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val uin = intent.getStringExtra(EXTRA_UIN)?.trim().orEmpty()
                // 目标池：逗号分隔多个 uin（编排器给候选池，命中第一个「正在进行」即进观战）。
                if (uin.isEmpty() || !uin.all { it.isDigit() || it == ',' }) {
                    state("FAIL", "reason=bad_uin", "uin=$uin")
                    return START_NOT_STICKY
                }
                coords = coords(this)
                val continuous = intent.getBooleanExtra(EXTRA_CONTINUOUS, false)
                recheckSec = intent.getIntExtra(EXTRA_RECHECK_SEC, 0)
                job?.cancel()
                job = scope.launch {
                    if (!continuous) {
                        runFlow(uin)
                    } else {
                        runContinuous(uin)
                    }
                }
            }
            ACTION_STOP -> {
                job?.cancel()
                state("STOPPED")
                stopSelf()
            }
            ACTION_SET_COORD -> {
                val name = intent.getStringExtra("name") ?: return START_NOT_STICKY
                val x = intent.getFloatExtra("x", -1f)
                val y = intent.getFloatExtra("y", -1f)
                if (x >= 0f && y >= 0f && DEFAULT_COORDS.containsKey(name)) {
                    saveCoord(this, name, x, y)
                    state("COORD_SET", "name=$name", "x=$x", "y=$y")
                }
            }
            ACTION_OCR_PROBE -> {
                // 标定探针：截当前屏 → ML Kit OCR → 打印前 12 个文本框（验证游戏花体字可读性）
                job?.cancel()
                job = scope.launch {
                    val bmp = screenshot(8_000)
                    if (bmp == null) {
                        state("OCR_PROBE", "bitmap=null")
                        return@launch
                    }
                    val w = bmp.width
                    val h = bmp.height
                    val result = runCatching { ocr.recognize(bmp) }.getOrNull()
                    bmp.recycle()
                    if (result == null) {
                        state("OCR_PROBE", "result=null", "size=${w}x$h")
                        return@launch
                    }
                    state("OCR_PROBE", "size=${w}x$h", "boxes=${result.textBoxes.size}")
                    result.textBoxes.take(12).forEach { box ->
                        state(
                            "OCR_BOX",
                            "text=${box.text.replace(' ', '_')}",
                            "cx=${box.box.centerX()}",
                            "cy=${box.box.centerY()}",
                        )
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        job?.cancel()
        scope.cancel()
        runCatching { ocr.close() }
    }

    // ── 流程 ────────────────────────────────────────────────────────

    /**
     * 连续监控模式（用户 2026-11-26 口径）：一局结束 → 点空白回主界面 → 再搜同一个号 → 继续观战。
     *
     * 实际行为：循环调用 [runFlow]；每轮结束打 `ROUND_END`，下一轮开头打 `ROUND_START n=`。
     * 同一 uin 连续优先由 [stickyPool] 保证（上次成功的号排池首）；该号不在闪耀大赛里时
     * 才回落池中其它号。**连续失败上限 [MAX_CONSECUTIVE_FAILS]**：达到即停（F9 错误上限，
     * 不无限重试）；`MAX_CONTINUOUS_ROUNDS` 为硬上限（默认 50 局）。
     */
    private suspend fun runContinuous(uin: String) {
        var round = 0
        var fails = 0
        while (true) {
            round++
            state("ROUND_START", "n=$round", "fails=$fails")
            lastFailReason = null
            val ok = runFlow(uin)
            // 「现在没得看」（无人在打 / 全部进不去）不算这一轮失败：打 ROUND_PAUSE 而非
            // ROUND_END ok=false，避免把「暂停等待」污染成稳定性计数里的失败（用户口径：不计失败）。
            val pauseWorthy = !ok && (lastFailReason == "no_live_target" || lastFailReason == "join_refused")
            if (pauseWorthy) {
                state("ROUND_PAUSE", "n=$round", "reason=$lastFailReason")
            } else {
                state("ROUND_END", "n=$round", "ok=$ok")
            }
            if (ok) {
                fails = 0
            } else if (pauseWorthy) {
                if (recheckSec > 0) {
                    // 监控模式（用户 2026-11-26 口径：长期盯一个号）：不在打 → **短周期复查**
                    //（默认 60s），目标一开打立即进观战；不算失败、不长睡。
                    state("MONITOR_RECHECK", "sleep_sec=$recheckSec", "reason=$lastFailReason")
                    delay(recheckSec * 1_000L)
                } else {
                    // 号池扫描模式：没有号在打（用户口径）⇒ 暂停 1 小时，不计失败、不空转。
                    state("PAUSE_NO_TARGET", "sleep_min=$PAUSE_NO_TARGET_MIN")
                    delay(PAUSE_NO_TARGET_MIN * 60_000L)
                }
                fails = 0
                continue
            } else {
                fails++
            }
            if (fails >= MAX_CONSECUTIVE_FAILS) {
                state("CONTINUOUS_STOP", "reason=consecutive_fails", "fails=$fails")
                return
            }
            if (round >= MAX_CONTINUOUS_ROUNDS) {
                state("CONTINUOUS_STOP", "reason=max_rounds", "rounds=$round")
                return
            }
            delay(2_000)
        }
    }

    private suspend fun runFlow(uin: String): Boolean {
        try {
            state("FLOW_START", "uin=$uin")
            val before = replayDirs()

            // S0- 采集链路前置（ADR-411 D2「进入采集模式＝确保 VPN 采集在跑」）。
            // 没有采集在跑 ⇒ 观战帧不落盘、结算也没有新目录/新帧，等于白观战一局（2026-11-25
            // 实测：手动点进观战全程无新 battle_replay 目录，就因为 VPN 采集没起）。
            if (!ensureCapture()) {
                state("FAIL", "reason=capture_unavailable")
                return false
            }

            // S0 拉起游戏（已在前台则不重复拉）
            if (!launchGame()) {
                state("FAIL", "reason=launch_failed")
                return false
            }

            // S0+ 先清挡路界面（结算过场 / 网络提示弹窗）：连续跑时上一局的结算页会挡住
            // S1 世界锚点，网络弹窗则会吃掉后续所有点击。
            handleBlockingUi()

            // S1 等「进入世界」；若已在世界则跳过 S1/S2。
            // **世界判据 = 左下角图标像素**（[isWorldScreen]），不用任务提示文本：
            // 「前往学院驻地 / 卡洛西亚」是每个账号各不相同的任务提示（用户 2026-11-26 纠正）。
            // 分段等待 + 每段清一次挡路界面：结算领奖页/提示弹窗会让判定永远不成立。
            var enteredWorld = false
            var tapEnterWorld = false
            for (i in 1..20) {
                if (isWorldScreen()) {
                    enteredWorld = true
                    break
                }
                if (waitText(listOf("进入世界"), 8_000, quiet = true) != null) {
                    tapEnterWorld = true
                    break
                }
                handleBlockingUi(rounds = 1)
            }
            if (!enteredWorld && !tapEnterWorld) {
                state("FAIL", "reason=no_enter_world")
                return false
            }
            if (tapEnterWorld) {
                state("OCR_HIT", "target=进入世界", "text=进入世界")
                tap("enter_world", enter = "进入世界")
                // S2 加载等待（进入世界后有短暂加载，无文本锚点：等左下角图标出现，最多 60s）
                state("LOADING_WAIT")
                for (i in 1..12) {
                    delay(5_000)
                    if (isWorldScreen()) break
                }
            } else {
                state("IN_WORLD_SKIP", "anchor=world_icons")
                delay(1_500)
            }

            // S3 左上头像 → 好友 → 搜索好友页签
            // 菜单弹出需确认（MIUI 冻结/时序会吞点击，实测 avatar 与 menu 间隔被拖到 100s）：
            // 点头像后等菜单文本出现，未见则**先清挡路弹窗**（实测「当前网络状态不稳定，请重试」
            // 会吃掉所有点击、把流程卡在 no_main_menu）再重试，最多 3 次。
            var menuOpen = false
            for (attempt in 1..3) {
                tap("avatar", enter = "世界")
                if (waitText(listOf("好友"), 8_000, quiet = true) != null) {
                    menuOpen = true
                    break
                }
                state("AVATAR_RETRY", "attempt=$attempt")
                handleBlockingUi(rounds = 2)
                delay(1_200)
            }
            if (!menuOpen) {
                state("FAIL", "reason=no_main_menu")
                return false
            }
            tap("menu_friend", enter = "主菜单好友")
            if (waitText(listOf("好友推荐", "搜索好友", "好友列表"), 20_000) == null) {
                state("FAIL", "reason=no_friend_panel")
                return false
            }
            tap("tab_search_friend", enter = "搜索好友页签")
            delay(1_500)

            // S4/S5 目标池：uin 可逗号分隔（编排器给候选池，命中第一个「正在进行」就进）。
            // 单 uin 时路径与实机逐点验证过的序列完全一致；只有 miss 才清空搜索框试下一个。
            // **粘性监控（用户 2026-11-25 口径）**：先把上次成功的 uin 提到最前——同一账号连续
            // 监控（对局结束后只点一下回主界面再搜同一个号，省去重新登录/重复导航），
            // 直到它不在闪耀大赛里才切池子里其它账号，保证采集不断档。
            val pool = stickyPool(uin.split(',').map { it.trim() }.filter { it.isNotEmpty() })
            if (pool.isEmpty()) {
                state("FAIL", "reason=bad_uin")
                return false
            }
            // 两轮制（用户 2026-11-26 口径）：**不在一棵树上吊死**——某号点了确认但进不去
            // （实测「敌方所在区域拥挤」：正常 1~2s 内就该有入局协议，没有就是没进去），
            // 记入 deferred 后先换池里下一个号；整池走完若仍没进去，再把 deferred 重试一轮。
            var joined = false
            var pending = pool.toMutableList()
            var deferred = mutableListOf<String>()
            var secondPass = false
            var seen = 0
            while (pending.isNotEmpty() && !joined) {
                val u = pending.removeAt(0)
                seen++
                val idx = seen - 1
                if (idx > 0) {
                    tap("clear_input", enter = "清空搜索框")
                    delay(900)
                }
                tap("search_input", enter = "搜索框")
                delay(1_500)
                if (!inputText(u)) {
                    state("TEXT_FAIL", "uin=$u")
                    continue
                }
                delay(1_000)
                // 刻意**不点顶部空白收键盘**：实测（2026-11-25）那一下会让搜狗输入法取消
                // 未上屏候选，把刚注入的 UIN 一起清空 ⇒ 搜索变成空查询、只出推荐列表。
                // 直接点「搜索」即可（按钮在键盘上方可见，游戏收到搜索会自动收键盘）。
                tap("btn_search", enter = "搜索按钮")

                // 结果行「正在进行[闪耀大赛]」→ 右圆钮（无文字，按坐标）→ 弹窗确认
                // **只认「闪耀大赛」**：实测「正在进行」会命中「正在进行稀兽花种挑战」等
                // 其它玩法（2026-11-26：误把花种挑战当闪耀大赛，进了错误的观战入口）。
                if (waitText(listOf("闪耀大赛"), 30_000) == null) {
                    state("ROW_MISS", "uin=$u")
                    continue
                }
                state("ROW_LIVE", "uin=$u")
                // **弹窗判据必须是「该玩家正在进行」**（2026-11-26 实测踩坑）：弹窗正文是
                // 「该玩家正在进行闪耀大赛，是否传送并观战?」，其中「传送并观战」是金色强调 span，
                // ML Kit 会把这一行**切成两个文本框** ⇒ 用「是否传送并观战」做判据**永远不会命中**。
                // 历史后果：弹窗其实已弹出，流程判「没弹窗」，下一拍盲点又把刚弹出的窗点掉
                // （右圆钮在弹窗外侧）⇒ 表现为「点了没反应」的死循环。
                // **同一账号可重复尝试**（用户 2026-11-26 口径）：右圆钮重复点是安全的，
                // 弹窗开着时再点也不会关掉；确认后若协议侧没出现战斗帧，就**再点一次重来**，
                // 而不是立刻换号。实测游戏偶尔「弹窗关了但不传送」（目标那局刚结束/服务端拒绝），
                // 重试 1~2 次通常能进。
                // 弹窗判据必须是「该玩家正在进行」：正文里「传送并观战」是金色 span，
                // ML Kit 会把它切成独立文本框 ⇒ 用「是否传送并观战」永远命中不了（实测）。
                var dialogShown = false
                for (i in 1..ROW_TAP_TRIES) {
                    tap("row_watch", enter = "结果行右圆钮")
                    if (waitText(listOf("该玩家正在进行", "传送并观战"), ROW_TAP_VERIFY_MS, quiet = true) != null) {
                        dialogShown = true
                        break
                    }
                    state("ROW_TAP_RETRY", "uin=$u", "attempt=$i")
                    delay(1_500)
                }
                if (!dialogShown) {
                    state("JOIN_DEFER", "uin=$u", "reason=no_dialog", "pass=${if (secondPass) 2 else 1}")
                    deferred.add(u)
                    if (pending.isEmpty() && !secondPass && deferred.isNotEmpty()) {
                        pending = deferred.toMutableList()
                        deferred = mutableListOf()
                        secondPass = true
                        state("POOL_PASS2", "retry=${pending.size}")
                    }
                    continue
                }
                state("DIALOG_OPEN", "uin=$u")
                // 等弹窗入场动画结束再点确认（1s 内点会命中背景、只关窗不传送）
                delay(DIALOG_SETTLE_MS)
                tap("dialog_watch", enter = "传送并观战")
                // 真进对局判据 = **协议战斗帧心跳**（用户口径：协议比 OCR 稳）。
                // **两段判**（2026-11-26 实测教训）：传送加载约 20~30s 期间协议侧还没有战斗帧，
                // 只用 12s 单一窗口会把"其实进去了"误判成失败（实测 1076496 被判 defer 后
                // 画面已经在观战里）。故先快速判「是否离开好友面板」：
                //   · ~6s 内仍停在好友面板 ⇒ 服务端没受理（敌方区域拥挤 / 那局不可观战）⇒ 立刻 defer 换号
                //   · 已离开面板 ⇒ 在传送/加载 ⇒ 再等协议最多 30s（用户口径：通常远不到 1 分钟）
                if (!leftFriendPanel(LEAVE_PANEL_WAIT_MS)) {
                    state("JOIN_DEFER", "uin=$u", "reason=stayed_in_panel", "pass=${if (secondPass) 2 else 1}")
                    deferred.add(u)
                    if (pending.isEmpty() && !secondPass && deferred.isNotEmpty()) {
                        pending = deferred.toMutableList()
                        deferred = mutableListOf()
                        secondPass = true
                        state("POOL_PASS2", "retry=${pending.size}")
                    }
                    continue
                }
                if (waitProtocolBattle(JOIN_PROTOCOL_WAIT_MS)) {
                    joined = true
                    rememberOkUin(u)
                    state("JOINED_WAIT", "uin=$u")
                    break
                }
                state("JOIN_DEFER", "uin=$u", "reason=no_protocol", "pass=${if (secondPass) 2 else 1}")
                deferred.add(u)
                if (pending.isEmpty() && !secondPass && deferred.isNotEmpty()) {
                    pending = deferred.toMutableList()
                    deferred = mutableListOf()
                    secondPass = true
                    state("POOL_PASS2", "retry=${pending.size}")
                }
            }
            if (!joined) {
                // 两种「现在没得看」的情形都按暂停处理（都不代表流程缺陷）：
                // ① 池里没有号在打闪耀大赛；② 有号在打但**全部进不去**（实测「敌方区域拥挤」
                //    时确认后 12s 内没有入局协议，整池两轮都被拒）——等一段时间再试。
                lastFailReason = if (deferred.isNotEmpty()) "join_refused" else "no_live_target"
                state("FAIL", "reason=$lastFailReason", "tried=${pool.size}")
                return false
            }

            // S6 战报：**不做视觉判定**（用户 2026-11-25 口径：战报只需点开过一次，视觉判定
            // 徒增复杂度）。进对局后按固定节奏盲点右侧「战报」位置：
            // - x 固定 2433；y 在 824 / 780 / 868 三点轮转——图标随底部技能栏显隐纵向漂移 ±45px，
            //   三点覆盖两种布局，点空只是没反应（右侧该列只有 聊天 / 战报 两枚圆钮，聊天面板
            //   不覆盖该点，无破坏性副作用）；
            // - 节奏：加载/入场阶段 1.5s 一次 ≈90s，之后长局每 30s 补一枪，直到结算。
            val tapJob = scope.launch { reportTapLoop() }

            // S7 等结算：以 battle_replay 新局目录出现为准（persistBattleReplay 在结算写盘）
            val settled = waitSettle(before, 45 * 60_000)
            tapJob.cancel()
            if (!settled) {
                state("FAIL", "reason=settle_timeout")
                return false
            }
            state("SETTLED")
            // 回主界面：结算页（我方战况 / 观战获得）**没有按钮**，只能点空白继续，而且
            // 一次不够（2026-11-26 实测：点一次后仍停在结算页）。改成「点-验」循环：
            // 点空白 → 等 1.8s → 验世界锚点；未回到世界就再点（≤10 次）。
            if (returnToWorld()) state("WORLD_BACK")
            else state("WORLD_TIMEOUT", "taps=$WORLD_TAP_TRIES")
            state("DONE")
            return true
        } catch (e: Exception) {
            state("FAIL", "reason=exception", "msg=${e.javaClass.simpleName}:${e.message}")
            return false
        }
    }

    // ── 步原语 ──────────────────────────────────────────────────────

    private fun xy(name: String): Pair<Float, Float> = coords[name] ?: (10f to 10f)

    private fun tap(name: String, enter: String) {
        val (x, y) = xy(name)
        tapAt(x, y, name, enter)
    }

    /** 指定坐标点击（动态控件用）。 */
    private fun tapAt(x: Float, y: Float, step: String, enter: String) {
        val ok = AccessibilityCaptureService.tap(x, y)
        state("TAP", "step=$step", "x=${x.toInt()}", "y=${y.toInt()}", "enter=$enter", "ok=$ok")
    }

    /**
     * 清掉会吞点击的界面（ADR-411 M1b）。
     *
     * 两类实测挡路物（2026-11-25）：
     * 1. **游戏提示弹窗**「当前网络状态不稳定，请重试」（按钮 返回 / 重试）：弹着时所有点击都被
     *    它吃掉，流程表现为 `FAIL reason=no_main_menu`（头像点了两次都没反应）。⇒ 点「重试」。
     * 2. **观战结算过场**「观战获得」/「我方战况」（无按钮，点画面继续）：连续跑下一局时它会挡在
     *    S1 世界锚点前面 ⇒ 连点两下画面中心。
     *
     * 只看文本、不猜界面；每轮各自超时 2.5s，没有就返回（成本 ≈5s/次）。
     */
    private suspend fun handleBlockingUi(rounds: Int = 3) {
        repeat(rounds) {
            if (waitText(listOf("网络状态不稳定", "请重试"), 2_500, quiet = true) != null) {
                state("DIALOG_NET", "action=retry")
                tapAt(1543f, 1084f, "dlg_retry", "重试")
                delay(2_500)
                return@repeat
            }
            // 「支付授权过期，请重新登录获取新授权。」（取消 / 前往重启）：观战不需要支付授权，
            // 点「取消」即可继续；点「前往重启」会强制重登（需人工扫码），绝不能自动点。
            if (waitText(listOf("支付授权过期", "获取新授权"), 2_500, quiet = true) != null) {
                state("DIALOG_PAY", "action=cancel")
                tapAt(1099f, 1084f, "dlg_cancel", "取消")
                delay(2_000)
                return@repeat
            }
            // 「系统繁忙，请稍后重试(to:xxx)」（返回 / 重试）：服务端繁忙提示，点「重试」。
            if (waitText(listOf("系统繁忙", "稍后重试"), 2_500, quiet = true) != null) {
                state("DIALOG_BUSY", "action=retry")
                tapAt(1543f, 1084f, "dlg_retry", "重试")
                delay(2_500)
                return@repeat
            }
            // 「更新公告 / 活动公告」弹窗（用户 2026-11-26 报障：进世界前会被它挡住）：
            // 右上角 X 无文本，按坐标点（两个候选位都点；关掉后第二个点落在天空空白，无害）。
            if (waitText(listOf("更新公告", "活动公告", "维护公告"), 2_500, quiet = true) != null) {
                state("DIALOG_ANNOUNCE", "action=close_x")
                tapAt(1862f, 252f, "announce_x1", "关闭公告")
                delay(800)
                tapAt(1940f, 210f, "announce_x2", "关闭公告")
                delay(1_500)
                return@repeat
            }
            if (waitText(listOf("观战获得", "观战奖励", "我方战况", "点击继续"), 2_500, quiet = true) != null) {
                state("INTERSTITIAL", "action=tap_center")
                tapAt(1257f, 774f, "tap_center", "跳过过场")
                delay(2_000)
                tapAt(1257f, 774f, "tap_center", "跳过过场")
                delay(2_000)
                return@repeat
            }
            return
        }
    }

    /**
     * 世界 HUD 判据：**左下角三枚图标条**（聊天/相机/换装，约 x∈[195,500], y∈[1085,1180]，
     * 2670x1200 空间）的亮像素比例。
     *
     * 为什么不用文本锚点（用户 2026-11-26 纠正）：「前往学院驻地 / 卡洛西亚」是**任务提示**，
     * 每个账号都不一样，不能当世界判据；左下角图标是固定 HUD，与账号无关。
     * 实测像素统计（同一区域 4px 抽样）：
     *   世界 = 0.127~0.128 / 结算页「我方战况」= 0.000 / 观战画面 = 0.001
     * ⇒ 阈值 [WORLD_BRIGHT_MIN]=0.06，两侧余量都在 2 倍以上。
     */
    private suspend fun isWorldScreen(): Boolean {
        val bmp = screenshot(4_000) ?: return false
        return try {
            var bright = 0
            var total = 0
            var y = WORLD_BOX_TOP
            while (y < WORLD_BOX_BOTTOM && y < bmp.height) {
                var x = WORLD_BOX_LEFT
                while (x < WORLD_BOX_RIGHT && x < bmp.width) {
                    val c = bmp.getPixel(x, y)
                    val lum = ((c shr 16 and 0xFF) + (c shr 8 and 0xFF) + (c and 0xFF)) / 3
                    if (lum >= 200) bright++
                    total++
                    x += 4
                }
                y += 4
            }
            total > 0 && bright.toDouble() / total >= WORLD_BRIGHT_MIN
        } catch (e: Exception) {
            false
        } finally {
            bmp.recycle()
        }
    }

    /**
     * 快速判「已离开好友面板」：连续两次 OCR 都读不到「好友推荐 / 好友列表」标题。
     *
     * 用途（2026-11-26）：区分「服务端没受理（还在面板里）」与「已在传送加载（面板已离开）」。
     * 只看两次连续失配，避免单帧 OCR 抖动造成误判。
     */
    private suspend fun leftFriendPanel(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        var miss = 0
        while (System.currentTimeMillis() < deadline) {
            if (waitText(listOf("好友推荐", "好友列表"), 1_200, quiet = true) == null) {
                miss++
                if (miss >= 2) return true
            } else {
                miss = 0
            }
        }
        return false
    }

    /**
     * 协议侧「正在对局」判据：最近 [PROTOCOL_BATTLE_FRESH_MS] 内收到过战斗帧。
     *
     * 依用户 2026-11-26 口径：**「真进对局」只认协议，不认 OCR**——OCR 会被弹窗/过场/同义文本
     * 干扰，而战斗帧心跳是引擎侧事实（[com.loyshowdown.app.capture.ProtocolCaptureProbe]）。
     */
    private fun protocolBattleActive(): Boolean {
        val last = com.loyshowdown.app.capture.ProtocolCaptureProbe.lastBattleFrameAtMs()
        return last > 0L && System.currentTimeMillis() - last < PROTOCOL_BATTLE_FRESH_MS
    }

    /** 等协议侧进入对局（观战确认后用），超时返回 false。 */
    private suspend fun waitProtocolBattle(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (protocolBattleActive()) return true
            delay(1_000)
        }
        return false
    }

    /**
     * 结算后回到主交互界面（世界 HUD）。
     *
     * 实际实现效果：**结算页没有按钮**（「我方战况」→「观战获得」），点空白即"继续"；
     * 单点一次不够（首点常落在过场动画里被吞），故循环「点空白 → 1.8s → 验左下角图标」，
     * 每轮顺带清一次挡路弹窗，最多 [WORLD_TAP_TRIES] 次。返回 true = 已确认回到世界。
     */
    private suspend fun returnToWorld(): Boolean {
        repeat(WORLD_TAP_TRIES) { i ->
            if (isWorldScreen()) {
                state("WORLD_BACK", "taps=$i")
                return true
            }
            tapAt(1257f, 774f, "tap_center", "结算返回")
            delay(1_800)
            handleBlockingUi(rounds = 1)
        }
        return isWorldScreen()
    }

    /**
     * 盲点「战报」（S6，无视觉）。
     *
     * 依据（用户 2026-11-25 口径）：战报只需成功点开过一次即可（补入观战前回合操作，
     * c2s 0x7630 → s2c 0x1336），不需要看屏幕判断按钮是否存在——用固定节奏的高概率命中
     * 换取零视觉依赖。
     *
     * 实际参数：**单点** `report` 坐标（默认 2433,824，实测命中过两次）；前 [REPORT_BURST_TAPS]
     * 次间隔 1.5s + ±15ms 抖动（覆盖传送加载与入场），之后每 30s 一枪直到被取消。
     */
    private suspend fun reportTapLoop() {
        val (x, y) = xy("report")
        state("REPORT_TAP_START", "x=${x.toInt()}", "y=${y.toInt()}", "mode=single")
        for (i in 0 until REPORT_BURST_TAPS) {
            // 每 5 拍做一次**安全停手**检查：结算页一出现立即停止盲点。
            // 原因（2026-11-26 实机）：结算后画面变「我方战况 / 观战获得」，持续盲点落在领奖/付费类
            // 按钮上会触发「支付授权过期，请重新登录获取新授权」并每 6s 复现，把后续流程全部卡死。
            if (i > 0 && i % 5 == 0) {
                if (waitText(listOf("观战获得", "我方战况"), 1_500, quiet = true) != null) {
                    state("REPORT_STOP", "reason=battle_end", "taps=$i")
                    return
                }
            }
            AccessibilityCaptureService.tap(x, y)
            delay(1_500L + jitterMs())
        }
        state("REPORT_BURST_DONE", "taps=$REPORT_BURST_TAPS")
    }

    /** ±15ms 抖动（用户口径：固定频率 + 十几 ms 波动，避免完全等间隔的机械节奏）。 */
    private fun jitterMs(): Long = (random.nextInt(31) - 15).toLong()

    /**
     * 截图（无障碍 takeScreenshot，横屏归一）。
     *
     * ★ 必须有超时：takeScreenshot 的成功/失败回调在个别状态下不回来（实测输入法弹起时
     * 有一次永不回调），无超时会把整个流程协程永久挂起——2026-11-25 实机踩到。
     */
    private suspend fun screenshot(timeoutMs: Long = 5_000): Bitmap? =
        withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine { cont ->
                val accepted = AccessibilityCaptureService.takeScreenshot { bmp ->
                    if (cont.isActive) cont.resume(bmp)
                }
                if (!accepted && cont.isActive) cont.resume(null)
            }
        }

    /**
     * 等 OCR 出现任一目标文本；返回 (命中文本, 文本框)（未见返回 null）。quiet=true 不打中间日志。
     *
     * 失效保护（2026-11-25 实机两次静默卡死换来的）：
     * - 连续 [MAX_SCREENSHOT_NULLS] 次拿不到帧 ⇒ 无障碍截屏能力已失效（实测 MIUI 重绑后
     *   `takeScreenshot` 恒回 errorCode=1），打 `SCREENSHOT_DEAD` 后返回 null，让上层显式 FAIL；
     * - 单次 OCR 用 [OCR_TIMEOUT_MS] 兜底（ML Kit Task 可能永不回调），超时打 `OCR_TIMEOUT` 继续轮询。
     */
    private suspend fun waitText(
        targets: List<String>,
        timeoutMs: Long,
        quiet: Boolean = false,
    ): Pair<String, Rect>? {
        val deadline = System.currentTimeMillis() + timeoutMs
        var polls = 0
        var nullStreak = 0
        while (System.currentTimeMillis() < deadline) {
            polls++
            val bmp = screenshot()
            if (bmp == null) {
                nullStreak++
                if (nullStreak == MAX_SCREENSHOT_NULLS) {
                    state("SCREENSHOT_DEAD", "polls=$polls")
                }
                if (nullStreak >= MAX_SCREENSHOT_NULLS * 2) return null
            } else {
                nullStreak = 0
                val result = withTimeoutOrNull(OCR_TIMEOUT_MS) {
                    runCatching { ocr.recognize(bmp) }.getOrNull()
                }
                bmp.recycle()
                if (result == null) {
                    if (!quiet) state("OCR_TIMEOUT", "targets=${targets.joinToString("|")}", "polls=$polls")
                } else {
                    for (box in result.textBoxes) {
                        for (t in targets) {
                            if (box.text.contains(t)) {
                                if (!quiet) {
                                    state("OCR_HIT", "target=$t", "text=${box.text}", "polls=$polls")
                                }
                                return box.text to box.box
                            }
                        }
                    }
                }
            }
            delay(900)
        }
        if (!quiet) state("OCR_TIMEOUT", "targets=${targets.joinToString("|")}", "polls=$polls")
        return null
    }

    /**
     * 输入 uin：①先点输入框（最多 2 次）②试 `ACTION_SET_TEXT` ③不行则发 `NEED_TEXT`
     * 交给编排器 `adb shell input text` 注入，然后 **回读校验**（OCR 看到数字才算成）。
     *
     * 为什么这样分工：游戏输入框不暴露可编辑节点（ACTION_SET_TEXT 实测不生效），
     * 而剪贴板+长按粘贴依赖输入法菜单（机型/输入法差异大）。M1 有编排器在场，
     * 直接 adb 注入最稳；云真机场景同样由编排器注入（adb 通道一致）。
     */
    private suspend fun inputText(value: String): Boolean {
        if (AccessibilityCaptureService.setTextOnFocus(value)) {
            delay(800)
            if (waitText(listOf(value), 4_000, quiet = true) != null) {
                state("TEXT_SET", "via=ACTION_SET_TEXT", "len=${value.length}")
                return true
            }
        }
        val (x, y) = xy("search_input")
        // 再点一次输入框确保焦点（第一次点可能只弹键盘未聚焦）
        AccessibilityCaptureService.tap(x, y)
        delay(1_500)
        state("NEED_TEXT", "uin=$value", "x=${x.toInt()}", "y=${y.toInt()}")
        // 编排器注入后回读（OCR 数字出现在输入框行；最多等 25s）
        if (waitText(listOf(value), 25_000, quiet = true) != null) {
            state("TEXT_SET", "via=orchestrator", "len=${value.length}")
            return true
        }
        state("TEXT_FAIL")
        return false
    }

    /** 等结算：内部 battle_replay 出现新局目录（persistBattleReplay 于结算写盘）。 */
    private suspend fun waitSettle(before: Set<String>, timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        var opponentEmitted = false
        while (System.currentTimeMillis() < deadline) {
            // ADR-411 M1c：对手 uin 局中出口——0x1316 解析出敌方 uin 即回执一次，
            // 编排器据此命令 B 端传送观战对手（不必等结算）。
            val enemy = com.loyshowdown.app.capture.ProtocolCaptureProbe.enemyPlayerId()
            if (enemy > 0L && !opponentEmitted) {
                state("OPPONENT", "uin=$enemy")
                opponentEmitted = true
            }
            val now = replayDirs()
            if ((now - before).isNotEmpty()) {
                state("SETTLE_DETECTED", "new_game=${(now - before).first()}")
                return true
            }
            delay(3_000)
        }
        return false
    }

    private fun replayDirs(): Set<String> {
        val base = File(filesDir, "battle_replay")
        return base.listFiles { f -> f.isDirectory }?.mapNotNull { it.name }?.toSet() ?: emptySet()
    }

    /**
     * 粘性目标池：把上次成功进观战的 uin 提到最前（用户 2026-11-25 口径）。
     *
     * 实际效果：连续跑时同一账号优先，命中即观战；该账号不打闪耀大赛（ROW_MISS）时
     * 才回落到池子里其它账号。池子里不含上次成功的号时原样返回（换池场景）。
     */
    private fun stickyPool(pool: List<String>): List<String> {
        val last = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_LAST_OK_UIN, null) ?: return pool
        if (last !in pool) return pool
        val reordered = listOf(last) + pool.filter { it != last }
        state("STICKY_FIRST", "uin=$last")
        return reordered
    }

    /** 记住本次成功进观战的 uin（粘性监控的依据）。 */
    private fun rememberOkUin(uin: String) {
        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_LAST_OK_UIN, uin).apply()
    }

    /** 确保 VPN 协议采集在跑（ADR-411 D2）。
     *
     * 实际实现效果：进程内已有采集实例 ⇒ 直接通过；否则以 `START` 起
     * [com.loyshowdown.app.capture.ProtocolCaptureVpnService]（同进程 startForegroundService，
     * 目标包 = 本机游戏），最多等 12s 等实例就绪。VPN 授权仍由系统弹窗/既有授权决定——
     * 这里**不**调 `VpnService.prepare()`（VpnConsentStore 口径：只有用户显式开启流程才允许调），
     * 授权失效时 `establish()` 返回 null，服务侧会自行落 `VPN 建立失败` 并清授权缓存。
     */
    private suspend fun ensureCapture(): Boolean {
        if (com.loyshowdown.app.capture.ProtocolCaptureVpnService.instance != null) {
            state("CAPTURE_OK", "already=1")
            return true
        }
        val started = runCatching {
            val intent = Intent(
                this,
                com.loyshowdown.app.capture.ProtocolCaptureVpnService::class.java,
            ).apply {
                action = CAPTURE_ACTION_START
                putExtra(CAPTURE_EXTRA_TARGET, GAME_PKGS.first())
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent)
            else startService(intent)
        }.isSuccess
        state("CAPTURE_START", "ok=$started")
        if (!started) return false
        val deadline = System.currentTimeMillis() + 12_000
        while (System.currentTimeMillis() < deadline) {
            if (com.loyshowdown.app.capture.ProtocolCaptureVpnService.instance != null) {
                state("CAPTURE_OK", "already=0")
                return true
            }
            delay(500)
        }
        state("CAPTURE_FAIL", "reason=instance_null")
        return false
    }

    private fun launchGame(): Boolean {        for (pkg in GAME_PKGS) {
            val launch = packageManager.getLaunchIntentForPackage(pkg) ?: continue
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (runCatching { startActivity(launch) }.isSuccess) {
                state("LAUNCH_OK", "pkg=$pkg")
                return true
            }
        }
        return false
    }

    // ── 通知与状态回执 ──────────────────────────────────────────────

    private fun state(name: String, vararg kvs: String) {
        Log.i(TAG, (listOf("STATE", name) + kvs).joinToString(" "))
        updateNotification("STATE $name")
    }

    private fun startForegroundCompat(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "观战采集", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val notification: Notification = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("观战采集")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .build()
        startForeground(NOTIFICATION_ID, notification)
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val notification: Notification = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("观战采集")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .build()
        nm.notify(NOTIFICATION_ID, notification)
    }
}
