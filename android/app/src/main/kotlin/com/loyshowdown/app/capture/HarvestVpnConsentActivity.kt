package com.loyshowdown.app.capture

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

/**
 * 采集 VPN 授权活动（2026-11-24，发布版薄壳补链）。
 *
 * 背景：VPN 系统授权（`VpnService.prepare` + 授权弹窗）此前只挂在**悬浮助手**链路
 * （`AssistantVpnToggleActivity` 由助手通知卡拉起）。发布版悬浮助手 UI 硬禁用后，
 * About 开发者区的「羁绊排行采集」开关直接起 `ProtocolCaptureVpnService`，
 * 新设备 / 授权被撤销时拿不到授权且没有任何入口（`VpnConsentStore` 明确要求
 * 「只有用户显式开启/授权的流程才允许调 prepare()」，不得后台偷调，HyperOS 会踢掉
 * 其它 VPN）。本活动就是采集链的显式授权入口：
 *
 * - 已有授权（prepare 返回 null）⇒ 记缓存并直接拉起 VPN 采集服务；
 * - 未授权 ⇒ 拉起系统 VPN 授权弹窗，允许后记缓存并拉起采集服务，拒绝则记 false。
 *
 * 由 `HostBridgeV1` 的 `harvestVpnConsent` / `harvestVpnSetEnabled` 以透明对话框形式启动。
 * ✅ 符合 ADR-385 §6.8（采集 = 永久原生边界，web 只经 Host Bridge 触发）与 VpnConsentStore 口径
 */
class HarvestVpnConsentActivity : ComponentActivity() {

    private val vpnConsentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, true)
            startCaptureService()
        } else {
            // 用户拒绝授权 ⇒ 缓存 false，不假装已授权（下次点开关会重新走本流程）。
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, false)
            Toast.makeText(this, "未授权 VPN，无法开始采集", Toast.LENGTH_SHORT).show()
        }
        finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val consent = runCatching { VpnService.prepare(this) }.getOrNull()
        if (consent == null) {
            // 系统已有本应用授权（prepare 为空 = 无需再弹）⇒ 直接起采集
            com.loyshowdown.app.data.VpnConsentStore.setGranted(this, true)
            startCaptureService()
            finish()
            return
        }
        // 与助手侧同口径（2026-11-07 拍板）：Android 同时只允许一个 VPN，需先告知会顶掉其它 VPN
        Toast.makeText(this, "开启采集会建立 VPN；若正在使用 Tailscale 等其它 VPN 将被断开", Toast.LENGTH_LONG).show()
        vpnConsentLauncher.launch(consent)
    }

    private fun startCaptureService() {
        // 2026-11-24（对齐旧原生联动）：写用户启停意图位——VPN 服务重启守卫按意图复活。
        runCatching { com.loyshowdown.app.data.AssistantPowerStore.setEnabled(this, true) }
        val intent = Intent().apply {
            component = ComponentName(packageName, CAPTURE_SERVICE_CLASS)
            action = CAPTURE_ACTION_START
            putExtra(CAPTURE_EXTRA_TARGET, CAPTURE_TARGET_GAME)
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
        }
    }

    companion object {
        private const val CAPTURE_SERVICE_CLASS = "com.loyshowdown.app.capture.ProtocolCaptureVpnService"
        private const val CAPTURE_ACTION_START = "com.loyshowdown.app.capture.START"
        private const val CAPTURE_EXTRA_TARGET = "target_package"
        private const val CAPTURE_TARGET_GAME = "com.tencent.nrc"
    }
}
