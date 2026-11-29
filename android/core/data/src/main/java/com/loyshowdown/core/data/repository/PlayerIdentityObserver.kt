package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.PvpRecordApi
import com.loyshowdown.core.data.capture.LocalPetBoxSource
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 我方身份观测器（ADR-333 P1）——**无感**，无 UI 入口。
 *
 * 实际实现效果：
 * - 输入 = [LocalPetBoxSource.snapshotJson]（`PetBoxSnapshot v1` 的 `game{uid,account,name}`，
 *   来源 = 协议 `0x0102` 玩家档案；未采到档案时三者均为 null / 空串）；
 * - 抽取合格观测（uid>0 且昵称 1..=64 字）后 `POST /player-identity/observe`，
 *   `source` 恒为 `protocol_0x0102_profile`；
 * - **去重**：同 `uid|昵称` 只报一次（改名/换号才重报），游标落 SharedPreferences；
 * - **失败上限**：连续失败 ≥ 3 次停手（F9 错误上限），下次进程重启重新武装；
 * - best-effort：只日志，绝不影响采集/对局主链。
 *
 * 纪律：**视觉/OCR 名称禁止经本类上报**（L1-020 零权级；服务端按 source 白名单 400）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class PlayerIdentityObserver @Inject constructor(
    private val pvpRecordApi: PvpRecordApi,
    private val authRepository: AuthRepository,
    private val petBoxSource: LocalPetBoxSource,
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "PlayerIdentity"
        private const val PREFS = "player_identity_observe"
        private const val KEY_LAST_REPORTED = "last_reported"
        private const val MAX_NICKNAME_CHARS = 64
        private const val MAX_CONSECUTIVE_FAILURES = 3

        /** 服务端唯一合法来源（枚举封闭；新增来源须先改 ADR-333）。 */
        private const val SOURCE_PROTOCOL = "protocol_0x0102_profile"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    @Volatile
    private var busy = false

    @Volatile
    private var consecutiveFailures = 0

    /** 触发一次观测（幂等；同一时刻只跑一个循环；失败上限到达即空转返回）。 */
    fun observeFromPetBoxSnapshot() {
        if (busy || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return
        busy = true
        scope.launch {
            try {
                runCatching { report() }
                    .onFailure { Log.w(TAG, "身份观测失败: ${it.message}") }
            } finally {
                busy = false
            }
        }
    }

    private suspend fun report() {
        val observation = extractObservation(petBoxSource.snapshotJson()) ?: return
        val key = "${observation.uid}|${observation.nickname}"
        if (prefs.getString(KEY_LAST_REPORTED, null) == key) return
        val token = authRepository.getAccessTokenValue() ?: return
        val body = JsonObject().apply {
            addProperty("uid", observation.uid)
            addProperty("nickname", observation.nickname)
            addProperty("source", SOURCE_PROTOCOL)
        }
        val response = pvpRecordApi.observePlayerIdentity(body, "Bearer $token")
        if (response.isSuccessful) {
            consecutiveFailures = 0
            prefs.edit().putString(KEY_LAST_REPORTED, key).apply()
            Log.i(TAG, "已上报 uid=${observation.uid} nickname=${observation.nickname}")
        } else {
            consecutiveFailures += 1
            Log.w(TAG, "服务端拒绝 code=${response.code()}（连续 $consecutiveFailures 次）")
        }
    }

    /** 一条合格的身份观测。 */
    internal data class Observation(val uid: Long, val nickname: String)

    /**
     * 从 `PetBoxSnapshot v1` JSON 抽取身份观测；任何一项不合规 ⇒ null（不猜，L1-019）。
     *
     * `uid` 在快照里是字符串（Rust `to_string`），兼容数值形态。
     */
    internal fun extractObservation(snapshotJson: String): Observation? {
        if (snapshotJson.isBlank()) return null
        val root = runCatching { JsonParser.parseString(snapshotJson) }.getOrNull() ?: return null
        if (!root.isJsonObject) return null
        val game = root.asJsonObject.get("game")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
        val uid = when {
            game.get("uid")?.isJsonPrimitive == true -> game.get("uid").asString.toLongOrNull()
            else -> null
        }?.takeIf { it > 0L } ?: return null
        val nickname = game.get("name")
            ?.takeIf { it.isJsonPrimitive }
            ?.asString
            ?.trim()
            ?.takeIf { it.isNotEmpty() && it.length <= MAX_NICKNAME_CHARS }
            ?: return null
        return Observation(uid, nickname)
    }
}
