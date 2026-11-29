package com.loyshowdown.spectate.core.pool

import com.loyshowdown.spectate.core.net.SpectatePoolApi
import com.loyshowdown.spectate.core.net.SpectatePoolClient.ClaimResult
import com.loyshowdown.spectate.core.net.SpectatePoolClient.PoolItem
import java.util.concurrent.atomic.AtomicLong

/**
 * 号池消费调度（ADR-416 D3 · 2026-11-26）：决定「这一轮该去观战哪个 ID」。
 *
 * 职责边界：**只做挑选与租约**，不碰无障碍/VPN/OCR（那些在设备层）。
 * 这样池语义可以脱离设备单测（L1-003 / L2-004）。
 *

 * 挑选顺序（同角色内）：
 * 1. **粘性优先**：上次成功的同池 ID 且仍可认领 → 先试它（连续观战同一目标，省重新导航时间）；
 * 2. **其余 idle 条目**：按 uin 升序（稳定顺序，便于复现）；
 * 3. 跳过 `claimed/spectating`（他人持有，含自测过期判断）与 `cooling`（刚打完）。
 *
 * 租约纪律：拿到 `granted` 才算选上；`denied/cooling/forbidden` 都**顺延下一个**，
 * 不在同一个 ID 上重试（ADR-416 §7 风险缓解）。
 */
/**
 * 号池消费调度（2026-11-27 简化：**所有设备都是主监控**，影子角色已取消）。
 *
 * 影子条目（`shadowOf != null`）是历史实验数据/将来好友对战 UI 才用，主监控一律跳过。
 */
