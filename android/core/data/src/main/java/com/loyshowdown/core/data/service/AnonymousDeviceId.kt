package com.loyshowdown.core.data.service

import android.content.Context
import android.util.Log
import java.util.UUID

/**
 * 匿名设备 ID 单一来源（ADR-048 AD-3.3）。
 *
 * 背景：Android 侧原存在**多个互不关联**的匿名 UUID ——
 * `update_check_prefs.client_id`（AppUpdateManager）、`error_report.client_player_id`
 * （ErrorReportService），加上埋点自身需要的一个。三者无法跨链路归因同一设备
 * （「装了但没登录」「崩溃了但热更正常」这类问题因此不可观测）。
 *
 * 收敛策略（**保护既有连续性**）：
 * - 新键 `loy_anon_device_id` 为准；
 * - 首次读取时若新键缺失，**按优先级领养既有 ID**（error_report → update_check_prefs），
 *   而不是新生成 UUID —— 否则老用户升级后会换号，历史错误/热更数据的设备维度直接断链；
 * - 领养后写入新键，此后各消费方读同一值。
 *
 * **刻意不收敛**：`SampleContributor` 的 `client_id_hint`（sha256 前 8 位）是**有意的隐私截断**，
 * 样本通道只允许带一个不可关联的短标识——把它换成完整 UUID 会削弱既有隐私保护，故保持原样。
 *
 * ✅ 符合 L1-016（隔离变化点，标识单一真相源）、ADR-048 AD-3.3
 */
object AnonymousDeviceId {

    private const val TAG = "AnonymousDeviceId"

    /** 新键（埋点/热更/错误上报共同读取）。 */
    private const val PREFS = "loy_anonymous_id"
    private const val KEY_DEVICE_ID = "device_id"

    /** 既有键（领养来源，按「更可能已存在且语义最接近设备标识」排序）。 */
    private val LEGACY_SOURCES = listOf(
        "error_report" to "client_player_id",
        "update_check_prefs" to "client_id",
    )

    @Volatile
    private var cached: String? = null

    /** 取匿名设备 ID（首次调用可能触发领养/生成并落盘；进程内缓存）。 */
    fun get(context: Context): String {
        cached?.let { return it }
        synchronized(this) {
            cached?.let { return it }
            val appContext = context.applicationContext
            val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val existing = prefs.getString(KEY_DEVICE_ID, null)
            if (!existing.isNullOrBlank()) {
                cached = existing
                return existing
            }
            // 领养既有 ID（保住老用户的历史链路连续性）
            val adopted = adoptLegacy(appContext)
            val id = adopted ?: UUID.randomUUID().toString()
            prefs.edit().putString(KEY_DEVICE_ID, id).apply()
            cached = id
            Log.i(TAG, if (adopted != null) "已领养既有匿名 ID（来源=$adopted）" else "已生成新匿名 ID")
            return id
        }
    }

    /**
     * 按优先级领养既有 ID；命中即写回新键并返回来源描述（供日志），未命中返回 null。
     * 领养不删除旧键——旧组件若仍直接读自己的键，行为保持不变（灰度收敛，避免一次性改动）。
     */
    private fun adoptLegacy(appContext: Context): String? {
        val candidates = LEGACY_SOURCES.map { (prefsName, key) ->
            runCatching {
                appContext.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
                    .getString(key, null)
            }.getOrNull()
        }
        val picked = pickLegacyIndex(candidates) ?: return null
        val (prefsName, key) = LEGACY_SOURCES[picked]
        return "$prefsName.$key"
    }

    /**
     * 选出领养来源下标（纯逻辑，可单测）。
     *
     * **优先级必须按 [LEGACY_SOURCES] 顺序、取首个非空白值**——若改成「任取一个」或顺序倒置，
     * 老用户升级后会领养到另一个 UUID，其历史错误/热更数据的设备维度**当场断链**
     * （表现为「老用户的历史数据突然查不到」），且不可事后修复。故此决策由测试锁住。
     */
    internal fun pickLegacyIndex(candidates: List<String?>): Int? {
        candidates.forEachIndexed { index, value ->
            if (!value.isNullOrBlank()) return index
        }
        return null
    }
}
