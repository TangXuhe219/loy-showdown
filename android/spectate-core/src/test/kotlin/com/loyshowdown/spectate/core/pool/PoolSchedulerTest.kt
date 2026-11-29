package com.loyshowdown.spectate.core.pool

import com.loyshowdown.spectate.core.net.SpectatePoolApi
import com.loyshowdown.spectate.core.net.SpectatePoolClient.ClaimResult
import com.loyshowdown.spectate.core.net.SpectatePoolClient.Pool
import com.loyshowdown.spectate.core.net.SpectatePoolClient.PoolItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 号池调度语义回归（ADR-416 · 2026-11-26）。
 *
 * 判据 = 「不浪费号池」这条业务口径的机械表达：
 * - 他人持有的 ID 不再被选（多设备共享）；
 * - 冷却中的 ID 不再被选（刚打完）；
 * - 粘性：上次成功的 ID 优先；
 * - 影子条目优先于普通条目；
 * - 认领被拒（denied/cooling）⇒ 顺延下一个，**不在同一 ID 上重试**；
 * - 全部不可用 ⇒ NothingAvailable（调用方暂停，不死磕）。
 */
class PoolSchedulerTest {

    private class FakeApi(
        var pools: List<Pool> = emptyList(),
        /** uin → 认领结果（缺省 granted）。 */
        val claimResults: MutableMap<Long, ClaimResult> = mutableMapOf(),
    ) : SpectatePoolApi {
        val claimCalls = mutableListOf<Long>()
        override fun fetchPools(): List<Pool> = pools
        override fun claim(poolId: String, uin: Long, shadowOf: Long?): ClaimResult {
            claimCalls.add(uin)
            return claimResults[uin] ?: ClaimResult.Granted(leaseUntilMs = NOW + 90_000, heartbeatSec = 20)
        }
        override fun heartbeat(poolId: String, uin: Long, matchKey: String?, spectating: Boolean) = true
        override fun release(poolId: String, uin: Long, reason: String) = true
        override fun report(
            watchingUin: Long?, protocolOk: String?, corpusCount: Int?, appVersion: String?, note: String?,
        ) = true

        val shadowPublished = mutableListOf<Triple<String, Long, Long>>()
        override fun publishShadow(poolId: String, watchedUin: Long, opponentUin: Long): Boolean {
            shadowPublished.add(Triple(poolId, watchedUin, opponentUin))
            return true
        }
    }

    private fun item(
        uin: Long,
        status: String = "idle",
        holderDevice: String? = null,
        leaseUntilMs: Long = 0,
        coolingUntilMs: Long = 0,
        shadowOf: Long? = null,
    ) = PoolItem(
        gameUin = uin,
        status = status,
        holderAccountId = holderDevice?.let { "acct" },
        holderDeviceId = holderDevice,
        matchKey = null,
        shadowOf = shadowOf,
        leaseUntilMs = leaseUntilMs,
        coolingUntilMs = coolingUntilMs,
        lastReason = null,
    )

    private fun pool(vararg items: PoolItem) =
        listOf(Pool(poolId = "p1", name = "池", note = null, items = items.toList()))

    @Test
    fun `held by other device is skipped`() {
        val api = FakeApi(pool(item(111, holderDevice = "dev-other", leaseUntilMs = NOW + 60_000), item(222)))
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertTrue("应选另一条", pick is PoolScheduler.Pick.Selected)
        assertEquals(222L, (pick as PoolScheduler.Pick.Selected).uin)
        assertFalse("不得尝试他人持有的 ID", api.claimCalls.contains(111L))
    }

    @Test
    fun `expired lease of other device is claimable`() {
        val api = FakeApi(pool(item(111, holderDevice = "dev-other", leaseUntilMs = NOW - 1_000)))
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertTrue(pick is PoolScheduler.Pick.Selected)
        assertEquals(111L, (pick as PoolScheduler.Pick.Selected).uin)
    }

    @Test
    fun `cooling item is skipped`() {
        val api = FakeApi(pool(item(111, coolingUntilMs = NOW + 30_000), item(222)))
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertEquals(222L, (pick as PoolScheduler.Pick.Selected).uin)
        assertFalse("冷却中的 ID 不得尝试", api.claimCalls.contains(111L))
    }

    @Test
    fun `sticky last ok uin wins`() {
        val api = FakeApi(pool(item(111), item(222), item(333)))
        val sched = PoolScheduler(api)
        sched.rememberSuccess(333)
        val pick = sched.pickAndClaim(NOW)
        assertEquals("粘性：上次成功的 ID 应优先", 333L, (pick as PoolScheduler.Pick.Selected).uin)
    }

    /**
     * 2026-11-27 简化：**所有设备都是主监控**（影子角色取消）。
     * 池里的历史影子条目（`shadowOf != null`）主监控一律跳过，不许误领。
     */
    @Test
    fun `primary skips shadow items`() {
        val api = FakeApi(pool(item(111), item(222, shadowOf = 999)))
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertEquals(111L, (pick as PoolScheduler.Pick.Selected).uin)
        assertFalse("主监控不该认领影子条目", api.claimCalls.contains(222L))
    }

    @Test
    fun `denied falls through to next without retry`() {
        val api = FakeApi(
            pool(item(111), item(222)),
            claimResults = mutableMapOf(111L to ClaimResult.Denied(null, "dev-x", null, NOW + 60_000, null)),
        )
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertEquals(222L, (pick as PoolScheduler.Pick.Selected).uin)
        assertEquals("同一 ID 只尝试一次", listOf(111L, 222L), api.claimCalls)
    }

    @Test
    fun `cooling claim result also falls through`() {
        val api = FakeApi(
            pool(item(111), item(222)),
            claimResults = mutableMapOf(111L to ClaimResult.Cooling),
        )
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertEquals(222L, (pick as PoolScheduler.Pick.Selected).uin)
    }

    @Test
    fun `all unavailable yields NothingAvailable`() {
        val api = FakeApi(
            pool(
                item(111, holderDevice = "dev-x", leaseUntilMs = NOW + 60_000),
                item(222, coolingUntilMs = NOW + 60_000),
            ),
        )
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertTrue("全不可用应为 NothingAvailable，实际 $pick", pick is PoolScheduler.Pick.NothingAvailable)
        assertTrue("不可用条目一次都不该尝试认领", api.claimCalls.isEmpty())
    }

    @Test
    fun `empty pools yields Unavailable`() {
        val pick = PoolScheduler(FakeApi(emptyList())).pickAndClaim(NOW)
        assertTrue(pick is PoolScheduler.Pick.Unavailable)
    }

    @Test
    fun `forbidden pool falls through to granted item in another pool`() {
        val api = FakeApi(
            pools = listOf(
                Pool("p-forbidden", "无权池", null, listOf(item(111))),
                Pool("p-ok", "可用池", null, listOf(item(222))),
            ),
            claimResults = mutableMapOf(111L to ClaimResult.Forbidden),
        )
        val pick = PoolScheduler(api).pickAndClaim(NOW)
        assertEquals(222L, (pick as PoolScheduler.Pick.Selected).uin)
        assertEquals("p-ok", pick.poolId)
    }

    private companion object {
        const val NOW = 1_800_000_000_000L
    }
}
