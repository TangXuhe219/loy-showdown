package com.loyshowdown.app.overlay

import android.content.Context
import android.content.SharedPreferences

/**
 * 自动开局偏好读写（ADR-214 的 Android 落地 · 2026-10-29）。
 *
 * 语义与桌面 `assistant_mode.json` 的 `autoStartMode` **同名同义**（L1-012 契约同源）：
 * - `true`（缺省）= 自动开局：`0x3bc`（首发界面打开）后自动登记入场并弹首发面板，不需要点球；
 * - `false` = 手动开局：行为完全等于旧版本（点球才开局）。
 *
 * 存储：复用 `floating_overlay` prefs（与军师档位同一份），键 [PREFS_KEY]。
 * 为什么不用新的 prefs 文件：这个值只服务浮窗设置卡，和档位同一生命周期、同一点位读写，
 * 另开文件只会多一份要维护的迁移面（L1-016）。
 *
 * 读取侧**不做缓存**：判定点在每局 `0x3bc` 之后的入场协程，一局读一次成本可忽略；
 * 缓存反而要处理「设置卡改了但服务没收到」的同步问题。
 */
object AutoStartUi {

    /** 持久化键（`floating_overlay` prefs）。 */
    const val PREFS_KEY = "floating_auto_start_enabled"

    /** 缺省 = 自动（与桌面 `autoStartMode` 缺省 true 一致）。 */
    const val DEFAULT = true

    /** prefs 文件名（与军师档位/浮窗位置同一份）。 */
    private const val PREFS_NAME = "floating_overlay"

    private fun prefs(context: Context): SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 读自动开局开关（缺键/异常 ⇒ 自动）。 */
    fun isEnabled(context: Context): Boolean = runCatching {
        prefs(context).getBoolean(PREFS_KEY, DEFAULT)
    }.getOrDefault(DEFAULT)

    /** 写自动开局开关（设置卡点选即时落盘，无需重启）。 */
    fun setEnabled(context: Context, enabled: Boolean) {
        runCatching {
            prefs(context).edit().putBoolean(PREFS_KEY, enabled).apply()
        }
    }

    /** 当前状态展示串（设置卡标题右侧胶囊「当前 · 自动开局」）。 */
    fun currentLabel(enabled: Boolean): String = if (enabled) "当前 · 自动开局" else "当前 · 手动开局"

    /** 切换动作文案（按钮/行标题用）。 */
    fun toggleLabel(enabled: Boolean): String = if (enabled) "改为手动开局" else "改为自动开局"
}
