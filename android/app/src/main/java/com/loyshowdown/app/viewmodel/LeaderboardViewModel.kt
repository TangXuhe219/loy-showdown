package com.loyshowdown.app.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.LeaderboardEntry
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.LeaderboardRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 排行榜 ViewModel —— 玩家天梯（对齐 Flutter leaderboardProvider）。
 *
 * 实际实现效果（2026-09-16 对齐 Flutter 分页/刷新/补页语义）：
 * - 分页：GET /leaderboard page=1 起，每页 [PAGE_SIZE]（20，对齐 Flutter _kLeaderboardPageSize）；
 *   滚动近底部 loadMore 追加；hasMore 以「整页返回」启发式判定（服务端裸数组契约无 total/has_more）
 * - 下拉刷新 [refresh]：重置到首页并同步我的排名；保留旧 entries（isRefreshing）避免列表闪烁；
 *   首载失败（无旧数据）→ 页面级错误 + 重试；有旧数据失败 → 保留列表 + footer 错误（对齐 Flutter
 *   LeaderboardError / LeaderboardLoaded.error 双层错误）
 * - 加载更多 [loadMore]：失败不清空已加载列表，仅 error 供 footer 重试；按 playerId 去重后追加
 *   （对齐 Flutter 去重口径）
 * - 我的排名自动补页：myEntry 不在已加载列表且有更多页时逐页补至多 [MAX_AUTO_LOAD_PAGES] 页
 *   （20 页 × 20 条 = 400 条，对齐 Flutter _loadUntilMyEntry / _maxAutoLoadPages）
 * - 我的排名 GET /leaderboard/me（未上榜返回 null 不报错；未登录跳过）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-005（状态收敛 VM）
 */
