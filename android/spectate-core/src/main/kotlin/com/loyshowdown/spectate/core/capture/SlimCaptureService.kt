package com.loyshowdown.spectate.core.capture

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import uniffi.loy_showdown_ffi.FfiAndroidCapture

/**
 * 轻量协议采集服务（ADR-416 D2 · 2026-11-26）。
 *
 * 与主应用的 `ProtocolCaptureVpnService`（3400+ 行，带面板/顾问/头像真值/上传统计）
 * **职责严格不同**：这里只做监控闭环需要的四件事——
 * 1. 建 TUN（只接管目标游戏，出口 socket 天然豁免，不需要逐 socket protect）；
 * 2. 交给 Rust `FfiAndroidCapture.start`（**协议解析唯一真相源**，Kotlin 侧零解析）；
 * 3. 轮询会话态：对局中/结算 + 对手 uin（`enemy_player_id`，ADR-476 起 `0x1316` 开局即有）；
 * 4. 结算时把 Rust 侧录制的 `battle_replay/v1` 落盘到 `files/battle_replay/<gameUid>/`。
 *
 * 刻意**不做**：悬浮面板、AI 建议、头像识别、账号真值判定、pvp 记录上传——那些是主应用的产品面。
 *
 * ✅ L1-003（业务全在 Rust）、L1-013（IO 收口：本服务是应用内唯一 VPN/文件写入口）、
 *    L1-018（不重算任何规则数值）
 */
class SlimCaptureService : VpnService() {

    companion object {
        private const val TAG = "LoySlimCapture"
        private const val CHANNEL_ID = "spectate_capture"
        private const val NOTIFICATION_ID = 0x5350

        const val ACTION_START = "com.loyshowdown.spectate.capture.START"
        const val ACTION_STOP = "com.loyshowdown.spectate.capture.STOP"
        const val EXTRA_TARGET_PACKAGE = "target_package"
        const val DEFAULT_TARGET_PACKAGE = "com.tencent.nrc"

        /** 与 Builder.setMtu 和 Rust start(mtu) 必须一致。 */
        private const val MTU = 1500

        /** TUN 自身地址（方向锚；见主应用 ADR-181 AD-4 v1.1 同口径）。 */
        private val TUN_ADDRESS = byteArrayOf(10, 10, 0, 2)
        private const val TUN_ADDRESS_V6 = "fd00:10:10::2"

        /** 轮询节奏：会话态 1s、语料封存检查 5s。 */
        private const val POLL_MS = 1_000L
        private const val ARCHIVE_CHECK_MS = 5_000L

        /** 最少帧数门槛：低于此不落盘（与主应用 persistBattleReplay 同口径）。 */
        private const val MIN_FRAMES = 20

        /** 当前运行实例（同进程直调，不依赖系统查询）。 */
        @Volatile
        var instance: SlimCaptureService? = null
            private set

        /**
         * 服务是否已进入「mediaProjection 类型前台」状态（[android.app.Service.startForeground] 已返回）。
         *
         * 为什么与 [instance] 分开：`instance` 只在 VPN 隧道建立成功后赋值
         * （[startCapture] 尾部），而投影授权只要求前台服务已起、与 VPN 是否就绪无关。
         * 2026-11-26 B 端云机实测：拿 `instance != null` 当「前台已就绪」判据会把
         * 「服务在跑但 VPN 未授权」误判成「没起服务」，进而在投影类型未落定时
         * 调 `getMediaProjection()` ⇒ SecurityException。
         */
        @Volatile
        var foregroundReady: Boolean = false
            private set

        /** 最近一次会话快照（设备层判「真进对局」用；解析全在 Rust）。 */
        @Volatile
        var lastSession: SessionSnapshot = SessionSnapshot.EMPTY
            private set

        /** 本次采集周期已落盘的对局目录名（诊断/上报用）。 */
        @Volatile
        var archivedBattles: Int = 0
            private set

        /** 拉起服务并异步等待「前台类型已落定」，供授权页在弹框前调用。 */
        fun awaitForeground(timeoutMs: Long = 4_000L, onReady: (Boolean) -> Unit) {
            val deadline = android.os.SystemClock.elapsedRealtime() + timeoutMs
            val handler = android.os.Handler(android.os.Looper.getMainLooper())
            val poll = object : Runnable {
                override fun run() {
                    if (foregroundReady) {
                        onReady(true)
                        return
                    }
                    if (android.os.SystemClock.elapsedRealtime() >= deadline) {
                        onReady(false)
                        return
                    }
                    handler.postDelayed(this, 100L)
                }
            }
            handler.post(poll)
        }
    }

