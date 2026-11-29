package com.loyshowdown.app.ui.components

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.annotation.StringRes
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.loyshowdown.app.R

/**
 * 悬浮助手 · 权限分步引导目录（2026-10-28 用户反馈：权限检查引导不够细致）。
 *
 * 此前每一项只有「去开启」一个按钮，直接丢进系统设置总入口；用户在系统页里
 * 找哪一项、开完为什么没生效、开了仍不行怎么办，全部没有说明。
 *
 * 本文件是「怎么开」的单一真相源（纯数据 + 系统跳转，无 UI）：
 * - [AssistantRom]：机型识别（引导文案按 ROM 给不同系统路径）；
 * - `*Guide(...)`：每项权限的 作用 / 通用三步 / 本机路径 / 开了仍不行；
 * - 保活两项（电池优化 / 自启动）此前完全缺失，本次补齐检测与深链跳转。
 *
 * ✅ L1-003（纯逻辑，UI 只渲染）/ L1-016（权限说明单点收敛）/ L1-018
 */
enum class AssistantRomFamily(@param:StringRes val labelRes: Int) {
    XIAOMI(R.string.assistant_guide_rom_xiaomi),
    HUAWEI(R.string.assistant_guide_rom_huawei),
    COLOROS(R.string.assistant_guide_rom_coloros),
    VIVO(R.string.assistant_guide_rom_vivo),
    MEIZU(R.string.assistant_guide_rom_meizu),
    SAMSUNG(R.string.assistant_guide_rom_samsung),
    OTHER(R.string.assistant_guide_rom_other),
}

object AssistantRom {
    /** 当前机型族（仅影响引导文案里的系统路径，不改变任何权限判定）。 */
    val family: AssistantRomFamily by lazy {
        val brand = (android.os.Build.BRAND + " " + android.os.Build.MANUFACTURER).lowercase()
        when {
            brand.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco") ->
                AssistantRomFamily.XIAOMI
            brand.contains("huawei") || brand.contains("honor") -> AssistantRomFamily.HUAWEI
            brand.contains("oppo") || brand.contains("oplus") ||
                brand.contains("oneplus") || brand.contains("realme") -> AssistantRomFamily.COLOROS
            brand.contains("vivo") || brand.contains("iqoo") -> AssistantRomFamily.VIVO
            brand.contains("meizu") -> AssistantRomFamily.MEIZU
            brand.contains("samsung") -> AssistantRomFamily.SAMSUNG
            else -> AssistantRomFamily.OTHER
        }
    }
}

/** 一项权限的完整说明（全部为字符串资源，zh/en 双语随系统语言切换）。 */
data class AssistantPermissionGuide(
    /** 这项权限到底解决什么问题（用户判断「要不要开」的依据）。 */
    @param:StringRes val whyRes: Int,
    /** 通用三步（系统设置里的操作顺序）。 */
    @param:StringRes val stepsRes: Int,
    /** 本机（按 ROM）的系统路径。 */
    @param:StringRes val pathRes: Int,
    /** 已经开了但仍然不生效时的排查顺序。 */
    @param:StringRes val troubleRes: Int,
)

fun overlayGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_overlay_why,
    stepsRes = R.string.assistant_guide_overlay_steps,
    pathRes = when (AssistantRom.family) {
        AssistantRomFamily.XIAOMI -> R.string.assistant_guide_overlay_path_xiaomi
        AssistantRomFamily.HUAWEI -> R.string.assistant_guide_overlay_path_huawei
        AssistantRomFamily.COLOROS -> R.string.assistant_guide_overlay_path_coloros
        AssistantRomFamily.VIVO -> R.string.assistant_guide_overlay_path_vivo
        else -> R.string.assistant_guide_overlay_path_default
    },
    troubleRes = R.string.assistant_guide_overlay_trouble,
)

fun accessibilityGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_a11y_why,
    stepsRes = R.string.assistant_guide_a11y_steps,
    pathRes = when (AssistantRom.family) {
        AssistantRomFamily.XIAOMI -> R.string.assistant_guide_a11y_path_xiaomi
        AssistantRomFamily.HUAWEI -> R.string.assistant_guide_a11y_path_huawei
        AssistantRomFamily.COLOROS -> R.string.assistant_guide_a11y_path_coloros
        AssistantRomFamily.VIVO -> R.string.assistant_guide_a11y_path_vivo
        else -> R.string.assistant_guide_a11y_path_default
    },
    troubleRes = R.string.assistant_guide_a11y_trouble,
)

fun usageAccessGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_usage_why,
    stepsRes = R.string.assistant_guide_usage_steps,
    pathRes = R.string.assistant_guide_usage_path_default,
    troubleRes = R.string.assistant_guide_usage_trouble,
)

fun vpnGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_vpn_why,
    stepsRes = R.string.assistant_guide_vpn_steps,
    pathRes = R.string.assistant_guide_vpn_path_default,
    troubleRes = R.string.assistant_guide_vpn_trouble,
)

fun notificationGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_notification_why,
    stepsRes = R.string.assistant_guide_notification_steps,
    pathRes = R.string.assistant_guide_notification_path_default,
    troubleRes = R.string.assistant_guide_notification_trouble,
)

fun batteryGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_battery_why,
    stepsRes = R.string.assistant_guide_battery_steps,
    pathRes = when (AssistantRom.family) {
        AssistantRomFamily.XIAOMI -> R.string.assistant_guide_battery_path_xiaomi
        AssistantRomFamily.HUAWEI -> R.string.assistant_guide_battery_path_huawei
        AssistantRomFamily.COLOROS -> R.string.assistant_guide_battery_path_coloros
        AssistantRomFamily.VIVO -> R.string.assistant_guide_battery_path_vivo
        else -> R.string.assistant_guide_battery_path_default
    },
    troubleRes = R.string.assistant_guide_battery_trouble,
)