@HiltViewModel
internal class LeaderboardViewModel @Inject constructor(
    private val leaderboardRepository: LeaderboardRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    data class UiState(
        /** 首次加载（无数据且刷新中，对齐 Flutter Initial/loading 视图）。 */
        val isLoading: Boolean = true,
        /** 下拉刷新中（保留旧 entries，对齐 Flutter isRefreshing）。 */
        val isRefreshing: Boolean = false,
        /** 加载更多中（footer spinner，对齐 Flutter isLoadingMore）。 */
        val isLoadingMore: Boolean = false,
        val entries: List<LeaderboardEntry> = emptyList(),
        val myEntry: LeaderboardEntry? = null,
        /** 是否还有更多页（裸数组契约无 has_more，以整页返回启发式判定）。 */
        val hasMore: Boolean = false,
        /**
         * 错误：entries 为空时 = 致命错误（页面级错误 + 重试，对齐 Flutter LeaderboardError）；
         * entries 非空时 = 加载失败（footer 错误 + 重试、保留列表，对齐 Flutter Loaded.error）。
         */
        val error: String? = null,
        /** 待自动滚动到「我的排名」（刷新/首载后置位，UI 滚动完成后回调清除，对齐 Flutter _autoScrollDone 逆标记）。 */
        val autoScrollPending: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 下一页页码（1 基；刷新成功后重置为 2）。 */
    private var nextPage = 2

    /** 分页代次：刷新重置分页后作废在途 loadMore 结果，防旧页追加进新列表。 */
    private var dataGeneration = 0

    /** 「我的排名」补页进行中守卫（防并发重复补页，对齐 Flutter _loadingUntilMe）。 */
    private var autoLoadingUntilMe = false

    init {
        refresh()
    }

    /**
     * 下拉刷新 / 首次加载：重置到首页并同步我的排名（对齐 Flutter refresh）。
     * 失败时首载 → 致命错误页；有旧数据 → 保留列表 + footer 错误。
     */
    fun refresh() {
        viewModelScope.launch {
            val old = _uiState.value
            dataGeneration += 1
            _uiState.value = old.copy(
                // 无旧数据时首载视图（Skeleton），有旧数据时仅刷新指示器。
                isLoading = old.entries.isEmpty(),
                isRefreshing = true,
                isLoadingMore = false,
                error = null,
            )
            try {
                val entries = leaderboardRepository.getLeaderboard(page = 1, pageSize = PAGE_SIZE)
                nextPage = 2
                val myEntry = loadMyRankSafe()
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    isRefreshing = false,
                    entries = entries,
                    myEntry = myEntry,
                    hasMore = entries.size >= PAGE_SIZE,
                    error = null,
                    // 刷新后重新定位我的排名（对齐 Flutter _autoScrollDone = false）。
                    autoScrollPending = myEntry != null,
                )
                Log.i("LoyShowdown", "[LeaderboardVM] 加载完成 ${entries.size} 条")
                autoLoadUntilMyEntry()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[LeaderboardVM] 加载失败: $e")
                _uiState.value = if (old.entries.isEmpty()) {
                    // 首载失败：致命错误页 + 重试（对齐 Flutter LeaderboardError）。
                    UiState(isLoading = false, error = e.message)
                } else {
                    // 有旧数据：保留列表 + 错误提示（对齐 Flutter _applyRefreshFailure）。
                    old.copy(isRefreshing = false, error = e.message)
                }
            }
        }
    }

    /** 滚动近底部加载下一页（footer 重试同入口；对齐 Flutter loadMore）。 */
    fun loadMore() {
        viewModelScope.launch { loadMorePage() }
    }

    /** UI 完成「滚动到我的排名」后清除待滚动标记（防止刷新数据未变时不触发重滚）。 */
    fun onMyRowScrolled() {
        _uiState.value = _uiState.value.copy(autoScrollPending = false)
    }

    /**
     * 拉取下一页并追加（成功返回 true）。刷新/加载更多进行中或无更多数据时跳过
     * （对齐 Flutter loadMore 守卫）；刷新已重置分页时丢弃在途结果（代次守卫）。
     */
    private suspend fun loadMorePage(): Boolean {
        val current = _uiState.value
        if (current.isRefreshing || current.isLoadingMore || !current.hasMore) return false
        val generation = dataGeneration
        _uiState.value = current.copy(isLoadingMore = true, error = null)
        return try {
            val page = leaderboardRepository.getLeaderboard(page = nextPage, pageSize = PAGE_SIZE)
            if (generation != dataGeneration) return false // 刷新已重置分页，丢弃本页
            nextPage += 1
            // 对齐 Flutter：服务端边界场景可能返回重复条目，按 playerId 去重后追加。
            val existingIds = _uiState.value.entries.map { it.playerId }.toSet()
            val fresh = page.filter { it.playerId !in existingIds }
            _uiState.value = _uiState.value.copy(
                entries = _uiState.value.entries + fresh,
                hasMore = page.size >= PAGE_SIZE,
                isLoadingMore = false,
            )
            true
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[LeaderboardVM] 加载更多失败: $e")
            if (generation == dataGeneration) {
                _uiState.value = _uiState.value.copy(isLoadingMore = false, error = e.message)
            }
            false
        }
    }

    /**
     * 「我的排名」自动补页：myEntry 不在已加载列表且有更多页时逐页补数据直到包含
     * （或没有更多数据 / 达到 400 条上限；对齐 Flutter _loadUntilMyEntry）。
     */
    private fun autoLoadUntilMyEntry() {
        val state = _uiState.value
        val myEntry = state.myEntry ?: return // 未登录 / 未上榜：无需补页
        if (autoLoadingUntilMe) return
        if (state.entries.any { it.playerId == myEntry.playerId }) return
        if (!state.hasMore) return
        viewModelScope.launch {
            autoLoadingUntilMe = true
            try {
                var pages = 0
                while (pages < MAX_AUTO_LOAD_PAGES) {
                    pages++
                    val cur = _uiState.value
                    val my = cur.myEntry ?: break
                    if (cur.entries.any { it.playerId == my.playerId }) break
                    if (!cur.hasMore || cur.isLoadingMore || cur.isRefreshing) break
                    if (!loadMorePage()) break
                }
            } finally {
                autoLoadingUntilMe = false
            }
        }
    }

    /** 我的排名（未登录或未上榜均为 null，不阻塞主流程；对齐 Flutter _loadMyRankIfNeeded）。 */
    private suspend fun loadMyRankSafe(): LeaderboardEntry? = try {
        val token = authRepository.getAccessTokenValue()
        if (token != null) leaderboardRepository.getMyRank(token) else null
    } catch (e: Exception) {
        Log.w("LoyShowdown", "[LeaderboardVM] 我的排名加载失败，跳过: $e")
        null
    }

    companion object {
        /** 每页条数（对齐 Flutter _kLeaderboardPageSize = 20；服务端上限 100）。 */
        private const val PAGE_SIZE = 20

        /** 补页上限：排名过深时防止无限请求（20 页 × 20 条 = 400 条，对齐 Flutter _maxAutoLoadPages）。 */
        private const val MAX_AUTO_LOAD_PAGES = 20
    }
}
