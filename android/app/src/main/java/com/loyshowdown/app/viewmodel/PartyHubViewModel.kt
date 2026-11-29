package com.loyshowdown.app.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.TeamPublishReconciler
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.data.repository.TeamSyncRepository
import com.loyshowdown.feature.team.data.autoSyncTeamsAfterLocalChange
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 队伍 Hub ViewModel —— 加载已保存队伍列表 + 精灵图鉴（队伍 tab 展示用）。
 * 原 ConfigHubViewModel，2026-08-26 重命名为 PartyHubViewModel。
 *
 * 实际实现效果：init 时经 TeamRepository（teams.db，Rust Core）加载全部队伍，
 * 并经 PetRepository 加载精灵图鉴（供队伍卡片的 6 只精灵头像反查，对齐 Flutter
 * local_team_card 的 PetAvatarRow）；页面每次回到前台可调用 [loadTeams] 刷新
 * （从队伍编辑页返回后同步最新数据）。
 *
 * B2（2026-10-27，ADR-186 接线补全）：登录态下复刻 TeamListScreen 的「进页自动同步」
 * ——拉取→合并→上传后静默刷新列表与「最近同步」时间，并在「阵容配置」Tab 顶部经
 * 共享 `TeamSyncStatusBar` 只读呈现。此前 ADR-186 的同步链只挂在无真实入口的
 * `team_list` 路由上，可达的「阵容配置」Tab 既不同步也不显示状态（审计 B2 项）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-007（StateFlow 单向数据流）
 */