    /**
     * 会话快照 = **对局边界事实**（`FfiFlowCollector::protocol_session_json` 契约）。
     *
     * 契约字段（`core/ffi/src/lib.rs` 单源）：`epoch` / `battle_usec` / `settle_usec` /
     * `my_player_id` / `enemy_player_id`。判定一律按这三个时间戳：
     * - **已开战** = `battle_usec != null && settle_usec == null`
     * - **已结算** = `settle_usec != null`
     *
     * 2026-11-27 事故：早前这里读的是 `phase` / `last_turn` / `in_battle` ——
     * **这三个键在契约里根本不存在**，于是 phase 恒 `-`、`inBattle` 恒 false：
     * 观战已经进去了（`my`/`enemy` 都解析出来了）仍被判「不在对局」，
     * 释放后没人等结算 ⇒ 界面卡在结算页（用户当场发现）。
     */
    data class SessionSnapshot(
        val epoch: Long,
        val starterUsec: Long?,
        val battleUsec: Long?,
        val settleUsec: Long?,
        val rosterCount: Int,
        val myPlayerId: Long,
        val enemyPlayerId: Long,
        val identityRule: String,
        /** 协议动作计数（`actions`，用于「对局是否还在推进」的活度判据）。 */
        val actionCount: Int = 0,
        /**
         * 本局 `battle_id`（结算块 `0x132c f1.f19` → `settle_json().battleId`）。
         *
         * **按字符串保存**：实测值可超 2^53（如 2883447811955757838），走 Long 再转
         * 到 JS/JSON 会丢精度。生产库 `pvp_battle_records` 已验证 526/526 互不相同。
         */
        val battleId: String? = null,
        /**
         * 结算名单里的**对手 uin**（0 = 未知）。
         *
         * 来源 = `protocolSettleRosterJson()`（`0x132c` 含结算块 f6 的 12 只，含双方 player_id）。
         * **不是对局中唯一来源**（ADR-476）：`0x1316` 的 `battle_players.enemy_team.uin`
         * 在开局帧即有（2026-11-25 实测 + ADR-433；旧注释「0x1316 不下发给观战方」已证伪）。
         * 本字段保留为**结算侧兜底与交叉校验**。
         */
        val settleOpponentUin: Long = 0L,
        /**
         * `0x1316` 双方玩家身份（ADR-476；`protocol_session_json.battle_players`）。
         *
         * 观战帧：`playerTeam` = 被观战方、`enemyTeam` = 对手；`isObserver` 是协议显式
         * 观战标志（null = 帧内无该字段，不猜）。对局中即可用，不必等结算。
         */
        val battlePlayers: BattlePlayers = BattlePlayers.EMPTY,
    ) {
        /**
         * 本局**唯一匹配键**：双方 uin 排序后拼接（`小的:大的`）。
         *
         * 同一局不论从哪一侧观战（X 观 Y / Y 观 X）算出来都是同一个键，
         * 因此可跨设备判「是不是同一局」（2026-11-27 用户口径：对局唯一性）。
         * 只有 `my>0 && enemy>0` 时才算有效——my 缺失时 enemy 的语义不确定，不猜（L1-019）。
         */
        fun matchKey(): String? {
            val my = effectiveMyPlayerId
            val enemy = effectiveEnemyPlayerId
            if (my <= 0L || enemy <= 0L) return null
            val a = minOf(my, enemy)
            val b = maxOf(my, enemy)
            return "$a:$b"
        }

        /**
         * 本方 uin：校准值优先；缺失时回落 `0x1316`（观战帧 = 被观战方）。
         *
         * 观战端「本方」= 观战锚定方，不是本机账号（ADR-454 D7 / ADR-476 D2）。
         */
        val effectiveMyPlayerId: Long
            get() = myPlayerId.takeIf { it > 0L }
                ?: battlePlayers.watchedUin.takeIf { it > 0L }
                ?: 0L

        /** 对手 uin：校准值优先；缺失时回落 `0x1316` 的 enemy_team。 */
        val effectiveEnemyPlayerId: Long
            get() = enemyPlayerId.takeIf { it > 0L }
                ?: battlePlayers.enemyTeamUin.takeIf { it > 0L }
                ?: 0L

        /** 已开战（协议已见战斗帧且尚未结算）。 */
        fun inBattle(): Boolean = battleUsec != null && settleUsec == null

        /**
         * 已结算：`settle_usec` **必须晚于** `battle_usec` 才算本局结算。
         *
         * 2026-11-27 实测：B 端 `settle=52323121 < battle=240550690`（上一局残留），
         * 若只判 `settle != null` 会把残留值当本局结束——反之 A 端 `settle> battle` 正常。
         * 故判据收紧为「settle > battle」。
         */
        fun settled(): Boolean {
            val b = battleUsec ?: return false
            val st = settleUsec ?: return false
            return st > b
        }

        companion object {
            val EMPTY = SessionSnapshot(0L, null, null, null, 0, 0L, 0L, "", 0, null, 0L)
        }
    }

