package com.loyshowdown.feature.team.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.repository.AnalyticsRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.FormationTemplateRepository
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** 赛季条目（GET /analytics/seasons 单条精简，id/name/is_active/start_at 供选择器用）。 */
data class PlazaSeasonEntry(
    val id: Int,
    val name: String,
    val isActive: Boolean,
    /** 开赛时间（RFC3339 文本；缺失为 null = 垫底兜底排序）。 */
    val startAt: String? = null,
)

/**
 * 阵容广场 ViewModel —— 服务端 /social/lineups + /formation-templates/popular 数据源
 * （对齐 Flutter plazaLineupListProvider + popularFormationTemplatesProvider）。
 *
 * 实际实现效果（2026-08-21，2026-09-16 补「常见」真实现）：
 * - 列表从服务端分页拉取（sort_by / page / page_size / tag / keyword 参数，对齐 Flutter PlazaListQuery）
 * - 支持匿名浏览（token 为 null 时服务端返回公开列表，登录用户额外获得个性化状态）
 * - 搜索 300ms 防抖后走服务端 keyword 参数（对齐 Flutter 回车触发的服务端查询语义）
 * - 排序：最新（latest）/ 热门（popular）/ 常见（formation_templates 按 usage_count 降序，
 *   对齐 Flutter「常见」分支；时间过滤在服务端，time_range=season/7d/30d）
 * - 「常见」模式忽略标签/搜索词（服务端模板端点无对应参数；Flutter 侧同模式下标签栏禁用）
 * - 标签筛选走服务端 tag 参数（6 系统标签：平衡队/体系队/科研/原创/转载/搬运；
 *   转载与搬运同义，服务端 expand_tag_synonyms 展开为同组匹配，两按钮返回同一集合）
 * - 赛季列表懒加载（仅「常见 + 赛季」模式需要，与 DataHub 同端点 GET /analytics/seasons）
 * - 失败不崩溃：错误写入 [UiState.error]，UI 展示 EmptyState 兜底
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-013（网络 IO 收敛 Repository）
 */