fun autostartGuide(): AssistantPermissionGuide = AssistantPermissionGuide(
    whyRes = R.string.assistant_guide_autostart_why,
    stepsRes = R.string.assistant_guide_autostart_steps,
    pathRes = R.string.assistant_guide_autostart_path_default,
    troubleRes = R.string.assistant_guide_autostart_trouble,
)

/** 预检面板额外的环境真值（不进入 [AssistantGate] 的 ready 判定）。 */
data class AssistantEnvironment(
    /** 通知已授权且通知开关未关（任一不满足都视为「收不到卡片」）。 */
    val notificationGranted: Boolean,
    /** 仍受电池优化限制（true = 需要用户处理）。 */
    val batteryOptimized: Boolean,
)

// ── 首次使用引导的持久标记（首页与设置页共用同一组 key，避免两处各写一份） ──
const val ASSISTANT_GUIDE_PREFS = "loy_assistant_guide"
const val ASSISTANT_GUIDE_DONE = "first_run_done_v1"
const val ASSISTANT_GUIDE_ENABLED_TIP = "enabled_tip_shown_v1"

/** 重置新手引导：下次回到首页会重新出现聚光灯（设置页「重新查看新手引导」用）。 */
fun resetAssistantFirstRunGuide(context: Context) {
    context.getSharedPreferences(ASSISTANT_GUIDE_PREFS, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(ASSISTANT_GUIDE_DONE, false)
        .putBoolean(ASSISTANT_GUIDE_ENABLED_TIP, false)
        .apply()
}

fun readAssistantEnvironment(context: Context): AssistantEnvironment {
    val notifications = runCatching {
        val runtimeGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        runtimeGranted && NotificationManagerCompat.from(context).areNotificationsEnabled()
    }.getOrDefault(false)
    return AssistantEnvironment(
        notificationGranted = notifications,
        batteryOptimized = !isBatteryOptimizationIgnored(context),
    )
}

// ── 保活检测与系统跳转（此前 Android 端完全缺失） ──────────────────────────

/** 是否已关闭电池优化（真值；仅 API 23+ 有该概念，minSdk 26 恒可用）。 */
fun isBatteryOptimizationIgnored(context: Context): Boolean = runCatching {
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    pm.isIgnoringBatteryOptimizations(context.packageName)
}.getOrDefault(false)

/**
 * 请求「不优化电池」：系统会弹一次性确认窗（需要 manifest 声明
 * REQUEST_IGNORE_BATTERY_OPTIMIZATIONS）。厂商 ROM 可能改写为自家省电页。
 */
fun requestIgnoreBatteryOptimization(context: Context): Boolean = runCatching {
    context.startActivity(
        Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${context.packageName}"),
        ),
    )
    true
}.getOrDefault(false)

/** 打开本应用通知设置（被关掉后恢复的唯一入口）。 */
fun openNotificationSettings(context: Context) {
    runCatching {
        context.startActivity(
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            },
        )
    }.onFailure { openAppDetailsSettings(context) }
}

/** 应用详情页（所有机型都有的兜底入口）。 */
fun openAppDetailsSettings(context: Context) {
    runCatching {
        context.startActivity(
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:${context.packageName}"),
            ),
        )
    }
}

/**
 * 打开机型自启动/后台管理页。
 *
 * 这些是厂商私有 Activity，没有标准 API；逐个尝试已知 Component，全部失败则回落
 * 应用详情页。返回是否命中了厂商页（UI 据此提示「没找到就手动在设置里搜自启动」）。
 */
fun openAutostartSettings(context: Context): Boolean {
    val candidates = when (AssistantRom.family) {
        AssistantRomFamily.XIAOMI -> listOf(
            ComponentName(
                "com.miui.securitycenter",
                "com.miui.permcenter.autostart.AutoStartManagementActivity",
            ),
        )
        AssistantRomFamily.HUAWEI -> listOf(
            ComponentName(
                "com.huawei.systemmanager",
                "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
            ),
            ComponentName(
                "com.huawei.systemmanager",
                "com.huawei.systemmanager.optimize.process.ProtectActivity",
            ),
        )
        AssistantRomFamily.COLOROS -> listOf(
            ComponentName(
                "com.coloros.safecenter",
                "com.coloros.safecenter.permission.startup.StartupAppListActivity",
            ),
            ComponentName(
                "com.oplus.safecenter",
                "com.oplus.safecenter.permission.startup.StartupAppListActivity",
            ),
            ComponentName(
                "com.coloros.oppoguardelf",
                "com.coloros.powermanager.fuelgaue.PowerUsageModelActivity",
            ),
        )
        AssistantRomFamily.VIVO -> listOf(
            ComponentName(
                "com.vivo.permissionmanager",
                "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
            ),
            ComponentName(
                "com.iqoo.secure",
                "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
            ),
        )
        AssistantRomFamily.MEIZU -> listOf(
            ComponentName(
                "com.meizu.safe",
                "com.meizu.safe.permission.SmartBGActivity",
            ),
        )
        AssistantRomFamily.SAMSUNG -> listOf(
            ComponentName(
                "com.samsung.android.lool",
                "com.samsung.android.sm.ui.battery.BatteryActivity",
            ),
        )
        AssistantRomFamily.OTHER -> emptyList()
    }
    for (component in candidates) {
        val launched = runCatching {
            context.startActivity(Intent().setComponent(component))
            true
        }.getOrDefault(false)
        if (launched) return true
    }
    openAppDetailsSettings(context)
    return false
}