    /**
     * `0x1316` 双方玩家身份（`protocol_session_json.battle_players`，ADR-476）。
     *
     * 字段路径（官方 schema）：`f6.5.1.1` / `f6.6.1.1` = 双侧 uin，`f6.5.1.2` /
     * `f6.6.1.2` = 双侧昵称，`f6.24 battler_uin` = 被观战者，`f6.17.1 is_observer`
     * = 协议显式观战标志。**观战帧 `playerTeam` = 被观战方，不是本机账号。**
     */
    data class BattlePlayers(
        val isObserver: Boolean?,
        val battlerUin: Long,
        val playerTeamUin: Long,
        val playerTeamName: String,
        val enemyTeamUin: Long,
        val enemyTeamName: String,
    ) {
        /** 观战锚定方：`battler_uin` 优先（协议明示），其次 `player_team.uin`。 */
        val watchedUin: Long get() = if (battlerUin > 0L) battlerUin else playerTeamUin

        companion object {
            val EMPTY = BattlePlayers(null, 0L, 0L, "", 0L, "")
        }
    }

    /** 解析 `protocol_session_json.battle_players`（缺字段/非对象 ⇒ EMPTY，不猜）。 */
    private fun parseBattlePlayers(o: org.json.JSONObject?): BattlePlayers {
        if (o == null) return BattlePlayers.EMPTY
        val pt = o.optJSONObject("player_team")
        val et = o.optJSONObject("enemy_team")
        val observer = if (o.has("is_observer") && !o.isNull("is_observer")) {
            o.optBoolean("is_observer")
        } else {
            null
        }
        return BattlePlayers(
            isObserver = observer,
            battlerUin = o.optLong("battler_uin", 0L),
            playerTeamUin = pt?.optLong("uin", 0L) ?: 0L,
            playerTeamName = pt?.optString("name", "") ?: "",
            enemyTeamUin = et?.optLong("uin", 0L) ?: 0L,
            enemyTeamName = et?.optString("name", "") ?: "",
        )
    }

