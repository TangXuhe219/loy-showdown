package com.loyshowdown.app.dev

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import com.loyshowdown.app.capture.ProtocolCaptureVpnService
import com.loyshowdown.app.overlay.FloatingBallService

/**
 * 开发者模式：采集期的两个「脱离 UI」能力（仅 `harvest` 变体，release 无此类）。
 *
 * 1. **协议帧导出**（`HARVEST_DRAIN`）
 *    把当前录制缓冲封存并写到 `Android/data/<pkg>/files/harvest/`，供 PC 侧
 *    `tools/protocol/harvest_decode.py` 离线解码。用于「羁绊排行」这类非对局页面。
 *
 * 2. **隐藏/恢复悬浮窗**（`HUD_OFF` / `HUD_ON`）
 *    自检/技能池等 HUD 会盖住游戏顶部页签，导致自动化点击误触或看不清。
 *    只停 `FloatingBallService`（悬浮窗宿主），**不动** `ProtocolCaptureVpnService`
 *    （协议采集继续跑）。
 *
 * 触发（PC 侧）：
 * ```
 * adb shell am broadcast -f 0x00000020 -n com.loyshowdown.app/.dev.HarvestReceiver \
 *     -a com.loyshowdown.app.dev.HARVEST_DRAIN --es label p00
 * adb shell am broadcast -f 0x00000020 -n com.loyshowdown.app/.dev.HarvestReceiver \
 *     -a com.loyshowdown.app.dev.HUD_OFF
 * ```
 *
 * 口径：导出的是 `battle_replay/v1` 每行一帧（`plain_b64` = 已解密 TGCP 明文），
 * 下游解码与 PC 流量采集同源（`parse_tgcp_header` → protobuf）。
 */
class HarvestReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_HUD_OFF -> {
                val inst = FloatingBallService.instance
                if (inst != null) {
                    inst.setHarvestHudHidden(true)
                    Log.i(TAG, "hud off -> windows hidden (service kept alive)")
                } else {
                    val stopped = context.stopService(
                        Intent(context, FloatingBallService::class.java)
                    )
                    Log.i(TAG, "hud off -> no instance, stopService=$stopped")
                }
            }
            ACTION_HUD_ON -> {
                val inst = FloatingBallService.instance
                if (inst != null) {
                    inst.setHarvestHudHidden(false)
                    Log.i(TAG, "hud on -> ball restored")
                } else {
                    val svc = Intent(context, FloatingBallService::class.java)
                    val result = runCatching {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            context.startForegroundService(svc)
                        } else {
                            context.startService(svc)
                        }
                        "started"
                    }.getOrElse { "ERR:${it.message}" }
                    Log.i(TAG, "hud on -> $result")
                }
            }
            else -> {
                val label = intent.getStringExtra("label") ?: "auto"
                // 广播主线程不能做文件 IO：goAsync + 工作线程，完成后显式 finish
                val pending = goAsync()
                Thread {
                    val service = ProtocolCaptureVpnService.instance
                    val result = service?.exportReplaySnapshot(label) ?: "ERR:NO_SERVICE"
                    Log.i(TAG, "harvest drain label=$label result=$result")
                    pending.finish()
                }.start()
            }
        }
    }

    private companion object {
        const val TAG = "LoyHarvest"
        const val ACTION_HUD_OFF = "com.loyshowdown.app.dev.HUD_OFF"
        const val ACTION_HUD_ON = "com.loyshowdown.app.dev.HUD_ON"
    }
}
