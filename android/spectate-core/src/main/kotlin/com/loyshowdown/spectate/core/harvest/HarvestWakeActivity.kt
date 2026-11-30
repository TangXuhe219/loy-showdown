package com.loyshowdown.spectate.core.harvest

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.WindowManager
import com.loyshowdown.spectate.core.ocr.SpectateOcr

/** 到点叫醒：透明 Activity 亮屏 + 关闭无密码锁屏，然后拉起自动流程（ADR-432 D1）。 */
class HarvestWakeActivity : Activity() {

    companion object {
        private const val TAG = "LoyHarvestWake"

        fun start(context: Context) {
            val intent = Intent(context, HarvestWakeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
            runCatching { context.startActivity(intent) }
                .onFailure { Log.w(TAG, "亮屏 Activity 启动失败: ${it.javaClass.simpleName}") }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
            )
        }
        val km = getSystemService(KeyguardManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            km?.requestDismissKeyguard(this, null)
        }
        HarvestAutoPilotService.start(this)
        // 让系统有时间处理亮屏/解锁再结束透明页
        Handler(Looper.getMainLooper()).postDelayed({ finish() }, 800)
    }
}