    /**
     * 从结算名单 JSON 里取对手 uin：取最新一条记录，收集 roster 中所有 `player_id`，
     * 去掉自己（`myPlayerId`）后剩下的那个即对手。
     *
     * 形态（主应用实测 `protocol_settle_roster.jsonl`）：`[{t_wall_usec, roster:[{player_id,…}…]}]`
     */
    private fun parseSettleOpponent(raw: String, myPlayerId: Long): Long {
        return runCatching {
            val arr = org.json.JSONArray(raw)
            if (arr.length() == 0) return 0L
            val last = arr.optJSONObject(arr.length() - 1) ?: return 0L
            val roster = last.optJSONArray("roster") ?: return 0L
            val ids = mutableSetOf<Long>()
            for (i in 0 until roster.length()) {
                val pid = roster.optJSONObject(i)?.optLong("player_id", 0L) ?: 0L
                if (pid > 0L) ids.add(pid)
            }
            // 去掉自己；若自己未知（my=0），只要唯一非零 id
            val others = ids.filter { it != myPlayerId && it > 0L }
            when {
                others.size == 1 -> others.first()
                others.isEmpty() -> 0L
                else -> {
                    Log.w(TAG, "结算名单出现多个对手候选 ${others}，取最小（保守）")
                    others.min()
                }
            }
        }.getOrElse {
            Log.w(TAG, "结算名单解析失败: ${it.javaClass.simpleName}")
            0L
        }
    }

