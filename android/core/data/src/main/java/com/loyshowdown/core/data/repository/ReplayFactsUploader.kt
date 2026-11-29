package com.loyshowdown.core.data.repository

import android.util.Log
import com.loyshowdown.core.data.api.ReplayFactsApi
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * 对局回放事实上传器（ADR-333 P2 · Android 接线 2026-11-22）。
 *
 * 实际实现效果：
 * - 输入 = `buildReplayFactsJson`（FFI 单一实现）产出的 `replay_facts/v1` JSON 原文；
 *   本类**只上传不组装**（组装语义全在 Rust 单点，L1-016——空局/坏局已在 FFI 层拒绝）；
 * - `POST battle-replay-facts`（JWT）；幂等键 `(account_id, battle_id)`：同局重传覆盖；
 * - 401 刷新令牌重试一次（与 [LogBundleUploader] 同口径）；
 * - **best-effort**：失败只日志，不重试、不落盘——回放事实可由语料重算（ADR-333 P2
 *   容量口径），且调用点在结算主链旁路（不得影响结算）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class ReplayFactsUploader @Inject constructor(
    private val replayFactsApi: ReplayFactsApi,
    private val authRepository: AuthRepository,
) {
    companion object {
        private const val TAG = "ReplayFactsUpload"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /**
     * 上传一局回放事实（fire-and-forget；并发安全——服务端幂等键去重）。
     *
     * 去重只在**服务层**做（结算纪元闸；见调用方），本类不再加单飞闸：
     * 回放事实只存在于内存（无落盘重试），单飞闸会在两局连着结算时静默丢第二局。
     *
     * @param factsJson `replay_facts/v1` JSON 原文（FFI 产物；空串/空局由调用方拦截，
     *   本处空串直接忽略——不造空记录）。
     */
    fun uploadFacts(factsJson: String) {
        if (factsJson.isBlank()) return
        scope.launch {
            try {
                flush(factsJson)
            } catch (t: Throwable) {
                Log.w(TAG, "回放事实上传异常（忽略，不影响结算）: ${t.message}")
            }
        }
    }

    private suspend fun flush(factsJson: String) {
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            Log.i(TAG, "未登录，跳过回放事实上传")
            return
        }
        val body = factsJson.toRequestBody("application/json".toMediaType())
        val response = replayFactsApi.uploadFacts(body, "Bearer $token")
        if (response.isSuccessful) {
            val json = response.body()
            Log.i(
                TAG,
                "回放事实已上传 battle=${json?.get("battleId")} " +
                    "turns=${json?.get("turns")} dropped=${json?.get("dropped")}",
            )
        } else if (response.code() == 401) {
            // 令牌可能可恢复（刷新/重新登录）：刷新后重试一次。
            val fresh = authRepository.refreshAccessToken()
            if (fresh != null && fresh != token) {
                val retry = replayFactsApi.uploadFacts(body, "Bearer $fresh")
                if (retry.isSuccessful) {
                    Log.i(TAG, "回放事实已上传（刷新令牌后重试成功）battle=${retry.body()?.get("battleId")}")
                } else {
                    Log.w(TAG, "回放事实上传失败（重试后）code=${retry.code()}")
                }
            } else {
                Log.w(TAG, "回放事实上传 401 且无可用新令牌，放弃（不重试）")
            }
        } else {
            Log.w(TAG, "回放事实上传被拒 code=${response.code()}（不重试；空局/形状不符服务端 400）")
        }
    }
}
