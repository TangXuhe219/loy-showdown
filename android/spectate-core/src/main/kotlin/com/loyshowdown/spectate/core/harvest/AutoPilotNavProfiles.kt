package com.loyshowdown.spectate.core.harvest

/** 自动导航用的点击点（与分辨率绑定；与采集坐标分开建档）。 */
data class PointI(val x: Int, val y: Int)

/**
 * 自动采集导航坐标档案（ADR-432 D3）。
 *
 * 路径（2026-11-30 实机录屏提取，Redmi K20 Pro）：
 * 闪耀大赛大厅 → 左侧奖杯 → 赛季奖励页 → 左侧皇冠 → 羁绊排行页 → 全服排行页签。
 */
data class AutoPilotNav(
    /** 大厅入口：右侧「中级决斗家 II」旁的小奖杯，进「赛季奖励」 */
    val lobbyEntry: PointI,
    /** 赛季奖励页左侧皇冠：进「羁绊排行」 */
    val seasonCrown: PointI,
    /** 排行页「全服排行」页签 */
    val rankTab: PointI,
    /** 排行页右上关闭（回大厅） */
    val close: PointI,
    /** 「点击屏幕返回游戏」的屏幕中心 */
    val resumeTap: PointI,
    /** 启动页「进入世界」（游戏记住登录态时的一键进入，不涉及账号密码） */
    val enterWorld: PointI,
)

object AutoPilotNavProfiles {

    /**
     * Redmi K20 Pro · 2340×1080 横屏（2026-11-30 实机逐点校正，像素级）。
     *
     * 注意：游戏 UI 的**可点热区与视觉位置有偏移**（对话选项实测低 ~100px），
     * 本档案全部由截图实际像素测得，不是目测比例。
     */
    val K20_PRO = AutoPilotNav(
        lobbyEntry = PointI(1995, 557),
        seasonCrown = PointI(200, 480),
        rankTab = PointI(1747, 183),
        close = PointI(2122, 65),
        resumeTap = PointI(1170, 540),
        enterWorld = PointI(1169, 828),
    )

    fun forScreen(width: Int, height: Int): AutoPilotNav? = when {
        width == 2340 && height == 1080 -> K20_PRO
        else -> null
    }
}
