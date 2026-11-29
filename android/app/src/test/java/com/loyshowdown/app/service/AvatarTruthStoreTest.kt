package com.loyshowdown.app.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

/**
 * [AvatarTruthStore.pickBatchForSettle] 单测（ADR-188 P0）。
 *
 * 语义：结算配对只在「上次结算 .. 本次结算」窗口内取最近一批首发 crop；
 * 窗口外（上一局残留 / 结算之后）一律不取，避免把错局的 crop 贴到本局名单。
 */
class AvatarTruthStoreTest {

    private fun batch(ms: Long) = AvatarTruthStore.PendingBatch(
        dir = File("pending/$ms"),
        capturedAtMs = ms,
        resolution = "2670x1200",
        cropCount = 12,
    )

    @Test
    fun `首局取结算前最近一批`() {
        val picked = AvatarTruthStore.pickBatchForSettle(
            listOf(batch(1_000), batch(5_000), batch(9_000)),
            settleUsec = 10_000_000,
            prevSettleUsec = 0,
        )
        assertEquals(9_000L, picked?.capturedAtMs)
    }

    @Test
    fun `只取上次结算之后的批次`() {
        val picked = AvatarTruthStore.pickBatchForSettle(
            listOf(batch(1_000), batch(5_000), batch(9_000)),
            settleUsec = 10_000_000,
            prevSettleUsec = 6_000_000,
        )
        assertEquals(9_000L, picked?.capturedAtMs)
    }

    @Test
    fun `窗口内无批次返回空`() {
        val picked = AvatarTruthStore.pickBatchForSettle(
            listOf(batch(1_000), batch(5_000)),
            settleUsec = 10_000_000,
            prevSettleUsec = 9_500_000,
        )
        assertNull(picked)
    }

    @Test
    fun `结算之后的批次不取`() {
        val picked = AvatarTruthStore.pickBatchForSettle(
            listOf(batch(5_000), batch(11_000)),
            settleUsec = 10_000_000,
            prevSettleUsec = 0,
        )
        assertEquals(5_000L, picked?.capturedAtMs)
    }

    @Test
    fun `无结算时间返回空`() {
        assertNull(
            AvatarTruthStore.pickBatchForSettle(
                listOf(batch(5_000)),
                settleUsec = 0,
                prevSettleUsec = 0,
            ),
        )
    }
}
