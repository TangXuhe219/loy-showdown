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
}

/** 服务侧取上报器；Hilt 未就绪时返回 null（不抛，反馈仍可复制到剪贴板）。 */
internal fun overlayErrorReporter(context: android.content.Context): ErrorReportService? =
    runCatching {
        EntryPointAccessors.fromApplication(
            context.applicationContext,
            OverlayServiceEntryPoint::class.java,
        ).errorReporter()
    }.getOrNull()
