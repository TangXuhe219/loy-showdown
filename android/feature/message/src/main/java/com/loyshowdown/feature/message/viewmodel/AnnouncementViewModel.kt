package com.loyshowdown.feature.message.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.AnnouncementApi
import com.loyshowdown.core.data.model.AnnouncementItemData
import com.loyshowdown.core.data.model.AnnouncementPage
import com.loyshowdown.core.data.model.AnnouncementRecord
import com.loyshowdown.core.data.model.AnnouncementTag
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 公告列表 ViewModel —— 管理公告数据加载（真实服务端 GET /api/announcements）与展开/收起状态。
 *
 * 实际实现效果（2026-08-23，Mock 链路接通真实服务端）：
 * - GET /api/announcements（公开端点，无需登录；服务端强制 status='published' + 5 分钟缓存）
 * - 分页契约：limit（默认 20，上限 100）/ offset；响应 {announcements, total, limit, offset}
 * - refresh() 重置 offset=0 重新拉取；loadMore() 按 offset 追加（hasMore 由 total 推导）
 * - 模型复用 AnnouncementRecord（level/target_type/target_version/tags/url/published_at 全字段）
 * - 展开/收起状态为 UI 局部状态（expandedIds 集合，对齐 Flutter State Map）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class AnnouncementViewModel @Inject constructor(
    private val announcementApi: AnnouncementApi,
) : ViewModel() {

    /** 每页条数（对齐服务端默认 20）。 */
    private companion object {
        const val PAGE_SIZE = 20
    }

    /** ViewModel UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        val isRefreshing: Boolean = false,
        val announcements: List<AnnouncementRecord> = emptyList(),
        val isLoadingMore: Boolean = false,
        /** 公告总数（footer「共 N 条」）。 */
        val total: Int = 0,
        val hasMore: Boolean = false,
        val error: String? = null,
        /** 展开详情的公告 ID 集合（UI 局部状态，对齐 Flutter State Map；id = 服务端 UUID 字符串）。 */
        val expandedIds: Set<String> = emptySet(),
        /** 标签筛选（null = 全部；2026-09-29 条目级口径）。 */
        val activeTag: String? = null,
    ) {
        /**
         * 筛选后的公告列表（2026-09-29 条目级口径）：条目化公告 = 任一条目命中；
         * 旧形态（无条目）= 公告级标签命中。不改变服务端排序；命中条目子集由 UI 层渲染。
         */
        val filteredAnnouncements: List<AnnouncementRecord>
            get() = if (activeTag == null) announcements else announcements.filter { a ->
                if (a.items.isNotEmpty()) a.items.any { it.tags.contains(activeTag) }
                else a.tags.contains(activeTag)
            }

        /** 公告在当前筛选下应显示的条目（筛选态只出命中条目；旧形态/未筛选出全部）。 */
        fun visibleItemsOf(a: AnnouncementRecord): List<AnnouncementItemData> {
            if (activeTag == null || a.items.isEmpty()) return a.items
            return a.items.filter { it.tags.contains(activeTag) }
        }

        /** 已加载公告的标签并集（条目级 ∪ 公告级；词表序优先，未知值按首见序排尾部）。 */
        val availableTags: List<String>
            get() {
                val all = announcements.flatMap { a -> a.items.flatMap { it.tags } + a.tags }
                val seen = mutableListOf<String>()
                for (tag in AnnouncementTag.order) {
                    if (all.contains(tag)) seen.add(tag)
                }
                for (tag in all) {
                    if (tag !in AnnouncementTag.order && !seen.contains(tag)) seen.add(tag)
                }
                return seen
            }
    }

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 当前已加载条数（作为下次请求的 offset）。 */
    private var currentOffset: Int = 0

    init { loadAnnouncements() }

    /** 首次加载（全屏 loading）。 */
    fun loadAnnouncements() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            fetchPage(offset = 0)
        }
    }

    /** 下拉刷新：重置到首页（保留旧数据直到请求完成，避免闪烁）。 */
    fun refreshAnnouncements() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isRefreshing = true, error = null)
            fetchPage(offset = 0)
        }
    }

    /** 加载更多：按 offset 追加下一页（hasMore 或加载中时忽略）。 */
    fun loadMoreAnnouncements() {
        val state = _uiState.value
        if (state.isLoadingMore || !state.hasMore) return
        viewModelScope.launch {
            _uiState.value = state.copy(isLoadingMore = true, error = null)
            fetchPage(offset = currentOffset, append = true)
        }
    }

    /** 拉取一页（offset=0 时替换列表，否则追加）。 */
    private suspend fun fetchPage(offset: Int, append: Boolean = false) {
        try {
            val response = announcementApi.getAnnouncements(
                limit = PAGE_SIZE,
                offset = offset,
            )
            if (!response.isSuccessful) {
                throw Exception(parseServerMessage(response.errorBody()?.string())
                    ?: "加载失败（HTTP ${response.code()}）")
            }
            val json = response.body() ?: throw Exception("空响应体")
            val page = AnnouncementPage.fromJson(json)
            val state = _uiState.value
            _uiState.value = state.copy(
                isLoading = false,
                isRefreshing = false,
                isLoadingMore = false,
                announcements = if (append) state.announcements + page.announcements else page.announcements,
                total = page.total,
                hasMore = page.hasMore,
                error = null,
            )
            currentOffset = offset + page.announcements.size
            Log.i("LoyShowdown", "[AnnouncementVM] 公告加载完成: 本页=${page.announcements.size} 累计=${_uiState.value.announcements.size} total=${page.total}")
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[AnnouncementVM] 公告加载失败: $e")
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isRefreshing = false,
                isLoadingMore = false,
                error = e.message,
            )
        }
    }

    /** 切换指定公告的展开/收起状态（id = 服务端 UUID 字符串）。 */
    fun toggleExpand(id: String) {
        val current = _uiState.value
        _uiState.value = current.copy(
            expandedIds = if (id in current.expandedIds) current.expandedIds - id else current.expandedIds + id,
        )
    }

    /** 标签筛选切换（null = 全部；对齐 Web selectTag，纯客户端过滤不重新请求）。 */
    fun selectTag(tag: String?) {
        _uiState.value = _uiState.value.copy(activeTag = tag)
    }

    /** 从服务端错误响应体提取 message 字段。 */
    private fun parseServerMessage(body: String?): String? =
        body?.let {
            runCatching {
                com.google.gson.JsonParser.parseString(it).asJsonObject
                    .get("message")?.asString
            }.getOrNull()
        }
}
