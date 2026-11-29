package com.loyshowdown.app.di

import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.app.notifications.AssistantNotificationCardManager
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/** App 壳向 NavHost 暴露 FloatingBallController 的 EntryPoint（ADR-007 契约注入）。 */
@EntryPoint
@InstallIn(SingletonComponent::class)
interface FloatingBallEntryPoint {
    fun controller(): FloatingBallController
    /** 2026-10-26：通知栏卡片（通知权限授予后刷新/发布卡片）。 */
    fun assistantNotificationCard(): AssistantNotificationCardManager
    /** ADR-048 F-5：运营埋点。悬浮球 Service 非 Hilt 管理（直接 new），经本 EntryPoint 取用。 */
    fun eventTrackRepository(): EventTrackRepository

    /**
     * 队伍库 / 图鉴（2026-10-24）：协议首发面板的「阵容代入」候选需要本地队伍槽级配装
     * （与 MainActivity 的自动代入同源：`TeamMatcher.resolveSlots` 单一实现）。
     */
    fun teamRepository(): TeamRepository
    fun petRepository(): PetRepository

    /**
     * 黑匣子（2026-11-27）：悬浮助手服务侧的语义不变量巡检经此上行诊断
     * （ADR-199 §4 链路，5 分钟指纹去重 + 敏感键递归脱敏；无登录态时 spool 等待）。
     */
    fun diagnosticReportRepository(): com.loyshowdown.core.data.repository.DiagnosticReportRepository
}
