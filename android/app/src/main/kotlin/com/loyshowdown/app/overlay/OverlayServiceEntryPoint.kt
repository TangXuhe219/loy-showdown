package com.loyshowdown.app.overlay

import com.loyshowdown.app.service.ErrorReportService
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent

/**
 * ADR-270 P2 · 悬浮服务侧上报出口（不依赖 Activity）。
 *
 * 背景（实机 2026-11-04）：诊断「反馈」按钮 `copied=true forwarded=false`——出口原本靠
 * `MainActivity` 在 `onServiceConnected` 里给 Service 挂回调；进程里 Activity 重建 /
 * 连接时序变化时回调可能为空，Service 就成了哑巴（只能复制到剪贴板）。
 *
 * 决策：Service 通过 Hilt EntryPoint 直接取 [ErrorReportService]，回调仅作可选旁路。
 * 语义边界：只上报**用户主动点「反馈」**的诊断摘要，不采集页面内容/账号敏感信息
 * （摘要在 `FloatingBallService.buildOverlayDiagnostics` 内单点构造）。
 */
@EntryPoint
@InstallIn(SingletonComponent::class)
interface OverlayServiceEntryPoint {
    fun errorReporter(): ErrorReportService

    /** 2026-12-24 反馈引导批：局末补充挂线程用（POST /feedback/{id}/messages）。 */
    fun feedbackRepository(): com.loyshowdown.core.data.repository.FeedbackRepository

    /** 反馈主通道 API（POST /feedback 建条目）。 */
    fun feedbackApi(): com.loyshowdown.core.data.api.FeedbackApi

    /** /feedback 需登录态（requireAuth）；未登录时上层回退匿名通道。 */
    fun authRepository(): com.loyshowdown.core.data.repository.AuthRepository
}

/** 服务侧取上报器；Hilt 未就绪时返回 null（不抛，反馈仍可复制到剪贴板）。 */
internal fun overlayErrorReporter(context: android.content.Context): ErrorReportService? =
    runCatching {
        EntryPointAccessors.fromApplication(
            context.applicationContext,
            OverlayServiceEntryPoint::class.java,
        ).errorReporter()
    }.getOrNull()

/** 服务侧取反馈仓库（局末补充挂线程）；Hilt 未就绪时返回 null（回退匿名通道）。 */
internal fun overlayFeedbackRepository(context: android.content.Context): com.loyshowdown.core.data.repository.FeedbackRepository? =
    runCatching {
        EntryPointAccessors.fromApplication(
            context.applicationContext,
            OverlayServiceEntryPoint::class.java,
        ).feedbackRepository()
    }.getOrNull()

/** 服务侧取反馈 API（点击时建条目/回退独立条目）。 */
internal fun overlayFeedbackApi(context: android.content.Context): com.loyshowdown.core.data.api.FeedbackApi? =
    runCatching {
        EntryPointAccessors.fromApplication(
            context.applicationContext,
            OverlayServiceEntryPoint::class.java,
        ).feedbackApi()
    }.getOrNull()

/** 服务侧取鉴权仓库（token 单点，对齐 TraitQuizViewModel 的 `getAccessTokenValue()` 口径）。 */
internal fun overlayAuthRepository(context: android.content.Context): com.loyshowdown.core.data.repository.AuthRepository? =
    runCatching {
        EntryPointAccessors.fromApplication(
            context.applicationContext,
            OverlayServiceEntryPoint::class.java,
        ).authRepository()
    }.getOrNull()
