package com.loyshowdown.feature.account.viewmodel

import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.feature.account.util.ImageCompressor
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 账号管理 ViewModel —— 编辑资料、邮箱绑定、忘记密码。
 *
 * 数据流（2026-08-22 接入真实 API；2026-08-23 邮箱绑定/忘记密码接线）：
 * - loadProfile()：GET /social/profiles/me（失败降级本地会话 + 默认值）
 * - refreshAccountInfo()：GET /auth/me 刷新账号邮箱（绑定/换绑模式判断 + 成功后刷新）
 * - updateProfile()：PATCH /social/profiles/me（username + signature/bio + 隐私设置 + 匿名开关）
 * - uploadAvatar()：POST /social/profiles/me/avatar（JSON body，256px JPEG data URL，ADR-049）
 * - sendEmailVerificationCode(email, purpose)：POST /auth/email/send-code（需登录态，成功才启动 60s 倒计时）
 * - bindEmail(newEmail, code, currentPassword?)：POST /auth/email/bind（首次绑定）
 *   / POST /auth/email/change（换绑，需当前密码）
 * - sendResetCode(email)：POST /auth/password/send-reset-code（公开）
 * - resetPassword(email, code, newPassword)：POST /auth/password/reset（公开）
 *
 * 倒计时逻辑：发送验证码接口成功后启动 60s 倒计时协程，
 * 每秒递减 countdown，归零后自动停止；接口失败不启动倒计时（错误行内展示）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（网络 IO 收敛 Repository）、L2-007（StateFlow 单向数据流）
 */