class PoolScheduler(
    private val client: SpectatePoolApi,
    /**
     * 扫描顺序：`false` 正序（uin 升序）/ `true` 倒序（uin 降序）。
     *
     * 多设备并行时**必须一正一倒**（用户口径 2026-11-27）：同序会让两台都从最小 uin
     * 开始，后一台每轮都在「认领已被另一台占用的号」上被拒（denied），白跑一趟。
     */
    private val descending: Boolean = false,
    /**
     * 优先池 id（先扫这个池的全部条目，再去别的池）。
     *
     * 2026-11-27 事故口径：混合池里 121 个号 × 13 秒 ≈ 13 分钟才回头一次，
     * 目标刚开局就被错过。核心 20 人池必须**优先**，保证回头间隔只有 ~2 分钟。
     */
    private val preferredPoolId: String? = null,
) {

    /** 调度结果。 */
    sealed interface Pick {
        /** 选中并可开工：已拿到租约。 */
        data class Selected(
            val poolId: String,
            val uin: Long,
            val shadowOf: Long?,
            val leaseUntilMs: Long,
            val heartbeatSec: Int,
        ) : Pick

        /** 池里没有可开工条目（全部被他人持有或在冷却）。 */
        data object NothingAvailable : Pick

        /** 没有可分发的池 / 未登录 / 网络失败 —— 调用方应退避重试。 */
        data class Unavailable(val reason: String) : Pick
    }

    /** 上次成功观战的 uin（粘性；进程内即可，跨进程持久化由调用方决定）。 */
    @Volatile
    var lastOkUin: Long = 0L
        private set

    /** 最近一次挑选的跳过原因（诊断/看板用，逐条追加，保留最近 20 条）。 */
    private val skips = ArrayDeque<String>()
    private val serverClockSkewMs = AtomicLong(0L)

    fun recentSkips(): List<String> = synchronized(skips) { skips.toList() }

    /**
     * 挑一个可开工条目并完成认领。
     *
     * @param nowMs 本地时钟（与服务端时钟差会被 [serverClockSkewMs] 校正）
     */
    fun pickAndClaim(nowMs: Long = System.currentTimeMillis()): Pick {
        val pools = client.fetchPools()
        if (pools.isEmpty()) {
            return Pick.Unavailable("no_pools")
        }
        val now = nowMs

        // 候选收集：跨池平铺（一个池一局只该被一台设备吃，跨池同一 uin 由服务端租约兜底）
        data class Cand(val poolId: String, val item: PoolItem)

        val candidates = pools.flatMap { p -> p.items.map { Cand(p.poolId, it) } }
        if (candidates.isEmpty()) return Pick.Unavailable("pool_empty")

        // 只挑普通条目：影子条目属历史/将来好友对战场景，主监控不认领
        val roleScoped = candidates.filter { it.item.shadowOf == null }
        if (roleScoped.isEmpty()) {
            noteSkip("no_primary_item n=${candidates.size}")
            return Pick.NothingAvailable
        }

        fun claimable(c: Cand): Boolean {
            val it0 = c.item
            // 冷却中
            if (it0.coolingUntilMs > now) return false
            // 他人持有且租约未过期
            val held = it0.holderDeviceId != null
            val leaseActive = it0.leaseUntilMs > now
            if (held && leaseActive) return false
            return true
        }

        // 排序：粘性 → 其余（uin 升序）
        val ordered = roleScoped
            .filter { claimable(it) }
            .sortedWith(
                compareByDescending<Cand> { preferredPoolId != null && it.poolId == preferredPoolId }
                    .then(
                if (descending) {
                    compareByDescending<Cand> { it.item.gameUin == lastOkUin }
                        .thenByDescending { it.item.gameUin }
                } else {
                    compareByDescending<Cand> { it.item.gameUin == lastOkUin }
                        .thenBy { it.item.gameUin }
                },
                    ),
            )

        if (ordered.isEmpty()) {
            noteSkip("all_unavailable n=${roleScoped.size}")
            return Pick.NothingAvailable
        }

        for (c in ordered) {
            when (val res = client.claim(c.poolId, c.item.gameUin, c.item.shadowOf)) {
                is ClaimResult.Granted -> {
                    lastOkUin = c.item.gameUin
                    return Pick.Selected(
                        poolId = c.poolId,
                        uin = c.item.gameUin,
                        shadowOf = c.item.shadowOf,
                        leaseUntilMs = res.leaseUntilMs,
                        heartbeatSec = res.heartbeatSec,
                    )
                }
                is ClaimResult.Denied -> {
                    noteSkip("denied uin=${c.item.gameUin} holder=${res.holderDeviceId ?: res.holderAccountId}")
                    // 顺延下一个，不重试
                }
                ClaimResult.Cooling -> noteSkip("cooling uin=${c.item.gameUin}")
                ClaimResult.NotInPool -> noteSkip("not_in_pool uin=${c.item.gameUin}")
                ClaimResult.Forbidden -> {
                    noteSkip("forbidden pool=${c.poolId}")
                    // 池没分发给自己：该池全部跳过，直接返回（继续试别的池）
                }
                is ClaimResult.Error -> {
                    noteSkip("error uin=${c.item.gameUin} ${res.reason}")
                }
            }
        }
        return Pick.NothingAvailable
    }

    /** 心跳（由设备层按 [Pick.Selected.heartbeatSec] 周期调用）。 */
    fun heartbeat(sel: Pick.Selected, matchKey: String?, spectating: Boolean): Boolean =
        client.heartbeat(sel.poolId, sel.uin, matchKey, spectating)

    /**
     * 释放（结算/不在打/异常）。
     *
     * @param reason `settled` / `not_in_battle` / `error` / `panel_lost` / `manual`
     */
    fun release(sel: Pick.Selected, reason: String): Boolean =
        client.release(sel.poolId, sel.uin, reason)

    /** 记录一次成功（设备层在观战确认后调用，用于粘性）。 */
    fun rememberSuccess(uin: Long) {
        lastOkUin = uin
    }

    private fun noteSkip(line: String) {
        synchronized(skips) {
            skips.addLast(line)
            while (skips.size > 20) skips.removeFirst()
        }
    }
}
