package com.loyshowdown.spectate.core.harvest

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Duration
import java.time.LocalDateTime

/** 定时提醒的首次延迟（每日 09:00 口径，跨天要正确）。 */
class HarvestSchedulerTest {

    private fun at(h: Int, m: Int, s: Int = 0): LocalDateTime =
        LocalDateTime.of(2026, 11, 30, h, m, s)

    @Test
    fun `今天还没到点 当天触发`() {
        val now = at(8, 0)
        val delayMs = HarvestScheduler.initialDelayMillis(now, 9, 0)
        assertEquals(Duration.ofHours(1).toMillis(), delayMs)
    }

    @Test
    fun `今天已过点 次日触发`() {
        val now = at(10, 30)
        val delayMs = HarvestScheduler.initialDelayMillis(now, 9, 0)
        assertEquals(Duration.ofHours(22).plusMinutes(30).toMillis(), delayMs)
    }

    @Test
    fun `正好等于当前时刻 也顺延到次日`() {
        val now = at(9, 0, 0)
        val delayMs = HarvestScheduler.initialDelayMillis(now, 9, 0)
        assertEquals(Duration.ofDays(1).toMillis(), delayMs)
    }

    @Test
    fun `跨月也按次日算`() {
        val now = LocalDateTime.of(2026, 11, 30, 23, 59)
        val delayMs = HarvestScheduler.initialDelayMillis(now, 0, 1)
        assertEquals(Duration.ofMinutes(2).toMillis(), delayMs)
    }
}
