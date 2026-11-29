package com.loyshowdown.feature.battleui.contract

import android.content.Intent
import android.graphics.Bitmap

/**
 * 截屏服务契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 基于 MediaProjection 的真实截屏；[startProjection] 在用户授权后建立截屏会话，
 * [captureScreenshot] 抓取当前屏幕。
 */
interface ScreenshotServiceContract {

    /** 以授权结果建立截屏会话（resultCode/data 来自 MediaProjectionManager.createScreenCaptureIntent）。 */
    fun startProjection(resultCode: Int, data: Intent)

    /** 抓取当前屏幕；失败返回 null（如截屏会话未建立）。 */
    suspend fun captureScreenshot(): Bitmap?
}
