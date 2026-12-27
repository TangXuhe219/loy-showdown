package com.loyshowdown.core.data.repository

import android.app.Application
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.loyshowdown.core.data.api.AuthApi
import com.loyshowdown.core.data.constants.PrivacyPolicy
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.util.normalizeLoginIdentifier
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.google.gson.annotations.SerializedName
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import android.util.Log
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * 鉴权仓库 —— JWT 双 Token 会话管理（对齐 Flutter auth_provider/auth_session）。
 *
 * 实际实现效果（2026-08-15）：
 * - token 存储从明文 SharedPreferences 迁移到 EncryptedSharedPreferences
 *   （AES-256 GCM 加密，MasterKey 由 Android Keystore 管理）。
 * - login(username, password)：POST /auth/login（用户名/邮箱双通道），
 *   成功保存 access/refresh token 与会话信息到加密存储。
 * - me()：GET /auth/me 拉取账号信息；401 时自动 refresh 一次并重试
 *   （Mutex 防并发重复刷新，与 Flutter Completer 锁等价）。
 * - logout()：仅清本地会话（不调服务端 /auth/logout，MVP 简化）。
 *
 * 双保险兜底：所有网络异常统一抛 [AuthException]（含可读 message），由 ViewModel 捕获展示。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class AuthRepository @Inject constructor(
    private val authApi: AuthApi,
    private val okHttpClient: OkHttpClient,
    private val application: Application,
) {

    /**
     * 登录账号信息（/auth/login、/auth/me 的 account 字段）。
     *
     * [emailVerified]（2026-09-16 建模，对齐 Flutter Account.emailVerified）：
     * 解析 `email_verified`；服务端当前 /auth/me 契约不返回该字段（AccountPublic 仅
     * id/username/email/role/created_at），经 Gson 缺字段时保持缺省 false，与 Flutter
     * `json['email_verified'] as bool? ?? false` 同口径。消费方（Profile 邮箱三态、
     * 壳层邮箱验证提醒弹窗）据 email + emailVerified 组合判定；服务端未来补充该
     * 字段时透传即生效，无需改消费方。
     */
    data class Account(
        val id: String,
        val username: String,
        val email: String?,
        @SerializedName("email_verified") val emailVerified: Boolean = false,
        @SerializedName("avatar_url") val avatarUrl: String?,
    )

    /** 玩家档案（/auth/login、/auth/me 的 player 字段，可空）。 */
    data class Player(
        val id: String,
        val nickname: String?,
        val rating: Int?,
        val wins: Int?,
        val losses: Int?,
    )

    /** 本地会话（登录态快照）。 */
    data class Session(
        val account: Account,
        val player: Player?,
    )

    class AuthException(message: String, cause: Throwable? = null) : Exception(message, cause)

    private val prefs: SharedPreferences = run {
        val masterKey = MasterKey.Builder(application)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            application,
            "auth_encrypted",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }
    private val gson = Gson()
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    /**
     * 刷新专用 OkHttpClient（**独立 Dispatcher / ConnectionPool**）。
     *
     * 为什么不能复用主 client：主 client 的 `TokenAuthenticator` 在 401 时会
     * `runBlocking { doRefresh() }` 阻塞 OkHttp 分发线程；若刷新请求仍走同一
     * Dispatcher，token 过期后大量并发 401 会把分发线程全部占满 ⇒ 刷新请求排不到
     * 线程 ⇒ 全局网络挂起（实机「登录态还在但所有页面打不开 / 内测资格查询永远
     * 不返回」的根因）。独立 client 让刷新始终有一条自己的出口。
     */
    private val refreshClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .writeTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .build()
    }

    /**
     * 全局会话流（对齐 Flutter authStateProvider）—— 登录态单一真相源。
     *
     * 实际实现效果（2026-08-24 修复登录态不同步）：
     * - 此前 ProfileScreen 与 LoginRegisterScreen 各自 hiltViewModel() 拿到独立的
     *   ProfileViewModel 实例，登录成功只更新登录页实例的 session，「我的」页实例
     *   仍为 null → 返回后登录态不变化。现由本单例流统一发布，各页面 collect 即
     *   响应式刷新（与 Flutter Riverpod authStateProvider 语义一致）。
     * - 登录 / 注册 / 恢复会话 / 登出时同步更新；初始化时载入本地缓存会话。
     */
    private val _sessionFlow = MutableStateFlow<Session?>(null)
    val sessionFlow: StateFlow<Session?> = _sessionFlow.asStateFlow()

    /**
     * token 被原生刷新后的回调（ADR-406 根治批）。
     *
     * 用途：服务端 `refresh_token` 轮换（用一次作废旧值）——原生刷新后必须把新 token
     * 推回 WebView 侧，否则 web 手上的旧 token 立刻失效、下次刷新被拒 ⇒ clearSession
     * ⇒ 原生会话/门禁被连带清空（实机 2026-11-25 精确复现）。
     *
     * 由壳层（`WebShellActivity`）注册：注入「推送到 WebView」的实现。
     * 签名：`(access, refresh?) -> Unit`；`refresh` 为 null = 服务端未轮换，web 侧保持原值。
     */
    @Volatile
    var onTokensRefreshed: ((accessToken: String, refreshToken: String?) -> Unit)? = null

    /**
     * 对端 token 同步信号（ADR-406 残余竞态修复 · 2026-11-25）。
     *
     * 服务端 refresh_token 轮换**无宽限期**（`revoke_refresh_token` 立即生效），
     * web 与原生并发刷新时必有一方 401。该 401 不一定是真失效——可能对端已先一步
     * 轮换成功。每当对端推送新 token 到原生（[updateExternalTokens] /
     * [acceptExternalSession]），此计数器递增；[doRefresh] 遇 401 时以此判断
     * 「等同步恢复」还是「确认失效」。
     */
    private val tokenSyncEpoch = AtomicLong(0)

    init {
        _sessionFlow.value = localSession()
    }

    /** 刷新锁：防止并发 401 触发多次 refresh。 */
    private val refreshMutex = Mutex()

    // ── Token 持久化 ──

    private var accessToken: String?
        get() = prefs.getString(KEY_ACCESS, null)
        set(value) = prefs.edit().putString(KEY_ACCESS, value).apply()

    private var refreshToken: String?
        get() = prefs.getString(KEY_REFRESH, null)
        set(value) = prefs.edit().putString(KEY_REFRESH, value).apply()

    private var sessionJson: String?
        get() = prefs.getString(KEY_SESSION, null)
        set(value) = prefs.edit().putString(KEY_SESSION, value).apply()

    /** 当前是否已登录（本地有 refresh token 即视为有会话，有效性靠 restore 校验）。 */
    /** 获取当前 access token（可能为 null）。 */
    fun getAccessTokenValue(): String? = accessToken

    fun isLoggedIn(): Boolean {
        val loggedIn = refreshToken != null
        Log.d("LoyShowdown", "[AuthRepository.isLoggedIn] 登录状态: $loggedIn")
        return loggedIn
    }

    /** 读取本地会话快照（不发起网络请求）。
     *
     * 毒快照防护（2026-10-17）：旧版 R8×Gson 缺陷（CORR-RELEASE-004）登录时把
     * 「account 字段全 null / account 为 null」的会话持久化进了设备本地；升级后
     * 启动冷读该快照直接进 `sessionFlow`，`ShellViewModel.observeSession` 等消费方
     * 对非空类型字段读取不设防 ⇒ 启动即 NPE 闪退（「装完打不开」）。
     * 此处读出即校验，非法快照按无会话处理并**清除**（网络 restore 会重建干净会话）。
     */
    fun localSession(): Session? {
        val raw = sessionJson ?: return null
        val parsed = runCatching { gson.fromJson(raw, Session::class.java) }.getOrNull() ?: return null
        @Suppress("SENSELESS_COMPARISON")
        if (parsed.account == null || parsed.account.id == null || parsed.account.username == null) {
            Log.w("LoyShowdown", "[AuthRepository.localSession] 毒会话快照（account 缺失/字段 null），已清除")
            sessionJson = null
            return null
        }
        return parsed
    }

    // ── 登录 / 登出 ──

    /**
     * 登录（用户名或邮箱 + 密码）。成功后持久化 token 与会话。
     * @throws AuthException 网络失败或服务端返回错误
     */
    suspend fun login(username: String, password: String): Session =
        withContext(Dispatchers.IO) {
            // 密码不做任何 trim / 归一化：改一个字符就会让已注册账号无法登录（L1-019）。
            val identifier = normalizeLoginIdentifier(username)
            Log.i("LoyShowdown", "[AuthRepository.login] 开始登录: username=$identifier")
            val body = mapOf(
                "username" to identifier,
                "password" to password,
                "device_platform" to ServerConfig.DEVICE_PLATFORM,
            )
            val response = authApi.login(body)
            if (!response.isSuccessful) {
                val errorBody = response.errorBody()?.string()
                val message = try {
                    JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                        .get("message")?.asString
                } catch (_: Exception) { null }
                Log.w(
                    "LoyShowdown",
                    "[AuthRepository.login] 登录失败: code=${response.code()} identifier=$identifier",
                )
                // 401 = 服务端「查不到该邮箱/用户名」或「密码不匹配」（空正文，不区分原因，
                // 防账号枚举）。原样显示 "HTTP 401" 无法自查，这里带上实际提交的标识符，
                // 便于发现粘贴夹带的零宽字符 / 输入的账号与预期不符。
                throw AuthException(
                    message ?: when (response.code()) {
                        401 -> "账号或密码错误（本次提交：$identifier）"
                        else -> "HTTP ${response.code()}"
                    },
                )
            }
            val json = response.body()
                ?: throw AuthException("空响应体")
            val session = parseSession(json)
            accessToken = json.get("access_token")?.asString
            refreshToken = json.get("refresh_token")?.asString
            sessionJson = gson.toJson(session)
            _sessionFlow.value = session
            Log.i("LoyShowdown", "[AuthRepository.login] 登录成功: accountId=${session.account.id}")
            session
        }

    /**
     * 注册（邮箱 + 用户名 + 密码 + 邮箱验证码）。成功后持久化 token 与会话。
     *
     * 对齐 Flutter auth_api_client.register（migration030 邮箱唯一身份）：
     * - [emailCode] 为注册前通过 [sendRegisterCode] 获取的 6 位验证码，服务端先校验
     *   验证码再创建账号（email_verified=1），验证失败不创建。
     * - [privacyConsent]（ADR-027）：注册页需单独勾选《隐私政策》；服务端落同意时间戳
     *   （PIPL 15 单独同意），未勾选则不落。
     * - [userAgreementConsent]（migration035）：注册页单独勾选《用户协议》，服务端落同意时间。
     * @throws AuthException 网络失败或服务端返回错误
     */
    suspend fun register(
        email: String,
        username: String,
        password: String,
        emailCode: String,
        privacyConsent: Boolean = true,
        userAgreementConsent: Boolean = true,
    ): Session =
        withContext(Dispatchers.IO) {
            // 与登录同一归一口径：注册时也去掉零宽/格式字符，避免「注册进去的账号
            // 因为夹带不可见字符而永远登录不上」（登录侧 normalizeLoginIdentifier 同源）。
            val normalizedUsername = normalizeLoginIdentifier(username)
            val normalizedEmail = normalizeLoginIdentifier(email)
            Log.i(
                "LoyShowdown",
                "[AuthRepository.register] 开始注册: username=$normalizedUsername, email=$normalizedEmail",
            )
            val body = buildMap<String, Any> {
                put("email", normalizedEmail)
                put("username", normalizedUsername)
                put("password", password)
                put("email_code", emailCode)
                put("device_platform", ServerConfig.DEVICE_PLATFORM)
                // ADR-027：注册页单独勾选《隐私政策》→ 服务端落同意时间（PIPL 15）。
                put("privacy_consent", privacyConsent)
                // migration035：注册页单独勾选《用户协议》→ 服务端落同意时间。
                put("user_agreement_consent", userAgreementConsent)
                // ADR-568：注册勾选即记政策版本（账号级）——注册后登录任何端都不再弹重同意门。
                // 由本层单点注入（调用方零改动，防漏传）；注册页展示的就是当前版本全文。
                if (privacyConsent) {
                    put("privacy_policy_version", PrivacyPolicy.VERSION)
                }
            }
            val response = authApi.register(body)
            if (!response.isSuccessful) {
                val errorBody = response.errorBody()?.string()
                val message = try {
                    JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                        .get("message")?.asString
                } catch (_: Exception) { null }
                throw AuthException(message ?: "HTTP ${response.code()}")
            }
            val json = response.body()
                ?: throw AuthException("空响应体")
            val session = parseSession(json)
            accessToken = json.get("access_token")?.asString
            refreshToken = json.get("refresh_token")?.asString
            sessionJson = gson.toJson(session)
            _sessionFlow.value = session
            Log.i("LoyShowdown", "[AuthRepository.register] 注册成功: accountId=${session.account.id}")
            session
        }

    /**
     * 发送注册邮箱验证码（POST /auth/email/send-register-code）。
     *
     * 对齐 Flutter auth_api_client.sendRegisterCode：注册前先发送验证码到邮箱，
     * 服务端发邮件后用户填 6 位码提交注册（先验证后注册）。
     * @throws AuthException 网络失败或服务端返回错误
     */
    suspend fun sendRegisterCode(email: String) = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.sendRegisterCode] 发送注册验证码: email=$email")
        val response = authApi.sendRegisterCode(mapOf("email" to email))
        if (!response.isSuccessful) {
            val errorBody = response.errorBody()?.string()
            val message = try {
                JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                    .get("message")?.asString
            } catch (_: Exception) { null }
            throw AuthException(message ?: "HTTP ${response.code()}")
        }
        Log.i("LoyShowdown", "[AuthRepository.sendRegisterCode] 验证码已发送")
    }

    /**
     * 发送邮箱绑定/换绑验证码（POST /auth/email/send-code，需登录态）。
     *
     * 对齐 Flutter auth_api_client.sendEmailCode（migration009）：
     * - [purpose] 取值 "bind"（首次绑定）/ "change"（换绑）；
     * - 同一邮箱 60 秒限 1 次、每日上限 10 次，超出由服务端 400 拒绝。
     * @throws AuthException 网络失败或服务端返回错误
     */
    suspend fun sendEmailCode(email: String, purpose: String, token: String) = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.sendEmailCode] purpose=$purpose, email=$email")
        val response = authApi.sendEmailCode(
            mapOf("email" to email, "purpose" to purpose),
            "Bearer $token",
        )
        if (!response.isSuccessful) {
            val errorBody = response.errorBody()?.string()
            val message = try {
                JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                    .get("message")?.asString
            } catch (_: Exception) { null }
            throw AuthException(message ?: "HTTP ${response.code()}")
        }
        Log.i("LoyShowdown", "[AuthRepository.sendEmailCode] 验证码已发送")
    }

    /**
     * 首次绑定邮箱（POST /auth/email/bind，需登录态）。
     *
     * 对齐 Flutter auth_api_client.bindEmail：body {email, code}，无需密码。
     * 前置条件：账号当前未绑定邮箱；已绑定则服务端返回 emailAlreadyBound（应走 changeEmail）。
     * @throws AuthException 网络失败或服务端返回错误
     */
    suspend fun bindEmail(email: String, code: String, token: String) = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.bindEmail] email=$email")
        val response = authApi.bindEmail(
            mapOf("email" to email, "code" to code),
            "Bearer $token",
        )
        if (!response.isSuccessful) {
            val errorBody = response.errorBody()?.string()
            val message = try {
                JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                    .get("message")?.asString
            } catch (_: Exception) { null }
            throw AuthException(message ?: "HTTP ${response.code()}")
        }
        Log.i("LoyShowdown", "[AuthRepository.bindEmail] 绑定成功")
    }

    /**
     * 换绑邮箱（POST /auth/email/change，需登录态 + 当前密码）。
     *
     * 对齐 Flutter auth_api_client.changeEmail：body {current_password, new_email, code}，
     * 需验证当前密码防止他人在已登录设备上恶意换绑。
     * @throws AuthException 网络失败或服务端返回错误（如 wrongPassword）
     */
    suspend fun changeEmail(
        currentPassword: String,
        newEmail: String,
        code: String,
        token: String,
    ) = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.changeEmail] newEmail=$newEmail")
        val response = authApi.changeEmail(
            mapOf(
                "current_password" to currentPassword,
                "new_email" to newEmail,
                "code" to code,
            ),
            "Bearer $token",
        )
        if (!response.isSuccessful) {
            val errorBody = response.errorBody()?.string()
            val message = try {
                JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                    .get("message")?.asString
            } catch (_: Exception) { null }
            throw AuthException(message ?: "HTTP ${response.code()}")
        }
        Log.i("LoyShowdown", "[AuthRepository.changeEmail] 换绑成功")
    }

    /**
     * 发送密码重置验证码（POST /auth/password/send-reset-code，公开端点）。
     *
     * 对齐 Flutter auth_api_client.sendPasswordResetCode：body {email}。
     * 防枚举：邮箱未绑定已验证账号时服务端也返回成功；验证码 5 分钟有效，
     * 同一邮箱 60 秒限 1 次、每日上限 10 次。
     * @throws AuthException 网络失败或服务端返回错误
     */
    suspend fun sendResetCode(email: String) = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.sendResetCode] email=$email")
        val response = authApi.sendResetCode(mapOf("email" to email))
        if (!response.isSuccessful) {
            val errorBody = response.errorBody()?.string()
            val message = try {
                JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                    .get("message")?.asString
            } catch (_: Exception) { null }
            throw AuthException(message ?: "HTTP ${response.code()}")
        }
        Log.i("LoyShowdown", "[AuthRepository.sendResetCode] 验证码已发送")
    }

    /**
     * 重置密码（POST /auth/password/reset，公开端点）。
     *
     * 对齐 Flutter auth_api_client.resetPassword：body {email, code, new_password}。
     * 新密码需满足强度规则（6-64 位且含字母数字），由服务端校验。
     * @throws AuthException 网络失败或服务端返回错误（如 codeExpired / weakPassword）
     */
    suspend fun resetPassword(email: String, code: String, newPassword: String) = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.resetPassword] email=$email")
        val response = authApi.resetPassword(
            mapOf(
                "email" to email,
                "code" to code,
                "new_password" to newPassword,
            ),
        )
        if (!response.isSuccessful) {
            val errorBody = response.errorBody()?.string()
            val message = try {
                JsonParser.parseString(errorBody.orEmpty()).asJsonObject
                    .get("message")?.asString
            } catch (_: Exception) { null }
            throw AuthException(message ?: "HTTP ${response.code()}")
        }
        Log.i("LoyShowdown", "[AuthRepository.resetPassword] 重置成功")
    }

    // ── 记住密码（登录表单预填，对齐 Flutter SecureStorage 语义） ──

    /** 持久化登录凭据（用户名 + 密码）到加密存储，下次进入登录页自动预填。 */
    fun rememberCredentials(username: String, password: String) {
        Log.i("LoyShowdown", "[AuthRepository.rememberCredentials] 记住登录凭据: username=$username")
        prefs.edit()
            .putString(KEY_REMEMBER_USERNAME, username)
            .putString(KEY_REMEMBER_PASSWORD, password)
            .apply()
    }

    /** 擦除已存储的登录凭据（登录页取消勾选"记住密码"时调用）。 */
    fun clearRememberedCredentials() {
        Log.i("LoyShowdown", "[AuthRepository.clearRememberedCredentials] 擦除记住的登录凭据")
        prefs.edit()
            .remove(KEY_REMEMBER_USERNAME)
            .remove(KEY_REMEMBER_PASSWORD)
            .apply()
    }

    /** 读取记住的登录凭据（无存储返回 null；成对存取保证完整性）。 */
    fun rememberedCredentials(): Pair<String, String>? {
        val username = prefs.getString(KEY_REMEMBER_USERNAME, null) ?: return null
        val password = prefs.getString(KEY_REMEMBER_PASSWORD, null) ?: return null
        return username to password
    }

    /** 登出：清空本地会话（MVP 不调用服务端 logout 端点）。 */
    fun logout() {
        Log.i("LoyShowdown", "[AuthRepository.logout] 登出")
        // 会话结束原因（S1 壳层会话过期提示用）：主动登出 → 壳层不提示「会话已过期」。
        lastSessionEndReason = SESSION_END_USER_LOGOUT
        accessToken = null
        refreshToken = null
        sessionJson = null
        _sessionFlow.value = null
    }

    /**
     * 接收**外部登录态**（WebView 壳层 web-app 登录后回写 · ADR-406 根治批）。
     *
     * ## 为什么需要
     * ADR-385 薄壳后登录发生在 WebView 的 web-app 里（token 存 WebView localStorage），
     * 原生 [AuthRepository] 完全不知情 ⇒ `sessionFlow` 恒 null，原生会话与 Web 不一致
     *（实机 2026-11-25：admin 账号登录后原生仍视为未登录）。ADR-438 D1 起助手本体已与
     * 账号解耦，本方法只保证登录态一致（云增强 / 队伍同步等仍依赖会话）。
     *
     * ## 实际实现效果
     * 落 `accessToken`/`refreshToken`/`sessionJson` 三键（与 [login] 同一套持久化），
     * 并发布 `_sessionFlow`，原生会话与 Web 保持一致。会话 JSON 用 [parseSession] 同一校验
     * （毒快照防护：account.id/username 缺失即拒绝，见 [localSession]）。
     *
     * ## 口径（L1-019）
     * - 入参任一为空 ⇒ 返回 false，**不落任何键**（不写半截会话）；
     * - 会话 JSON 解析失败/毒快照 ⇒ 返回 false，不改现有状态；
     * - `refreshToken` 缺失时只落 access token（短时可用；下次 401 刷新失败即过期）。
     *
     * @return true = 会话已写入并发布；false = 拒绝（调用方按 L1-019 显式降级，不假装成功）
     */
    fun acceptExternalSession(
        accessToken: String?,
        refreshToken: String?,
        sessionJson: String?,
    ): Boolean {
        if (accessToken.isNullOrBlank() || sessionJson.isNullOrBlank()) {
            Log.w("LoyShowdown", "[AuthRepository.acceptExternalSession] 拒绝：token/session 任一为空")
            return false
        }
        val parsed = runCatching {
            gson.fromJson(sessionJson, com.google.gson.JsonObject::class.java)
        }.getOrNull()
        if (parsed == null) {
            Log.w("LoyShowdown", "[AuthRepository.acceptExternalSession] 拒绝：session 非合法 JSON")
            return false
        }
        val session = runCatching { parseSession(parsed) }.getOrNull()
        if (session == null) {
            Log.w("LoyShowdown", "[AuthRepository.acceptExternalSession] 拒绝：会话解析失败/毒快照")
            return false
        }
        // 全部校验通过才落键（不写半截会话）。
        this.accessToken = accessToken
        this.refreshToken = refreshToken
        this.sessionJson = gson.toJson(session)
        _sessionFlow.value = session
        tokenSyncEpoch.incrementAndGet() // 通知 doRefresh 等待中的 401 重试
        Log.i(
            "LoyShowdown",
            "[AuthRepository.acceptExternalSession] 外部会话已写入: accountId=${session.account.id} " +
                "refresh=${!refreshToken.isNullOrBlank()}",
        )
        return true
    }

    /**
     * 只更新 token（不动会话快照）——web 侧刷新后回写（ADR-406 token 轮换互踩修复）。
     *
     * ## 为什么需要
     * web 的 axios 拦截器刷新成功后只落 localStorage，原生不知情 ⇒ 原生下次 401 刷新时
     * 拿的还是**旧 refresh_token**（已被 web 的刷新作废）⇒ 原生刷新被拒 ⇒
     * `clearSessionForExpiry` 把原生会话清了。本方法让 web 刷新后把新 token 同步过来。
     *
     * ## 口径（L1-019）
     * - 会话快照不动（account/player 没变）；
     * - `refreshToken` 为 null = 服务端未轮换，只更新 access token；
     * - 无既有会话（`sessionJson` 为空）时拒绝——token-only 不能凭空造会话（要走
     *   [acceptExternalSession] 全量写入）。
     *
     * @return true = 已更新；false = 拒绝
     */
    fun updateExternalTokens(accessToken: String?, refreshToken: String?): Boolean {
        if (accessToken.isNullOrBlank()) {
            Log.w("LoyShowdown", "[AuthRepository.updateExternalTokens] 拒绝：accessToken 为空")
            return false
        }
        if (sessionJson.isNullOrBlank()) {
            Log.w("LoyShowdown", "[AuthRepository.updateExternalTokens] 拒绝：无既有会话快照")
            return false
        }
        this.accessToken = accessToken
        if (!refreshToken.isNullOrBlank()) {
            this.refreshToken = refreshToken
        }
        tokenSyncEpoch.incrementAndGet() // 通知 doRefresh 等待中的 401 重试
        Log.i(
            "LoyShowdown",
            "[AuthRepository.updateExternalTokens] 外部 token 已更新: refresh=${!refreshToken.isNullOrBlank()}",
        )
        return true
    }

    // ── 会话校验 / 刷新 ──

    /**
     * 恢复会话：GET /auth/me（401 自动 refresh 重试一次）。
     * 成功返回最新 Session 并更新本地快照；失败抛 [AuthException]。
     */
    suspend fun restore(): Session = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.restore] 开始恢复会话")
        // access token 缺失但还有 refresh token（进程重启/被清理）⇒ 先刷新，不能直接
        // 判未登录，否则 UI 会永久停在「登录态 true / 会话 null」的矛盾态。
        if (accessToken == null && refreshToken != null) {
            Log.w("LoyShowdown", "[AuthRepository.restore] access token 缺失，先刷新")
            refreshMutex.withLock { doRefresh() }
        }
        val token = accessToken ?: run {
            clearSessionForExpiry()
            throw AuthException("会话失效，请重新登录")
        }
        var response = authApi.me("Bearer $token")

        if (response.code() == 401) {
            Log.w("LoyShowdown", "[AuthRepository.restore] 401 触发 token 刷新")
            // doRefresh 在 refresh 被拒（401）时会自行清会话；网络失败则保留本地会话。
            refreshMutex.withLock { doRefresh() }
            val newToken = accessToken ?: run {
                clearSessionForExpiry()
                throw AuthException("会话失效，请重新登录")
            }
            response = authApi.me("Bearer $newToken")
        }

        if (response.code() == 401) {
            // 刷新后仍 401 = refresh token 也已失效；必须清本地会话，让 UI 回登录页。
            Log.w("LoyShowdown", "[AuthRepository.restore] 刷新后仍 401，清除本地会话")
            clearSessionForExpiry()
            throw AuthException("会话已过期，请重新登录")
        }
        if (!response.isSuccessful) {
            throw AuthException("HTTP ${response.code()}")
        }
        val json = response.body() ?: throw AuthException("空响应体")
        val session = parseSession(json)
        sessionJson = gson.toJson(session)
        _sessionFlow.value = session
        Log.i("LoyShowdown", "[AuthRepository.restore] 会话恢复成功: accountId=${session.account.id}")
        session
    }

    /**
     * 带鉴权的 GET：401 时经 refreshMutex 刷新一次 token 后重试。
     * 仅重试一次，二次 401 抛异常（会话失效，需重新登录）。
     * 供其他需要鉴权的仓库复用（如 TeamSyncRepository）。
     */
    suspend fun authedGet(url: String): JsonObject = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.authedGet] 请求 URL: $url")
        val token = accessToken
            ?: throw AuthException("未登录")
        var request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .get()
            .build()
        var response = runCatching { okHttpClient.newCall(request).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }

        if (response.code == 401) {
            Log.w("LoyShowdown", "[AuthRepository.authedGet] 401 触发 token 刷新")
            response.close()
            refreshMutex.withLock { doRefresh() }
            request = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${accessToken ?: throw AuthException("会话失效")}")
                .get()
                .build()
            response = runCatching { okHttpClient.newCall(request).execute() }
                .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        }
        val result = readJsonOrThrow(response)
        Log.i("LoyShowdown", "[AuthRepository.authedGet] 请求成功: $url")
        result
    }

    /**
     * 带鉴权的 POST（JSON）：401 时刷新一次 token 后重试（语义同 [authedGet]）。
     * 供队伍上传等同步端点复用。
     */
    suspend fun authedPost(url: String, bodyJson: String): JsonObject = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.authedPost] 请求 URL: $url")
        val token = accessToken
            ?: throw AuthException("未登录")
        val buildRequest = { bearer: String ->
            Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $bearer")
                .post(bodyJson.toRequestBody(jsonMediaType))
                .build()
        }
        var response = runCatching { okHttpClient.newCall(buildRequest(token)).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }

        if (response.code == 401) {
            Log.w("LoyShowdown", "[AuthRepository.authedPost] 401 触发 token 刷新")
            response.close()
            refreshMutex.withLock { doRefresh() }
            val newToken = accessToken ?: throw AuthException("会话失效")
            response = runCatching { okHttpClient.newCall(buildRequest(newToken)).execute() }
                .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        }
        val result = readJsonOrThrow(response)
        Log.i("LoyShowdown", "[AuthRepository.authedPost] 请求成功: $url")
        result
    }

    /**
     * 带鉴权的 PUT（JSON）：401 时刷新一次 token 后重试（语义同 [authedPost]）。
     * 供 UI 偏好类合并补丁端点复用（如 /settings/ui-hints，2026-11-21）。
     */
    suspend fun authedPut(url: String, bodyJson: String): JsonObject = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.authedPut] 请求 URL: $url")
        val token = accessToken
            ?: throw AuthException("未登录")
        val buildRequest = { bearer: String ->
            Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $bearer")
                .put(bodyJson.toRequestBody(jsonMediaType))
                .build()
        }
        var response = runCatching { okHttpClient.newCall(buildRequest(token)).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }

        if (response.code == 401) {
            Log.w("LoyShowdown", "[AuthRepository.authedPut] 401 触发 token 刷新")
            response.close()
            refreshMutex.withLock { doRefresh() }
            val newToken = accessToken ?: throw AuthException("会话失效")
            response = runCatching { okHttpClient.newCall(buildRequest(newToken)).execute() }
                .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        }
        val result = readJsonOrThrow(response)
        Log.i("LoyShowdown", "[AuthRepository.authedPut] 请求成功: $url")
        result
    }

    /**
     * 带鉴权的 PATCH（JSON）：401 刷新重试语义同 [authedPost]。
     * 服务端允许空响应体（如会话 PATCH 200 空体），空体返回空 [JsonObject] 而非抛错。
     */
    suspend fun authedPatch(url: String, bodyJson: String): JsonObject = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.authedPatch] 请求 URL: $url")
        val token = accessToken
            ?: throw AuthException("未登录")
        val buildRequest = { bearer: String ->
            Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $bearer")
                .patch(bodyJson.toRequestBody(jsonMediaType))
                .build()
        }
        var response = runCatching { okHttpClient.newCall(buildRequest(token)).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }

        if (response.code == 401) {
            Log.w("LoyShowdown", "[AuthRepository.authedPatch] 401 触发 token 刷新")
            response.close()
            refreshMutex.withLock { doRefresh() }
            val newToken = accessToken ?: throw AuthException("会话失效")
            response = runCatching { okHttpClient.newCall(buildRequest(newToken)).execute() }
                .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        }
        val text = readBodyOrThrow(response)
        if (text.isBlank()) JsonObject() else JsonParser.parseString(text).asJsonObject
    }

    /**
     * 带鉴权的 DELETE：401 刷新重试语义同 [authedPost]；响应体忽略（契约 204 空体）。
     */
    suspend fun authedDelete(url: String): Unit = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[AuthRepository.authedDelete] 请求 URL: $url")
        val token = accessToken
            ?: throw AuthException("未登录")
        val buildRequest = { bearer: String ->
            Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $bearer")
                .delete()
                .build()
        }
        var response = runCatching { okHttpClient.newCall(buildRequest(token)).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }

        if (response.code == 401) {
            Log.w("LoyShowdown", "[AuthRepository.authedDelete] 401 触发 token 刷新")
            response.close()
            refreshMutex.withLock { doRefresh() }
            val newToken = accessToken ?: throw AuthException("会话失效")
            response = runCatching { okHttpClient.newCall(buildRequest(newToken)).execute() }
                .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        }
        readBodyOrThrow(response)
        Unit
    }

    /**
     * 带鉴权的流式 POST（ADR-076 P3b：AI 助手 SSE 问答专用）。
     *
     * 与 [authedPost] 的差异：**返回未消费 body 的 [okhttp3.Response]**（调用方逐行读 SSE 帧，
     * 读毕自行 close），且 readTimeout 派生为 120s（共享 client 15s 会掐断 LLM 首 token 前的
     * 意图解析等待；服务端单次上游超时 60s，120s 覆盖其上防网络层先死）。
     * 401 刷新重试语义与 [authedPost] 一致（refreshMutex 串行化，L2-011 单一刷新通道）。
     */
    suspend fun authedPostStream(url: String, bodyJson: String): okhttp3.Response = withContext(Dispatchers.IO) {
        val token = accessToken ?: throw AuthException("未登录")
        val streamClient = okHttpClient.newBuilder()
            .readTimeout(120, TimeUnit.SECONDS)
            .build()
        val buildRequest = { bearer: String ->
            Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $bearer")
                .header("Accept", "text/event-stream")
                .post(bodyJson.toRequestBody(jsonMediaType))
                .build()
        }
        var response = runCatching { streamClient.newCall(buildRequest(token)).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        if (response.code == 401) {
            Log.w("LoyShowdown", "[AuthRepository.authedPostStream] 401 触发 token 刷新")
            response.close()
            refreshMutex.withLock { doRefresh() }
            val newToken = accessToken ?: throw AuthException("会话失效")
            response = runCatching { streamClient.newCall(buildRequest(newToken)).execute() }
                .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        }
        if (!response.isSuccessful) {
            val code = response.code
            response.close()
            throw AuthException("AI 助手请求失败：HTTP $code")
        }
        response
    }

    /**
     * 401 时刷新 token 的共享入口（供「自建请求」的调用方重试一次，语义同 [authedGet]/[authedPost]）。
     *
     * 背景（2026-09-10 真机实测）：样本上传 `POST /floating/samples` 由 SampleContributor 自行构造
     * 请求并直接取 `getAccessTokenValue()`，**token 过期即 401 且永不刷新**——对局后补传失败只能
     * 保留队列，而重试仍用同一过期 token（除非用户另有操作触发刷新）。收敛到本方法后，
     * 自建请求也能复用「refreshMutex 串行化 + 刷新」这套约定（L2-011 单一刷新通道）。
     *
     * @return 刷新后的 access token；刷新失败（refreshToken 失效/网络异常）返回 null。
     */
    suspend fun refreshAccessToken(): String? = withContext(Dispatchers.IO) {
        runCatching { refreshMutex.withLock { doRefresh() } }
            .onFailure { Log.w("LoyShowdown", "[AuthRepository.refreshAccessToken] 刷新失败: ${it.message}") }
        accessToken
    }

    /** POST /auth/refresh 换新 token 对（调用方已持 refreshMutex）。 */
    /**
     * OkHttp [okhttp3.Authenticator] 专用：401 时**同步**刷新令牌。
     *
     * 成功返回新 access token；失败（无 refresh token / 刷新被拒 / 网络异常）返回 null
     * （由 Authenticator 放弃重试，原 401 如实抛给业务层）。
     */
    fun refreshBlockingForAuth(): String? = kotlinx.coroutines.runBlocking {
        try {
            refreshMutex.withLock { doRefresh() }
            accessToken
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[AuthRepository.refreshBlockingForAuth] 刷新失败: ${e.message}")
            null
        }
    }

    private suspend fun doRefresh() {
        Log.i("LoyShowdown", "[AuthRepository.doRefresh] 刷新 token")
        val rt = refreshToken
        if (rt == null) {
            Log.e("LoyShowdown", "[AuthRepository.doRefresh] refreshToken 为空")
            clearSessionForExpiry()
            throw AuthException("会话失效，请重新登录")
        }
        // 必须走独立 client：主 client 的分发线程可能正被 TokenAuthenticator 的
        // runBlocking 占满（见 refreshClient 注释），复用会在这里再次挂起。
        val request = Request.Builder()
            .url(ServerConfig.AUTH_REFRESH)
            .post(
                gson.toJson(mapOf("refresh_token" to rt))
                    .toRequestBody(jsonMediaType),
            )
            .build()
        val response = runCatching { refreshClient.newCall(request).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        response.use { resp ->
            if (!resp.isSuccessful) {
                val message = try {
                    JsonParser.parseString(resp.body?.string().orEmpty()).asJsonObject
                        .get("message")?.asString
                } catch (_: Exception) { null }
                if (resp.code == 401) {
                    // ADR-406 残余竞态修复（2026-11-25）：服务端 refresh_token 轮换无宽限期，
                    // web 与原生并发刷新时必有一方 401。该 401 不一定是真失效——可能对端
                    // 已先一步轮换成功（实机复现：修复包上仍掉登录态）。等 3s 看是否有对端
                    // token 同步送达（updateExternalTokens / acceptExternalSession 递增
                    // tokenSyncEpoch）；有则会话保持，无则确认失效再清。
                    val epochBefore = tokenSyncEpoch.get()
                    Log.w(
                        "LoyShowdown",
                        "[AuthRepository.doRefresh] refresh 被拒(401)，等待对端同步 3s (epoch=$epochBefore)",
                    )
                    val deadline = System.currentTimeMillis() + 3_000L
                    while (System.currentTimeMillis() < deadline && tokenSyncEpoch.get() == epochBefore) {
                        delay(100)
                    }
                    val newRt = refreshToken
                    if (tokenSyncEpoch.get() != epochBefore && !newRt.isNullOrBlank() && newRt != rt) {
                        // 对端已轮换并同步新 token 到本地——refreshToken 已更新，会话有效。
                        Log.i("LoyShowdown", "[AuthRepository.doRefresh] 对端已轮换并同步新 token，会话保持")
                        return
                    }
                    Log.w("LoyShowdown", "[AuthRepository.doRefresh] 3s 无有效同步，确认会话失效，清除")
                    clearSessionForExpiry()
                }
                throw AuthException(message ?: "HTTP ${resp.code}")
            }
            val json = try {
                JsonParser.parseString(resp.body?.string().orEmpty()).asJsonObject
            } catch (e: Exception) {
                throw AuthException("刷新响应解析失败", e)
            }
            accessToken = json.get("access_token")?.asString
            json.get("refresh_token")?.asString?.let { refreshToken = it }
            if (accessToken == null) {
                clearSessionForExpiry()
                throw AuthException("刷新响应缺少 access_token")
            }
            Log.i("LoyShowdown", "[AuthRepository.doRefresh] token 刷新成功")
            // ADR-406 根治批 · token 轮换互踩修复：服务端 refresh_token 是**轮换**的
            // （用一次即作废旧值）。原生刷新拿走新 token 后，web 手上的旧 token 立刻失效，
            // web 下次刷新被拒 ⇒ clearSession ⇒ 原生会话/门禁被连带清空（实机 2026-11-25
            // 03:47:26 精确复现）。故刷新成功后**必须把新 token 推回 web**，两边持同一份。
            // 反向（web 刷新 → 推回原生）由 HostBridgeV1.authSync 的 updateExternalTokens 承担。
            onTokensRefreshed?.invoke(accessToken!!, refreshToken)
        }
    }

    /**
     * 会话已失效：清本地 token + 会话流（**不写用户主动登出原因**，供壳层提示重新登录）。
     *
     * 与 [logout] 共用清空动作，但语义是「服务端拒绝/过期」，不是用户主动退出。
     */
    private fun clearSessionForExpiry() {
        lastSessionEndReason = SESSION_END_EXPIRED
        accessToken = null
        refreshToken = null
        sessionJson = null
        _sessionFlow.value = null
    }

    // ── HTTP 辅助 ──

    /** 执行请求并解析 JSON 对象；非 2xx 抛 [AuthException]（带服务端 message）。 */
    private fun executeForJson(request: Request): JsonObject {
        val response = runCatching { okHttpClient.newCall(request).execute() }
            .getOrElse { throw AuthException("网络错误：${it.message}", it) }
        return readJsonOrThrow(response)
    }

    private fun readJsonOrThrow(response: okhttp3.Response): JsonObject {
        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            val json = runCatching {
                JsonParser.parseString(text).asJsonObject
            }.getOrNull()
            if (!resp.isSuccessful) {
                val message = json?.get("message")?.asString
                    ?: json?.get("error")?.asString
                    ?: "HTTP ${resp.code}"
                throw AuthException(message)
            }
            return json ?: throw AuthException("响应格式错误")
        }
    }

    /**
     * 读响应体文本（空体容忍场景：PATCH 200 空体 / DELETE 204）：
     * 非 2xx 同 [readJsonOrThrow] 口径抛 [AuthException]（message/error 字段优先）。
     */
    private fun readBodyOrThrow(response: okhttp3.Response): String {
        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                val json = runCatching { JsonParser.parseString(text).asJsonObject }.getOrNull()
                val message = json?.get("message")?.asString
                    ?: json?.get("error")?.asString
                    ?: "HTTP ${resp.code}"
                throw AuthException(message)
            }
            return text
        }
    }

    /** 当前登录账号 id（错误上报上下文用；未登录 / 解析失败返回 null）。 */
    fun currentAccountId(): String? {
        val raw = sessionJson ?: return null
        return runCatching { gson.fromJson(raw, Session::class.java).account.id }.getOrNull()
    }

    /** /auth/login、/auth/me 响应 → Session（account 必有，player 可空）。 */
    private fun parseSession(json: JsonObject): Session {
        val accountEl = json.get("account")
            ?: throw AuthException("响应缺少 account 字段")
        val account = gson.fromJson(accountEl, Account::class.java)
            ?: throw AuthException("account 解析为空")
        // Gson 反射可产出「非空类型、运行时却为 null」的毒字段（R8 字段改名或服务端契约漂移时）。
        // 不校验则 null 会静默流进 UI 非空参数（如 AuthorAvatar(name)），表现为登录/启动即 NPE 闪退
        // （2026-10-17 模拟器复现实证，见 proguard-rules.pro Gson 段）。
        @Suppress("SENSELESS_COMPARISON")
        if (account.id == null || account.username == null) {
            throw AuthException("account 字段解析缺失（id/username）")
        }
        val player = json.get("player")?.takeIf { !it.isJsonNull }?.let {
            runCatching { gson.fromJson(it, Player::class.java) }.getOrNull()
        }
        return Session(account = account, player = player)
    }

    companion object {
        private const val KEY_ACCESS = "access_token"
        private const val KEY_REFRESH = "refresh_token"
        private const val KEY_SESSION = "session_json"
        private const val KEY_REMEMBER_USERNAME = "remember_username"

        /** 会话结束原因：用户主动登出（logout() 写入；S1 壳层区分「过期提示」用）。 */
        const val SESSION_END_USER_LOGOUT = "user_logout"

        /** 会话被服务端判定过期/刷新被拒（壳层据此提示「会话已过期，请重新登录」）。 */
        const val SESSION_END_EXPIRED = "session_expired"

        /**
         * 最近一次会话结束原因（S1 壳层 P2①，2026-09-16）。
         *
         * null = 进程内尚未发生会话结束；壳层（ShellViewModel）监听 sessionFlow
         * 非 null → null 转移时，据此区分「主动登出」（不提示）与「过期/异常失效」
         * （提示「会话已过期」，对齐 Flutter authStateProvider 的 reason 语义）。
         * 未来若新增 401 刷新失败清理会话的路径，应写入非 USER_LOGOUT 值以触发过期提示。
         */
        @Volatile
        var lastSessionEndReason: String? = null
            private set
        private const val KEY_REMEMBER_PASSWORD = "remember_password"
    }
}