@HiltViewModel
internal class PartyHubViewModel @Inject constructor(
    private val teamRepository: TeamRepository,
    private val petRepository: PetRepository,
    private val teamSyncRepository: TeamSyncRepository,
    private val authRepository: AuthRepository,
    private val teamPublishReconciler: TeamPublishReconciler,
    private val socialRepository: SocialRepository,
    private val eventTrackRepository: EventTrackRepository,
    private val petAliasRepository: PetAliasRepository,
) : ViewModel() {

    /** 别名索引版本（社区俗称变更 → UI 重算搜索，对齐图鉴页/原队伍页）。 */
    val aliasRevision: StateFlow<Int> = petAliasRepository.revision

    /** 形态 → 社区俗称（ADR-129 搜索兜底字段；空 = 无别名）。 */
    fun aliasesForPet(pet: PetForm): List<String> =
        petAliasRepository.aliasesFor(pet.pokedexNo.toLong(), pet.petName, pet.formName)

    data class UiState(
        val isLoading: Boolean = true,
        val teams: List<Team> = emptyList(),
        /** 全部精灵形态（槽位 petFormId → 精灵名/主属性 反查用）。 */
        val allPets: List<PetForm> = emptyList(),
        /** 登录态（决定是否显示云同步状态栏 / 触发自动同步）。 */
        val isLoggedIn: Boolean = false,
        /** 最近一次成功云同步时间（ADR-186 只读状态栏；null = 尚未同步）。 */
        val lastSyncAt: String? = null,
        /** 自动同步进行中（状态栏转圈）。 */
        val syncInProgress: Boolean = false,
        /** 种子库共鸣魔法全量（7 条；卡片按 itemId 反查，替代 3 条 mock 常量）。 */
        val resonanceMagics: List<ResonanceMagic> = emptyList(),
        /** 我的广场分享阵容（sharedLineupId → 互动计数；加载失败为空）。 */
        val myLineups: List<SharedLineup> = emptyList(),
        /** 全部唯一标签（按首次出现顺序；空 = 不显示标签筛选）。 */
        val allTags: List<String> = emptyList(),
        /** 选中标签筛选（null = 不筛；再点同一标签清除）。 */
        val filterTag: String? = null,
        /** 单次提示（Toast），UI 展示后调用 [consumeToast] 清空。 */
        val toastMessage: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        loadTeams()
    }

    /** 加载/刷新已保存队伍 + 精灵图鉴；登录态下触发一次云端自动同步。 */
    fun loadTeams() {
        viewModelScope.launch {
            teamRepository.initialize()
            // 2026-08-31（竞态修复）：此前缺 petRepository.initialize()，
            // 冷启动直接进「队伍配置」tab 时 getAllPets() 抛 "Repository not initialized"，
            // 阵容卡片头像全爪子 / 列表为空（与 TeamListViewModel 同源竞态）。
            petRepository.initialize()
            // 共鸣魔法全量（ADR-278 D3）：卡片图标需要 iconLocalPath，不能再查 3 条 mock 常量。
            val magics = runCatching { petRepository.resonanceMagics() }
                .onFailure { Log.w("PartyHubVM", "共鸣魔法加载失败（图标走皇冠兜底）: ${it.message}") }
                .getOrDefault(emptyList())
            val isLoggedIn = authRepository.isLoggedIn()
            val teams = teamRepository.loadAllTeams()
            // 2026-11-05 P0 加载编排：本地数据先发布（isLoading 立即收口，骨架仅本地
            // FFI 毫秒级窗口）——原实现把网络请求 loadMyLineups 扣在 isLoading 里，
            // 弱网下整页骨架直至超时。分享阵容互动数据后台补齐（渐进增强）。
            _uiState.value = UiState(
                isLoading = false,
                teams = teams,
                allTags = collectAllTags(teams),
                allPets = petRepository.getAllPets(),
                isLoggedIn = isLoggedIn,
                lastSyncAt = teamSyncRepository.getLastSyncAt(),
                resonanceMagics = magics,
                // 刷新后保留用户当前标签筛选（删除/同步后不跳回全部）
                filterTag = _uiState.value.filterTag,
            )
            // 分享阵容互动数据（ADR-278 D4）：网络段后台加载，失败降级空列表
            // （互动栏按既有口径隐藏），不阻断队伍列表主流程。
            if (isLoggedIn) {
                val lineups = runCatching { loadMyLineups() }
                    .onFailure {
                        Log.w("PartyHubVM", "分享阵容互动数据加载失败（互动栏降级隐藏）: ${it.message}")
                    }
                    .getOrDefault(emptyList())
                _uiState.value = _uiState.value.copy(myLineups = lineups)
            }
            // ADR-186：进页自动同步一次（拉取→按最新修改合并→上传），完成后静默刷新
            // 列表与「最近同步」——与 TeamListScreen 同口径，用户无需任何按钮。
            if (isLoggedIn) {
                _uiState.value = _uiState.value.copy(syncInProgress = true)
                runCatching { teamSyncRepository.syncNow() }
                    .onSuccess {
                        val refreshed = teamRepository.loadAllTeams()
                        _uiState.value = _uiState.value.copy(
                            teams = refreshed,
                            allTags = collectAllTags(refreshed),
                            lastSyncAt = teamSyncRepository.getLastSyncAt(),
                            syncInProgress = false,
                        )
                    }
                    .onFailure {
                        Log.w("PartyHubVM", "进页自动同步失败（保留本地，下次重试）: ${it.message}")
                        _uiState.value = _uiState.value.copy(syncInProgress = false)
                    }
                // ADR-234 AD-4：发布失败自愈（每账号每版本一次）——把「已分享但无
                // sharedLineupId」的队伍接回服务端记录；失败静默，下次进页面再试。
                runCatching { teamPublishReconciler.healOnce() }
                    .onSuccess { healed ->
                        if (healed > 0) {
                            _uiState.value = _uiState.value.copy(teams = teamRepository.loadAllTeams())
                        }
                    }
                    .onFailure { Log.w("PartyHubVM", "发布状态自愈失败（不影响列表）: ${it.message}") }
            }
        }
    }

    /** 切换标签筛选（同标签再点清除，对齐 Web `tagFilter`）。 */
    fun toggleTagFilter(tag: String) {
        val current = _uiState.value.filterTag
        _uiState.value = _uiState.value.copy(filterTag = if (current == tag) null else tag)
    }

    /**
     * 删除队伍（未分享）。
     *
     * 唯一实现（ADR-278 Batch 2）：原 `TeamListViewModel.deleteTeam` 随死路由一并移除；
     * 删除后自动增量同步把 deletes 推上云端（ADR-089 W4）。
     */
    fun deleteTeam(teamId: String) {
        viewModelScope.launch {
            try {
                teamRepository.deleteTeam(teamId)
                loadTeams()
                autoSyncTeamsAfterLocalChange(
                    viewModelScope, authRepository, teamSyncRepository, eventTrackRepository,
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(toastMessage = "删除失败：${e.message}")
            }
        }
    }

    /**
     * 取消分享（服务端软删 + 本地切回私有，保留 sharedLineupId 供再次发布复用）。
     */
    fun unshareTeam(team: Team) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                val lineupId = team.sharedLineupId
                if (token.isNullOrBlank() || lineupId.isNullOrBlank()) {
                    _uiState.value = _uiState.value.copy(
                        toastMessage = "取消分享失败：未登录或缺少分享记录",
                    )
                    return@launch
                }
                socialRepository.unshareLineup(lineupId, token)
                teamRepository.saveTeamSynced(team.copy(isShared = false))
                _uiState.value = _uiState.value.copy(toastMessage = "已取消分享")
                loadTeams()
            } catch (e: Exception) {
                Log.w("PartyHubVM", "取消分享失败: ${e.message}")
                _uiState.value = _uiState.value.copy(toastMessage = "取消分享失败：${e.message}")
            }
        }
    }

    /**
     * 删除已分享阵容：先服务端取消分享，成功才本地物理删除；失败回调 false
     * 供 UI 弹「仅删除本地」兜底（对齐 Web 三选流程）。
     */
    fun deleteSharedTeam(team: Team, onResult: (Boolean) -> Unit) {
        viewModelScope.launch {
            val ok = try {
                val token = authRepository.getAccessTokenValue()
                val lineupId = team.sharedLineupId
                if (token.isNullOrBlank() || lineupId.isNullOrBlank()) {
                    throw IllegalStateException("未登录或缺少分享记录")
                }
                socialRepository.unshareLineup(lineupId, token)
                teamRepository.deleteTeam(team.id)
                true
            } catch (e: Exception) {
                Log.w("PartyHubVM", "云端删除失败: ${e.message}")
                false
            }
            if (ok) {
                loadTeams()
                autoSyncTeamsAfterLocalChange(
                    viewModelScope, authRepository, teamSyncRepository, eventTrackRepository,
                )
            }
            onResult(ok)
        }
    }

    /** UI 提示消费完成（清空 [UiState.toastMessage]，避免重复弹出）。 */
    fun consumeToast() {
        if (_uiState.value.toastMessage != null) {
            _uiState.value = _uiState.value.copy(toastMessage = null)
        }
    }

    /** 收集全部唯一标签（按首次出现顺序，对齐 Web `allTags`）。 */
    private fun collectAllTags(teams: List<Team>): List<String> {
        val seen = mutableSetOf<String>()
        val tags = mutableListOf<String>()
        for (team in teams) {
            for (tag in team.tags) {
                if (seen.add(tag)) tags.add(tag)
            }
        }
        return tags
    }

    /**
     * 拉取本人分享阵容（sharedLineupId → 互动计数）。失败降级空列表：
     * 互动栏不渲染（对齐 Web 加载完无数据即隐藏），不阻断列表。
     */
    private suspend fun loadMyLineups(): List<SharedLineup> = try {
        val accountId = authRepository.currentAccountId()
        val token = authRepository.getAccessTokenValue()
        if (accountId.isNullOrBlank() || token.isNullOrBlank()) {
            emptyList()
        } else {
            socialRepository.fetchSharedLineupsByAuthor(accountId, token)
        }
    } catch (e: Exception) {
        Log.w("PartyHubVM", "我的分享阵容加载失败（互动栏隐藏）: ${e.message}")
        emptyList()
    }
}
