package com.loyshowdown.feature.account.ui.screens

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyTextField

/**
 * 开发者选项 · 「羁绊排行采集」开关（关于页版本号连点 7 次后出现）。
 *
 * 形态（2026-11-20 用户拍板）：
 * - 开关只是**拉起/关闭采集服务**；真正的采集由用户在游戏里**点专用采集球**触发；
 * - 采集球与助手球互斥：服务开启后收起助手悬浮 UI，关闭后按原状态恢复（服务内部实现）；
 * - 本模块（`feature:account`）不依赖 `:app`，故用**显式 ComponentName 字符串**启停服务，
 *   不做编译期耦合（L1-001 依赖方向）。
 */
@Composable
fun DevRankHarvestSection(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var enabled by remember { mutableStateOf(DevRankHarvestPrefs.isEnabled(context)) }
    var uploadUrl by remember { mutableStateOf(DevRankHarvestPrefs.uploadUrl(context)) }
    var uploadToken by remember { mutableStateOf(DevRankHarvestPrefs.uploadToken(context)) }
    var autoUpload by remember { mutableStateOf(DevRankHarvestPrefs.autoUpload(context)) }

    // 基座卡（B54/W3）：不裸用 M3 Card；底色沿用 surfaceVariant 区分「开发者区」。
    LoyCard(
        modifier = modifier.fillMaxWidth(),
        containerColor = MaterialTheme.colorScheme.surfaceVariant,
    ) {
        Column(Modifier.padding(16.dp)) {
            Text("开发者选项", style = MaterialTheme.typography.titleSmall)
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("羁绊排行采集", style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(2.dp))
                    Text(
                        "开启后：自动开启 VPN 采集 + 收起助手悬浮球，右侧出现专用采集球；" +
                            "请**重启游戏**再进「羁绊排行 · 全服排行」，点采集球开始。" +
                            "关闭开关会恢复助手悬浮球并停止 VPN。首次需在系统设置开启无障碍服务。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(
                    checked = enabled,
                    onCheckedChange = { on ->
                        enabled = on
                        DevRankHarvestPrefs.setEnabled(context, on)
                        if (on) startHarvestService(context) else stopHarvestService(context)
                    },
                )
            }
            if (enabled) {
                Spacer(Modifier.height(6.dp))
                Text(
                    "采集球已就绪（右侧悬浮）。不需要时把开关关掉即可恢复助手悬浮球。",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }

            // ADR-385 D3：采集完直接上传（不填地址/令牌时开关置灰并说明，不静默失败）
            Spacer(Modifier.height(14.dp))
            Text("采集完直接上传", style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(4.dp))
            Text(
                "填服务端地址与上传令牌（= 服务端 GAME_RANK_UPLOAD_TOKEN）；" +
                    "开启后每轮采集结束自动 POST 到 /game-rank/upload，并写回结果。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            LoyTextField(
                value = uploadUrl,
                onValueChange = {
                    uploadUrl = it
                    DevRankHarvestPrefs.setUploadUrl(context, it)
                },
                label = "上传地址（如 https://loyshowdown.com）",
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(6.dp))
            LoyTextField(
                value = uploadToken,
                onValueChange = {
                    uploadToken = it
                    DevRankHarvestPrefs.setUploadToken(context, it)
                },
                label = "上传令牌",
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            val canAuto = DevRankHarvestPrefs.configReady(context)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(
                        if (canAuto) "采集完自动上传" else "采集完自动上传（先填地址与令牌）",
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (canAuto) MaterialTheme.colorScheme.onSurface
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(
                    checked = autoUpload && canAuto,
                    enabled = canAuto,
                    onCheckedChange = { on ->
                        autoUpload = on
                        DevRankHarvestPrefs.setAutoUpload(context, on)
                    },
                )
            }
            val last = DevRankHarvestPrefs.lastUploadResult(context)
            if (last.isNotBlank()) {
                Spacer(Modifier.height(4.dp))
                Text(
                    "最近上传：$last",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** 开发者选项的持久化（简单 SharedPreferences：与账号/主题设置无关，不污染 DataStore）。 */
object DevRankHarvestPrefs {
    private const val FILE = "dev_options"
    private const val KEY_UNLOCKED = "dev_unlocked"
    private const val KEY_HARVEST = "rank_harvest_enabled"
    private const val KEY_UPLOAD_URL = "rank_upload_url"
    private const val KEY_UPLOAD_TOKEN = "rank_upload_token"
    private const val KEY_UPLOAD_AUTO = "rank_upload_auto"
    private const val KEY_UPLOAD_LAST = "rank_upload_last"

    private fun prefs(context: Context) =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun isUnlocked(context: Context): Boolean = prefs(context).getBoolean(KEY_UNLOCKED, false)

    fun unlock(context: Context) {
        prefs(context).edit().putBoolean(KEY_UNLOCKED, true).apply()
    }

    fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_HARVEST, false)

    fun setEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_HARVEST, enabled).apply()
    }

    // ── ADR-385 D3：采集完直接上传（harvest 服务读取同名键；改键名两边必须同步） ──
    /** 上传基址，如 `https://loyshowdown.com`（空 = 未配置，自动上传不可开） */
    fun uploadUrl(context: Context): String = prefs(context).getString(KEY_UPLOAD_URL, "") ?: ""

    fun setUploadUrl(context: Context, value: String) {
        prefs(context).edit().putString(KEY_UPLOAD_URL, value.trim()).apply()
    }

    /** 上传令牌（服务端 `GAME_RANK_UPLOAD_TOKEN` 同值；空 = 未配置） */
    fun uploadToken(context: Context): String = prefs(context).getString(KEY_UPLOAD_TOKEN, "") ?: ""

    fun setUploadToken(context: Context, value: String) {
        prefs(context).edit().putString(KEY_UPLOAD_TOKEN, value.trim()).apply()
    }

    /** 自动上传（默认值由调用方给：内置令牌存在时应默认开，2026-11-24 用户口径「采集完直接自动上传」）。 */
    fun autoUpload(context: Context, defaultWhenUnset: Boolean = false): Boolean =
        prefs(context).getBoolean(KEY_UPLOAD_AUTO, defaultWhenUnset)

    fun setAutoUpload(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_UPLOAD_AUTO, enabled).apply()
    }

    /** 最近一次上传结果（服务侧写、开发者卡显示；空 = 还没传过） */
    fun lastUploadResult(context: Context): String =
        prefs(context).getString(KEY_UPLOAD_LAST, "") ?: ""

    fun setLastUploadResult(context: Context, text: String) {
        prefs(context).edit().putString(KEY_UPLOAD_LAST, text).apply()
    }

    /** 就绪 = 上传令牌已填（地址留空 = 生产默认 https://loyshowdown.com，2026-11-24 用户口径：地址不该手填）。 */
    fun configReady(context: Context): Boolean =
        uploadToken(context).isNotBlank()
}

private const val SERVICE_CLASS = "com.loyshowdown.app.harvest.RankHarvestService"
private const val ACTION_ARM = "com.loyshowdown.app.harvest.ARM"

private const val CAPTURE_SERVICE_CLASS =
    "com.loyshowdown.app.capture.ProtocolCaptureVpnService"
private const val CAPTURE_ACTION_START = "com.loyshowdown.app.capture.START"
private const val CAPTURE_ACTION_STOP = "com.loyshowdown.app.capture.STOP"
private const val CAPTURE_EXTRA_TARGET = "target_package"
private const val CAPTURE_TARGET_GAME = "com.tencent.nrc"

/**
 * 开启采集（用户口径 2026-11-20）：**先起 VPN 采集，再起采集球**。
 *
 * 顺序有意义：VPN 必须在游戏建连之前生效，否则已建立的长连接不在 TUN 内抓不到
 * （用户实测结论）。助手悬浮球由采集服务在 arm 时收起，关闭时按原状态恢复。
 */
private fun startHarvestService(context: Context) {
    val capture = Intent().apply {
        component = ComponentName(context.packageName, CAPTURE_SERVICE_CLASS)
        action = CAPTURE_ACTION_START
        putExtra(CAPTURE_EXTRA_TARGET, CAPTURE_TARGET_GAME)
    }
    runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(capture)
        } else {
            context.startService(capture)
        }
    }
    val intent = Intent().apply {
        component = ComponentName(context.packageName, SERVICE_CLASS)
        action = ACTION_ARM
    }
    runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
        } else {
            context.startService(intent)
        }
    }
}

/** 关闭采集：**先停采集球（恢复助手球），再停 VPN**。 */
private fun stopHarvestService(context: Context) {
    runCatching {
        context.stopService(
            Intent().apply { component = ComponentName(context.packageName, SERVICE_CLASS) }
        )
    }
    val stop = Intent().apply {
        component = ComponentName(context.packageName, CAPTURE_SERVICE_CLASS)
        action = CAPTURE_ACTION_STOP
    }
    runCatching { context.startService(stop) }
}