@HiltViewModel
class PlazaLineupViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
    private val formationTemplateRepository: FormationTemplateRepository,
    private val analyticsRepository: AnalyticsRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val lineups: List<SharedLineup> = emptyList(),
        /** 「常见」模式：实战统计阵容（ADR-251，与工具-数据·阵容榜同源同闸）。 */
        val commonEntries: List<TeamCompositionEntry> = emptyList(),
        /** 「常见」数据集（ADR-305 AD-1/AD-2 起**恒 pvp_frames**：公开面主口径统一为真实对局，
         *  自报 uploaded 撤出公开页，切换状态已移除）。 */
        val commonDataset: String = "pvp_frames",
        val searchQuery: String = "",
        val selectedTag: String? = null,
        val sortMode: Int = 0, // 0=最新, 1=热门, 2=常见
        val error: String? = null,
        /** 「常见」模式时间筛选（season/7d/30d，对齐 Flutter PlazaCommonTimeRange.apiValue）。 */
        val timeRange: String = TIME_RANGE_SEASON,
        /** 赛季选择（仅 season 模式生效；null = 当前活跃赛季，对齐 Flutter commonSeasonId）。 */
        val seasonId: Int? = null,
        /** 赛季列表（赛季选择器数据源，id 降序；仅「常见」模式懒加载）。 */
        val seasons: List<PlazaSeasonEntry> = emptyList(),
        /** 分页：当前已加载页（1 基；首载/筛选变更/下拉刷新重置为 1。ADR-064 AD-1）。 */
        val page: Int = 1,
        /** 分页：是否还有下一页（服务端返回满页即视为可能有；「常见」模式恒 false）。 */
        val hasMore: Boolean = true,
        /** 分页：加载更多进行中（双闸防重，与 hasMore 并用）。 */
        val isLoadingMore: Boolean = false,
    )

    /** 系统标签（对齐 Flutter 广场 5 系统标签）。
     *  2026-11-21 补「搬运」：与「转载」同义（用户裁定打任一词、筛任一词都要能搜到；
     *  服务端 expand_tag_synonyms 展开同组匹配，两按钮返回同一集合 = 同义分面）。 */
    val allTags: List<String> = listOf("平衡队", "体系队", "科研", "原创", "转载", "搬运")

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 搜索防抖 Job（300ms 内连续输入只触发最后一次请求）。 */
    private var searchJob: Job? = null

    init {
        Log.d("LoyShowdown", "PlazaLineupViewModel init")
        loadLineups()
    }

    /** 拉取广场列表（「常见」走模板端点，最新/热门走阵容端点）。首载/筛选变更入口，恒取第 1 页。 */
    fun loadLineups() {
        val state = _uiState.value
        if (state.sortMode == 2) {
            loadCommonEntries()
            return
        }
        viewModelScope.launch {
            _uiState.value = state.copy(isLoading = true, error = null, page = 1, isLoadingMore = false)
            try {
                val token = authRepository.getAccessTokenValue()
                val sortBy = if (state.sortMode == 1) "popular" else "latest"
                val lineups = socialRepository.listLineups(
                    sortBy = sortBy,
                    tag = state.selectedTag,
                    keyword = state.searchQuery.trim().ifEmpty { null },
                    page = 1,
                    pageSize = PAGE_SIZE,
                    token = token,
                )
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    lineups = lineups,
                    page = 1,
                    hasMore = lineups.size >= PAGE_SIZE,
                )
                Log.i("LoyShowdown", "[PlazaLineupVM] 拉取成功 ${lineups.size} 支队伍")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaLineupVM] 拉取失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    lineups = emptyList(),
                    error = e.message,
                    hasMore = false,
                )
            }
        }
    }

    /**
     * 加载下一页（ADR-064 AD-1；滚动近底由 Screen 触发，对齐 Web 距底阈值语义）。
     *
     * 双闸防重：[hasMore] 与 [isLoadingMore] 任一不满足即忽略（对齐 Web `loadingMoreBusyRef`）；
     * 「常见」模式无分页（模板端点一次 limit=100）。追加时按 id 去重——分页期间服务端数据
     * 变动（新增/删除/排序漂移）可能使相邻页出现重复项。
     */
    fun loadMore() {
        val state = _uiState.value
        if (state.sortMode == 2 || !state.hasMore || state.isLoadingMore || state.isLoading) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoadingMore = true)
            try {
                val token = authRepository.getAccessTokenValue()
                val sortBy = if (state.sortMode == 1) "popular" else "latest"
                val nextPage = state.page + 1
                val more = socialRepository.listLineups(
                    sortBy = sortBy,
                    tag = state.selectedTag,
                    keyword = state.searchQuery.trim().ifEmpty { null },
                    page = nextPage,
                    pageSize = PAGE_SIZE,
                    token = token,
                )
                val merged = (_uiState.value.lineups + more).distinctBy { it.id }
                _uiState.value = _uiState.value.copy(
                    lineups = merged,
                    page = nextPage,
                    hasMore = more.size >= PAGE_SIZE,
                    isLoadingMore = false,
                )
                Log.i("LoyShowdown", "[PlazaLineupVM] 加载第 $nextPage 页：${more.size} 条（合计 ${merged.size}）")
            } catch (e: Exception) {
                // 加载更多失败不清空已有列表、不阻断滚动（仅记日志；下次触底可重试）
                Log.e("LoyShowdown", "[PlazaLineupVM] 加载更多失败: $e")
                _uiState.value = _uiState.value.copy(isLoadingMore = false)
            }
        }
    }

    /**
     * 「常见」模式：拉取实战统计阵容（ADR-251，与工具-数据·阵容榜同一端点/窗口/样本闸）。
     * 附带 `include_sources`：服务端回 `source_lineups` / `has_public_source` / `form_uids`，
     * 无公开来源时弹层只出隐私占位（完整配置不外泄）。
     * 赛季列表懒加载（赛季选择器数据源；失败降级空列表不阻断列表）。
     */
    private fun loadCommonEntries() {
        val state = _uiState.value
        viewModelScope.launch {
            _uiState.value = state.copy(isLoading = true, error = null)
            if (_uiState.value.seasons.isEmpty()) {
                _uiState.value = _uiState.value.copy(seasons = loadSeasons())
            }
            try {
                val json = analyticsRepository.getTeamAnalytics(
                    seasonId = state.seasonId,
                    limit = 100,
                    timeRange = state.timeRange,
                    dataset = state.commonDataset,
                    includeSources = true,
                )
                val entries = json.getAsJsonArray("entries")?.mapNotNull { el ->
                    (el as? JsonObject)?.let { TeamCompositionEntry.fromJson(it) }
                }.orEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    commonEntries = entries,
                    // 「常见」无分页（一次 limit=100，对齐 Web hasMore=false）
                    hasMore = false,
                )
                Log.i("LoyShowdown", "[PlazaLineupVM] 常见阵容拉取成功 ${entries.size} 条")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaLineupVM] 常见阵容拉取失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    commonEntries = emptyList(),
                    error = e.message,
                )
            }
        }
    }

    /** ADR-305 AD-2：数据集切换已退役（公开面恒真实对局，自报撤出公开页）。 */

    /** 赛季列表（GET /analytics/seasons，响应键 entries；失败降级空列表）。 */
    private suspend fun loadSeasons(): List<PlazaSeasonEntry> = try {
        val json: JsonObject = analyticsRepository.getSeasons()
        json.getAsJsonArray("entries")?.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val id = o.get("id")?.takeIf { it.isJsonPrimitive }?.asInt ?: return@mapNotNull null
            PlazaSeasonEntry(
                id = id,
                name = o.get("name")?.takeIf { it.isJsonPrimitive }?.asString ?: "赛季 $id",
                isActive = o.get("is_active")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false,
                startAt = o.get("start_at")?.takeIf { it.isJsonPrimitive }?.asString,
            )
        }?.sortedWith(
            // 按开赛时间降序（RFC3339 文本比较即时间序）；start_at 缺失按 id 降序兜底垫底，
            // 禁止以 id 顺序充当时间顺序（补录/提前建赛季时两者会分叉）。
            compareByDescending<PlazaSeasonEntry> { it.startAt ?: "" }
                .thenByDescending { it.id },
        ).orEmpty()
    } catch (e: Exception) {
        Log.w("LoyShowdown", "[PlazaLineupVM] 赛季加载失败，降级空列表: ${e.message}")
        emptyList()
    }

    /** 搜索词变更（300ms 防抖后触发服务端查询，对齐 Flutter 搜索防抖；「常见」模式忽略）。 */
    fun setSearch(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
        if (_uiState.value.sortMode == 2) return
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(300)
            loadLineups()
        }
    }

    /** 标签筛选（服务端 tag 参数；「常见」模式下标签栏禁用，此入口不会触发）。 */
    fun setTagFilter(tag: String?) {
        if (_uiState.value.sortMode == 2) return
        _uiState.value = _uiState.value.copy(selectedTag = tag)
        loadLineups()
    }

    /** 排序切换（最新/热门/常见；切「常见」时懒加载赛季列表）。 */
    fun setSortMode(mode: Int) {
        if (_uiState.value.sortMode == mode) return
        _uiState.value = _uiState.value.copy(sortMode = mode)
        loadLineups()
    }

    /** 「常见」模式时间筛选切换（赛季/7天/1个月；非赛季档清空赛季选择，对齐 Flutter）。 */
    fun setTimeRange(range: String) {
        if (_uiState.value.timeRange == range) return
        _uiState.value = _uiState.value.copy(
            timeRange = range,
            seasonId = if (range == TIME_RANGE_SEASON) _uiState.value.seasonId else null,
        )
        if (_uiState.value.sortMode == 2) loadLineups()
    }

    /** 赛季选择切换（null = 当前活跃赛季；仅 season 模式消费）。 */
    fun setSeasonId(seasonId: Int?) {
        if (_uiState.value.seasonId == seasonId) return
        _uiState.value = _uiState.value.copy(seasonId = seasonId)
        if (_uiState.value.sortMode == 2 && _uiState.value.timeRange == TIME_RANGE_SEASON) loadLineups()
    }

    companion object {
        /** 时间筛选档位（对齐服务端 time_range 参数 / Flutter PlazaCommonTimeRange）。 */
        const val TIME_RANGE_SEASON = "season"
        const val TIME_RANGE_7D = "7d"
        const val TIME_RANGE_30D = "30d"

        /** 分页页大小（对齐 Web PlazaLineupListPage pageSize=20；ADR-064 AD-1）。 */
        const val PAGE_SIZE = 20
    }

    // ── 「查看原阵容」关联阵容弹窗（对齐 Flutter showRelatedLineupsSheet 数据流） ──

    /** 关联阵容弹窗数据态（loading/error/lineups；显隐由 UI 控制）。 */
    data class RelatedUiState(
        val loading: Boolean = false,
        val lineups: List<com.loyshowdown.core.data.model.TemplateRelatedLineup> = emptyList(),
        val error: String? = null,
    )

    private val _relatedUi = MutableStateFlow(RelatedUiState())
    val relatedUi: StateFlow<RelatedUiState> = _relatedUi.asStateFlow()

    /**
     * 拉取模板关联分享阵容（[petNames] = 模板 6 精灵名；
     * 身份匹配键 = 排序后 '|' 拼接，与 team.identity 前缀同口径）。
     */
    fun loadRelatedLineups(petNames: List<String>) {
        viewModelScope.launch {
            _relatedUi.value = RelatedUiState(loading = true)
            try {
                val key = formationTemplateRepository.petIdentityKeyOf(petNames)
                _relatedUi.value = RelatedUiState(lineups = formationTemplateRepository.fetchRelatedLineups(key))
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaLineupVM] 关联阵容拉取失败: ${e.message}")
                _relatedUi.value = RelatedUiState(error = e.message)
            }
        }
    }
}
