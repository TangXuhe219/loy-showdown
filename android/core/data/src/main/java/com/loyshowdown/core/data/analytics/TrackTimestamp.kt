package com.loyshowdown.core.data.analytics

import java.time.Instant

/**
 * 埋点时间戳纯逻辑（ADR-048 波次 2 K-1）。
 *
 * 抽为独立对象而非留在 `EventTrackRepository` 私有方法里，是为了**让关键不变量可单测**：
 * 服务端幂等键 = `(client_id, event_type, client_timestamp)`，同毫秒内的同类型事件
 * （快速连续路由切换产生的多条 `page_view`）若时间戳相同，会被服务端
 * `UNIQUE` 约束**静默去重吞掉**——客户端完全无从察觉。这个不变量一旦回归，
 * 表现是「数据悄悄变少」而非报错，所以必须由测试锁住。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
internal object TrackTimestamp {

    /**
     * 单调推进时间戳游标并返回新值。
     *
     * 语义：时钟前进时直接采纳 `nowMs`；时钟未动/回拨时强制 `lastMs + 1`。
     * **单调性优先于真实性**——1 毫秒的偏差无关紧要，幂等键碰撞会丢数据。
     */
    fun advance(lastMs: Long, nowMs: Long): Long = if (nowMs > lastMs) nowMs else lastMs + 1

    /** 毫秒 → RFC3339（服务端按文本存储并做字典序比较，必须是 ISO 格式）。 */
    fun toRfc3339(ms: Long): String = Instant.ofEpochMilli(ms).toString()

    /** 推进并格式化为 RFC3339（调用方持有游标）。 */
    fun nextRfc3339(lastMs: Long, nowMs: Long): Pair<Long, String> {
        val next = advance(lastMs, nowMs)
        return next to toRfc3339(next)
    }
}
