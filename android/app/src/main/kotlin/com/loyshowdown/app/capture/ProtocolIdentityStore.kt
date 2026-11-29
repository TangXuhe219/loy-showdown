package com.loyshowdown.app.capture

import android.content.Context

/**
 * 本机账号 `player_id` 的跨局持久（对齐 Windows
 * `localStorage['loyshowdown_desktop_assistant.myPlayerId']`，V46.4 同义）。
 *
 * **只持久化有身份证据的来源**（白名单 `name_*` / `badge`）：
 * - player_id 是账号级稳定值，一旦写错，下一局开局就带着错误身份（整局侧别翻转）；
 * - 帧序兜底（前 6 敌后 6 我）**不代表身份真值**（2026-10-24 实机：roster 只在结算帧到，
 *   且帧序假设未证）⇒ 不写；等下一次有名字证据的 roster 再学。
 * - 旧版本（无 source 标记）存下的值一律不采信（可能来自帧序兜底）——直接删除重学。
 *
 * 存储口径：应用私有 SharedPreferences。不是敏感凭据（游戏内可见的玩家标识）。
 */
object ProtocolIdentityStore {
    private const val PREFS = "loy_protocol_identity"
    private const val KEY_PLAYER_ID = "my_player_id"
    private const val KEY_SOURCE = "my_player_id_source"

    /**
     * 可信来源白名单（ADR-225 AD-3，2026-10-29 扩 `badge`）：
     * - `name_`：名字交集推断（既有；`name_my` / `name_enemy`）；
     * - `badge`：**角标证据**（ADR-225 AD-2）——游戏 UI 常驻显示的「当前登录账号自己的 id」，
     *   是用户可见真值而非推断，故与名字证据同级可信（Windows 侧同款 `source=badge`）。
     *
     * 仍是白名单而非「什么都能写」：帧序兜底（无 source）与未知来源继续拒收并清除，
     * 防旧版污染值复活（该闸是 V46.4 的既有设计，本批只加一个来源，不放宽判定）。
     */
    private val TRUSTED_SOURCE_PREFIXES = listOf("name_", "badge")

    private fun isTrustedSource(source: String): Boolean =
        TRUSTED_SOURCE_PREFIXES.any { source.startsWith(it) }

    /** 读取持久化的我方 player_id（0 = 未学过 / 来源不可信）。 */
    fun load(context: Context): Long = try {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val source = prefs.getString(KEY_SOURCE, "").orEmpty()
        if (!isTrustedSource(source)) {
            // 旧版/无来源标记：不采信（可能来自帧序兜底），并清掉防继续污染。
            if (prefs.contains(KEY_PLAYER_ID)) {
                prefs.edit().remove(KEY_PLAYER_ID).remove(KEY_SOURCE).apply()
            }
            0L
        } else {
            prefs.getLong(KEY_PLAYER_ID, 0L)
        }
    } catch (_: Exception) {
        0L
    }

    /** 写入（仅可信来源；幂等）。`source` = FFI `identity_rule`（`name_my`/`name_enemy`）或 `badge`。 */
    fun save(context: Context, playerId: Long, source: String) {
        if (playerId <= 0L || !isTrustedSource(source)) return
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putLong(KEY_PLAYER_ID, playerId)
                .putString(KEY_SOURCE, source)
                .apply()
        } catch (_: Exception) {
            /* 存储失败不影响本局 */
        }
    }
}
