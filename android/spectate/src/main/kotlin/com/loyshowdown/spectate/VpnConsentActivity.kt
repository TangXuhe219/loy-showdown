package com.loyshowdown.spectate

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import android.util.Log
import com.loyshowdown.spectate.core.capture.SlimCaptureService

/**
 * VPN 采集授权页（ADR-416 · 2026-11-26）。
 *
 * 存在理由：`VpnService.Builder.establish()` 在未获用户授权时返回 null（B 端云机首次装机
 * 实测：引擎卡在 `ensure_capture` 反复重试，日志无异常）。授权必须经
 * `VpnService.prepare()` 拿到的系统 Intent 由 **Activity** 启动，Service 里无法自行弹框。
 *
 * 实际行为：启动即弹系统「连接请求」框；同意 → 启动 [SlimCaptureService] 并结束；
 * 拒绝 → setResult(CANCELED)。授权一次长期有效（系统记住该应用）。
 */
class VpnConsentActivity : Activity() {

    companion object {
        private const val TAG = "LoySpectateVpnConsent"
        private const val REQ_VPN = 0x5B02

        fun intent(context: Context, targetPackage: String): Intent =
            Intent(context, VpnConsentActivity::class.java)
                .putExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE, targetPackage)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prep = runCatching { VpnService.prepare(this) }.getOrNull()
        if (prep == null) {
            // 已授权：直接启动采集
            Log.i(TAG, "VPN 已授权，直接启动采集")
            startCapture()
            setResult(RESULT_OK)
            finish()
            return
        }
        runCatching { startActivityForResult(prep, REQ_VPN) }
            .onFailure {
                Log.w(TAG, "无法启动 VPN 授权: ${it.javaClass.simpleName}")
                setResult(RESULT_CANCELED)
                finish()
            }
    }

    @Deprecated("VpnService.prepare 授权固定走 startActivityForResult（系统契约）")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_VPN && resultCode == RESULT_OK) {
            Log.i(TAG, "VPN 授权通过，启动采集")
            startCapture()
            setResult(RESULT_OK)
        } else {
            Log.i(TAG, "用户拒绝 VPN 授权")
            setResult(RESULT_CANCELED)
        }
        finish()
    }

    private fun startCapture() {
        val target = intent.getStringExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE)
            ?: SlimCaptureService.DEFAULT_TARGET_PACKAGE
        val svc = Intent(this, SlimCaptureService::class.java).apply {
            action = SlimCaptureService.ACTION_START
            putExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE, target)
        }
        runCatching { startForegroundService(svc) }
            .onFailure { Log.w(TAG, "启动采集服务失败: ${it.javaClass.simpleName}") }
    }
}
