package com.loyshowdown.feature.account.viewmodel

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.repository.AppUpdateRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.AuthRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 关于页 ViewModel —— 版本信息（App 版本 + 数据包版本）+ 页内检查更新。
 *
 * 实际实现效果（2026-09-16，对齐 Flutter about_page 的 appVersionProvider /
 * activePacketProvider / updateCheckProvider）：
 * - 版本信息：App 版本经 PackageManager 读取 versionName（feature 模块不可访问
 *   app.BuildConfig，与 FeedbackViewModel 同法）；数据包版本经
 *   [PetRepository.getDataVersionInfo] 读 app_meta（active_pack_version /
 *   data_build_id，热更管线更新后随之变化）——对齐 Flutter activePacketProvider
 *   读 manifest.json packVersion/buildId 的单一真相源语义；
 * - 检查更新：经 [AppUpdateRepository.checkUpdate]（POST /check-update，网络收敛
 *   core/data，feature 模块无 retrofit classpath），解析 action/message/grayLevel
 *   生成结果文案，口径与 SettingsViewModel.checkUpdate 逐字一致；强更/热更的
 *   拦截与下载弹窗属壳层链路（不在本页），本页仅展示检查结果文案。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（网络 IO 收敛 Repository）、L2-007（StateFlow）
 */
