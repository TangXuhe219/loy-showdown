package com.loyshowdown.app.data

import android.content.Context
import android.util.Log

/**
 * 能力准入进程级门（2026-11-29 由 `CapabilityGate` 更名；**默认全开**）。
 *
 * ## 为什么是 object（而不是注入）
 * 悬浮助手/协议采集的启动点分布很广（控制器、Activity 绑定、VpnService 探针、设置页），
 * 其中 `object ProtocolCaptureProbe` 无法走 Hilt 注入；用进程级单例可让它们共享同一判定，
 * 且判定是同步的（启动闸不能等网络）。
 *
 * ## 口径（ADR-428：beta 权限全放开，后续只用灰测门禁）
 * - **默认放行（fail-open）**：未确认（null）= 放行；只有显式置 false 才拦；
 * - 缓存：7 天内有效，供离线兜底；拒绝态不长期缓存；
 * - 本闸只做客户端提示，**不构成安全边界**；灰测由发布侧 + `feature_flags` 决定。
 */
object CapabilityGate {

    private const val TAG = "LoyCapability"
    private const val PREFS = "loy_beta_access"
    private const val KEY_ALLOWED = "allowed"
    private const val KEY_CHECKED_AT = "checked_at"

    /** 离线缓存有效期：7 天（与桌面端同口径）。 */
    private const val CACHE_TTL_MS = 7L * 24 * 60 * 60 * 1000

    /** 进程内已知准入态：null = 未确认（默认放行）。 */
    @Volatile
    private var known: Boolean? = null

    /** 当前是否放行（默认放行；只有显式 false 才拦）。 */
    fun isAllowed(): Boolean = known != false

    /** 已知值（null = 未确认，UI 按放行处理）。 */
    fun knownValue(): Boolean? = known ?: true

    /**
     * 启动时从本地缓存播种（幂等；仅当进程内尚未确认时读）。
     * 缓存里是「7 天内已通过」→ 立刻放行（离线可用）；否则保持未确认。
     */
    fun seedFromCache(context: Context) {
        if (known != null) return
        try {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val allowed = prefs.getBoolean(KEY_ALLOWED, false)
            val checkedAt = prefs.getLong(KEY_CHECKED_AT, 0L)
            val fresh = System.currentTimeMillis() - checkedAt < CACHE_TTL_MS
            known = allowed && fresh
            Log.i(TAG, "缓存播种：allowed=$allowed 新鲜=$fresh ⇒ 放行=${known == true}")
        } catch (e: Exception) {
            Log.w(TAG, "缓存播种失败（按未确认处理）: $e")
        }
    }

    /** 写入判定结果（同时更新进程内与本地缓存）。 */
    fun update(context: Context, allowed: Boolean) {
        known = allowed
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_ALLOWED, allowed)
                .putLong(KEY_CHECKED_AT, System.currentTimeMillis())
                .apply()
        } catch (e: Exception) {
            Log.w(TAG, "缓存写入失败（仅影响离线兜底）: $e")
        }
    }

    /**
     * 清空（登出场景；下次登录重新判定）。
     * 缓存键不含账号，故登出必须连缓存一起清（否则跨账号放行）。
     */
    fun clear(context: Context?) {
        known = null
        if (context == null) return
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
        } catch (e: Exception) {
            Log.w(TAG, "缓存清理失败: $e")
        }
    }
}
