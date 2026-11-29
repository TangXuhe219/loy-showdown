package com.loyshowdown.spectate.core.nav

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.util.Log
import com.loyshowdown.spectate.core.a11y.SpectateA11yService
import com.loyshowdown.spectate.core.capture.ProjectionCapture
import com.loyshowdown.spectate.core.capture.SlimCaptureService
import com.loyshowdown.spectate.core.net.SpectatePoolApi
import com.loyshowdown.spectate.core.ocr.SpectateOcr
import com.loyshowdown.spectate.core.pool.PoolScheduler
import com.loyshowdown.spectate.core.upload.SpectateUploader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.util.Random
import kotlin.coroutines.resume

/**
 * 观战导航引擎（ADR-416 · 2026-11-26）：监控应用的全部业务判据**唯一实现**。
 *
 * 与主应用 harvest 版（`com.loyshowdown.app.dev.SpectateCollectService`）的关系：
 * 判据、坐标、节奏、防坑注释全部沿用（那些是实机换来的），但**设备层换成监控端自己的**：
 * - 无障碍 → [SpectateA11yService]（本库，独立包名进程）
 * - 协议 → [SlimCaptureService]（本库，轻量采集）
 * - OCR → [SpectateOcr]（本库，同 ML Kit 中文模型）
 * - 目标来源 → [PoolScheduler]（服务端号池租约，取代命令行 uin 池）
 *
 * 一轮流程（每轮 = 号池里认领到一个 ID 到该局结算）：
 * ```
 * 认领 → 确保采集/游戏前台 → 进世界 → 头像→好友→搜索好友页签
 *      → 节点直写 uin（精确回读）→ 点搜索 → 校验搜索生效（徽章数）
 *      → 等「闪耀大赛」结果行 → 点行右圆钮（y 阶梯 + 个人卡片兜底）
 *      → 弹窗「该玩家正在进行」→ 传送并观战 → 协议战斗帧心跳
 *      → 战报盲点 → 等语料落盘（结算）→ 点空白回世界 → release(settled)
 * ```
 *
 * 硬口径（用户 2026-11-26）：
 * - 输入**不走剪贴板、不走输入法**：`ACTION_SET_TEXT` 直接写节点，读回**精确相等**校验；
 * - 搜索必须**真的生效**才往下点行（推荐列表里也有「精灵闪耀」徽章 → 误点别人卡片）；
 * - 「真进对局」判据 = **协议战斗帧**（15s 新鲜度），不用 OCR；
 * - 战报 = 单点盲点（只验证过这一个坐标，不做纵向轮转）；
 * - 结算 = 新 `battle_replay` 目录出现（协议侧落盘才代表这一局真的结束了）。
 *
 * ✅ L1-003（业务判据集中本类）、L1-018（规则数值零计算）、L1-019（每步失败留痕）
 */
