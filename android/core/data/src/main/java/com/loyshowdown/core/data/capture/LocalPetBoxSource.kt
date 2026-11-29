package com.loyshowdown.core.data.capture

/**
 * 本机精灵盒子快照来源（ADR-295）。
 *
 * 为什么是接口：`ProtocolCaptureProbe` 在 `:app` 模块，而页面在 `:feature:tools`；
 * 由 `:app` 侧提供实现（委托 VPN 采集器），功能模块只依赖本契约——
 * 避免功能模块反向依赖 app（L1-001 依赖方向）。
 *
 * 语义：`snapshotJson()` 返回空串 = **采集未运行或本进程还没采到**；调用方必须
 * 区分「空串」与「有数据但为 0 只」（L1-019）。
 */
interface LocalPetBoxSource {
    /** 当前进程内累积的 `PetBoxSnapshot v1` JSON；空串 = 无。 */
    fun snapshotJson(): String

    /** 清空累积器（重采前调用；不影响对局域状态）。 */
    fun reset()
}
