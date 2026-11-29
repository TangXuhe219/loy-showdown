package com.loyshowdown.app.viewmodel

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.AnnouncementApi
import com.loyshowdown.core.data.model.AnnouncementPage
import com.loyshowdown.core.data.model.AnnouncementRecord
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 公告弹窗 ViewModel（ADR-079 起步，ADR-424 语义变更：「所有新公告都弹」）。
 *
 * 触发语义（与 Web DevProgressPopup 同构，纯逻辑在 [DevProgressLogic]）：
 * - 启动即拉一次 GET /api/announcements（公开端，无需登录；**进程级至多一次**，不循环打扰）；
 * - **全部公告**均为候选（不再按「开发进度」标签过滤）；弹「最新一条未读」，
 *   一进程一条，其余未读下次启动依次消化；
 * - 已读 = 指纹集合（`<id>:<内容哈希>`）持久化 SharedPreferences：
 *   关闭即记已读；管理端编辑公告正文 → 哈希变化 → 重弹一次（运营更新即重见）；
 * - 存量迁移：首次拉取（无 v2 键）时把当时除最新一条外的全部公告记已读
 *   （旧单槽键 `dismissed_fingerprint_v1` 一并入集），不轰炸存量且「最新公告要弹」立时生效；
 * - 未读队列为空 / 网络失败 → 静默不弹，不阻塞启动主流程。
 *
 * ✅ 符合 L1-005（状态容器单一来源）、L2-017（非阻塞协程）
 */
@HiltViewModel
class DevProgressViewModel @Inject constructor(
    private val announcementApi: AnnouncementApi,
    @ApplicationContext private val context: Context,
) : ViewModel() {

    /** UI 状态：弹窗目标公告（null = 不弹窗）+ 应展示的正文条目（条目化逐条，旧形态整段）。 */
    data class UiState(
        val announcement: AnnouncementRecord? = null,
        val entries: List<String> = emptyList(),
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 进程级守卫：本进程至多拉一次（与 Web fetchedThisSession 同语义）。 */
    private var fetchedThisProcess = false

    init {
        fetchLatest()
    }

    /** 拉取公告并取弹窗目标（失败静默，不打扰用户）。 */
    fun fetchLatest() {
        if (fetchedThisProcess) return
        fetchedThisProcess = true
        viewModelScope.launch {
            try {
                val response = announcementApi.getAnnouncements(limit = 50, offset = 0)
                if (!response.isSuccessful) return@launch
                val body = response.body() ?: return@launch
                val list = AnnouncementPage.fromJson(body).announcements
                if (list.isEmpty()) return@launch
                // 首次拉取（无 v2 键）→ 存量迁移：除最新一条外全部记已读
                val seen = loadSeen() ?: DevProgressLogic.migrateSeenFingerprints(
                    list,
                    prefs().getString(KEY_DISMISSED, null),
                ).also { saveSeen(it) }
                val target = DevProgressLogic.pickLatestUnseen(list, seen.toSet()) ?: return@launch
                _uiState.value = UiState(
                    announcement = target,
                    entries = DevProgressLogic.displayEntriesOf(target),
                )
            } catch (e: Exception) {
                // 网络失败静默（弹窗是公示补充，不阻塞启动）
            }
        }
    }

    /** 关闭弹窗并记已读（按钮 / 点遮罩 / 查看公告跳转统一走此入口）。 */
    fun dismiss() {
        val current = _uiState.value.announcement ?: return
        saveSeen(
            DevProgressLogic.withSeen(
                loadSeen() ?: emptyList(),
                DevProgressLogic.fingerprintOf(current),
            ),
        )
        _uiState.value = UiState()
    }

    /** 已读指纹集合（\n 分隔存储；指纹含 id+哈希，天然无换行）。
     *  键不存在 → null（调用方触发存量迁移）；空串 = 空集合。 */
    private fun loadSeen(): List<String>? {
        val raw = prefs().getString(KEY_SEEN_V2, null) ?: return null
        return if (raw.isEmpty()) emptyList() else raw.split('\n')
    }

    private fun saveSeen(seen: List<String>) {
        prefs().edit().putString(KEY_SEEN_V2, seen.joinToString("\n")).apply()
    }

    private fun prefs() = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    companion object {
        private const val PREFS_NAME = "dev_progress"
        /** ADR-079 旧单槽已读记录（迁移期只读一次，此后不再写）。 */
        private const val KEY_DISMISSED = "dismissed_fingerprint_v1"
        /** ADR-424 已读指纹集合（\n 分隔；与 Web localStorage JSON 数组同义）。 */
        private const val KEY_SEEN_V2 = "seen_fingerprints_v2"
    }
}
