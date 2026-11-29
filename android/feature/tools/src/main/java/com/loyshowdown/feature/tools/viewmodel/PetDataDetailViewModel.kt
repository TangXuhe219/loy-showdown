package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.MatchupWinrateMerger
import com.loyshowdown.core.data.model.PetBuildEntry
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetUsageEntry
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.data.model.AnalyticsTierCalculator
import com.loyshowdown.core.data.model.getDoubleOrNull
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.parseEntries
import com.loyshowdown.core.data.repository.AnalyticsRepository
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 精灵数据详情 ViewModel —— 使用数据 + 梯度徽章 + 常见队友 + 热门阵容（对齐 Flutter PetDataDetailPage）。
 *
 * 实际实现效果（2026-08-22 复刻）：
 * - 使用数据：GET /analytics/pets 中按精灵名匹配的单条（使用次数/胜率/胜场负场）
 * - 梯度徽章：全量使用率列表经 [findPetTier] 百分位划分（T0/T1/T2/T3，对齐 Flutter calculatePetTiers）
 * - 常见队友：GET /analytics/teams（limit=0 全量）过滤含该精灵的阵容，统计其他精灵共现频率 Top5
 * - 热门阵容：全量阵容中含该精灵的列表，按使用次数降序 Top10
 * - 精灵图鉴：PetRepository 全量 PetForm（热门阵容/队友头像点击 → 精灵名反查 formUid 导航）
 * - 对位胜率：GET /analytics/matchups（petName + 当前赛季，对阵 ≥3 次计入），空列表 → UI 空态
 * - 统计逻辑与 Flutter _countTeammates / 热门阵容筛选一致（本地从全量阵容计算）
 * - 数据公开；加载失败降级为空列表不崩溃
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class PetDataDetailViewModel @Inject constructor(
    private val analyticsRepository: AnalyticsRepository,
    private val petRepository: PetRepository,
) : ViewModel() {

    /** 常见队友条目（精灵名 + 共现次数）。 */
    data class TeammateEntry(
        val petName: String,
        val coCount: Int,
    )

    /** 对位胜率条目（GET /analytics/matchups 单条，对齐 Flutter MatchupEntry）。 */
    data class MatchupEntry(
        val opponentName: String,
        val winCount: Int,
        val lossCount: Int,
        val totalMatches: Int,
        val winRate: Double,
        /**
         * 在线对局口径胜率（0-1，null = 无在线样本；分组小字「在线X%」用）。
         * 旧版服务端缺该字段 → null（向后兼容，对齐 Flutter fromJson 默认值）。
         */
        val onlineWinRate: Double? = null,
        /**
         * 上传对局（战斗助手/手动）口径胜率（0-1，null = 无上传样本；分组小字「助手X%」用）。
         */
        val uploadedWinRate: Double? = null,
        /** ADR-176 修订：玩家口径（本侧 vs 对方）+ 展示闸；合并行置 null/不足。 */
        val winRatePlayer: Double? = null,
        val uniqueDecidedUsers: Int = 0,
        val winRateDecided: Int = 0,
        val winRateSufficient: Boolean? = null,
    ) {
        val effectiveWinRate: Double
            get() = winRatePlayer ?: winRate

        val winRateDisplay: String
            get() = if (winRateSufficient == false) "—" else "%.1f%%".format(effectiveWinRate * 100)
    }

    data class UiState(
        val isLoading: Boolean = true,
        /**
         * B4-8 时间上下文（对齐 Web PetDataDetailPage range/season URL 入参）：
         * range ∈ season/7d/30d（TimeRange 契约同 Web api/analytics.ts）；seasonId null =
         * 服务端活跃赛季。梯度趋势粒度随 range（7d/30d=日桶、season=周桶，服务端出桶）。
         */
        val timeRange: String = "season",
        val usage: PetUsageEntry? = null,
        /** 梯度等级（"T0"/"T1"/"T2"/"T3"，null = 数据不足，对齐 Flutter _findTierLevel）。 */
        val petTier: String? = null,
        /** 梯度变化序列（ADR-133 P6，赛季周点；空 = 加载失败/无数据不渲染）。 */
        val tierPoints: List<AnalyticsTierCalculator.TierPoint> = emptyList(),
        val teammates: List<TeammateEntry> = emptyList(),
        val hotTeams: List<TeamCompositionEntry> = emptyList(),
        /** 对位胜率（对阵 ≥3 次才计入，服务端 min_samples 过滤；空列表 = 样本不足空态）。 */
        val matchups: List<MatchupEntry> = emptyList(),
        /** 主流配装（GET /analytics/pet-builds，携带率 + 玩家口径胜率；DBT-STATS-009）。 */
        val builds: List<PetBuildEntry> = emptyList(),
        /** 赛季总对局数（使用率占比计算：usageCount / totalMatches，对齐 Flutter AnalyticsOverview）。 */
        val totalMatches: Int = 0,
        /** 全量精灵图鉴（队友/阵容精灵名 → formUid 导航反查）。 */
        val allPets: List<PetForm> = emptyList(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    companion object {
        /**
         * /analytics/pets|teams 请求条数上限（Rust battle-server 钳制 [1,200]，
         * 200 = 服务端可返回最大条数；见 loadData 临时债登记）。
         */
        private const val ANALYTICS_LIMIT_MAX = 200

        /** 对位胜率拉取条数（服务端钳 [1,100]；合并前取上限，减少合并后截断影响） */
        private const val MATCHUPS_FETCH_LIMIT = 100

        /** 对位胜率展示下限（合并后总场次；= 原服务端 min_samples 语义，阈值后置） */
        private const val MATCHUPS_MIN_SAMPLES = 3

        /** 对位胜率展示上限（合并后胜率降序取前 N；与改造前服务端 limit 展示量一致） */
        private const val MATCHUPS_DISPLAY_LIMIT = 50
    }

    /** 已加载的精灵名（幂等防重）。 */
    private var loadedPetName: String? = null

    /** 已加载的时间范围（B4-8：幂等键含 range，切换范围强制重拉）。 */
    private var loadedRange: String? = null

    /**
     * 加载精灵数据（petName 来自 PetForm，与 analytics 按名匹配）。
     * B4-8：range/seasonId 透传（对齐 Web URL 入参 range/season 契约）。
     */
    fun loadData(petName: String, range: String = "season", seasonId: Int? = null) {
        if (loadedPetName == petName && loadedRange == range && !_uiState.value.isLoading) return
        loadedPetName = petName
        loadedRange = range
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true, timeRange = range)
            try {
                // 赛季总对局数（使用率占比，对齐 Flutter AnalyticsOverview.totalMatches）
                val totalMatches = try {
                    analyticsRepository.getOverview(seasonId = seasonId, timeRange = range)
                        .getIntOr("total_matches", 0)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 总览加载失败，占比降级 0: $e")
                    0
                }

                // 精灵使用数据（全量拉取后按名匹配；同时保留全量列表用于梯度计算，
                // 对齐 Flutter petUsageProvider + calculatePetTiers）。
                // [临时债 DBT-ANDROID-analytics-limit]：Rust battle-server 的 limit 钳制
                // [1,200]，不支持 Dart 生产服务端 limit=0 全量语义；200 = 服务端上限，
                // 真全量需服务端放开后收敛。影响：榜单 201+ 精灵的梯度/使用数据缺失。
                val usageList = try {
                    val resp = analyticsRepository.getPetAnalytics(
                        seasonId = seasonId,
                        limit = ANALYTICS_LIMIT_MAX,
                        timeRange = range,
                    )
                    parseEntries(resp) { PetUsageEntry.fromJson(it) }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 使用数据加载失败: $e")
                    emptyList()
                }
                val usage = usageList.firstOrNull { it.petName == petName }
                val petTier = findPetTier(usageList, petName)

                // 梯度变化序列（ADR-133 P6）：桶粒度随 range（7d/30d=日、season=周，服务端出桶）；
                // 失败留空（图表不渲染，不猜）。B4-8 注：range 入参透传（对齐 Web 同名逻辑）。
                val tierPoints = try {
                    val resp = analyticsRepository.getTierSeries(seasonId = seasonId ?: 0, timeRange = range)
                    val buckets = resp.getAsJsonArray("buckets")?.mapNotNull { b ->
                        if (!b.isJsonObject) return@mapNotNull null
                        val o = b.asJsonObject
                        val bucket = o.get("bucket")?.takeIf { it.isJsonPrimitive }?.asString
                            ?: return@mapNotNull null
                        val entries = o.getAsJsonArray("entries")?.mapNotNull { e ->
                            if (e.isJsonObject) PetUsageEntry.fromJson(e.asJsonObject) else null
                        } ?: emptyList()
                        bucket to entries
                    } ?: emptyList()
                    AnalyticsTierCalculator.tierSeries(buckets, petName)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 梯度序列加载失败: $e")
                    emptyList()
                }

                // 精灵图鉴（队友/阵容头像点击 → 精灵名反查 formUid 导航，对齐 Flutter petListProvider）。
                val allPets = try {
                    petRepository.initialize()
                    petRepository.getAllPets()
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 精灵图鉴加载失败: $e")
                    emptyList()
                }

                // 全量热门阵容（limit=服务端上限，对齐 Flutter 阵容梯度百分位语义，
                // 临时债同 [临时债 DBT-ANDROID-analytics-limit]）
                val allTeams = try {
                    val resp = analyticsRepository.getTeamAnalytics(
                        seasonId = seasonId,
                        limit = ANALYTICS_LIMIT_MAX,
                        timeRange = range,
                    )
                    parseEntries(resp) { TeamCompositionEntry.fromJson(it) }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 阵容数据加载失败: $e")
                    emptyList()
                }

                // 过滤包含该精灵的阵容
                val formationsContainingPet = allTeams.filter { team ->
                    team.petNames.any { it == petName }
                }

                // 常见队友（共现频率 Top5，对齐 Flutter _countTeammates）
                val teammates = _countTeammates(formationsContainingPet, petName)

                // 热门阵容（含该精灵，按使用次数降序 Top10）
                val hotTeams = formationsContainingPet
                    .sortedByDescending { it.usageCount }
                    .take(10)

                // 对位胜率（GET /analytics/matchups，petName + 当前赛季；合并后 ≥3 次才计入，
                // 空列表 → UI 显示「样本不足」空态，对齐 Flutter _MatchupSection 空态渲染）。
                //
                // 展示口径（2026-09-21 · 用户裁决「低阶物种并入链最高阶」，对齐 Web core/matchupWinrate.ts）：
                // ① 主体侧：查看低阶物种时改查链最高阶（实测非最高阶多为萌化退化所致）；
                // ② 对手侧：低阶对手名并入其链最高阶并计数相加；
                // ③ 阈值后置：服务端 min_samples 作用于合并前单名计数 ⇒ 以 minSamples=1 拉取，
                //    合并后再按 3 场过滤（否则被并入的低阶行会被提前丢弃，合并结果静默偏小）。
                // 分组小字字段（在线/助手口径）旧版服务端可缺省 → null；合并行一律置空
                //（率值不可相加，UI 回退对阵次数）。
                val matchups = try {
                    val chainIndex = MatchupWinrateMerger.chainFinalNameIndex(allPets)
                    val queryName = MatchupWinrateMerger.queryNameFor(chainIndex, petName)
                    val resp = analyticsRepository.getMatchups(
                        petName = queryName,
                        seasonId = seasonId,
                        limit = MATCHUPS_FETCH_LIMIT,
                        minSamples = 1,
                        order = "desc",
                    )
                    val entries = resp.getAsJsonArray("entries")
                    val raw = buildList {
                        entries.forEach { el ->
                            val o = el.asJsonObject
                            val win = o.getIntOr("win_count", 0)
                            val loss = o.getIntOr("loss_count", 0)
                            val total = o.getIntOr("total_matches", win + loss)
                            add(
                                MatchupWinrateMerger.Entry(
                                    opponentName = o.get("opponent_name")?.asString.orEmpty(),
                                    winCount = win,
                                    lossCount = loss,
                                    totalMatches = total,
                                    winRate = o.get("win_rate")?.asDouble ?: 0.0,
                                    onlineWinRate = o.getDoubleOrNull("online_win_rate"),
                                    uploadedWinRate = o.getDoubleOrNull("uploaded_win_rate"),
                                    // ADR-176 修订：玩家口径（旧服务端缺字段 → null 保持既有行为）。
                                    winRatePlayer = o.getDoubleOrNull("win_rate_player"),
                                    uniqueDecidedUsers = o.getIntOr("unique_decided_users", 0),
                                    winRateDecided = o.getIntOr("win_rate_decided", win + loss),
                                    winRateSufficient = runCatching {
                                        o.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                                    }.getOrNull(),
                                )
                            )
                        }
                    }
                    MatchupWinrateMerger
                        .merge(raw, chainIndex, minSamples = MATCHUPS_MIN_SAMPLES, limit = MATCHUPS_DISPLAY_LIMIT)
                        .map { e ->
                            MatchupEntry(
                                opponentName = e.opponentName,
                                winCount = e.winCount,
                                lossCount = e.lossCount,
                                totalMatches = e.totalMatches,
                                winRate = e.winRate,
                                onlineWinRate = e.onlineWinRate,
                                uploadedWinRate = e.uploadedWinRate,
                                winRatePlayer = e.winRatePlayer,
                                uniqueDecidedUsers = e.uniqueDecidedUsers,
                                winRateDecided = e.winRateDecided,
                                winRateSufficient = e.winRateSufficient,
                            )
                        }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 对位胜率加载失败: $e")
                    emptyList()
                }

                // 主流配装（GET /analytics/pet-builds，DBT-STATS-009 配装胜率面）。
                // 查询名同对位口径（低阶物种并入链最高阶——数据键=链最终名）；配装无合并逻辑。
                val builds = try {
                    val buildChainIndex = MatchupWinrateMerger.chainFinalNameIndex(allPets)
                    val buildQueryName = MatchupWinrateMerger.queryNameFor(buildChainIndex, petName)
                    parseEntries(analyticsRepository.getPetBuilds(petName = buildQueryName)) {
                        PetBuildEntry.fromJson(it)
                    }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDataDetailVM] 主流配装加载失败: $e")
                    emptyList()
                }

                _uiState.value = UiState(
                    isLoading = false,
                    timeRange = range,
                    usage = usage,
                    petTier = petTier,
                    tierPoints = tierPoints,
                    teammates = teammates,
                    hotTeams = hotTeams,
                    matchups = matchups,
                    builds = builds,
                    totalMatches = totalMatches,
                    allPets = allPets,
                )
                Log.i("LoyShowdown", "[PetDataDetailVM] 加载完成: usage=${usage != null}, 梯度=$petTier, 队友=${teammates.size}, 阵容=${hotTeams.size}, 对位=${matchups.size}, 配装=${builds.size}")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PetDataDetailVM] 加载失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    /** 统计常见队友（对齐 Flutter _countTeammates：同队出现频率最高的精灵）。 */
    private fun _countTeammates(
        formations: List<TeamCompositionEntry>,
        targetPetName: String,
    ): List<TeammateEntry> {
        val coCounts = mutableMapOf<String, Int>()
        formations.forEach { team ->
            team.petNames
                .filter { it != targetPetName }
                .forEach { name -> coCounts[name] = (coCounts[name] ?: 0) + 1 }
        }
        return coCounts.entries
            .sortedByDescending { it.value }
            .take(5)
            .map { TeammateEntry(petName = it.key, coCount = it.value) }
    }
}

/**
 * 计算单只精灵的梯度等级（2026-09-16 起委托共享计算器 [AnalyticsTierCalculator.calculatePetTiers]，
 * 消除与 DataHub 梯度视图的重复实现，对齐 Flutter pet_tier_calculator.dart）。
 *
 * 未找到或列表为空 → null（UI 显示「数据不足」，对齐 Flutter _findTierLevel）。
 */
private fun findPetTier(
    pets: List<PetUsageEntry>,
    petName: String,
): String? =
    AnalyticsTierCalculator.calculatePetTiers(pets)
        .firstOrNull { group -> group.pets.any { it.petName == petName } }
        ?.tier?.label