@HiltViewModel
class AboutViewModel @Inject constructor(
    private val appUpdateRepository: AppUpdateRepository,
    private val petRepository: PetRepository,
    private val authRepository: AuthRepository,
    private val application: Application,
) : ViewModel() {

    /** UI 状态。 */
    data class UiState(
        /**
         * 是否已登录 —— **彩蛋口令入口的登录门禁**（用户 2026-10-06 口径「登录才可以」）。
         * 口径与 FeedbackViewModel.isLoggedIn 同源（AuthRepository.isLoggedIn()）。
         */
        val isLoggedIn: Boolean = false,
        /** App 版本号（PackageManager versionName，缺省空串）。 */
        val appVersion: String = "",
        /** 数据包版本（app_meta.active_pack_version；null = 未初始化/旧库，不显示该行）。 */
        val packVersion: String? = null,
        /** 数据包构建 ID（app_meta.data_build_id，可空不显示）。 */
        val packBuildId: String? = null,
        /** 检查更新中（弹窗 loading 态）。 */
        val isCheckingUpdate: Boolean = false,
        /** 检查结果文案（UI 消费后置空；失败时为错误提示）。 */
        val updateResult: String? = null,
        // ── 彩蛋口令裁定（ADR-088 §七；口径见 checkEasterEggPasscode）──
        /** 正在请服务端裁定（口令框禁用 + 按钮 loading）。 */
        val easterEggChecking: Boolean = false,
        /** 裁定为拒绝时的原因（UI 消费后置空；null = 尚无结果 / 已放行）。 */
        val easterEggDeny: EasterEggDeny? = null,
        /** 裁定为放行（UI 消费后置空：置位 → 打开彩蛋界面 → 复位）。 */
        val easterEggGranted: Boolean = false,
    )

    /**
     * 彩蛋口令的拒绝原因 —— 服务端 reason 字段的强类型映射。
     *
     * 刻意分四类而不是一个布尔：**「口令错」与「口令对但账号无权限」必须给用户不同提示**
     * （用户口径：没权限的账号即使口令正确也打不开），混成一个「失败」会让人以为记错了口令。
     */
    enum class EasterEggDeny { BAD_PASSCODE, NOT_ALLOWED, NOT_CONFIGURED, ERROR }

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        refreshLoginState()
        loadVersions()
    }

    /**
     * 刷新登录态。
     *
     * UI 每次进入本页组合时调用：用户从「去登录」跳到登录页并返回后，
     * AboutScreen 会重新组合，此调用保证门禁状态不会停在过期的 false 上。
     */
    fun refreshLoginState() {
        _uiState.value = _uiState.value.copy(isLoggedIn = authRepository.isLoggedIn())
    }

    /** 读取 App 版本 + 数据包版本（失败静默兜底，不阻塞关于页渲染）。 */
    private fun loadVersions() {
        viewModelScope.launch {
            val appVersion = try {
                application.packageManager
                    .getPackageInfo(application.packageName, 0).versionName ?: ""
            } catch (_: Exception) {
                ""
            }
            var packVersion: String? = null
            var packBuildId: String? = null
            try {
                val (_, dataBuildId, activePackVersion) = petRepository.getDataVersionInfo()
                packVersion = activePackVersion
                packBuildId = dataBuildId
            } catch (_: Exception) { /* 兜底 null：不显示数据包版本行 */ }
            _uiState.value = _uiState.value.copy(
                appVersion = appVersion,
                packVersion = packVersion,
                packBuildId = packBuildId,
            )
        }
    }

    /**
     * 页内检查更新（对齐 Flutter about_page._showVersionUpdate 的检查动作；
     * 结果写入 [UiState.updateResult] 由 UI 弹结果对话框）。
     *
     * 结果文案口径与 SettingsViewModel.checkUpdate 逐字一致（forceUpdate /
     * hotUpdate / 最新 / 服务器提示 / 灰度标识）；壳层强更/热更拦截弹窗由
     * 壳层链路处理，本页只做页内检查与结果展示。
     */
    fun checkUpdate() {
        if (_uiState.value.isCheckingUpdate) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isCheckingUpdate = true)
            val result = try {
                val r = appUpdateRepository.checkUpdate(_uiState.value.appVersion)
                // 灰度提示（服务端 /check-update 附 gray_level，feature_flags 驱动）。
                val grayHint = if (r.grayLevel == "gray") "（灰度发布中）" else ""
                when {
                    r.httpCode != null -> "检查更新失败（HTTP ${r.httpCode}）"
                    r.action == "forceUpdate" -> "应用版本过低，需要强制更新$grayHint"
                    r.action == "hotUpdate" -> "发现新版本数据包，请查看更新提示$grayHint"
                    else -> {
                        val msg = r.message
                        if (msg.isEmpty() || msg == "所有数据包均为最新版本") {
                            "当前已是最新版本$grayHint"
                        } else {
                            "服务器提示: $msg$grayHint"
                        }
                    }
                }
            } catch (e: Exception) {
                "检查更新失败：${e.message ?: "网络异常"}"
            }
            _uiState.value = _uiState.value.copy(
                isCheckingUpdate = false,
                updateResult = result,
            )
        }
    }

    /** 消费检查结果（UI 关闭结果弹窗后调用）。 */
    fun consumeUpdateResult() {
        _uiState.value = _uiState.value.copy(updateResult = null)
    }

    /**
     * 提交彩蛋口令，请**服务端**裁定（ADR-088 §七）。
     *
     * 本端**不做任何口令比对** —— 客户端根本没有口令字符串（它只存在于服务端环境变量），
     * 这里只负责把用户输入交给 POST /easter-egg/unlock；服务端做「口令 + 账号白名单」
     * 双闸判定，并**恒以 200 + {allowed, reason}** 返回结果（见服务端 handler 注释）。
     *
     * 复用 [AuthRepository.authedPost]：自动带 Bearer token，401 时刷新一次重试 ——
     * 这正是「用 200 表达业务结果」换来的好处（非 2xx 会落进异常分支，拿不到 reason）。
     */
    fun checkEasterEggPasscode(passcode: String) {
        if (_uiState.value.easterEggChecking) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(easterEggChecking = true, easterEggDeny = null)
            val body = JsonObject().apply { addProperty("passcode", passcode) }.toString()
            val deny = try {
                val json = authRepository.authedPost(ServerConfig.EASTER_EGG_UNLOCK, body)
                if (json.get("allowed")?.asBoolean == true) {
                    null
                } else {
                    when (json.get("reason")?.asString) {
                        "bad_passcode" -> EasterEggDeny.BAD_PASSCODE
                        "not_allowed" -> EasterEggDeny.NOT_ALLOWED
                        "not_configured" -> EasterEggDeny.NOT_CONFIGURED
                        else -> EasterEggDeny.ERROR
                    }
                }
            } catch (_: Exception) {
                // 网络异常 / 会话失效 / 响应体不符预期 —— 归 ERROR，不冒充前三种拒绝
                EasterEggDeny.ERROR
            }
            _uiState.value = _uiState.value.copy(
                easterEggChecking = false,
                easterEggDeny = deny,
                easterEggGranted = deny == null,
            )
        }
    }

    /** 用户重新输入口令时清掉上一次的拒绝提示。 */
    fun clearEasterEggDeny() {
        if (_uiState.value.easterEggDeny != null) {
            _uiState.value = _uiState.value.copy(easterEggDeny = null)
        }
    }

    /** 消费彩蛋裁定结果（UI 打开界面 / 展示错误之后调用）。 */
    fun consumeEasterEggResult() {
        _uiState.value = _uiState.value.copy(easterEggDeny = null, easterEggGranted = false)
    }
}
