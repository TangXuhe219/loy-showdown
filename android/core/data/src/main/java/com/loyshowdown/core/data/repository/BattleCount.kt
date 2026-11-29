package com.loyshowdown.core.data.repository

/**
 * 「我的」页对局计数口径（ADR-293 / ADR-296 定稿，纯函数便于回归）。
 *
 * - PVP 不可达 / 未登录（`pvpTotal == null`）→ 本机总数（旧口径兜底）；
 * - 两通道都可达 → PVP 总数 + 全模式总数（本机记录已幂等同步，**不再额外累加**，否则重复计数）；
 * - 仅全模式通道失败 → PVP 总数 + 本机非助手数（避免整卡掉成 0）。
 *
 * 近似声明（L1-019）：尚未同步成功的本机记录不计入，但仍在统一列表可见（只少不多）。
 */
object BattleCount {
    fun compute(
        pvpTotal: Int?,
        clientTotal: Int?,
        localTotal: Int,
        localOnly: Int,
    ): Int = when {
        pvpTotal == null -> localTotal
        clientTotal != null -> pvpTotal + clientTotal
        else -> pvpTotal + localOnly
    }
}
