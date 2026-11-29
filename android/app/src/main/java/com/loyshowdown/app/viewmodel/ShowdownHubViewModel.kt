package com.loyshowdown.app.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SelectedTeamStore
import com.loyshowdown.core.data.UnreadBadgeStore
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.google.gson.JsonObject
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Showdown Hub ViewModel —— 文章轮播 + 出战阵容 + 消息未读角标（对齐 Flutter ShowdownHubPage）。
 *
 * 实际实现效果（2026-08-21 / 2026-08-22 忠实复刻增强 / 2026-08-23 对齐补齐 / 2026-08-24 WS 实时角标 / 2026-09-16 广告轮播+选中持久化）：
 * - 加载最新文章 Top 6（GET /articles，匿名可浏览），失败降级空列表不阻塞；
 *   广告列表 = 本地占位（PLACEHOLDER_ADS，对齐 Flutter adListProvider 占位口径）
 * - 加载本地队伍全量 + 精灵图鉴（槽位 petFormId → 精灵名/主属性 反查，队伍卡头像行用）
 * - 当前出战阵容 = DataStore 持久化选中恢复 → 内存已选 → 首支兜底
 *   （2026-09-16 对齐 Flutter selectedTeamIdProvider 持久化语义）
 * - 消息入口未读角标：统一经 UnreadBadgeStore（互动通知 total + 私信 + 官方消息 = grandTotal），
 *   进入页面拉取 + WS 推送（evt_notification / evt_new_message）实时刷新；未登录恒为 0
 *   （对齐 Flutter 未登录 Provider 返回空摘要）
 *
 * ✅ 符合 L1-014（状态提升）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
