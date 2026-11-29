package com.loyshowdown.app.overlay

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 段位徽章探测单例（2026-11-03）：**按对局纪元缓存**的首发段位识别结果。
 *
 * ## 为什么需要单独一层
 * 首发面板在**协议模式**下由 `FloatingBallService.buildProtocolLineupPayload`（非 suspend）
 * 装配，那里拿不到识别管线的截图；而截图（MediaProjection / 无障碍）都是 suspend 调用。
 * 于是把「取图 + 识别」放进本单例异步跑，载荷只读缓存：首拍返回 `pending`，
 * 下一拍起返回真实结论——面板本来就是逐拍刷新的，用户看到的是「识别中… → 段位」。
 *
 * ## 取图链路（按可靠性排序）
 * 1. `screenshotService.captureScreenshot()`（MediaProjection；需用户开过截屏权限，
 *    也是整条 OCR 识别链依赖的那条路）；
 * 2. `ProtocolAvatarTruthCapture.takeScreenshot()`（无障碍截图，免授权；ADR-225 AD-2 同链）。
 *
 * 两路都失败 ⇒ `source=none` + 原因，面板显「段位未识别」，**不猜**（L1-019）。
 *
 * ## 缓存键
 * 对局纪元 [epoch]。同局只识别一次（首发画面在倒计时期间是静止的）；
 * 换局纪元变化即失效重算。`epoch<=0`（尚无对局）直接跳过。
 */
object TierBadgeProbe {

    private const val TAG = "LoyTierBadge"

    /** 截图提供方（MainActivity 启动时注册；未注册 = 不可用）。 */
    @Volatile
    var screenshotProvider: (suspend () -> Bitmap?)? = null

    private val scope = CoroutineScope(Dispatchers.Default + SupervisorJob())

    private var cachedEpoch: Long = Long.MIN_VALUE
    @Volatile private var cachedJson: String = ""
    @Volatile private var running: Boolean = false
    /** 同一纪元内连续失败不再重试（防每拍重复截屏把对局拖卡）。 */
    private var failedEpoch: Long = Long.MIN_VALUE

    /** 触发（幂等）：该纪元还没有结论且不在跑时才真正截屏识别。 */
    fun ensure(context: Context, epoch: Long) {
        if (epoch <= 0L) return
        if (epoch != cachedEpoch) {
            cachedEpoch = epoch
            cachedJson = ""
        }
        if (cachedJson.isNotBlank() || running || failedEpoch == epoch) return
        val provider = screenshotProvider ?: return
        running = true
        val app = context.applicationContext
        scope.launch {
            try {
                val bmp = runCatching { provider() }.getOrNull()
                if (bmp == null) {
                    failedEpoch = epoch
                    cachedJson = org.json.JSONObject()
                        .put("source", "none")
                        .put("note", "无可用截图（截屏权限/无障碍均不可用）")
                        .toString()
                    Log.w(TAG, "段位识别：无可用截图（epoch=$epoch）")
                    return@launch
                }
                val result = runCatching { TierBadgeDetector.detect(app, bmp, epoch) }.getOrNull()
                if (result == null) {
                    failedEpoch = epoch
                    cachedJson = org.json.JSONObject()
                        .put("source", "none")
                        .put("note", "识别异常")
                        .toString()
                    return@launch
                }
                cachedJson = result.toJson().toString()
                Log.i(TAG, "段位识别完成（epoch=$epoch）：${result.toJson()}")
            } finally {
                running = false
            }
        }
    }

    /** 载荷用 JSON：`pending` = 正在识别；`none` = 不可用；`screenshot` = 有结论。 */
    fun json(epoch: Long): String = when {
        epoch <= 0L -> """{"source":"none","note":"尚无对局"}"""
        cachedJson.isNotBlank() -> cachedJson
        running -> """{"source":"pending"}"""
        else -> """{"source":"none","note":"尚未识别"}"""
    }
}
