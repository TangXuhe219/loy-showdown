package com.loyshowdown.app.dev

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * 观战采集控制面（ADR-411 M1b，**仅 harvest 构建**）。
 *
 * adb 下发（编排器/操作员终端）：
 *   am broadcast -f 0x20 -n com.loyshowdown.app/.dev.SpectateCollectReceiver \
 *     -a com.loyshowdown.app.dev.SPECTATE_COLLECT_START --es uin <目标 uin>
 *   ... SPECTATE_COLLECT_STOP
 *   ... SPECTATE_SET_COORD --es name row_watch --ef x 2365 --ef y 385   # 校准覆写
 *
 * 状态回执走 logcat TAG `LoySpectateCollect`（`STATE <name> [k=v..]`）。
 * 与 HarvestReceiver 同口径：public 变体不含本类（src/harvest 源集限定）。
 */
class SpectateCollectReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val svc = Intent(context, SpectateCollectService::class.java)
        when (action) {
            ACTION_START -> {
                val uin = intent.getStringExtra("uin") ?: ""
                // 连续监控开关必须**显式转发**：本 Receiver 新建 Intent 交给 Service，不转发就丢参
                // （2026-11-26 实测：单轮跑完就停、无 ROUND_END）。
                val continuous = intent.getBooleanExtra("continuous", false)
                val recheckSec = intent.getIntExtra("recheck_sec", 0)
                Log.i(TAG, "STATE RECV_START uin=$uin continuous=$continuous recheck_sec=$recheckSec")
                svc.action = SpectateCollectService.ACTION_START
                svc.putExtra(SpectateCollectService.EXTRA_UIN, uin)
                svc.putExtra(SpectateCollectService.EXTRA_CONTINUOUS, continuous)
                svc.putExtra(SpectateCollectService.EXTRA_RECHECK_SEC, recheckSec)
            }
            ACTION_STOP -> {
                Log.i(TAG, "STATE RECV_STOP")
                svc.action = SpectateCollectService.ACTION_STOP
            }
            ACTION_SET_COORD -> {
                val name = intent.getStringExtra("name") ?: return
                val x = intent.getFloatExtra("x", -1f)
                val y = intent.getFloatExtra("y", -1f)
                Log.i(TAG, "STATE RECV_SET_COORD name=$name x=$x y=$y")
                svc.action = SpectateCollectService.ACTION_SET_COORD
                svc.putExtra("name", name)
                svc.putExtra("x", x)
                svc.putExtra("y", y)
            }
            ACTION_OCR_PROBE -> {
                Log.i(TAG, "STATE RECV_OCR_PROBE")
                svc.action = SpectateCollectService.ACTION_OCR_PROBE
            }
            else -> return
        }
        context.startForegroundService(svc)
    }

    private companion object {
        const val TAG = "LoySpectateCollect"
        const val ACTION_START = "com.loyshowdown.app.dev.SPECTATE_COLLECT_START"
        const val ACTION_STOP = "com.loyshowdown.app.dev.SPECTATE_COLLECT_STOP"
        const val ACTION_SET_COORD = "com.loyshowdown.app.dev.SPECTATE_SET_COORD"
        const val ACTION_OCR_PROBE = "com.loyshowdown.app.dev.SPECTATE_OCR_PROBE"
    }
}