    /**
     * 从 `protocolSettleJson()` 取最新一条记录的 `settle.battleId`（字符串）。
     *
     * 形态：`[{t_wall_usec, epoch, my_player_id, settle:{battleId:"…", …}, roster:[…]}]`
     */
    private fun parseSettleBattleId(raw: String): String? = runCatching {
        val arr = org.json.JSONArray(raw)
        if (arr.length() == 0) return null
        val last = arr.optJSONObject(arr.length() - 1) ?: return null
        val settle = last.optJSONObject("settle") ?: return null
        settle.optString("battleId").takeIf { it.isNotBlank() && it != "null" }
    }.getOrElse {
        Log.w(TAG, "结算 battleId 解析失败: ${it.javaClass.simpleName}")
        null
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null
    private var tunnel: ParcelFileDescriptor? = null
    private var capture: FfiAndroidCapture? = null

    /**
     * 羁绊采集进行中（ADR-431）：暂停 5s 轮询的「结算封存」。
     *
     * 排行页面每页只有几十帧，轮询的 [maybeArchive] 会把它当对局语料取走，
     * 再因 [MIN_FRAMES] 门槛直接丢弃（主应用同位置刻意不做该过滤）。
     */
    @Volatile
    private var harvestMode = false

    /** 封存槽互斥：轮询封存与按需快照都做 take，必须串行（单槽先到先得）。 */
    private val archiveLock = Any()

    fun setHarvestMode(on: Boolean) {
        harvestMode = on
    }
    private var lastArchivedAt = 0L
    private var diagTick = 0L
    /** 最后一帧墙钟锚点 + 变化时刻（冻结判据：帧不走就重建隧道）。 */
    private var lastFrameAnchor = 0L
    private var lastFrameChangeAt = System.currentTimeMillis()

    /** 帧停走多久算冻结（毫秒）。 */
    private val FRAME_STALL_MS = 45_000L

    /** 通道健康连续异常计数（≥2 触发隧道重建）。 */
    private var badHealthStreak = 0
    /** 当前采集目标包名（重建隧道时复用）。 */
    @Volatile private var currentTargetPackage: String = DEFAULT_TARGET_PACKAGE
    private var dumpedBattleJson = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val target = intent.getStringExtra(EXTRA_TARGET_PACKAGE)
                    ?.takeIf { it.isNotBlank() } ?: DEFAULT_TARGET_PACKAGE
                startForegroundCompat("观战监控 · 协议采集中")
                startCapture(target)
            }
            ACTION_STOP -> stopCapture()
            null -> Unit
        }
        return START_STICKY
    }

    override fun onRevoke() {
        // 系统/其它 VPN 抢占：显式收尾，不假装还在采集（L1-019）
        Log.w(TAG, "VPN 被系统撤销")
        stopCapture()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopCapture()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): android.os.IBinder? = null

    // ── 采集生命周期 ────────────────────────────────────────────────

    private fun startCapture(targetPackage: String) {
        currentTargetPackage = targetPackage
        if (capture != null) {
            Log.i(TAG, "已在采集，忽略重复启动")
            return
        }
        val builder = try {
            Builder()
                .setSession("洛克观战监控 · 协议采集")
                .setMtu(MTU)
                .addAddress("10.10.0.2", 32)
                .addRoute("0.0.0.0", 0)
                .addAddress(TUN_ADDRESS_V6, 64)
                .addRoute("::", 0)
        } catch (t: Throwable) {
            fail("vpn_config:${t.javaClass.simpleName}")
            return
        }
        try {
            // 只接管目标游戏：本应用出口 socket 天然豁免，不需要逐 socket protect()
            builder.addAllowedApplication(targetPackage)
        } catch (t: Throwable) {
            fail("target_unavailable:$targetPackage")
            return
        }
        val descriptor = try {
            builder.establish()
        } catch (t: Throwable) {
            fail("establish_exception:${t.javaClass.simpleName}")
            return
        }
        if (descriptor == null) {
            // 授权失效（用户撤销 / 被系统清理）：显式失败，不假装在采集
            fail("establish_null:no_permission_or_vpn_taken")
            return
        }
        val handle = try {
            FfiAndroidCapture.start(descriptor.fd, MTU.toUShort(), false, TUN_ADDRESS, null)
        } catch (t: Throwable) {
            runCatching { descriptor.close() }
            fail("ffi_start:${t.javaClass.simpleName}")
            return
        }
        tunnel = descriptor
        capture = handle
        instance = this
        archivedBattles = 0
        Log.i(TAG, "采集启动成功 target=$targetPackage")

        job?.cancel()
        job = scope.launch {
            var lastArchiveCheck = 0L
            while (isActive) {
                delay(POLL_MS)
                val h = capture ?: break
                // 诊断留痕（每 5 拍 ≈5s）：观战是否真的进了协议对局、对手 uin 有没有出来。
                // 2026-11-27 实测：「游戏已进观战（观战获得弹窗）但 waitProtocolBattle 判失败」，
                // 只能靠这条日志区分「协议没解析出 BATTLE」还是「战斗帧陈旧」。
                // 首次进入对局时把原始 JSON dump 一次（截断 2000 字）：定位「对手 uin 在哪个字段」。
                // 2026-11-27 实测：观战流 battle_usec 有值但 my/enemy 全 0，只能看原始面。
                if (!dumpedBattleJson && lastSession.inBattle()) {
                    dumpedBattleJson = true
                    Log.i(TAG, "BATTLE_JSON " + h.protocolSessionJson().take(2_000))
                }
                diagTick++
                // **通道健康自愈**（ADR-306 W1 三态）：会话冻结时协议状态不再更新，
                // 2026-11-27 实测两台都出现「VPN 有流量但 battle/roster/settle 全停在上一局」。
                // 这里每 5 拍读一次 health，连续 2 次非 alive 就重建隧道（停旧隧道→重连）。
                if (diagTick % 5L == 0L) {
                    val health = runCatching { h.captureHealthJson() }.getOrNull().orEmpty()
                    Log.i(TAG, "HEALTH $health")
                    // **冻结判据（关键）**：`state` 只在收帧时更新，冻结时仍报 healthy
                    //（2026-11-27 实测 A 端 totalFrames 卡在 3584 达 16 分钟、state 依旧 healthy）。
                    // 所以真正的判据是「最后一帧墙钟有没有往前走」。
                    val lastFrame = runCatching {
                        org.json.JSONObject(health).optString("lastFrameUsec").toLongOrNull() ?: 0L
                    }.getOrDefault(0L)
                    val unhealthy = health.contains("\"state\":\"dead\"") ||
                        health.contains("\"state\":\"degraded\"")
                    if (lastFrame > lastFrameAnchor) {
                        lastFrameAnchor = lastFrame
                        lastFrameChangeAt = System.currentTimeMillis()
                        badHealthStreak = 0
                    } else if (System.currentTimeMillis() - lastFrameChangeAt > FRAME_STALL_MS) {
                        badHealthStreak++
                        Log.w(
                            TAG,
                            "帧停走 ${System.currentTimeMillis() - lastFrameChangeAt}ms" +
                                "（lastFrameUsec=$lastFrameAnchor state=${if (unhealthy) "unhealthy" else "healthy"}）",
                        )
                        if (badHealthStreak >= 2) {
                            Log.w(TAG, "通道冻结 → 重建采集隧道")
                            badHealthStreak = 0
                            restartTunnel()
                            return@launch
                        }
                    }
                }
                if (diagTick % 6L == 0L) {
                    // 协议快照（每 ≈6s）：用于回答「中途加入后身份/名单会不会补上来」
                    Log.i(
                        TAG,
                        "SESSION epoch=${lastSession.epoch} starter=${lastSession.starterUsec} " +
                            "battle=${lastSession.battleUsec} settle=${lastSession.settleUsec} " +
                            "roster=${lastSession.rosterCount} my=${lastSession.myPlayerId} " +
                            "enemy=${lastSession.enemyPlayerId} rule=${lastSession.identityRule} " +
                            // ADR-476：0x1316 双方身份（对局中即可用；obs=null 表示帧内无标志）
                            "p1316=${lastSession.battlePlayers.playerTeamUin}/" +
                            "${lastSession.battlePlayers.enemyTeamUin} " +
                            "obs=${lastSession.battlePlayers.isObserver}",
                    )
                }
                // ① 会话态（对局/结算 + 对手 uin）
                runCatching {
                    val json = JSONObject(h.protocolSessionJson())
                    // ADR-476：对局中的双方身份（0x1316 开局帧即有；结算名单只作兜底）。
                    val battlePlayers = parseBattlePlayers(json.optJSONObject("battle_players"))
                    val calibMy = json.optLong("my_player_id", 0L)
                    val calibEnemy = json.optLong("enemy_player_id", 0L)
                    val effectiveMy = calibMy.takeIf { it > 0L }
                        ?: battlePlayers.watchedUin.takeIf { it > 0L }
                        ?: 0L
                    val effectiveEnemy = calibEnemy.takeIf { it > 0L }
                        ?: battlePlayers.enemyTeamUin.takeIf { it > 0L }
                        ?: 0L
                    // 结算名单 → 对手 uin（同一 settle 只解析一次；仅作兜底/交叉校验）
                    val settleUsecNow = json.optLong("settle_usec", 0L).takeIf { it > 0L }
                    val newSettle = settleUsecNow != null && settleUsecNow != lastSession.settleUsec
                    val opponent = if (newSettle) {
                        parseSettleOpponent(h.protocolSettleRosterJson(), effectiveMy)
                    } else {
                        lastSession.settleOpponentUin
                    }
                    val battleId = if (newSettle) {
                        parseSettleBattleId(h.protocolSettleJson())
                    } else {
                        lastSession.battleId
                    }
                    lastSession = SessionSnapshot(
                        epoch = json.optLong("epoch", 0L),
                        starterUsec = json.optLong("starter_usec", 0L).takeIf { it > 0L },
                        battleUsec = json.optLong("battle_usec", 0L).takeIf { it > 0L },
                        settleUsec = json.optLong("settle_usec", 0L).takeIf { it > 0L },
                        rosterCount = json.optInt("roster", 0),
                        myPlayerId = effectiveMy,
                        enemyPlayerId = effectiveEnemy,
                        identityRule = json.optString("identity_rule", ""),
                        actionCount = json.optInt("actions", 0),
                        battleId = battleId,
                        settleOpponentUin = opponent,
                        battlePlayers = battlePlayers,
                    )
                }.onFailure { Log.w(TAG, "会话解析失败: ${it.javaClass.simpleName}") }

                // ② 语料封存：结算后 Rust 侧 archive 有内容就落盘（5s 检查一次）
                val now = System.currentTimeMillis()
                if (now - lastArchiveCheck >= ARCHIVE_CHECK_MS) {
                    lastArchiveCheck = now
                    // 羁绊采集期间不抢封存槽（排行分块只能由按需快照取走）
                    if (!harvestMode) maybeArchive(h)
                }
                // ③ 不轮询时抽空让出（delay 已让出）
            }
        }
    }

    /**
     * 按需封存一段协议帧（ADR-431，供羁绊排行采集分页导出）。
     *
     * 顺序要紧：`close` → `stats` → `take`。`take` 会清空封存槽，stats 必须在它之前读，
     * 否则 `archived_dropped` 恒 0。口径与主应用 `exportReplaySnapshot` 一致
     * （`ProtocolCaptureVpnService.kt`），但落监控 app 自己的外部 files 目录。
     *
     * @return 写入的 `.jsonl` 绝对路径；失败返回 `ERR:<原因>`
     */
    fun exportReplaySnapshot(label: String): String {
        val h = capture ?: return "ERR:NO_CAPTURE"
        return try {
            val (stats, jsonl) = synchronized(archiveLock) {
                h.battleReplayCloseGame()
                val s = runCatching { JSONObject(h.battleReplayStatsJson()) }.getOrNull()
                s to h.battleReplayTakeArchiveJsonl()
            }
            if (jsonl.isBlank()) return "ERR:NO_FRAMES"
            val frames = jsonl.lineSequence().count { it.isNotBlank() }
            val dropped = stats?.optLong("archived_dropped", 0L) ?: 0L
            val root = getExternalFilesDir(null) ?: return "ERR:NO_DIR"
            val dir = java.io.File(root, "harvest")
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
                    .toString(),
            )
            out.absolutePath
        } catch (t: Throwable) {
            Log.w(TAG, "按需封存失败 label=$label: ${t.javaClass.simpleName}")
            "ERR:" + t.javaClass.simpleName
        }
    }

    /** 排行榜列表响应累计数（点一格等它 +1）；-1 = 采集未就绪。 */
    fun rankResponseCount(): Long = try {
        capture?.let {
            JSONObject(it.battleReplayStatsJson()).optLong("rank_responses", -1L)
        } ?: -1L
    } catch (_: Throwable) {
        -1L
    }

    private fun stopCapture() {
        job?.cancel()
        job = null
        runCatching { capture?.battleReplayCloseGame() }
        capture = null
        runCatching { tunnel?.close() }
        tunnel = null
        instance = null
        lastSession = SessionSnapshot.EMPTY
        Log.i(TAG, "采集停止（本周期已落盘 $archivedBattles 局）")
        stopSelf()
    }

    /**
     * 结算后封存语料：调 Rust `battleReplayTakeArchiveJsonl` 取走累积帧，落
     * `files/battle_replay/<gameUid>/{frames.jsonl,meta.json}`（`battle_replay/v1`）。
     *
     * 幂等：Rust 侧 take=取走（取完清空），故同一局不会被写两次；
     * 门槛 [MIN_FRAMES]：不足视为无效局（进局即退/白观战），不落盘也不报错（打日志）。
     */
    /**
     * 重建采集隧道（自愈）：关掉旧 FFI/VPN → 稍等 → 重新 startCapture。
     *
     * 为什么必须重建而不是继续等：会话冻结后 `protocolSessionJson` 恒返回旧值
     * （2026-11-27 双端实测），只有新隧道才会重新解析帧。
     */
    private suspend fun restartTunnel() {
        val target = currentTargetPackage
        // 先停 FFI 采集线程（handle.stop() 是绑定里的显式停止），再断隧道
        runCatching { capture?.stop() }
        capture = null
        runCatching { tunnel?.close() }
        capture = null
        tunnel = null
        instance = null
        delay(1_500)
        startCapture(target)
    }

    private fun maybeArchive(h: FfiAndroidCapture) {
        // take 是单槽先到先得：与按需快照（exportReplaySnapshot）互斥，避免两边各取一半
        val archive = synchronized(archiveLock) {
            runCatching { h.battleReplayTakeArchiveJsonl() }.getOrNull().orEmpty()
        }
        if (archive.isBlank() || archive == "[]") return
        val lines = archive.lineSequence().filter { it.isNotBlank() }.toList()
        if (lines.size < MIN_FRAMES) {
            Log.i(TAG, "语料丢弃：帧不足 ${lines.size}/$MIN_FRAMES")
            return
        }
        val gameUid = lastSession.myPlayerId.takeIf { it > 0 }?.toString() ?: "unknown"
        val dir = java.io.File(filesDir, "battle_replay/$gameUid").apply { mkdirs() }
        val battleDir = java.io.File(dir, System.currentTimeMillis().toString()).apply { mkdirs() }
        runCatching {
            java.io.File(battleDir, "frames.jsonl").writeText(archive.trimEnd() + "\n")
            val meta = JSONObject()
                .put("schema", "battle_replay/v1")
                .put("source", "spectate_monitor")
                .put("my_player_id", lastSession.myPlayerId)
                .put("enemy_player_id", lastSession.enemyPlayerId)
                // 对局唯一键（结算块 battleId，字符串）：上传后按它去重/关联双视角
                .put("battle_id", lastSession.battleId ?: JSONObject.NULL)
                .put("frames", lines.size)
                .put("archived_at", System.currentTimeMillis())
            java.io.File(battleDir, "meta.json").writeText(meta.toString())
            archivedBattles += 1
            lastArchivedAt = System.currentTimeMillis()
            Log.i(TAG, "语料落盘 ${battleDir.name} 帧=${lines.size} 对手=${lastSession.enemyPlayerId}")
        }.onFailure { Log.w(TAG, "语料落盘失败: ${it.javaClass.simpleName}") }
    }

    private fun fail(reason: String) {
        Log.w(TAG, "采集失败: $reason")
        capture = null
        runCatching { tunnel?.close() }
        tunnel = null
        updateNotification("采集失败：$reason")
    }

    // ── 通知 ────────────────────────────────────────────────────────

    private fun startForegroundCompat(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "观战采集", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val notification: Notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
            .setContentTitle("洛克观战监控")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setOngoing(true)
            .build()
        // API 29+ 必须显式声明前台服务类型，否则 startForeground 抛 SecurityException。
        //
        // 类型必须**按设备能力选**，不能一律带 mediaProjection：
        // Android 14+（targetSDK≥34）对 mediaProjection 类型额外要求
        // `FOREGROUND_SERVICE_MEDIA_PROJECTION` + 已有投影授权，否则：
        //   SecurityException: Starting FGS with type mediaProjection … requires
        //   [android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION] / android:project_media
        // A 端（Android 16）实测崩在这里——它压根不用投影（无障碍截屏可用）。
        //
        // 选型：
        // - API ≥ 34：specialUse（投影只在 API<30 才需要，那时没有 specialUse）
        // - API 29~33：mediaProjection（无授权校验，B 端云机走投影）
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        // 类型已落定：投影授权页据此放行 getMediaProjection（见 companion.foregroundReady）
        foregroundReady = true
        Log.i(TAG, "前台服务已进入声明类型（api=${Build.VERSION.SDK_INT}）")
    }

    private fun updateNotification(text: String) {
        runCatching {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val notification: Notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(this, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(this)
            }
                .setContentTitle("洛克观战监控")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setOngoing(true)
                .build()
            nm.notify(NOTIFICATION_ID, notification)
        }
    }
}
