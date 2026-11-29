package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.TermMarkupText
import com.loyshowdown.core.data.model.TraitRatingRow
import com.loyshowdown.core.data.model.TraitTierLabel
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TraitQuizRepository
import com.loyshowdown.feature.tools.ui.components.TraitRatingBoard
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 社区评级子 Tab ViewModel（ADR-075 AD-7/AD-8 · 数据页精灵 Tab「社区评级」）。
 *
 * 数据流：
 * - [load] 拉 GET /social/trait-ratings（公开可读；登录态服务端自动回填 my_tier）；
 * - [vote] 改票 PUT trait-ratings/{traitName}（永不发币，以最后为准）；成功后用服务端
 *   返回的分布/票数/主流档就地更新该行（与 Web TraitRatingView 同语义），结果经
 *   [events] 一次性外发（saved/failed，i18n 文案归 UI 层）。
 * - 搜索过滤与票数降序为展示层纯派生（[UiState.rows] 已按 total_votes 降序；
 *   搜索词匹配「特性名 + 官方描述剥术语标记后的纯文本」，匹配口径 = 统一搜索核心
 *   [com.loyshowdown.core.data.search.SearchCore]（归一化 + 拼音 + 多关键词，ADR-121；
 *   2026-10 口径统一：原「区分大小写 contains」纠正为不区分大小写）。
 *
 * ✅ 符合 L1-005（状态容器）、L2-017（非阻塞 suspend）、L1-003（UI 零数据处理）
 */