internal class ShowdownHubViewModel @Inject constructor(
    private val articleRepository: ArticleRepository,
    private val teamRepository: TeamRepository,
    private val petRepository: PetRepository,
    private val authRepository: AuthRepository,
    private val unreadBadgeStore: UnreadBadgeStore,
    private val selectedTeamStore: SelectedTeamStore,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        /** 最新文章列表（轮播数据源）。 */
        val articles: List<JsonObject> = emptyList(),
        /** 广告列表（轮播穿插数据源，当前为本地占位，对齐 Flutter adListProvider）。 */
        val ads: List<HubAdCard> = emptyList(),
        /** 全部本地队伍（切换阵容弹窗数据源）。 */
        val teams: List<Team> = emptyList(),
        /** 全部精灵形态（槽位 petFormId → 精灵名/主属性 反查用，队伍卡头像行）。 */
        val allPets: List<PetForm> = emptyList(),
        /** 种子库共鸣魔法全量（7 条；出战卡按 itemId 反查真实图标，ADR-278 D3）。 */
        val resonanceMagics: List<ResonanceMagic> = emptyList(),
        /** 当前出战阵容（对齐 Flutter selectedTeam；null = 未选择）。 */
        val selectedTeam: Team? = null,
        /** 队伍加载中（对齐 Flutter teamListProvider.isLoading → 96dp 进度卡）。 */
        val isTeamsLoading: Boolean = true,
        /** 消息入口未读角标数（互动通知 + 私信 + 官方消息合计；未登录为 0）。 */
        val unreadCount: Int = 0,
        /** 是否已登录（消息入口分流 / AI 模式登录校验）。 */
        val isLoggedIn: Boolean = false,
        /** 2026-10-25 Beta：Android 端内测资格是否通过（悬浮助手卡的启动闸与文案）。 */
        /** 能力准入：2026-11-29 起 beta 全放开，默认 true。 */
        val capabilityAllowed: Boolean = true,
        /** 文章轮播加载失败原因（对齐 Flutter articleListProvider.error → 「文章加载失败」分区提示；
         *  广告为本地占位无加载链路，无广告错误态）。 */
        val articlesError: String? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState(ads = PLACEHOLDER_ADS))
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        loadArticles()
        loadTeams()
        // 订阅全局未读快照：WS 推送（互动通知/私信）实时更新主页消息入口角标。
        viewModelScope.launch {
            unreadBadgeStore.badge.collect { badge ->
                val loggedIn = authRepository.isLoggedIn()
                _uiState.value = _uiState.value.copy(
                    isLoggedIn = loggedIn,
                    unreadCount = if (loggedIn) badge.grandTotal else 0,
                )
            }
        }
        loadUnreadCount()
    }

    /** 加载文章轮播数据（公开重试入口：轮播错误态「重试」复用本方法，对齐 Flutter articleListProvider 重建）。 */
    fun loadArticles() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null, articlesError = null)
            try {
                val resp = articleRepository.getArticles(category = null, token = null)
                val list = resp.getAsJsonArrayOrNull("articles")
                    ?.mapNotNull { if (it.isJsonObject) it.asJsonObject else null }
                    ?.take(6)
                    .orEmpty()
                _uiState.value = _uiState.value.copy(isLoading = false, articles = list)
                Log.i("LoyShowdown", "[ShowdownHubVM] 文章加载完成: ${list.size} 篇")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ShowdownHubVM] 文章加载失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, articlesError = e.message)
            }
        }
    }

    /** 加载全部队伍 + 精灵图鉴（出战阵容：持久化选中恢复 → 首支兜底，对齐 Flutter selectedTeamProvider）。 */
    fun loadTeams() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isTeamsLoading = true)
            try {
                teamRepository.initialize()
                // 2026-08-31（竞态修复）：此前缺 petRepository.initialize()，
                // 冷启动直接进主页时 getAllPets() 抛 "Repository not initialized"，
                // 出战阵容整段加载失败（logcat 实锤 IllegalStateException）。
                petRepository.initialize()
                val teams = teamRepository.loadAllTeams()
                val pets = petRepository.getAllPets()
                val magics = runCatching { petRepository.resonanceMagics() }.getOrDefault(emptyList())
                // 选中恢复（2026-09-16 对齐 Flutter selectedTeamIdProvider.restore）：
                // 1) DataStore 持久化的选中 id → 2) 内存中已选中的 id（切阵容后返回不跳回首支）
                // → 3) 首支兜底。持久化 id 对应队伍已删除时静默回退首支（不回写，对齐 Flutter）。
                val restoredId = selectedTeamStore.restore()
                val currentId = _uiState.value.selectedTeam?.id
                val selected = teams.firstOrNull { it.id == restoredId }
                    ?: teams.firstOrNull { it.id == currentId }
                    ?: teams.firstOrNull()
                _uiState.value = _uiState.value.copy(
                    isTeamsLoading = false,
                    resonanceMagics = magics,
                    teams = teams,
                    allPets = pets,
                    selectedTeam = selected,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ShowdownHubVM] 出战阵容加载失败: $e")
                _uiState.value = _uiState.value.copy(isTeamsLoading = false, error = e.message)
            }
        }
    }

    /**
     * 切换当前出战阵容（切换阵容弹窗单选）。
     *
     * 实际实现效果（2026-09-16 对齐 Flutter selectedTeamIdProvider.select）：
     * 内存镜像同步更新（神秘人挑战接受同步读取当前阵容构建 TeamSpec）+ DataStore 异步持久化，
     * 跨会话保留；启动时经 loadTeams → SelectedTeamStore.restore 恢复。
     */
    fun selectTeam(teamId: String) {
        selectedTeamStore.select(teamId)
        viewModelScope.launch { selectedTeamStore.persist() }
        _uiState.value = _uiState.value.copy(
            selectedTeam = _uiState.value.teams.firstOrNull { it.id == teamId },
        )
    }

    /**
     * 加载消息入口未读角标数据：触发 [UnreadBadgeStore] 全量拉取，
     * 结果经 init 中的 collect 订阅实时写入 unreadCount（互动通知 + 私信 + 官方消息）。
     *
     * 数据源（2026-08-24 统一走 UnreadBadgeStore）：
     * - GET /social/notifications/unread-count → total（互动通知）
     * - GET /social/messages/unread-count → unread（私信）
     * - GET /messages/official/unread-count → count（官方消息）
     * 未登录时 Store 置空、unreadCount 恒为 0（对齐 Flutter 未登录 Provider 返回空摘要）。
     */
    fun loadUnreadCount() {
        unreadBadgeStore.refresh()
    }

    private fun JsonObject.getAsJsonArrayOrNull(key: String) =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null
}

/**
 * 广告卡模型（Showdown 首页文章专区轮播穿插，对齐 Flutter AdCard）。
 *
 * 不可变模型；预留 subtitle/summary/ctaLabel/tags/duration 字段，
 * 服务端广告接口接入后仅替换数据源，模型与 UI 不变（对齐 Flutter 扩展点设计）。
 */
data class HubAdCard(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val summary: String? = null,
    val ctaLabel: String? = null,
    /** 广告停留秒数（轮播定时器据此切换，31s 兜底，对齐 Flutter AdCard.duration）。 */
    val durationSeconds: Int = 31,
    val tags: List<String> = emptyList(),
)

/**
 * 占位广告（对齐 Flutter ad_provider._kPlaceholderAds：本地静态占位 1 条，
 * 产品铁律不卖会员/订阅、不得出现会员推广类占位卡）。
 *
 * [PENDING·临时债·L1-019] 标题文案为中文硬编码（values-en 语言包不覆盖）——
 * 近似来源：对齐 Flutter 参考端逐字占位；收敛路径：服务端广告接口上线后由 API
 * 内容替代本地占位（届时占位常量整体删除）；下游影响：仅首页轮播展示，无训练/统计消费。
 */
internal val PLACEHOLDER_ADS = listOf(
    HubAdCard(id = "ad_placeholder_doge", title = "广告位招租（doge）"),
)
