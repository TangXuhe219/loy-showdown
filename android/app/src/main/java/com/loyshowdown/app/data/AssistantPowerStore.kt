package com.loyshowdown.app.data

import android.content.Context

/**
 * 悬浮助手「用户启停意图」持久化（ADR-235 AD-1）。
 *
 * 单一真相源：悬浮球服务（FloatingBallService）是否应当存在 = 本意图位
 * （ADR-438 D1：资格闸已退役，不再参与判定）。
 * MainActivity 的 resume / 资格订阅以此为收口判据——只做「补偿绑定已运行的服务」
 * 或「防御性停掉意图外的服务」，不再无条件重新拉起（旧行为会把用户刚关闭的球在
 * 下一次 resume 复活）。
 *
 * 写入口径：只有用户的**显式启停动作**写本位（主页开关、通知卡开启/关闭确认）。
 * 资格撤销/恢复、系统杀进程、设置页「对局识别」VPN 开关一律不写——用户偏好不随
 * 系统能力翻转被静默改写（登录态闪断 / 资格复查失败等瞬态不得永久关闭助手）。
 *
 * 默认 false（ADR-235 决策点 1，用户拍板 2026-10-30）：升级后首次打开不再自动见球，
 * 需在主页开关手动开启一次。
 */
object AssistantPowerStore {

    private const val PREFS = "loy_assistant_power"
    private const val KEY_USER_ENABLED = "user_enabled"

    fun isEnabled(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(KEY_USER_ENABLED, false)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_USER_ENABLED, enabled)
            .apply()
    }
}
