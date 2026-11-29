package com.loyshowdown.core.data.repository

import android.util.Log
import com.loyshowdown.core.data.constants.ServerConfig
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * AI 对手资格门仓库（B4-1 对齐 Web AiBattleMatchmakingPage 资格校验步骤 0）。
 *
 * ## 实际实现效果
 * - [checkPermission] 调 `POST /feature/ai-opponent/permission`（body `{}`），
 *   `hasPermission=true` → [PermissionResult.Granted]（携带 sessionToken/modelKey 供
 *   后续对局会话消费，Android 现阶段仅做校验不消费）。
 * - 五态映射对齐 Web 错误卡：**需登录**（无 token）/ **无资格**（hasPermission=false）/
 *   **会话过期**（401）/ **校验失败**（其余 HTTP 错误，带详情）/ **网络**（IO 层失败）。
 * - 失败不抛异常、以结果类型回传（资格门是产品门禁不是系统错误，UI 按态出文案）。
 */
@Singleton
class AiOpponentRepository @Inject constructor(
    private val authRepository: AuthRepository,
) {

    /** 资格校验结果（对齐 Web AiPermissionResponse + 错误态映射）。 */
    sealed interface PermissionResult {
        /** hasPermission=true。 */
        data class Granted(val sessionToken: String?, val modelKey: String?) : PermissionResult

        /** hasPermission=false：账号无 AI 对战资格。 */
        object Denied : PermissionResult

        /** 未登录（无 token）——UI 引导登录。 */
        object LoginRequired : PermissionResult

        /** 登录态失效（401，刷新后仍 401）——UI 引导重新登录。 */
        object SessionExpired : PermissionResult

        /** 其他 HTTP 校验失败（detail 为服务端消息或状态码）。 */
        data class CheckFailed(val detail: String) : PermissionResult

        /** 网络层失败（IO/超时）。 */
        object NetworkError : PermissionResult
    }

    suspend fun checkPermission(): PermissionResult = withContext(Dispatchers.IO) {
        if (authRepository.getAccessTokenValue() == null) {
            return@withContext PermissionResult.LoginRequired
        }
        try {
            val resp = authRepository.authedPost(ServerConfig.AI_OPPONENT_PERMISSION, "{}")
            // 字段兼容 camelCase / snake_case 两种序列化（服务端 serde 命名未知时双读，向前兼容）。
            val granted = resp.get("hasPermission")?.asBoolean
                ?: resp.get("has_permission")?.asBoolean
                ?: false
            if (granted) {
                PermissionResult.Granted(
                    sessionToken = resp.get("sessionToken")?.takeIf { !it.isJsonNull }?.asString
                        ?: resp.get("session_token")?.takeIf { !it.isJsonNull }?.asString,
                    modelKey = resp.get("modelKey")?.takeIf { !it.isJsonNull }?.asString
                        ?: resp.get("model_key")?.takeIf { !it.isJsonNull }?.asString,
                )
            } else {
                PermissionResult.Denied
            }
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[AiOpponentRepository.checkPermission] 失败: $e")
            val msg = e.message.orEmpty()
            val mapped = when {
                // 刷新后仍 401 的兜底消息归「会话过期」；与无 token 的 LoginRequired 分开（五态对齐 Web）。
                msg.contains("401") || msg.contains("unauthorized", ignoreCase = true) ->
                    PermissionResult.SessionExpired
                msg.contains("未登录", ignoreCase = true) ->
                    PermissionResult.LoginRequired
                msg.startsWith("网络错误") || e is java.io.IOException ->
                    PermissionResult.NetworkError
                else -> PermissionResult.CheckFailed(msg.ifEmpty { "HTTP error" })
            }
            mapped
        }
    }
}