@HiltViewModel
class TraitRatingViewModel @Inject constructor(
    private val traitQuizRepository: TraitQuizRepository,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
) : ViewModel() {

    /** 改票结果一次性事件（文案映射归 UI）。 */
    sealed interface TraitRatingEvent {
        data object Saved : TraitRatingEvent
        data object Failed : TraitRatingEvent
    }

    data class UiState(
        val isLoading: Boolean = true,
        /** 服务端 tier_labels（档位文案单一真相源，UI 禁止自造五档文案）。 */
        val labels: List<TraitTierLabel> = emptyList(),
        /** 全量行（服务端原序，UI 侧展示前按票数降序 + 搜索过滤）。 */
        val rows: List<TraitRatingRow> = emptyList(),
        val error: String? = null,
        val search: String = "",
        /** 改票在途的特性行（防重复提交，按钮组禁用）。 */
        val votingTrait: String? = null,
        /** B4-4 评级板视角（社区/我的）。 */
        val mode: TraitRatingBoard.RatingBoardMode = TraitRatingBoard.RatingBoardMode.COMMUNITY,
        /** 一致性校验疑似评反对（B4-4，仅 MINE 视角渲染）。 */
        val suspectPairs: List<TraitRatingBoard.SuspectPair> = emptyList(),
        /** 代表精灵 → form uid（详情抽屉「查看图鉴」跳转；未命中不出该行）。 */
        val repFormUidByTrait: Map<String, String> = emptyMap(),
        /** B4-4 2b 分享：选择模式与已选集（仅 MINE 视角，子集分享恒按我的评级分档）。 */
        val selectMode: Boolean = false,
        val selectedNames: Set<String> = emptySet(),
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    private val _events = MutableSharedFlow<TraitRatingEvent>(extraBufferCapacity = 1)
    val events: SharedFlow<TraitRatingEvent> = _events.asSharedFlow()

    /** 当前是否已登录（改票按钮组禁用与登录提示行用；同步读本地会话）。 */
    fun isLoggedIn(): Boolean = authRepository.isLoggedIn()

    /** 拉全量评级列表（进入子 Tab 首次触发；失败置 error 供重试）。 */
    fun load() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                val list = traitQuizRepository.listRatings(token)

                // 2026-11-05 P0 加载编排：列表先发布（骨架仅到网络返回为止）——
                // 原实现把本地种子库逐行 findFormIdByName 串行解析 + 矛盾校验扣在
                // isLoading 里，弱网/大表时骨架久挂；现二阶段后台补齐（渐进增强，
                // 补齐前仅「查看图鉴」跳转行缺席，不影响评级主流程）。
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    labels = list.tierLabels,
                    rows = list.ratings,
                )
                Log.i("LoyShowdown", "[TraitRatingViewModel] 评级列表加载完成: ${list.ratings.size} 行")

                // 第二阶段（B4-4）：全量形态（矛盾校验）+ 代表精灵 → form uid（详情跳图鉴）。
                // 2026-11-05 实机修正：259 行逐行 FFI 反查若留在主线程协程会把重组饿死
                //（实机走查实测：内容已发布但骨架帧冻结 ~20s 不重绘）——整体移入
                // Dispatchers.Default（CPU/FFI 密集专用池），主线程只做最终状态合并。
                val (suspectPairs, repUids) = withContext(Dispatchers.Default) {
                    val forms = runCatching {
                        petRepository.initialize()
                        petRepository.getAllPets()
                    }.getOrDefault(emptyList())
                    val uids = HashMap<String, String>()
                    for (row in list.ratings) {
                        val rep = row.representativePet ?: continue
                        val uid = runCatching {
                            petRepository.findFormIdByName(rep.petName, rep.formName)
                        }.getOrNull()
                        if (uid != null) uids[row.traitName] = uid
                    }
                    TraitRatingBoard.computeSuspectPairs(list.ratings, forms) to uids
                }
                _uiState.value = _uiState.value.copy(
                    suspectPairs = suspectPairs,
                    repFormUidByTrait = repUids,
                )
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[TraitRatingViewModel] 评级列表加载失败: ${e.message}")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    /** 切换评级板视角（社区/我的，B4-4）。 */
    fun setMode(mode: TraitRatingBoard.RatingBoardMode) {
        _uiState.value = _uiState.value.copy(mode = mode)
    }

    /** 进入/退出分享选择模式（B4-4 2b，仅 MINE 视角；退出清空已选）。 */
    fun setSelectMode(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(selectMode = enabled, selectedNames = emptySet())
    }

    /** 勾选/取消一个已评瓦片（选择模式内）。 */
    fun toggleSelect(name: String) {
        _uiState.update { it.copy(selectedNames = it.selectedNames.toggle(name)) }
    }

    /** 已选特性名清单（生成分享图入参）。 */
    fun selectedNamesList(): List<String> = _uiState.value.selectedNames.toList()

    private fun Set<String>.toggle(name: String): Set<String> =
        if (name in this) this - name else this + name

    /** 搜索词变更（匹配特性名 / 描述纯文本，UI 直接回显）。 */
    fun onSearch(query: String) {
        _uiState.value = _uiState.value.copy(search = query)
    }

    /**
     * 改票（需登录；未登录直接失败事件，按钮组在 UI 层已禁用，此处为兜底）。
     * 成功：以服务端返回就地更新该行（my_tier/distribution/total_votes/consensus_tier）。
     */
    fun vote(row: TraitRatingRow, tier: Int) {
        val state = _uiState.value
        if (state.votingTrait != null) return
        if (!authRepository.isLoggedIn()) {
            viewModelScope.launch { _events.emit(TraitRatingEvent.Failed) }
            return
        }
        viewModelScope.launch {
            _uiState.value = state.copy(votingTrait = row.traitName)
            try {
                val token = authRepository.getAccessTokenValue() ?: throw Exception("未登录")
                val result = traitQuizRepository.putRating(row.traitName, tier, token)
                _uiState.value = _uiState.value.copy(votingTrait = null).let { s ->
                    s.copy(
                        rows = s.rows.map { r ->
                            if (r.traitName == result.traitName) {
                                r.copy(
                                    myTier = result.myTier,
                                    resultsHidden = result.resultsHidden,
                                    distribution = result.distribution,
                                    totalVotes = result.totalVotes,
                                    consensusTier = result.consensusTier,
                                    // B4-4 契约补齐：改票后就地刷新共识分/置信度（此前漏解析须重拉列表）。
                                    consensusScore = result.consensusScore ?: r.consensusScore,
                                    confidence = result.confidence ?: r.confidence,
                                )
                            } else {
                                r
                            }
                        },
                    )
                }
                _events.emit(TraitRatingEvent.Saved)
                // 首评奖励即时批量结算（ADR-130 口径④；顺带修既有滞留账——此前列表
                // 直评的首评 pending 奖励无人结算）。幂等，改票/复评不发语义在服务端。
                traitQuizRepository.flashSettle(token)
                Log.i("LoyShowdown", "[TraitRatingViewModel] 改票成功: ${row.traitName} → $tier")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[TraitRatingViewModel] 改票失败: ${e.message}")
                _uiState.value = _uiState.value.copy(votingTrait = null)
                _events.emit(TraitRatingEvent.Failed)
            }
        }
    }

    /** 消费登录提示等一次性状态（预留，当前无）。 */
    companion object {
        /**
         * 官方描述 → 纯文本（搜索匹配用；展示走 TermRichText 富渲染）。
         *
         * ADR-121 起委托共享实现 [TermMarkupText.strip]：与 Web `stripTermMarkup` 逐字一致
         * （`<[^>]*>` 全剥），且覆盖 `<span …>` 等样式标记——原局部正则只认两种成对形态。
         */
        fun stripTermMarkup(description: String): String = TermMarkupText.strip(description)
    }
}
