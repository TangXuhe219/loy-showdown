package com.loyshowdown.spectate

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import com.loyshowdown.spectate.core.capture.ProjectionCapture
import com.loyshowdown.spectate.core.capture.SlimCaptureService

/**
 * MediaProjection 授权页（ADR-416 · 2026-11-26，B 端 Android 10 必需）。
 *
 * 存在理由：`AccessibilityService.takeScreenshot` 是 API 30+ 能力；副视角云机是
 * Android 10 ⇒ 无障碍截屏恒 null，必须用投影截屏。而系统规定 MediaProjection 的
 * 授权 Intent **一次性**，每进程重启都要重新弹一次授权框，故单独放一个透明 Activity
 * 只做「起前台服务 → 弹框 → 拿结果 → 建会话 → 退出」。
 *
 * **顺序是硬约束**（2026-11-26 云机实测两次失败后定案）：API 29+ 的
 * `MediaProjectionManager.getMediaProjection()` 会校验「调用方进程当前存在
 * `FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION` 类型的前台服务」，不满足即抛
 * `SecurityException: Media projections require a foreground service of type …`。
 * 故本页必须先把 [SlimCaptureService] 拉成该类型前台服务并**等到它落定**
 * （[SlimCaptureService.foregroundReady]），再弹授权框；点「立即开始」后立刻建会话。
 * 早前用「固定 sleep 700ms」实现过，实测仍会抢跑失败——固定等待无法证明状态，
 * 改为状态轮询（超时 4s 兜底，超时也照样尝试并在日志里留证）。
 *
 * 隐私口径：投影只用于本进程内 OCR 判据取帧，不录屏、不落盘、不上传（帧用完即回收）。
 */
class ProjectionConsentActivity : Activity() {

    companion object {
        private const val TAG = "LoySpectateProjConsent"
        private const val REQ_PROJECTION = 0x5B01

        /** 启动授权流程（调用方用 ActivityResultLauncher 更方便；此处提供无回调版）。 */
        fun intent(context: Context): Intent = Intent(context, ProjectionConsentActivity::class.java)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // ① 先起前台服务（VPN 未授权也照样起，前台类型与 VPN 无关）
        val alreadyReady = startCaptureForeground()
        // ② 等「前台类型落定」再弹授权框
        SlimCaptureService.awaitForeground(timeoutMs = 4_000L) { ready ->
            Log.i(TAG, "前台服务就绪=$ready（已在跑=$alreadyReady）→ 弹投影授权")
            askProjection()
        }
    }

    private fun askProjection() {
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        runCatching {
            startActivityForResult(mgr.createScreenCaptureIntent(), REQ_PROJECTION)
        }.onFailure {
            Log.w(TAG, "无法启动投影授权: ${it.javaClass.simpleName}")
            setResult(RESULT_CANCELED)
            finish()
        }
    }

    @Deprecated("MediaProjection 授权固定走 startActivityForResult（系统契约）")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PROJECTION) {
            setResult(RESULT_CANCELED)
            finish()
            return
        }
        if (resultCode != RESULT_OK || data == null) {
            Log.i(TAG, "用户拒绝投影授权")
            setResult(RESULT_CANCELED)
            finish()
            return
        }
        // 兜底：服务若在这期间被系统回收，等一轮再建会话（拿不到就按失败返回，不假装成功）
        if (!SlimCaptureService.foregroundReady) startCaptureForeground()
        val t0 = SystemClock.elapsedRealtime()
        SlimCaptureService.awaitForeground(timeoutMs = 2_000L) { ready ->
            Log.i(TAG, "建会话前复核 前台就绪=$ready 等待=${SystemClock.elapsedRealtime() - t0}ms")
            val ok = ProjectionCapture.startFromResult(applicationContext, resultCode, data)
            Log.i(TAG, "投影会话建立 ok=$ok")
            setResult(if (ok) RESULT_OK else RESULT_CANCELED)
            finish()
        }
    }

    /**
     * 拉起采集前台服务（已在前台则直接返回 true）。
     *
     * 为什么必须先起：API 29+ 的 `getMediaProjection()` 要求调用方进程存在
     * `FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION` 类型的前台服务，否则 SecurityException
     * （B 端云机实测：用户已点「立即开始」仍失败）。
     */
    private fun startCaptureForeground(): Boolean {
        if (SlimCaptureService.foregroundReady) return true
        val target = intent.getStringExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE)
            ?: SlimCaptureService.DEFAULT_TARGET_PACKAGE
        val svc = Intent(this, SlimCaptureService::class.java).apply {
            action = SlimCaptureService.ACTION_START
            putExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE, target)
        }
        runCatching { startForegroundService(svc) }
            .onFailure { Log.w(TAG, "拉起采集前台服务失败: ${it.javaClass.simpleName}") }
        return false
    }
}