class SpectateNavEngine(
    private val context: Context,
    private val scheduler: PoolScheduler,
    private val poolApi: SpectatePoolApi,
    private val appVersion: String,
    /**
     * 语料上传器（ADR-416 D4 通道；ADR-418 批 3 接线）。
     *
     * 可空：单测/无登录场景不需要上传。**接线后结算即上传**，成功删本地、失败保留待下轮重试。
     */
    private val uploader: SpectateUploader? = null,
    /** 平台账号 id 提供者（上传 ledgerId 命名空间；session 可能换号，故用 provider 不存快照）。 */
    private val accountIdProvider: () -> String? = { null },
) {

    companion object {
        private const val TAG = "LoySpectateNav"

        /** 目标游戏（洛克王国：世界）。 */
        const val GAME_PKG = "com.tencent.nrc"

        /** 屏幕坐标（2670x1200 横屏；2026-11-25/26 实机逐点复测）。 */
        /**
         * 初始占位尺寸（首帧前用 20:9 标定屏兜底；取到首帧后由 [profileFor] 决定档案）。
         *
         * **坐标不按「屏宽比例」一套走**：游戏 HUD 边角锚定，20:9 与 16:9 是两套位置，
         * 见 [PROFILE_20X9] / [PROFILE_16X9]。
         */
        private const val BASE_W = 2670f
        private const val BASE_H = 1200f

        /**
         * 坐标系档案：**同宽高比族**的标定屏 + 该族实测绝对坐标。
         *
         * 为什么必须按宽高比分族：游戏 HUD 是**边角锚定**（左下角图标条、左上角头像、
         * 每行右侧圆钮列），不是按屏幕比例布局。20:9（2670×1200）与 16:9（1280×720）
         * 用同一套比例换算会漂十几到几十像素——2026-11-26 B 端云机实测：行内「观战」圆钮
         * 应点 1157，比例换算给出 1138，落进卡片本体 ⇒ 反复弹个人卡片。
         */
        private data class CoordProfile(
            val name: String,
            val baseW: Float,
            val baseH: Float,
            val coords: Map<String, Pair<Float, Float>>,
        )

        /** 20:9 档案（小米 13 横屏 2670×1200，2026-11-25/26 逐点复测）。 */
        private val PROFILE_20X9 = CoordProfile(
            name = "20x9",
            baseW = 2670f,
            baseH = 1200f,
            coords = mapOf(
                "enter_world" to (1334f to 921f),
                "avatar" to (247f to 100f),
                "menu_friend" to (394f to 587f),
                "tab_search_friend" to (216f to 521f),
                "search_input" to (1000f to 230f),
                "btn_search" to (2350f to 227f),
                "clear_input" to (2089f to 227f),
                "row_watch" to (2374f to 378f),
                "dialog_watch" to (1544f to 1084f),
                "report" to (2433f to 824f),
                "tap_center" to (1257f to 774f),
            ),
        )

        /**
         * 16:9 档案（云机 Redmi K30i 1280×720）。
         *
         * 已验证（2026-11-26 实机取点）：enter_world / avatar / menu_friend /
         * tab_search_friend / search_input / btn_search / clear_input / row_watch 列。
         * **未标定的键故意缺席**：`xy()` 遇到缺键会显式报 `coord_missing:<name>`，
         * 宁可停住让人补点，也不许盲点（盲点=点进卡片，用户已多次纠正）。
         * 文字按钮（传送并观战 / 重试 …）走 OCR 精确定位，不需要档案坐标。
         */
        private val PROFILE_16X9 = CoordProfile(
            name = "16x9",
            baseW = 1280f,
            baseH = 720f,
            coords = mapOf(
                "enter_world" to (639f to 552f),
                "avatar" to (118f to 60f),
                "menu_friend" to (196f to 285f),
                "tab_search_friend" to (109f to 268f),
                "search_input" to (585f to 115f),
                "btn_search" to (1126f to 115f),
                "clear_input" to (996f to 115f),
                "row_watch" to (1157f to 383f),
                // 「传送并观战」确认按钮（2026-11-27 B 端实测：真实可点中心 (751,599)。
                // 早前记成 544 偏上 55px，正好落在弹窗空白区 ⇒ 表现为「按钮点不动」）
                "dialog_watch" to (751f to 599f),
                "tap_center" to (640f to 360f),
            ),
        )

        /** 宽高比 ≥ 2.0 视为 20:9 族（2670/1200≈2.225）；否则 16:9 族。 */
        private fun profileFor(width: Float, height: Float): CoordProfile =
            if (height > 0f && width / height >= 2.0f) PROFILE_20X9 else PROFILE_16X9

        /** 世界 HUD 判据区（比例；亮像素占比判「在不在世界」）。 */
        private val WORLD_BOX_REL = listOf(
            195f / 2670f, 1085f / 1200f, 500f / 2670f, 1180f / 1200f,
        )

        /**
         * 结算/观战获得界面判据（战斗结束后的全屏覆盖层）。
         *
         * 用户口径 2026-11-27：**任意空白处点掉即可**，固定用「主界面任务模型那块」
         * 这个安全点（怎么点都不会误触）；不需要找按钮。
         */
        private val SETTLE_MARKERS = listOf(
            "观战获得", "观战奖励", "决胜赛", "点击继续", "战斗结算",
        )

        /** 结算覆盖层的安全点击点（基准屏 2670×1200 = 主界面任务模型位置）。 */
        private const val SAFE_TAP_X = 1257f
        private const val SAFE_TAP_Y = 774f

        /**
         * 面板判据：面板开着就不能当「已在世界」。
         *
         * 除好友/搜索页外**必须含主菜单**（商城/周边商城/皮卡时装…）：A 端实测
         * 关掉好友面板后露出的是主菜单，若不计入，`isWorldScreen` 判定为世界，
         * 下一轮再点头像只是把菜单开/关，整轮空转（02:12–02:14 复现）。
         */
        private val PANEL_MARKERS = listOf(
            "好友列表", "好友推荐", "可通过搜索", "添加好友", "批量管理",
            "周边商城", "皮卡时装", "S5赛季", "名片", "教学",
        )

        /**
         * 面板右上角关闭钮（基准屏 2670×1200，A 端实测 X 中心 (2478,85)）。
         * 好友列表/搜索页/活动面板共用同一位置；按档案比例换算到其它分辨率。
         */
        private const val PANEL_CLOSE_X = 2478f
        private const val PANEL_CLOSE_Y = 85f

        /** 个人卡片判据（点错行会弹出）。 */
        private val CARD_MARKERS = listOf("传送附近", "家园信息", "世界信息")

        /**
         * 好友**搜索页**判据（切页到位检查用）。
         *
         * 只收「搜索页独有」的文案：搜索框占位符「可通过搜索其他魔法师的学号添加好友」
         * 的片段、以及该页标题「好友推荐」。**不收「搜索好友」**——页签名在列表页也可能
         * 可见，会误判成已到搜索页（历史事故：误判后盲点搜索框 → 点进个人卡片）。
         */
        private val SEARCH_PAGE_MARKERS = listOf("可通过搜索", "添加好友", "好友推荐")

        /**
         * 活动/月刊推广弹窗判据。
         *
         * 用户口径（2026-11-26）：这类活动弹窗**底部「去看看吧」与右上角关闭位都是固定的**，
         * 故以「去看看吧」为主判据（纯图形 X 无法 OCR，位置才用常量）；
         * 其余条目为同族面板的补充词（面板文案随活动变，别只认单期标题）。
         */
        private val PROMO_MARKERS = listOf(
            "去看看吧", "去看看", "奖励预览", "限时活动", "精灵印象", "累计登录送",
        )

        /**
         * 推广弹窗右上角关闭钮（比例换算到基准屏 2670×1200）。
         *
         * 实测：1280×720 云机上弹窗 X 在 (1006,145) ⇒ 0.7859×0.2014 ⇒ 基准 (2098,242)。
         * **只点这里，绝不点底部「去看看吧」**（会跳活动/商店页，回不到世界）。
         */
        private const val PROMO_CLOSE_X = 2098f
        private const val PROMO_CLOSE_Y = 242f

        private const val CARD_CLOSE_X = 200f
        private const val CARD_CLOSE_Y = 500f

        /**
         * 「闪耀大赛」徽章探测时长（毫秒）。
         *
         * 搜索结果是同一帧内出现的，2 秒内没有徽章就是没有（旧值 30 秒纯属白等）。
         * 2026-11-27 调优到 5s 后的实测：单轮从 ~90s 降到 ~35s。
         */
        private const val NOT_IN_BATTLE_PROBE_MS = 3_500L
        private const val ROW_TAP_VERIFY_MS = 4_000L
        private const val DIALOG_SETTLE_MS = 2_200L
        private const val JOIN_PROTOCOL_WAIT_MS = 30_000L
        private const val LEAVE_PANEL_WAIT_MS = 7_000L
        private const val REPORT_BURST_TAPS = 40
        /** 对局僵死阈值：动作计数这么久不增长即判「这局已结束/帧已断」。 */
        private const val STALE_BATTLE_MS = 120_000L
        private const val WORLD_TAP_TRIES = 12
        private const val MAX_SCREENSHOT_NULLS = 15
        private const val OCR_TIMEOUT_MS = 6_000L

        /** 世界 HUD 判据：左下角图标条亮像素占比。 */
        // 世界 HUD 判据区已改为比例（WORLD_BOX_REL，见 COORDS 附近注释）；仅阈值保留绝对值。
        private const val WORLD_BRIGHT_MIN = 0.06f

        /** 池轮询间隔（无可认领时）。 */
        private const val POOL_POLL_MS = 30_000L

        /** 心跳间隔（服务端租约 90s，40s 一次留足容错）。 */
        private const val HEARTBEAT_MS = 40_000L
    }

    /** 引擎状态（UI/看板消费）。 */
    sealed interface State {
        data object Idle : State
        data class Working(val uin: Long, val poolId: String, val step: String) : State
        data class Waiting(val reason: String) : State
        data class Error(val reason: String) : State
    }

    @Volatile
    var state: State = State.Idle
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var job: Job? = null
    private val ocr = SpectateOcr()
    private val random = Random()

    /** 已完成的观战局数（本次运行）。 */
    @Volatile
    var roundsDone: Int = 0
        private set

    /**
     * 设备级故障（不是「这个号不在对局」那种业务性 false）。
     *
     * 存在理由（用户口径 2026-11-26）：输入失败/坐标不匹配时脚本若继续往下走，
     * 后面那些点击的前提都不成立，会盲点到好友行上弹个人卡片。
     * 故此类故障**置位即熔断**：本轮立刻结束，主循环暂停 60s 并把原因挂到状态里，
     * 宁可停住等人看，也不许带病乱点。
     */
    /** 本局是否已进对局（协议确认后置真；心跳据此上报 spectating）。 */
    @Volatile
    private var inBattle: Boolean = false

    /**
     * 本局 matchKey（双方 uin 排序拼接；进对局后由协议快照给出）。
     *
     * 用途：心跳上报 → 服务端存 `match_key`，跨设备可判「同一局」不重复观战。
     */
    @Volatile private var currentMatchKey: String? = null

    /** 游戏缺失日志限流时间戳。 */
    private var lastGameMissingLogAt = 0L

    /** 本轮是否已下发过影子任务（中局一次 / 结算一次，二选一）。 */
    @Volatile private var shadowPublished: Boolean = false

    /**
     * 搜索页是否还开着（进程内记忆）。
     *
     * 为什么不能只靠 OCR 判：`waitText(SEARCH_PAGE_MARKERS, 1s)` 偶发不命中（OCR 抖动），
     * 一旦误判成「不在搜索页」就会走慢路径去**重新拉起游戏**（A 端实测：这会触发加载页，
     * 单轮从 13 秒膨胀到 2 分钟以上）。记忆 + OCR 双判据：任一为真就走快路径。
     */
    @Volatile private var searchPageOpen: Boolean = false

    @Volatile
    private var deviceFault: String? = null

    fun start() {
        if (job?.isActive == true) return
        job = scope.launch { runLoop() }
    }

    fun stop() {
        job?.cancel()
        job = null
        state = State.Idle
    }

    fun shutdown() {
        stop()
        scope.cancel()
        ocr.close()
    }

    // ── 主循环 ──────────────────────────────────────────────────────

    private suspend fun runLoop() {
        while (true) {
            // 能力前置：截图是全部判据的地基。API<30 且无投影会话时**连号都不要认领**——
            // 认领后必然卡在 enter_world，白占租约还污染「他在观战」的池内状态（L1-019 不静默）。
            // 能力前置 ②：**游戏是否还装着**。云机被重置/卸载后引擎会每 8 秒
            // `launch_game` 空转、并反复把号 error 释放，污染池状态（2026-11-27 实测：
            // grp-2 出现 10 条 last_reason=error 全由「游戏包不存在」引起）。
            if (!gameInstalled()) {
                state = State.Error("capability_missing:game_not_installed")
                // 60s 限流留痕：巡检只靠日志/协议判断，这条必须能看到
                //（否则线上只会表现成「状态待机、什么都不做」）
                val nowMs = System.currentTimeMillis()
                if (nowMs - lastGameMissingLogAt > 60_000L) {
                    lastGameMissingLogAt = nowMs
                    Log.w(TAG, "CAPABILITY_MISSING game_not_installed：暂停认领，等待安装")
                }
                delay(POOL_POLL_MS)
                continue
            }
            val missing = screenshotCapabilityMissing()
            if (missing != null) {
                state = State.Error(missing)
                delay(POOL_POLL_MS)
                continue
            }
            when (val pick = scheduler.pickAndClaim()) {
                is PoolScheduler.Pick.Unavailable -> {
                    state = State.Waiting("池不可用：${pick.reason}")
                    delay(POOL_POLL_MS)
                }
                PoolScheduler.Pick.NothingAvailable -> {
                    state = State.Waiting("号池暂无可认领（他人观战中/冷却）")
                    delay(POOL_POLL_MS)
                }
                is PoolScheduler.Pick.Selected -> {
                    val ok = runRound(pick)
                    if (ok) {
                        roundsDone++
                        deviceFault = null
                    } else {
                        scheduler.release(pick, "error")
                    }
                    // 熔断：设备级故障（输入不进去 / 坐标不匹配 / 能力缺失）时整轮停 60s，
                    // 不继续认领下一个号——否则下一步的盲点会落在好友行上弹个人卡片。
                    val fault = deviceFault
                    if (fault != null) {
                        state = State.Error(fault)
                        Log.w(TAG, "熔断 60s：$fault（不继续认领，避免盲点）")
                        delay(60_000)
                    } else {
                        delay(2_000)
                    }
                }
            }
        }
    }

    /**
     * 单轮：认领 → 导航 → 观战 → 结算。
     *
     * 释放语义：
     * - 成功结算 → `release(settled)`（服务端写冷却窗，别的设备短期内不再重复搜）；
     * - 判定「不在闪耀大赛」→ `release(not_in_battle)`；
     * - 中途异常 → `error`（让服务端尽快把该 ID 放回池子）。
     */
    private suspend fun runRound(pick: PoolScheduler.Pick.Selected): Boolean {
        val hbJob = scope.launch {
            var tick = 0
            while (true) {
                delay(HEARTBEAT_MS)
                // 只有协议确认进对局后才报 spectating（否则池里会显示「观战中」但其实没进，
                // 别的设备据此跳过 → 白白浪费一轮；2026-11-27 自查发现）
                scheduler.heartbeat(pick, null, spectating = inBattle)
                // 设备看板（ADR-416 D5 / ADR-418 批 3）：每 2 次心跳报一次（≈80s）。
                // 与心跳错频，避免每个心跳都多打一次请求。
                if (++tick % 2 == 0) reportDevice(pick.uin)
            }
        }
        inBattle = false
        shadowPublished = false
        currentMatchKey = null
        try {
            // **快路径**：已在好友搜索页 ⇒ 只做「清空→写号→搜索→判徽章」（约 8~12 秒）。
            // 慢路径（每轮重进一次面板 + 弹窗探测）要 ~35 秒，纯粹白花：
            // 人也是连着在同一个搜索框里搜下一个号（用户口径 2026-11-27）。
            // 残留确认弹窗（上一轮抛异常留下的）：服务端会话已过期，按钮是禁用态，
            // 必须先点外部关掉再往下走，否则整轮都点不动（B 端实测）。
            dismissStaleDialog()
            // 上一局的结算/观战获得覆盖层会挡住一切点击与输入
            // （A 端实测：覆盖层没清掉时下一轮 writeUin 恒失败）⇒ 每轮开头先清
            dismissSettle()
            // 记忆位只用来省一次 OCR，但**不能压过事实**：若 OCR 明确看不到搜索页特征，
            // 说明记忆已过时（传送/掉线/回主界面），按「不在搜索页」处理。
            val ocrOnSearch = waitText(SEARCH_PAGE_MARKERS, 1_000, quiet = true) != null
            val onSearchPage = ocrOnSearch || (searchPageOpen && inGame() && isWorldScreen().not())
            if (!ocrOnSearch) searchPageOpen = false
            if (onSearchPage) {
                step("search_reuse")
                if (!ensureCapture()) return false
            } else {
                step("ensure_capture")
                if (!ensureCapture()) return false
                step("enter_world")
                // 前台**必须**是游戏（否则我们可能在操作自己的 App 界面——像素判据会被
                // 本应用的按钮骗过）。不在游戏里就先拉起，再判世界。
                if (!inGame() || !isWorldScreen()) {
                    step("launch_game")
                    if (!launchGame()) return false
                    delay(1_500)
                }
                handleBlockingUi()
                if (!ensureWorld()) return false
                step("open_search")
                if (!openFriendSearch()) return false
            }
            step("input_uin")
            val joinResult = searchAndJoin(pick.uin)
            when (joinResult) {
                JoinResult.JOINED -> Unit
                JoinResult.NOT_IN_BATTLE -> {
                    // **不关面板**：下一轮直接复用搜索页（openFriendSearch 有「已在搜索页」快路径）。
                    // 关面板+回世界一轮要 ~20 秒，且没有任何收益（人也是连着搜下一个号）。
                    scheduler.release(pick, "not_in_battle")
                    state = State.Waiting("$uin 不在闪耀大赛")
                    return false
                }
                JoinResult.FAILED -> {
                    returnToWorld()
                    return false
                }
            }
            step("spectating")
            inBattle = true
            currentMatchKey = SlimCaptureService.lastSession.matchKey()
            Log.i(TAG, "MATCH_KEY=${currentMatchKey ?: "-"} uin=${pick.uin}")
            state = State.Working(pick.uin, pick.poolId, "spectating")
            val before = replayDirs()
            val tapJob = scope.launch { reportTapLoop() }
            val settled = waitSettle(before, 45 * 60_000)
            tapJob.cancel()
            if (!settled) {
                Log.w(TAG, "结算超时 uin=${pick.uin}")
                return false
            }
            // 结算名单里的对手 uin 只做留痕（2026-11-27 用户拍板：不再做影子/双视角，
            // 所有设备都是主监控；影子能力保留给将来的好友对战 UI）
            val op = SlimCaptureService.lastSession.settleOpponentUin
            if (op > 0L) Log.i(TAG, "SETTLE_OPPONENT watched=${pick.uin} opponent=$op")
            // 结束后游戏**自己**回世界主界面（2026-11-27 A/B 双端实测），不需要连点。
            // 只在没回到世界时才点一次安全点兜底（空白处点击无副作用）。
            if (!isWorldScreen()) {
                tapAt20x9(SAFE_TAP_X, SAFE_TAP_Y, "结算兜底点")
                delay(1_500)
            }
            returnToWorld()
            scheduler.release(pick, "settled")
            state = State.Working(pick.uin, pick.poolId, "settled")
            return true
        } catch (t: Throwable) {
            Log.w(TAG, "本轮异常: ${t.javaClass.simpleName}")
            return false
        } finally {
            hbJob.cancel()
            // 每轮退出都尝试上传一次（幂等：无待传语料 ⇒ NothingToUpload，仅一次目录扫描）。
            // 放在 finally 而非只在结算后：not_in_battle / 超时 / 异常等路径也要能把**上一轮积压**
            // 送出去，否则积压只在「成功结算」时才释放（见 ADR-418 批 3）。
            uploadPendingCorpus()
        }
    }

    /// 上传本地已落盘观战语料（ADR-416 D4 通道，ADR-418 批 3 接线）。
    ///
    /// - 成功 ⇒ `SpectateUploader` 内部删除已上传目录（省空间）；
    /// - 失败 ⇒ 本地保留，下轮再试，原因进 logcat（L1-019 不静默）；
    /// - 未配置 uploader / 未登录 ⇒ 跳过并留痕（不是错误，是形态）。
    private suspend fun uploadPendingCorpus() {
        val up = uploader ?: return
        val acc = accountIdProvider()?.takeIf { it.isNotBlank() } ?: run {
            Log.w(TAG, "UPLOAD 跳过：无账号 id（未登录？）")
            return
        }
        val root = File(context.filesDir, "battle_replay")
        val outcome = try {
            withContext(Dispatchers.IO) { up.uploadPending(root, acc, appVersion) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (t: Throwable) {
            SpectateUploader.Outcome.Failed("exception:${t.javaClass.simpleName}")
        }
        when (outcome) {
            is SpectateUploader.Outcome.Uploaded ->
                Log.i(TAG, "UPLOAD ok ledger=${outcome.ledgerId} battles=${outcome.battles} bytes=${outcome.bytes}")
            is SpectateUploader.Outcome.Failed ->
                Log.w(TAG, "UPLOAD fail reason=${outcome.reason}（本地保留，下轮重试）")
            SpectateUploader.Outcome.NothingToUpload -> Unit
        }
    }

    /// 设备状态上报（`POST /spectate/report`，管理端看板消费；ADR-416 D5）。
    ///
    /// `protocolOk` 是**自由文本**（服务端口径 `ok` / `degraded` / `down`）：
    /// - `down` = 采集服务没跑（此时观战是白观，语料不落盘）；
    /// - `degraded` = 设备级故障熔断中；
    /// - `ok` = 采集在跑。
    private suspend fun reportDevice(watchingUin: Long) {
        val protocolOk = when {
            deviceFault != null -> "degraded"
            SlimCaptureService.instance == null -> "down"
            else -> "ok"
        }
        val pending = try {
            withContext(Dispatchers.IO) { countPendingCorpus() }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Throwable) {
            0
        }
        try {
            poolApi.report(watchingUin.takeIf { it > 0L }, protocolOk, pending, appVersion, null)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (t: Throwable) {
            Log.w(TAG, "report 异常: ${t.javaClass.simpleName}")
        }
    }

    /// 本地待上传局数（`battle_replay/<gameUid>/<battle>/frames.jsonl` 计数）。
    private fun countPendingCorpus(): Int {
        val root = File(context.filesDir, "battle_replay")
        if (!root.isDirectory) return 0
        return root.listFiles()?.sumOf { uidDir ->
            uidDir.listFiles()?.count { it.isDirectory && File(it, "frames.jsonl").isFile } ?: 0
        } ?: 0
    }

    private suspend fun step(name: String) {
        val cur = state
        if (cur is State.Working) state = cur.copy(step = name)
        Log.i(TAG, "STEP $name")
    }

    private var uin: Long = 0L

    // ── 设备前置 ────────────────────────────────────────────────────

    /** 起采集服务（VPN）。采集没跑 = 白观战（语料不落盘、对手 uin 也拿不到）。 */
    private suspend fun ensureCapture(): Boolean {
        if (SlimCaptureService.instance != null) return true
        val started = runCatching {
            val intent = Intent(context, SlimCaptureService::class.java).apply {
                action = SlimCaptureService.ACTION_START
                putExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE, GAME_PKG)
            }
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }.onFailure {
            // 前台服务类型/权限不符会在这里抛（Android 14+ 的 mediaProjection 类型即典型）
            Log.w(TAG, "启动采集服务失败: ${it.javaClass.simpleName}: ${it.message?.take(160)}")
        }.isSuccess
        if (!started) {
            state = State.Error("capture_start_failed")
            return false
        }
        // 等实例就绪（VPN 建立 + FFI start 需要时间）
        repeat(24) {
            delay(500)
            if (SlimCaptureService.instance != null) return true
        }
        // 采集起不来最常见原因 = 从未授权 VPN（establish 返回 null，无异常日志）。
        // 这里把授权失败显式区分出来，调用方据此引导用户点「授权采集」。
        state = State.Error("capture_unavailable:need_vpn_consent")
        return false
    }

    private fun launchGame(): Boolean {
        val launch = context.packageManager.getLaunchIntentForPackage(GAME_PKG) ?: return false
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching { context.startActivity(launch) }.isSuccess
    }

    // ── 世界 / 面板 ─────────────────────────────────────────────────

    /** 等进入世界（左下角 HUD 图标像素判据；不用任务提示文本——每账号不同）。 */
    private suspend fun ensureWorld(): Boolean {
        repeat(20) {
            if (isWorldScreen()) return true
            if (waitText(listOf("进入世界"), 6_000, quiet = true) != null) {
                tap("enter_world", "进入世界")
                repeat(12) {
                    delay(5_000)
                    if (isWorldScreen()) return true
                }
            }
            handleBlockingUi()
        }
        state = State.Error("no_world")
        return false
    }

    private suspend fun openFriendSearch(): Boolean {
        // 残留态优先：上一轮可能停在好友/搜索页（判「不在对局」后不一定会关干净），
        // 此时再点「头像/好友」只会把面板点掉或点空（A 端实测空转）。
        if (waitText(SEARCH_PAGE_MARKERS, 1_500, quiet = true) != null) {
            Log.i(TAG, "已在搜索页，跳过打开面板")
            searchPageOpen = true
            return true
        }
        tap("avatar", "世界")
        if (waitText(listOf("好友"), 8_000, quiet = true) == null) {
            handleBlockingUi(rounds = 2)
            tap("avatar", "世界重试")
            if (waitText(listOf("好友"), 8_000, quiet = true) == null) {
                state = State.Error("no_main_menu")
                return false
            }
        }
        // 主菜单项按 **OCR 文本**定位（不按固定坐标）：菜单是边角锚定布局，20:9 与 16:9
        // 位置不同，固定坐标在 A 端实测点空（面板没开，后面全空转）。文字按钮一律走 OCR。
        // A 端实测：主菜单项的热区在**图标**上，文字标签在图标下方（OCR 只能读到标签）。
        // 故按标签中心向上偏移 6.5% 屏高（图标/标签间距随 UI 缩放，用比例而非像素）。
        if (!tapAboveText(listOf("好友"), "主菜单好友", dyRatio = 0.065f)) {
            tap("menu_friend", "主菜单好友(档案兜底)")
        }
        if (waitText(listOf("好友推荐", "搜索好友", "好友列表"), 20_000) == null) {
            state = State.Error("no_friend_panel")
            return false
        }
        // 切搜索页 + **到位判据**（旧实现直接 delay 后当作已到位，面板没切过去就盲点搜索框）
        repeat(2) { attempt ->
            tap("tab_search_friend", "搜索好友页签 tmp=${attempt + 1}")
            if (waitText(SEARCH_PAGE_MARKERS, 6_000, quiet = true) != null) {
                searchPageOpen = true
                return true
            }
        }
        state = State.Error("no_search_page")
        return false
    }

    /**
     * 清掉「结算/观战获得」覆盖层：识别到就用**固定安全点**连点（最多 5 次）。
     *
     * 为什么不用找按钮：这类覆盖层每次布局都有细微差异，而空白处的点击没有副作用
     * （用户 2026-11-27 明确：主界面任务模型那块怎么点都不会错）。
     */
    private suspend fun dismissSettle(): Boolean {
        repeat(5) {
            if (waitText(SETTLE_MARKERS, 1_200, quiet = true) == null) return true
            tapAt20x9(SAFE_TAP_X, SAFE_TAP_Y, "结算安全点")
            delay(1_200)
        }
        return waitText(SETTLE_MARKERS, 800, quiet = true) == null
    }

    /**
     * 清掉残留的「是否传送并观战」确认弹窗：识别到就点弹窗外部关掉。
     *
     * 为什么必须清：这类弹窗一旦因为异常没被确认，服务端那局的会话就过期了，
     * 弹窗上的按钮会进入**禁用态**——此时谁都点不动，整轮就此卡死。
     */
    private suspend fun dismissStaleDialog() {
        // 判据用弹窗里**最清晰的两个按钮/正文片段**：实测「是否传送并观战」这句 OCR 常读不全，
        // 而「仅传送」四个字稳定可读（2026-11-27 B 端实测：漏判→弹窗残留→后续 input_failed 熔断）。
        if (waitText(listOf("仅传送", "是否传送并观战", "该玩家正在进行"), 1_200, quiet = true) == null) return
        Log.w(TAG, "发现残留确认弹窗 → 点外部关闭")
        tapAt20x9(150f, 600f, "关残留弹窗")
        delay(1_200)
    }

    /** 目标游戏是否仍安装（云机被重置/卸载后为 false）。 */
    private fun gameInstalled(): Boolean = runCatching {
        context.packageManager.getLaunchIntentForPackage(GAME_PKG) != null
    }.getOrDefault(false)

    /** 前台是否是目标游戏（比像素判据更硬的「我在哪」判据）。 */
    private fun inGame(): Boolean = SpectateA11yService.foregroundPackage() == GAME_PKG

    /** 世界判据：左下角图标条亮像素占比（实测世界 0.12+ / 结算 0.00 / 观战 0.001）。 */
    private suspend fun isWorldScreen(): Boolean {
        val bmp = screenshot() ?: return false
        try {
            // 比例区 → 实际像素（不同分辨率/宽高比设备通用）
            val left = (WORLD_BOX_REL[0] * bmp.width).toInt()
            val top = (WORLD_BOX_REL[1] * bmp.height).toInt()
            val right = (WORLD_BOX_REL[2] * bmp.width).toInt()
            val bottom = (WORLD_BOX_REL[3] * bmp.height).toInt()
            var bright = 0
            var total = 0
            var y = top
            while (y < bottom && y < bmp.height) {
                var x = left
                while (x < right && x < bmp.width) {
                    val c = bmp.getPixel(x, y)
                    val lum = ((c shr 16 and 0xFF) * 299 + (c shr 8 and 0xFF) * 587 + (c and 0xFF) * 114) / 1000
                    if (lum >= 200) bright++
                    total++
                    x += 4
                }
                y += 4
            }
            if (total == 0) return false
            return bright.toFloat() / total >= WORLD_BRIGHT_MIN
        } finally {
            bmp.recycle()
        }
    }

    // ── 搜索与进局 ──────────────────────────────────────────────────

    private enum class JoinResult { JOINED, NOT_IN_BATTLE, FAILED }

    private suspend fun searchAndJoin(target: Long): JoinResult {
        uin = target
        // 不再点「清空」：ACTION_SET_TEXT 是整段替换，多一次盲点只会打断面板动画
        // （2026-11-26 B 端云机实测：面板未完成弹出时点空白区会把面板关掉，随后恒等不到输入框）
        tap("search_input", "搜索框")
        delay(800)
        if (!writeUin(target)) {
            // 设备级故障：输入不进去 ⇒ 后面的搜索/行点击前提全不成立，必须熔断
            deviceFault = "input_failed"
            state = State.Error("input_failed")
            return JoinResult.FAILED
        }
        delay(600)
        tap("btn_search", "搜索按钮")
        // 搜索必须真的生效：推荐列表有多枚「精灵对决」徽章，搜索结果只剩目标那一行
        var applied = false
        for (i in 1..3) {
            delay(1_500)
            if (ocrCountText("精灵对决") < 2) {
                applied = true
                break
            }
            tap("btn_search", "搜索按钮重试")
        }
        if (!applied) {
            Log.w(TAG, "搜索未生效 uin=$target")
            return JoinResult.NOT_IN_BATTLE
        }
        // ② **只看不点**：结果行上有「闪耀大赛」徽章才说明目标在该对局。
        // 用户口径（2026-11-26）：判定纯 OCR，不许用「点一下看反应」当探测——
        // 旧实现是「先点行 → 是弹窗还是卡片」，探错就弹个人卡片，屏幕上表现为反复点卡片。
        val rowHit = waitText(listOf("闪耀大赛"), NOT_IN_BATTLE_PROBE_MS) ?: return JoinResult.NOT_IN_BATTLE
        val rowCy = rowHit.second.centerY().toFloat()
        // ③ 确认后才点一次「观战」圆钮；只点一次，不许 dy 阶梯试错。
        tapAt(xy("row_watch").first, rowCy, "结果行观战圆钮")
        if (waitText(listOf("该玩家正在进行", "传送并观战"), ROW_TAP_VERIFY_MS, quiet = true) == null) {
            // 没弹观战窗而是弹了个人卡片 ⇒ **坐标档案与设备宽高比不匹配**（配置错误），
            // 关掉卡片并显式报错，不许静默换位置重试（L1-019：错要能被看见）。
            if (waitText(CARD_MARKERS, 1_500, quiet = true) != null) {
                tapAt20x9(CARD_CLOSE_X, CARD_CLOSE_Y, "点空白关个人卡片")
                delay(1_200)
                deviceFault = "coord_mismatch:row_watch_hit_card"
                state = State.Error("coord_mismatch:row_watch_hit_card")
                return JoinResult.FAILED
            }
            return JoinResult.NOT_IN_BATTLE
        }
        delay(DIALOG_SETTLE_MS)
        // 一旦点下「传送并观战」就离开了搜索页（传送会关闭好友面板）⇒ 记忆位必须复位，
        // 否则下一轮误判「还在搜索页」，直接在游戏世界里写学号 → input_failed 熔断
        //（2026-11-27 B 端实测：传送成功但未进对局后连续熔断）。
        searchPageOpen = false
        // 弹窗按钮是文字 ⇒ 优先 OCR 精确点（跨宽高比安全），坐标档案仅兜底
        if (!tapTextExact(listOf("传送并观战"), "传送并观战")) {
            // 兜底：档案里有坐标就用，没有也不许抛异常中断整轮
            //（2026-11-27 B 端事故：16:9 档案缺 dialog_watch → IllegalStateException →
            //  弹窗留在屏幕上，服务端会话过期后按钮永久禁用，表现为「点了没反应」）
            val fallback = runCatching { xy("dialog_watch") }.getOrNull()
            if (fallback != null) {
                tapAt(fallback.first, fallback.second, "传送并观战(档案兜底)")
            } else {
                Log.w(TAG, "dialog_watch 坐标缺失（档案=${activeProfile.name}），跳过兜底点击")
            }
        }
        if (!leftFriendPanel(LEAVE_PANEL_WAIT_MS)) return JoinResult.NOT_IN_BATTLE
        if (waitProtocolBattle(JOIN_PROTOCOL_WAIT_MS)) return JoinResult.JOINED
        return JoinResult.NOT_IN_BATTLE
    }

    /**
     * 写 uin：**节点直写**（`ACTION_SET_TEXT`）+ 精确回读。
     *
     * 实测坑（2026-11-26）：点完输入框立刻写会落在「窗口树还没起来」的空窗里；
     * 先轮询等可编辑节点出现再写，写完读回**必须完全相等**（历史上双写串
     * `10764961076496` 因为「包含」判断被放过，结果搜索空查询）。
     */
    private suspend fun writeUin(value: Long): Boolean {
        val text = value.toString()
        for (attempt in 1..3) {
            // 等可编辑节点出现（B 端实测：点完输入框约 1~3s 才出现 EditText 节点）
            var ready = false
            for (i in 1..24) {
                delay(250)
                // **存在性只看节点**：空输入框的 text 是 null，早前用「text != null」当存在判据
                // ⇒ 框明明在也恒判「没有」，于是反复重点把输入框点收起，最后报 input_failed。
                if (SpectateA11yService.hasEditable()) {
                    ready = true
                    break
                }
            }
            if (!ready) {
                // 节点一直没出现：多半是面板还没落定 ⇒ **再点一次输入框**而不是继续干等
                Log.w(TAG, "writeUin: 第${attempt}次未找到可编辑节点 → 重试点输入框")
                tap("search_input", "搜索框重试")
                delay(700)
                continue
            }
            if (!SpectateA11yService.writeAnyEditable(text)) {
                Log.w(TAG, "writeUin: 第${attempt}次 ACTION_SET_TEXT 失败")
                continue
            }
            for (i in 1..12) {
                delay(250)
                // 空文本按 "" 处理后再比对（want 恒非空）
                val got = SpectateA11yService.editableText().orEmpty()
                if (got == text) return true
                if (got.isNotEmpty() && got != text) {
                    Log.w(TAG, "回读不一致 want=$text got=$got（重写）")
                    break
                }
            }
        }
        return false
    }

    /**
     * 等协议确认「已进对局」：`battle_usec != null && settle_usec == null`（契约字段）。
     *
     * 2026-11-27 事故：早前读 `phase=="BATTLE"`（契约里没有该键）⇒ 永远 false。
     */
    private suspend fun waitProtocolBattle(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val snap = SlimCaptureService.lastSession
            if (snap.inBattle()) {
                Log.i(TAG, "协议确认进对局 epoch=${snap.epoch} my=${snap.myPlayerId} enemy=${snap.enemyPlayerId}")
                return true
            }
            delay(500)
        }
        val snap = SlimCaptureService.lastSession
        Log.w(TAG, "协议未确认对局（超时）epoch=${snap.epoch} battle=${snap.battleUsec} settle=${snap.settleUsec}")
        return false
    }

    /** 离开好友面板 = 服务端受理了传送（面板还在 = 被拒/拥挤）。 */
    private suspend fun leftFriendPanel(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        var misses = 0
        while (System.currentTimeMillis() < deadline) {
            val hit = waitText(listOf("好友推荐", "好友列表", "搜索好友"), 1_500, quiet = true)
            if (hit == null) {
                misses++
                if (misses >= 2) return true
            } else {
                misses = 0
            }
            delay(500)
        }
        return false
    }

    // ── 战报 / 结算 / 回世界 ────────────────────────────────────────

    /** 战报盲点：单点固定坐标（实测命中过两次），不做纵向轮转。 */
    private suspend fun reportTapLoop() {
        // 战报按钮是纯图标，只能靠档案坐标；当前档案没标定就**跳过并留痕**，
        // 不许盲点（盲点会误触其它面板）。观战本身不受影响，只是拿不到战报面板。
        val pos = runCatching { xy("report") }.getOrNull()
        if (pos == null) {
            Log.w(TAG, "战报点未标定（档案=${activeProfile.name}），本轮不点战报")
            return
        }
        val (x, y) = pos
        for (i in 0 until REPORT_BURST_TAPS) {
            if (i > 0 && i % 5 == 0) {
                if (waitText(listOf("观战获得", "我方战况"), 1_500, quiet = true) != null) return
            }
            SpectateA11yService.tap(x, y)
            delay(1_500L + (random.nextInt(31) - 15).toLong())
        }
    }

    /**
     * 等结算：**协议 `settle_usec` 非空即结束**（`0x132c` f6 是唯一结束源），
     * 落盘目录出现只作辅助证据（落盘可能晚于结算帧）。
     */
    private suspend fun waitSettle(before: Set<String>, timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        var lastActionCount = -1
        var lastProgressAt = System.currentTimeMillis()
        while (System.currentTimeMillis() < deadline) {
            val snap = SlimCaptureService.lastSession
            if (snap.settled()) {
                Log.i(TAG, "协议确认结算 epoch=${snap.epoch} settle=${snap.settleUsec}")
                return true
            }
            // **僵死判据**（协议侧）：动作计数长时间不增长 ⇒ 对局已结束/帧已断。
            // 2026-11-27 实测：观战流里 settle_usec 可能永不到达，只能等到 45 分钟超时，
            // 期间设备白占租约、不扫下一个号（A 端卡在 514544 12 分钟即此因）。
            if (snap.actionCount != lastActionCount) {
                lastActionCount = snap.actionCount
                lastProgressAt = System.currentTimeMillis()
            } else if (System.currentTimeMillis() - lastProgressAt > STALE_BATTLE_MS) {
                Log.w(
                    TAG,
                    "对局僵死：${STALE_BATTLE_MS / 1000}s 无动作增长（actions=$lastActionCount），按结束收尾",
                )
                return true
            }
            if (replayDirs().any { it !in before }) {
                Log.i(TAG, "结算判据=语料落盘（settle_usec 未到，按落盘算结束）")
                return true
            }
            delay(500)
        }
        return false
    }

    private fun replayDirs(): Set<String> {
        val root = File(context.filesDir, "battle_replay")
        val out = mutableSetOf<String>()
        root.listFiles()?.forEach { uidDir ->
            uidDir.listFiles()?.forEach { battleDir -> out.add(battleDir.absolutePath) }
        }
        return out
    }

    /** 结算后点空白回世界（结算页没有按钮，点画面任意处即"继续"）。 */
    /**
     * 回世界（关掉残留面板）。
     *
     * 2026-11-27 A 端实测：判「不在对局」后直接 return false 会**留在好友搜索页**，
     * 下一轮开局就点「头像/好友」→ 面板本来就开着，导致整轮空转。
     * 故每轮结束（成功/失败/超时）都必须调用本方法把界面复位到世界。
     */
    private suspend fun returnToWorld(): Boolean {
        searchPageOpen = false
        repeat(WORLD_TAP_TRIES) {
            if (isWorldScreen() && !panelOpen()) return true
            // 面板开着：先点右上角 X（游戏面板**不响应返回键**，A 端实测 back 无效），
            // 再退化为系统返回键兜底
            if (panelOpen()) {
                tapAt20x9(PANEL_CLOSE_X, PANEL_CLOSE_Y, "关面板X")
                delay(1_200)
                if (panelOpen()) {
                    SpectateA11yService.back()
                    delay(1_000)
                }
            } else {
                tapAt20x9(1257f, 774f, "结算返回")
                delay(1_800)
            }
            handleBlockingUi(rounds = 1)
        }
        return isWorldScreen() && !panelOpen()
    }

    /** 是否停在某个全屏面板上（好友/搜索页判据）。 */
    private suspend fun panelOpen(): Boolean =
        waitText(PANEL_MARKERS, 1_200, quiet = true) != null

    /** 所有「挡路」文案的并集（快路径扫描用）。 */
    private val BLOCKER_MARKERS: List<String> = listOf(
        "网络状态不稳定", "请重试", "支付授权过期", "获取新授权", "系统繁忙", "稍后重试",
        "更新公告", "活动公告", "维护公告", "观战获得", "观战奖励", "我方战况", "点击继续",
    ) + CARD_MARKERS + PROMO_MARKERS

    /**
     * 一帧快扫：屏幕上是否**存在任何**挡路文案。
     *
     * 为什么要快路径：旧实现每次调用都跑 7 个分支、每支最多 2.5 秒超时（≈17 秒），
     * 一轮里被调用 3 次就是 ~50 秒净浪费（2026-11-27 实测单轮 90 秒的主因）。
     * 这里一次 OCR 判定「有没有挡路的」，没有就直接返回。
     */
    private suspend fun anyBlockerPresent(): Boolean {
        val bmp = screenshot() ?: return false
        val res = withTimeoutOrNull(OCR_TIMEOUT_MS) {
            runCatching { ocr.recognize(bmp) }.getOrNull()
        }
        bmp.recycle()
        val texts = res?.textBoxes?.map { it.text } ?: return false
        return texts.any { t -> BLOCKER_MARKERS.any { t.contains(it) } }
    }

    /** 清挡路界面：网络/支付/繁忙/公告/结算过场/个人卡片。 */
    private suspend fun handleBlockingUi(rounds: Int = 3) {
        if (!anyBlockerPresent()) return
        repeat(rounds) {
            // 用户口径（2026-11-26）：网络不稳定一律点「重试」。
            // 点 OCR 命中框中心（跨宽高比安全），点不到再退基准坐标。
            // 网络类错误文案有多个变体（2026-11-27 A 端实测：「当前网络环境不稳定…错误码(3)」），
            // 只认旧文案会漏掉 → 弹窗一直挂着，整轮卡死。
            if (waitText(
                    listOf("网络状态不稳定", "请重试", "网络环境不稳定", "检查网络设置", "错误码"),
                    2_500,
                    quiet = true,
                ) != null
            ) {
                if (!tapTextExact(listOf("重试"), "重试按钮")) tapAt20x9(1543f, 1084f, "重试(兜底)")
                delay(2_500)
                return@repeat
            }
            if (waitText(listOf("支付授权过期", "获取新授权"), 2_500, quiet = true) != null) {
                // 绝不点「前往重启」（会强制重登）
                if (!tapTextExact(listOf("取消"), "取消按钮")) tapAt20x9(1099f, 1084f, "取消(兜底)")
                delay(2_000)
                return@repeat
            }
            if (waitText(listOf("系统繁忙", "稍后重试"), 2_500, quiet = true) != null) {
                if (!tapTextExact(listOf("重试"), "重试按钮")) tapAt20x9(1543f, 1084f, "重试(兜底)")
                delay(2_500)
                return@repeat
            }
            if (waitText(listOf("更新公告", "活动公告", "维护公告"), 2_500, quiet = true) != null) {
                // 公告关闭是纯图形 X：先试 OCR 的「关闭」，再按两级基准兜底
                if (!tapTextExact(listOf("关闭", "确定"), "关闭公告")) {
                    tapAt20x9(1862f, 252f, "关闭公告")
                    delay(800)
                    tapAt20x9(1940f, 210f, "关闭公告")
                }
                delay(1_500)
                return@repeat
            }
            if (waitText(listOf("观战获得", "观战奖励", "我方战况", "点击继续"), 2_500, quiet = true) != null) {
                repeat(2) {
                    if (!tapTextExact(listOf("跳过", "点击继续"), "跳过过场")) {
                        tapAt20x9(1257f, 774f, "跳过过场")
                    }
                    delay(2_000)
                }
                return@repeat
            }
            if (waitText(CARD_MARKERS, 2_000, quiet = true) != null) {
                tapAt20x9(CARD_CLOSE_X, CARD_CLOSE_Y, "关个人卡片")
                delay(1_500)
                return@repeat
            }
            // 活动/月刊推广弹窗（2026-11-26 B 端云机实测挡在进世界之后）：
            // 底部「去看看吧」与右上角 X 位置固定（用户口径），点 X 关闭，
            // **绝不点 CTA**（会跳活动/商店页回不到世界）。
            if (waitText(PROMO_MARKERS, 2_000, quiet = true) != null) {
                // 点面板外侧的遮罩区关掉（2026-11-27 实测：这比找图形 X 稳，X 位置随弹窗变）
                tapAt20x9(150f, 600f, "点面板外关活动弹窗")
                delay(1_500)
                return@repeat
            }
        }
    }

    // ── 原语 ────────────────────────────────────────────────────────

    /** 实际屏幕尺寸（首帧截图后填充；未就绪时按基准屏兜底）。 */
    @Volatile private var screenW: Float = BASE_W
    @Volatile private var screenH: Float = BASE_H

    /** 比例坐标 → 实际像素。 */
    /** 当前生效的坐标档案（首帧后按宽高比选定；未取帧前按 20:9 兜底）。 */
    @Volatile private var activeProfile: CoordProfile = PROFILE_20X9

    /**
     * 档案坐标 → 实际像素。
     *
     * 缺键时**显式抛错**（不返回默认点）：盲点等于误触，宁可让本轮流产并报
     * `coord_missing:<name>@<profile>` 让人补标定（L1-019）。
     */
    private fun xy(name: String): Pair<Float, Float> {
        val p = activeProfile
        val (bx, by) = p.coords[name]
            ?: throw IllegalStateException("coord_missing:$name@${p.name}")
        return (bx * screenW / p.baseW) to (by * screenH / p.baseH)
    }

    private fun tap(name: String, enter: String) {
        val (x, y) = xy(name)
        tapAt(x, y, enter)
    }

    /**
     * **20:9 基准（2670×1200）常量坐标** → 实际像素后点击。
     *
     * 为什么不能用「当前档案的基准」缩放：档案的基准是**该设备自己的标定屏**
     * （16:9 云机是 1280×720），把 20:9 的常量按 1280 折算，x=2478 会算出 2478
     * （超出 1280 屏宽）⇒ 盲点到屏外死循环（2026-11-27 B 端实测：连点 6 次全落屏外）。
     * 这类常量只按 2670×1200 → 实际屏 的**比例**换算，与档案无关。
     */
    private fun tapAt20x9(baseX: Float, baseY: Float, enter: String) {
        tapAt(baseX * screenW / BASE_W, baseY * screenH / BASE_H, enter)
    }

    /** 已换算成实际像素的点击（调用方自己算好坐标时用；不要传基准屏常量）。 */
    private fun tapAt(x: Float, y: Float, enter: String) {
        val ok = SpectateA11yService.tap(x, y)
        Log.i(TAG, "TAP $enter x=${x.toInt()} y=${y.toInt()} ok=$ok")
    }

    /**
     * 取帧（两条通道，按设备能力自动选）：
     * - **无障碍 takeScreenshot**（API 30+，首选，无授权框）；
     * - **MediaProjection 兜底**（API 26~29：`takeScreenshot` 不存在，B 端云机 Android 10
     *   实测恒 null ⇒ 必须投影取帧；授权一次全进程有效，见 ProjectionConsentActivity）。
     */
    private suspend fun screenshot(timeoutMs: Long = 5_000): Bitmap? {
        // ① 无障碍（API 30+）
        val viaA11y = withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine { cont ->
                val accepted = SpectateA11yService.takeScreenshot { bmp ->
                    if (cont.isActive) cont.resume(bmp)
                }
                if (!accepted && cont.isActive) cont.resume(null)
            }
        }
        if (viaA11y != null) {
            screenW = viaA11y.width.toFloat()
            screenH = viaA11y.height.toFloat()
            activeProfile = profileFor(screenW, screenH)
            return viaA11y
        }
        // ② 投影兜底（阻塞取帧放到 IO 线程，避免卡住默认派发器）
        return withContext(Dispatchers.IO) {
            runCatching { ProjectionCapture.get(context).captureFrame() }.getOrNull()
                ?.also {
                    screenW = it.width.toFloat()
                    screenH = it.height.toFloat()
                    activeProfile = profileFor(screenW, screenH)
                }
        }
    }

    /**
     * 截图能力缺失原因（null = 可用）。
     *
     * 判定依据（B 端云机实测）：`AccessibilityService.takeScreenshot` 仅 API 30+ 存在，
     * Android 10 上既无该 API 也无投影会话 ⇒ 所有 OCR 判据恒失败。若不前置拦截，
     * 引擎会把「看不见」误报成「找不到入口」，用户无从判断该开哪个授权。
     */
    private fun screenshotCapabilityMissing(): String? {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) return null
        if (ProjectionCapture.isReady()) return null
        return "capability_missing:projection_not_authorized"
    }

    /**
     * 等目标文本出现（OCR 命中即返回；附带样本诊断）。
     *
     * 诊断口径（2026-11-27 A 端实测卡在标题页）：取帧失败与 OCR 成功但没命中是**两回事**，
     * 必须能分辨——故每 4 次未命中打一条 `OCR_SAMPLE`（前 8 条文本），取帧失败单独计。
     */
    private suspend fun waitText(
        targets: List<String>,
        timeoutMs: Long,
        quiet: Boolean = false,
    ): Pair<String, Rect>? {
        val deadline = System.currentTimeMillis() + timeoutMs
        var nullStreak = 0
        var missCount = 0
        while (System.currentTimeMillis() < deadline) {
            val bmp = screenshot()
            if (bmp == null) {
                nullStreak++
                if (nullStreak >= MAX_SCREENSHOT_NULLS * 2) {
                    Log.w(TAG, "waitText 放弃：连续取帧失败 $nullStreak targets=$targets")
                    return null
                }
                delay(600)
                continue
            }
            nullStreak = 0
            val result = withTimeoutOrNull(OCR_TIMEOUT_MS) {
                runCatching { ocr.recognize(bmp) }.getOrNull()
            }
            bmp.recycle()
            if (result != null) {
                for (box in result.textBoxes) {
                    for (t in targets) {
                        if (box.text.contains(t)) {
                            if (!quiet) Log.i(TAG, "OCR_HIT $t text=${box.text}")
                            return box.text to box.box
                        }
                    }
                }
                missCount++
                if (missCount % 4 == 1) {
                    val sample = result.textBoxes.take(20).joinToString("|") { it.text }
                    Log.w(TAG, "OCR_MISS targets=$targets sample=[$sample]")
                }
            } else {
                missCount++
                if (missCount % 4 == 1) Log.w(TAG, "OCR_FAIL 识别失败/超时 targets=$targets")
            }
            delay(900)
        }
        return null
    }

    /**
     * OCR 命中即点（**按钮文本精确等值**）：点该文本框中心。
     *
     * 为什么必须精确等值：弹窗正文「当前网络状态不稳定，**请重试**」里也含「重试」，
     * 用 contains 会点到中间那段话（用户 2026-11-26 明确指出）；按钮文本恰好是「重试」，
     * 故按 trim 后全等匹配。
     *
     * 为什么不用固定坐标：不同设备宽高比不同（A 端 2670×1200 ≈ 20:9，B 云机 1280×720 = 16:9），
     * 弹窗按屏幕比例布局，纵向换算会漂几十像素 ⇒ 点空（实测基准 1084/1200 → 650，真按钮在 592）。
     *
     * 返回是否点到了。
     */
    private suspend fun tapTextExact(
        targets: List<String>,
        name: String,
        timeoutMs: Long = 3_000,
    ): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val bmp = screenshot() ?: run { delay(600); null } ?: continue
            val result = withTimeoutOrNull(OCR_TIMEOUT_MS) {
                runCatching { ocr.recognize(bmp) }.getOrNull()
            }
            bmp.recycle()
            val box = result?.textBoxes?.firstOrNull { b ->
                val t = b.text.trim()
                targets.any { it == t }
            }
            if (box != null) {
                tapAt(box.box.centerX().toFloat(), box.box.centerY().toFloat(), "$name(OCR:${box.text})")
                return true
            }
            delay(700)
        }
        return false
    }

    /**
     * 点「文字上方的图标」：用于菜单项（A 端实测热区在图标、标签在下方）。
     *
     * @param dyRatio 向上偏移占屏高的比例（标签中心 → 图标中心）
     */
    private suspend fun tapAboveText(
        targets: List<String>,
        name: String,
        dyRatio: Float,
        timeoutMs: Long = 3_000,
    ): Boolean {
        val hit = waitText(targets, timeoutMs, quiet = true) ?: return false
        val cx = hit.second.centerX().toFloat()
        val cy = hit.second.centerY().toFloat() - dyRatio * screenH
        // 越界/顶部标题栏的命中不算数（A 端实测：面板标题「好友」被上移成 y=-31）
        if (cy < screenH * 0.05f || cy > screenH * 0.98f) {
            Log.w(TAG, "$name: OCR 命中 '${hit.first}' 上移后越界 y=${cy.toInt()}，跳过")
            return false
        }
        tapAt(cx, cy, "$name(OCR上移图标:${hit.first})")
        return true
    }

    /**
     * OCR 命中即点（**包含匹配**）：用于菜单项/页签名这类「文本可能带后缀」的元素。
     *
     * 与 [tapTextExact] 的分工：弹窗按钮必须精确等值（正文里也含「重试」字样，
     * 用包含会点到说明文字上，用户 2026-11-26 明确指出）；菜单项则相反——
     * OCR 常把图标旁文字读成「好友」+ 噪声，精确等值反而点不到。
     */
    private suspend fun tapTextContains(
        targets: List<String>,
        name: String,
        timeoutMs: Long = 3_000,
    ): Boolean {
        val hit = waitText(targets, timeoutMs, quiet = true) ?: return false
        tapAt(hit.second.centerX().toFloat(), hit.second.centerY().toFloat(), "$name(OCR:${hit.first})")
        return true
    }

    /** 单帧 OCR 统计「包含目标串的文本框数」（判列表形态：推荐列表 vs 搜索结果）。 */
    private suspend fun ocrCountText(target: String): Int {
        val bmp = screenshot() ?: return 0
        val result = withTimeoutOrNull(OCR_TIMEOUT_MS) {
            runCatching { ocr.recognize(bmp) }.getOrNull()
        }
        bmp.recycle()
        return result?.textBoxes?.count { it.text.contains(target) } ?: 0
    }
}
