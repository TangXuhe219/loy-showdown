package com.loyshowdown.spectate.core.net

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.UUID

/**
 * 监控号账号会话（ADR-416 D5 · 2026-11-26）。
 *
 * 语义：
 * - 监控号 = 平台普通账号，走现有 `/auth/login`（同一个账号体系，管理端据此区分设备）；
 * - access / refresh 双令牌存 **EncryptedSharedPreferences**（明文不落盘、不进日志）；
 * - 401 被动刷新（与主应用同策略：不解析 exp）；
 * - `deviceId` = 本安装的稳定 UUID（首次生成后落盘），随 claim/report 上报，
 *   管理端按「账号 × 设备」看设备，不采集任何硬件标识（隐私最小化）。
 *
 * ✅ L1-013（IO 收口：仅本类触碰网络/KeyStore）、L1-019（失败原因显式回传）
 */
class SpectateSession(private val appContext: Context) {

    private val prefs: SharedPreferences by lazy {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    /** 最近一次错误（UI 与原因为消费方提示用；成功即清空）。 */
    @Volatile
    var lastError: String? = null
        private set

    val accessToken: String? get() = prefs.getString(KEY_ACCESS, null)
    val refreshToken: String? get() = prefs.getString(KEY_REFRESH, null)
    val accountId: String? get() = prefs.getString(KEY_ACCOUNT, null)
    val accountName: String? get() = prefs.getString(KEY_NAME, null)

    /**
     * 扫描顺序（设备级）：`true`=倒序（uin 降序）。
     *
     * 两台设备一正一倒，从号池两端对扫，避免同序时互相抢同一个号（认领被拒）。
     */
    var scanDescending: Boolean
        get() = prefs.getBoolean(KEY_SCAN_DESC, false)
        set(value) {
            prefs.edit().putBoolean(KEY_SCAN_DESC, value).apply()
        }

    /** 是否已登录（有 access token 即视为已登录；过期靠 401 被动刷新）。 */
    val isLoggedIn: Boolean get() = !accessToken.isNullOrEmpty()

    /** 本安装的设备标识（首次调用生成并持久化）。 */
    val deviceId: String
        get() = prefs.getString(KEY_DEVICE, null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString(KEY_DEVICE, it).apply()
        }

    /** 登录（用户名/邮箱 + 密码）。成功返回 true 并落库双令牌。 */
    fun login(account: String, password: String): Boolean {
        return try {
            // 服务端 /auth/login 契约字段是 `email` / `username`（见 routes/auth.rs LoginRequest），
            // 不是 `account`（2026-11-26 实测：传 account 恒 400）。
            val body = JSONObject()
                .put("username", account)
                .put("password", password)
                .toString()
                .toRequestBody(JSON)
            val req = Request.Builder()
                .url(SpectateServer.AUTH_LOGIN)
                .post(body)
                .build()
            SpectateServer.http.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    lastError = "login_http_${resp.code}"
                    Log.w(
                        TAG,
                        "登录失败 http=${resp.code} userLen=${account.length} " +
                            "pwdLen=${password.length} resp=${text.take(80)}",
                    )
                    return false
                }
                val json = runCatching { JSONObject(text) }.getOrNull()
                val access = json?.optString("access_token").orEmpty()
                val refresh = json?.optString("refresh_token").orEmpty()
                if (access.isEmpty()) {
                    lastError = "login_no_token"
                    return false
                }
                // 响应契约（routes/auth.rs `AuthResponse`）：键名是 **account** 而非 user
                val acc = json?.optJSONObject("account") ?: json?.optJSONObject("user")
                prefs.edit()
                    .putString(KEY_ACCESS, access)
                    .putString(KEY_REFRESH, refresh)
                    .putString(KEY_ACCOUNT, acc?.optString("id").orEmpty())
                    .putString(KEY_NAME, acc?.optString("username").orEmpty())
                    .apply()
                lastError = null
                Log.i(TAG, "登录成功 account=${acc?.optString("username")}")
                true
            }
        } catch (t: Throwable) {
            lastError = "login_exception:${t.javaClass.simpleName}"
            Log.w(TAG, "登录异常: ${t.javaClass.simpleName}")
            false
        }
    }

    /** 401 时被动刷新；成功返回 true。 */
    fun refresh(): Boolean {
        val refresh = refreshToken ?: return false
        return try {
            val body = JSONObject().put("refresh_token", refresh).toString().toRequestBody(JSON)
            val req = Request.Builder().url(SpectateServer.AUTH_REFRESH).post(body).build()
            SpectateServer.http.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    Log.w(TAG, "刷新失败 http=${resp.code}")
                    return false
                }
                val json = runCatching { JSONObject(resp.body?.string().orEmpty()) }.getOrNull()
                val access = json?.optString("access_token").orEmpty()
                if (access.isEmpty()) return false
                prefs.edit()
                    .putString(KEY_ACCESS, access)
                    .putString(KEY_REFRESH, json?.optString("refresh_token").orEmpty())
                    .apply()
                true
            }
        } catch (t: Throwable) {
            Log.w(TAG, "刷新异常: ${t.javaClass.simpleName}")
            false
        }
    }

    fun logout() {
        prefs.edit()
            .remove(KEY_ACCESS)
            .remove(KEY_REFRESH)
            .remove(KEY_ACCOUNT)
            .remove(KEY_NAME)
            .apply()
    }

    companion object {
        const val TAG = "LoySpectateSession"
        const val PREFS_NAME = "spectate_session"
        const val KEY_ACCESS = "access_token"
        const val KEY_REFRESH = "refresh_token"
        const val KEY_ACCOUNT = "account_id"
        const val KEY_NAME = "account_name"
        const val KEY_DEVICE = "device_id"
        const val KEY_SCAN_DESC = "scan_descending"
        val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