@HiltViewModel
class AccountViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val socialRepository: SocialRepository,
    @ApplicationContext private val context: Context,
) : ViewModel() {

    /** UI 状态 —— 包含资料、邮箱绑定、忘记密码三个子状态。 */
    data class UiState(
        val profile: ProfileUi = ProfileUi(),
        val emailBindState: EmailBindState = EmailBindState(),
        val forgotPasswordState: ForgotPasswordState = ForgotPasswordState(),
        val isLoading: Boolean = false,
        val error: String? = null,
        val successMessage: String? = null,
    )

    /** 用户资料 UI 模型。 */
    data class ProfileUi(
        val username: String = "",
        val bio: String = "",
        val email: String = "",
        val avatarUrl: String = "",
        /**
         * 隐私设置（对齐 Flutter UserProfile.followersListVisible/followingListVisible/
         * profileVisible，P0 2026-09-01 接线）：
         * - 粉丝/关注列表可见性：服务端存 Int（1=公开 0=仅自己），UI 层布尔化，缺省公开
         * - 主页可见性：服务端存字符串 "public"/"private"，缺省 public
         * - 匿名参与开关（DBT-PROTO-010，2026-09-20）：服务端存 Boolean，缺省 false（非匿名）；
         *   本人视角恒为真实值（开关数据源），他人视角由服务端就地掩码 username/avatar
         */
        val followersListVisible: Boolean = true,
        val followingListVisible: Boolean = true,
        val profileVisible: String = "public",
        val isAnonymous: Boolean = false,
    )

    /** 邮箱绑定状态。 */
    data class EmailBindState(
        val currentEmail: String = "",
        val newEmail: String = "",
        val verificationCode: String = "",
        val countdown: Int = 0,
        val isBinding: Boolean = false,
        val isBound: Boolean = false,
        /** 发送验证码错误（行内展示，对齐 Flutter sendCodeError）。 */
        val sendCodeError: String? = null,
        /** 提交（绑定/换绑）错误（行内展示，对齐 Flutter submitError）。 */
        val submitError: String? = null,
        /** 绑定/换绑是否已完成（UI 据此 pop 页面 + 成功提示）。 */
        val bindCompleted: Boolean = false,
    )

    /** 忘记密码状态。 */
    data class ForgotPasswordState(
        val email: String = "",
        val verificationCode: String = "",
        val newPassword: String = "",
        val confirmPassword: String = "",
        val countdown: Int = 0,
        val isResetting: Boolean = false,
        val isReset: Boolean = false,
        /** 发送验证码错误（行内展示，对齐 Flutter sendCodeError）。 */
        val sendCodeError: String? = null,
        /** 重置密码提交错误（行内展示，对齐 Flutter submitError）。 */
        val submitError: String? = null,
        /** 上次成功发送验证码的邮箱（submit 前校验，避免发码后改邮箱再提交）。 */
        val lastSentEmail: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    // ── 资料管理 ──

    /**
     * 加载用户资料。
     *
     * 实际实现效果（2026-08-22；2026-08-23 补充邮箱绑定状态同步；2026-09-20 补匿名开关 DBT-PROTO-010）：
     * - 已登录：GET /social/profiles/me → username / avatar_url / signature / is_anonymous；
     *   账号邮箱经 GET /auth/me（restore）获取 → ProfileUi.email + EmailBindState
     *   （currentEmail / isBound，绑定/换绑模式判断依据）；
     *   未登录或请求失败 → 降级本地会话 + 默认值（不阻塞编辑页渲染）。
     */
    fun loadProfile() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                val profile = if (token != null) {
                    try {
                        // 1) 账号邮箱（GET /auth/me，失败降级本地会话）。
                        var accountEmail = authRepository.localSession()?.account?.email.orEmpty()
                        try {
                            val session = authRepository.restore()
                            accountEmail = session.account.email.orEmpty()
                        } catch (_: Exception) { /* 降级本地会话 */ }
                        // 2) 主页资料（GET /social/profiles/me）。
                        val resp = socialRepository.getMyProfile(token)
                        ProfileUi(
                            username = resp.get("username")?.asString.orEmpty().ifBlank { "洛奕训练家" },
                            bio = resp.get("signature")?.asString.orEmpty(),
                            email = accountEmail,
                            avatarUrl = resp.get("avatar_url")?.asString.orEmpty(),
                            // 隐私设置（服务端 Int 1/0 → 布尔；缺省公开，对齐 Flutter ?? 1）。
                            followersListVisible = resp.get("followers_list_visible")?.let {
                                !it.isJsonNull && runCatching { it.asInt == 1 }.getOrDefault(true)
                            } ?: true,
                            followingListVisible = resp.get("following_list_visible")?.let {
                                !it.isJsonNull && runCatching { it.asInt == 1 }.getOrDefault(true)
                            } ?: true,
                            profileVisible = resp.get("profile_visible")?.takeIf { !it.isJsonNull }
                                ?.asString?.takeIf { it.isNotBlank() } ?: "public",
                            // 匿名参与开关（DBT-PROTO-010）：服务端 Boolean，缺省 false（非匿名）。
                            isAnonymous = resp.get("is_anonymous")?.takeIf { !it.isJsonNull }
                                ?.let { runCatching { it.asBoolean }.getOrDefault(false) } ?: false,
                        )
                    } catch (e: Exception) {
                        // 网络/鉴权失败降级本地会话（保持页面可打开，不弹错）。
                        fallbackLocalProfile()
                    }
                } else {
                    fallbackLocalProfile()
                }
                // 同步邮箱绑定状态（isBound = 账号已绑定邮箱，对齐 Flutter 模式自动判断）。
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    profile = profile,
                    emailBindState = _uiState.value.emailBindState.copy(
                        currentEmail = profile.email,
                        isBound = profile.email.isNotBlank(),
                    ),
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message ?: "加载资料失败",
                )
            }
        }
    }

    /**
     * 刷新账号信息（邮箱/绑定状态）—— 进入邮箱绑定页与绑定/换绑成功后调用。
     *
     * 实际实现效果（2026-08-23）：
     * - 已登录：GET /auth/me（restore）获取最新账号邮箱 → 同步 profile.email 与
     *   emailBindState（currentEmail / isBound）；请求失败降级本地会话。
     * - 未登录：邮箱绑定状态重置为未绑定（isBound=false）。
     */
    fun refreshAccountInfo() {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                if (token == null) {
                    _uiState.value = _uiState.value.copy(
                        emailBindState = _uiState.value.emailBindState.copy(
                            currentEmail = "",
                            isBound = false,
                        ),
                    )
                    return@launch
                }
                var email = authRepository.localSession()?.account?.email.orEmpty()
                try {
                    val session = authRepository.restore()
                    email = session.account.email.orEmpty()
                } catch (_: Exception) { /* 降级本地会话 */ }
                _uiState.value = _uiState.value.copy(
                    profile = _uiState.value.profile.copy(email = email),
                    emailBindState = _uiState.value.emailBindState.copy(
                        currentEmail = email,
                        isBound = email.isNotBlank(),
                    ),
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(error = e.message ?: "加载账号信息失败")
            }
        }
    }

    /** 未登录/接口失败时的本地会话兜底资料（含 email/avatarUrl）。 */
    private fun fallbackLocalProfile(): ProfileUi {
        val account = authRepository.localSession()?.account
        return ProfileUi(
            username = account?.username ?: "洛奕训练家",
            bio = "热爱对战，追求极致",
            email = account?.email ?: "trainer@loyshowdown.com",
            avatarUrl = account?.avatarUrl ?: "",
        )
    }

    /**
     * 更新资料（用户名 + 简介 + 隐私设置 + 匿名开关）。
     *
     * 实际实现效果（2026-08-22 / 2026-09-01 隐私设置接线 / 2026-09-20 匿名开关 DBT-PROTO-010）：
     * - 已登录：PATCH /social/profiles/me（username + signature + 隐私字段 + is_anonymous，
     *   对齐 Flutter UpdateProfileRequest；字段 null = 不修改，仅提交有变更的字段），
     *   成功后更新本地 UiState；
     * - 未登录 → 提示需先登录（不落库）；
     * - [onResult]（2026-09-16，对齐 Flutter _handleSave await 语义）：保存完成回调，
     *   true = 成功（UI 据此 pop），false = 失败（error 字段已带原因，UI 停留本页提示）。
     */
    fun updateProfile(
        username: String,
        bio: String,
        followersListVisible: Boolean? = null,
        followingListVisible: Boolean? = null,
        profileVisible: String? = null,
        isAnonymous: Boolean? = null,
        onResult: (Boolean) -> Unit = {},
    ) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录后再修改资料")
                socialRepository.updateProfile(
                    username = username,
                    signature = bio,
                    token = token,
                    followersListVisible = followersListVisible?.let { if (it) 1 else 0 },
                    followingListVisible = followingListVisible?.let { if (it) 1 else 0 },
                    profileVisible = profileVisible,
                    isAnonymous = isAnonymous,
                )
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    profile = _uiState.value.profile.copy(
                        username = username,
                        bio = bio,
                        // 隐私字段仅更新本次传入的（对齐 Flutter 仅提交变更字段语义）。
                        followersListVisible = followersListVisible ?: _uiState.value.profile.followersListVisible,
                        followingListVisible = followingListVisible ?: _uiState.value.profile.followingListVisible,
                        profileVisible = profileVisible ?: _uiState.value.profile.profileVisible,
                        isAnonymous = isAnonymous ?: _uiState.value.profile.isAnonymous,
                    ),
                    successMessage = "资料更新成功",
                )
                onResult(true)
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message ?: "更新资料失败",
                )
                onResult(false)
            }
        }
    }

    /**
     * 上传头像（POST /social/profiles/me/avatar，JSON body）。
     *
     * ADR-049（2026-09-20 服务端契约已是真实落库）：
     * - 契约：body `{"avatar_url": "<url>"}`，服务端写入 `users.avatar_url`（null/空串 = 清空）；
     *   路由为 `Json<serde_json::Value>`，**不接收 multipart**（原实现恒 415，故本次改为 JSON）；
     * - 服务端**不解析图片内容**，真实 multipart / 对象存储另行立项（ADR-049 AD-6），
     *   客户端负责产出「可直接渲染的 URL」：Android 无图床 → 与 Web 端同口径，
     *   压缩到 [AVATAR_MAX_DIM] px JPEG 后 base64 内联为 data URL（裁剪/压缩属客户端职责）；
     * - 成功后回填 UiState 并**回读服务端资料**（codereview 10.4 反向链路：写读闭环，
     *   防本地态与服务端分叉；回读失败不覆盖已回填值）。
     */
    fun uploadAvatar(uri: Uri) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录后再上传头像")
                // ContentResolver 读取 + 缩放 + base64 编码全部在 IO 线程（L2-017 禁止主线程阻塞）。
                val dataUrl = withContext(Dispatchers.IO) {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: throw IllegalStateException("无法读取所选图片")
                    // 始终重编码为 JPEG：data URL 的 MIME 必须与实际字节一致（PNG 原图直接内联会 MIME 撒谎）。
                    val jpeg = ImageCompressor.compressToJpeg(
                        bytes = bytes,
                        maxDim = AVATAR_MAX_DIM,
                        quality = ImageCompressor.DEFAULT_QUALITY,
                        skipIfSmall = false,
                    ) ?: throw IllegalStateException("无法解析所选图片，请更换后重试")
                    if (jpeg.size > AVATAR_MAX_BYTES) {
                        throw IllegalStateException("头像不能超过 2MB，请重新选择")
                    }
                    "$AVATAR_DATA_URL_PREFIX${Base64.encodeToString(jpeg, Base64.NO_WRAP)}"
                }
                val resp = socialRepository.uploadAvatar(avatarUrl = dataUrl, token = token)
                val savedUrl = resp.get("avatar_url")?.takeIf { !it.isJsonNull }?.asString.orEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    profile = _uiState.value.profile.copy(avatarUrl = savedUrl),
                    successMessage = "头像已更新",
                )
                refreshProfileAfterAvatarUpload(token)
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message ?: "头像上传失败",
                )
            }
        }
    }

    /**
     * 头像写读闭环（codereview 10.4）：回读 GET /social/profiles/me 与上传结果对账。
     *
     * 静默失败且**空值不覆盖**：上传响应已确认落库语义，回读仅作一致性校验——
     * 服务端返回 null/空串时保持本次上传值（防服务端尚未升级 / 读路径缺字段时
     * 把「刚上传成功的头像」回读抹掉），非空则一律以服务端为准。
     */
    private suspend fun refreshProfileAfterAvatarUpload(token: String) {
        try {
            val resp = socialRepository.getMyProfile(token)
            val serverUrl = resp.get("avatar_url")?.takeIf { !it.isJsonNull }?.asString.orEmpty()
            if (serverUrl.isNotBlank()) {
                _uiState.value = _uiState.value.copy(
                    profile = _uiState.value.profile.copy(avatarUrl = serverUrl),
                )
            }
        } catch (_: Exception) {
            // 静默：上传结果已回填，回读失败不覆盖、不打断成功提示。
        }
    }

    // ── 邮箱绑定 ──

    /**
     * 发送邮箱验证码（绑定/换绑共用，需登录态）。
     *
     * 实际实现效果（2026-08-23，对齐 Flutter email_bind_provider.sendCode）：
     * - POST /auth/email/send-code，body {email, purpose}，purpose 按当前模式传
     *   "bind"（首次绑定）/ "change"（换绑）；
     * - 仅接口成功才启动 60s 倒计时（服务端 60 秒限 1 次、每日上限 10 次，
     *   失败由服务端 400 message 透出，行内展示，不启动倒计时）。
     *
     * @param email 目标邮箱
     * @param purpose 发送用途："bind" | "change"（由 UI 按账号绑定态传入）
     */
    fun sendEmailVerificationCode(email: String, purpose: String) {
        if (_uiState.value.emailBindState.countdown > 0) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录后再绑定邮箱")
                authRepository.sendEmailCode(email = email.trim(), purpose = purpose, token = token)
                // 发送成功才启动倒计时，并记录目标邮箱。
                startCountdown(
                    onTick = { countdown ->
                        _uiState.value = _uiState.value.copy(
                            emailBindState = _uiState.value.emailBindState.copy(
                                newEmail = email.trim(),
                                countdown = countdown,
                                sendCodeError = null,
                            ),
                        )
                    },
                    onFinish = {
                        _uiState.value = _uiState.value.copy(
                            emailBindState = _uiState.value.emailBindState.copy(countdown = 0),
                        )
                    },
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    emailBindState = _uiState.value.emailBindState.copy(
                        sendCodeError = e.message ?: "验证码发送失败",
                    ),
                )
            }
        }
    }

    /**
     * 绑定/换绑邮箱（需登录态）。
     *
     * 实际实现效果（2026-08-23，对齐 Flutter email_bind_provider.submit）：
     * - 未绑定（isBound=false）→ POST /auth/email/bind，body {email, code}；
     * - 已绑定（isBound=true，换绑模式）→ POST /auth/email/change，
     *   body {current_password, new_email, code}（[currentPassword] 必填）；
     * - 成功后更新本地绑定态 + 刷新账号信息（refreshAccountInfo），
     *   置 bindCompleted 供 UI pop 页面 + SnackBar 成功提示。
     */
    fun bindEmail(newEmail: String, code: String, currentPassword: String? = null) {
        viewModelScope.launch {
            val isChange = _uiState.value.emailBindState.isBound
            _uiState.value = _uiState.value.copy(
                emailBindState = _uiState.value.emailBindState.copy(
                    isBinding = true,
                    submitError = null,
                ),
                error = null,
            )
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录后再绑定邮箱")
                if (isChange) {
                    authRepository.changeEmail(
                        currentPassword = currentPassword.orEmpty(),
                        newEmail = newEmail.trim(),
                        code = code.trim(),
                        token = token,
                    )
                } else {
                    authRepository.bindEmail(email = newEmail.trim(), code = code.trim(), token = token)
                }
                _uiState.value = _uiState.value.copy(
                    emailBindState = _uiState.value.emailBindState.copy(
                        currentEmail = newEmail.trim(),
                        newEmail = "",
                        verificationCode = "",
                        isBinding = false,
                        isBound = true,
                        submitError = null,
                        bindCompleted = true,
                    ),
                    successMessage = if (isChange) "邮箱换绑成功" else "邮箱绑定成功",
                )
                // 刷新账号信息（服务端邮箱已变更，ProfileScreen 展示最新邮箱）。
                refreshAccountInfo()
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    emailBindState = _uiState.value.emailBindState.copy(
                        isBinding = false,
                        submitError = e.message ?: if (isChange) "邮箱换绑失败" else "邮箱绑定失败",
                    ),
                )
            }
        }
    }

    // ── 忘记密码 ──

    /**
     * 发送重置密码验证码（公开端点，无需登录态）。
     *
     * 实际实现效果（2026-08-23，对齐 Flutter forgot_password_provider.sendCode）：
     * - POST /auth/password/send-reset-code，body {email}（防枚举：未绑定邮箱也返回成功）；
     * - 仅接口成功才启动 60s 倒计时，并记录 lastSentEmail（提交前校验邮箱未变更）；
     * - 失败（如 dailyLimitExceeded）行内展示错误，不启动倒计时。
     */
    fun sendResetCode(email: String) {
        if (_uiState.value.forgotPasswordState.countdown > 0) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(error = null)
            try {
                authRepository.sendResetCode(email = email.trim())
                startCountdown(
                    onTick = { countdown ->
                        _uiState.value = _uiState.value.copy(
                            forgotPasswordState = _uiState.value.forgotPasswordState.copy(
                                email = email.trim(),
                                countdown = countdown,
                                sendCodeError = null,
                                lastSentEmail = email.trim(),
                            ),
                        )
                    },
                    onFinish = {
                        _uiState.value = _uiState.value.copy(
                            forgotPasswordState = _uiState.value.forgotPasswordState.copy(countdown = 0),
                        )
                    },
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = _uiState.value.forgotPasswordState.copy(
                        sendCodeError = e.message ?: "验证码发送失败",
                    ),
                )
            }
        }
    }

    /**
     * 重置密码（公开端点，无需登录态）。
     *
     * 实际实现效果（2026-08-23，对齐 Flutter forgot_password_provider.submit）：
     * - 提交前校验：邮箱非空、验证码非空、lastSentEmail 与当前邮箱一致
     *   （避免发码后修改邮箱再提交）、新密码非空；
     * - POST /auth/password/reset，body {email, code, new_password}；
     * - 成功后置 isReset=true（UI 据此 pop 页面 + 成功提示）。
     */
    fun resetPassword(email: String, code: String, newPassword: String) {
        viewModelScope.launch {
            val state = _uiState.value.forgotPasswordState
            if (email.isBlank()) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = state.copy(submitError = "请输入邮箱地址"),
                )
                return@launch
            }
            if (code.isBlank()) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = state.copy(submitError = "请输入验证码"),
                )
                return@launch
            }
            if (state.lastSentEmail == null) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = state.copy(submitError = "请先获取验证码"),
                )
                return@launch
            }
            if (email.trim() != state.lastSentEmail) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = state.copy(submitError = "邮箱已修改，请重新获取验证码"),
                )
                return@launch
            }
            if (newPassword.isBlank()) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = state.copy(submitError = "请输入新密码"),
                )
                return@launch
            }
            _uiState.value = _uiState.value.copy(
                forgotPasswordState = _uiState.value.forgotPasswordState.copy(
                    isResetting = true,
                    submitError = null,
                ),
                error = null,
            )
            try {
                authRepository.resetPassword(
                    email = email.trim(),
                    code = code.trim(),
                    newPassword = newPassword,
                )
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = _uiState.value.forgotPasswordState.copy(
                        isResetting = false,
                        isReset = true,
                        submitError = null,
                    ),
                    successMessage = "密码重置成功，请使用新密码登录",
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    forgotPasswordState = _uiState.value.forgotPasswordState.copy(
                        isResetting = false,
                        submitError = e.message ?: "密码重置失败",
                    ),
                )
            }
        }
    }

    // ── 通用 ──

    /** 清除错误提示（由 UI 消费后调用）。 */
    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    /** 清除成功提示（由 UI 消费后调用）。 */
    fun clearSuccessMessage() {
        _uiState.value = _uiState.value.copy(successMessage = null)
    }

    /** 清除邮箱绑定发送验证码错误（邮箱输入变化时调用，对齐 Flutter updateEmail 清错）。 */
    fun clearEmailBindSendCodeError() {
        if (_uiState.value.emailBindState.sendCodeError != null) {
            _uiState.value = _uiState.value.copy(
                emailBindState = _uiState.value.emailBindState.copy(sendCodeError = null),
            )
        }
    }

    /**
     * 启动 60s 倒计时。
     *
     * 每秒递减 countdown，归零后自动停止。
     * [onTick] 每 tick 回调当前剩余秒数，[onFinish] 倒计时结束时回调。
     */
    private suspend fun startCountdown(
        onTick: (Int) -> Unit,
        onFinish: () -> Unit,
    ) {
        for (i in 60 downTo 1) {
            onTick(i)
            delay(1000L)
        }
        onFinish()
    }

    companion object {
        /** 头像长边压缩上限（256px，对齐 Web 端 `fileToScaledDataUrl` 与 ADR-049 AD-6 客户端职责）。 */
        private const val AVATAR_MAX_DIM = 256

        /** 头像压缩后大小上限（2MB，与服务端图片审核白名单同口径）。 */
        private const val AVATAR_MAX_BYTES = 2 * 1024 * 1024

        /** 头像 data URL 前缀（服务端仅记录 URL 字符串，不解析图片内容，见 ADR-049 AD-6）。 */
        private const val AVATAR_DATA_URL_PREFIX = "data:image/jpeg;base64,"
    }
}