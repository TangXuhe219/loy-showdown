package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.PetUsageEntry
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.data.model.LineupSkeletonEntry
import com.loyshowdown.core.data.model.TeamVariantGrouping
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import com.loyshowdown.core.data.model.getDoubleOr
import com.loyshowdown.core.data.model.getBooleanOr
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrEmpty
import com.loyshowdown.core.data.model.parseEntries
import com.loyshowdown.core.data.repository.AnalyticsRepository
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 数据 Hub ViewModel —— 精灵使用率/胜率 + 热门阵容（对齐 Flutter data_hub_provider）。
 *
 * 实际实现效果（2026-09-16 重构，对齐 Flutter data_hub_page 时间筛选/梯度子视图）：
 * - 时间筛选：赛季（可选历史赛季）/ 7 天 / 1 个月（两 Tab 共用，对齐 dataHubFilterProvider；
 *   非赛季模式 seasonId 置空，服务端按 created_at 过滤）
 * - 精灵数据：GET /analytics/pets → entries（limit=服务端上限 200，见临时债登记）
 * - 阵容数据：GET /analytics/teams → entries（limit=服务端上限 200，梯度百分位需全量）
 * - 总览：GET /analytics/overview → total_matches（使用率占比分母，对齐 analyticsOverviewProvider）
 * - 赛季：GET /analytics/seasons → {"entries":[...]}（2026-09-16 修正响应键，原读 "seasons" 恒空）
 * - 数据公开（对齐 Flutter：端点公开，未登录可浏览）
 * - 失败降级：pets/teams/overview 加载失败各自降级为空列表/0，不互相阻塞；
 *   切换筛选时保留旧列表 + isRefreshing（对齐 Flutter 刷新保留旧数据避免闪烁）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-019（降级显式登记）
 */
@HiltViewModel
class DataHubViewModel @Inject constructor(
    private val analyticsRepository: AnalyticsRepository,
    private val petRepository: PetRepository,
) : ViewModel() {

    /**
     * 时间筛选（对齐 Flutter DataTimeRange：赛季 / 7 天 / 1 个月）。
     * [api] 为服务端 time_range 参数值。
     */
    enum class TimeRange(val label: String, val api: String) {
        Season("赛季", "season"),
        Days7("7天", "7d"),
        Days30("1个月", "30d"),
    }

    /** 赛季条目（GET /analytics/seasons 单条精简，id/name/is_active 供选择器用）。 */
    /** 对位胜率条目（/analytics/matchups 出参投影，ADR-060 v1.9）。 */
    data class MatchupEntryUi(
        val opponentName: String,
        val totalMatches: Int,
        val winRate: Double,
        /** ADR-176 修订：玩家口径（本侧 vs 对方）与展示闸。 */
        val winRatePlayer: Double? = null,
        val winRateSufficient: Boolean? = null,
        val winRateDecided: Int = 0,
    ) {
        val effectiveWinRate: Double
            get() = winRatePlayer ?: winRate

        val winRateDisplay: String
            get() = if (winRateSufficient == false) "—" else "%.1f%%".format(effectiveWinRate * 100)
    }

    data class SeasonEntry(
        val id: Int,
        val name: String,
        val isActive: Boolean,
    )

    /** ADR-305：技能使用面条目（/analytics/skill-usage；口径 = 出现局数、仅我方）。 */
    data class SkillUsageUi(
        /** 协议 `f2` 原值（聚合键；名字读取时解析，未命中 name=null）。 */
        val skillId: String,
        /** 技能名；null = 未识别（DBT-PROTO-019，原 id 可审计，不猜）。 */
        val name: String?,
        /** 类别：`skill` = 技能 / `trait` = 特性·被动（`f11` 混两空间，2xxxxx 段为 trait）。 */
        val kind: String? = null,
        val battles: Int,
        val uniqueUsers: Int,
        val pickRate: Double?,
        val winRatePlayer: Double?,
        val winRateSufficient: Boolean,
    )

    /** ADR-305：性格分布条目（/analytics/pet-config 的 natures）。 */
    data class PetNatureUi(
        val formUid: String,
        val petName: String?,
        val nature: String,
        val battles: Int,
        val uniqueUsers: Int,
    )

    /** ADR-305：技能携带面条目（/analytics/pet-config 的 carriedSkills；≠ 使用面）。 */
    data class CarriedSkillUi(
        val formUid: String,
        val petName: String?,
        val skillId: String,
        val skillName: String?,
        val battles: Int,
        val uniqueUsers: Int,
    )

    data class UiState(
        val isLoading: Boolean = true,
        /** 切换时间筛选/赛季后的重载中（保留旧列表，对齐 Flutter isRefreshing）。 */
        val isRefreshing: Boolean = false,
        val seasons: List<SeasonEntry> = emptyList(),
        /** 当前筛选（两 Tab 共用，对齐 dataHubFilterProvider）。 */
        val timeRange: TimeRange = TimeRange.Season,
        /** 选中的历史赛季 id；null = 当前赛季（赛季模式下传 null 由服务端取活跃赛季）。 */
        val seasonId: Int? = null,
        val pets: List<PetUsageEntry> = emptyList(),
        val teams: List<TeamCompositionEntry> = emptyList(),
        /** B24（ADR-233）：含随机位阵容骨架（与 teams 并列的第二口径；无数据 = 空）。 */
        val skeletons: List<LineupSkeletonEntry> = emptyList(),
        /**
         * 阵容数据集：ADR-305 AD-1/AD-2（2026-11-07）起**恒 `pvp_frames`**（真实对局）——
         * 公开面主口径统一，切换 pill 与状态已删除（自报 `uploaded` 撤出公开页）。
         * `resonance_magic_name` 在真实对局口径恒 null ⇒ 魔法 pill 不显示属预期，勿补假数据。
         */
        val teamDataset: String = "pvp_frames",
        /** 赛季/时间范围内总对局数（使用率占比分母，对齐 Flutter totalMatches）。 */
        val totalMatches: Int = 0,
        /**
         * ADR-176：精灵使用率样本是否充分（活跃账号 ≥10 且计入场次 ≥30）。
         * false 时列表不展示排名与百分比（显示「样本不足」说明），与 Web 同口径。
         */
        val petSampleSufficient: Boolean = false,
        /** ADR-176：玩家口径活跃账号数（样本说明用）。 */
        val petActiveUsers: Int = 0,
        /**
         * ADR-241：阵容榜数据集级样本闸（活跃账号 ≥10 且计入场次 ≥30）。
         * false ⇒ 阵容「胜率&使用率」列表不排名次（渲染「—」），与精灵表 [petSampleSufficient] 同口径。
         */
        val teamSampleSufficient: Boolean = false,
        /** ADR-241：阵容榜活跃账号数（样本说明用）。 */
        val teamActiveUsers: Int = 0,
        /**
         * ADR-303 D2：数据窗口元数据（服务端随 pets/teams/matchups 回传）——
         * 数据来源信息条呈现「范围 ~ ~ · 共 N 局 · M 名活跃玩家」。
         * null = 旧服务端/无界窗口（信息条如实不出，L1-019）。
         */
        val windowSince: String? = null,
        val windowUntil: String? = null,
        val countedGames: Int? = null,
        /** ADR-303 D4：固定部分聚合后的阵容卡（全固定 + 随机变体合并；排序=聚合 usage 降序）。 */
        val teamGroups: List<TeamVariantGrouping.Group> = emptyList(),
        /**
         * 精灵名 → formUid 反查表（梯度/表格行点击跳精灵数据详情 `pet_data/{petId}`，
         * 对齐 Flutter 按名查 petListProvider；同形态名取首个 = 对齐 firstOrNull 口径）。
         */
        val petIdByName: Map<String, String> = emptyMap(),
        // ── 对位胜率子 Tab（ADR-060 v1.9 meta 天敌榜查询形态）──
        /** 当前查询精灵名（null = 未选择，进入子 Tab 时由 UI 触发选使用率首位）。 */
        val matchupPet: String? = null,
        val matchupEntries: List<MatchupEntryUi> = emptyList(),
        val matchupLoading: Boolean = false,
        val matchupFailed: Boolean = false,
        /**
         * 精灵榜分区加载失败（2026-11-05 P0 诚实错误态）：true 时该分区显示
         * 「加载失败 + 重试」，与「暂无数据」空态严格区分（L1-019 禁止失败伪装空态；
         * 原实现 error 恒 null，失败降级空列表被误读为无数据）。
         */
        val petsFailed: Boolean = false,
        /** 阵容榜分区加载失败（同上口径）。 */
        val teamsFailed: Boolean = false,
        // ── ADR-305：技能主 Tab（使用面 + 配置面；真实对局口径，两面不可相加）──
        /** 技能使用面条目（出现局数排序；空 = 无真实对局样本）。 */
        val skillUsage: List<SkillUsageUi> = emptyList(),
        /** 技能榜计入局数（页脚披露）。 */
        val skillCountedGames: Int = 0,
        /** 技能榜活跃账号数（使用率分母）。 */
        val skillActiveUsers: Int = 0,
        /** 技能榜样本闸（false ⇒ 不展示百分比，与其余榜同口径）。 */
        val skillSampleSufficient: Boolean = false,
        /** 未识别技能名条目数（映射覆盖披露，DBT-PROTO-019）。 */
        val skillUnresolved: Int = 0,
        /** 我方性格分布（`myTeamConfig` 未上报 ⇒ 空 = 诚实空态）。 */
        val petNatures: List<PetNatureUi> = emptyList(),
        /** 我方技能携带面（带了什么 ≠ 用过什么）。 */
        val petCarriedSkills: List<CarriedSkillUi> = emptyList(),
        /** 配置面计入局数（页脚披露）。 */
        val configCountedGames: Int = 0,
        /** 配置面活跃账号数。 */
        val configActiveUsers: Int = 0,
        /** 技能/配置分区加载失败（诚实错误态，与空态区分）。 */
        val skillsFailed: Boolean = false,
        /** 整页错误：仅各主榜全失败时置位（部分失败保留可用分区）。 */
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init { loadData() }

    /** 切换对位查询精灵并拉取（同精灵幂等）。 */
    fun selectMatchupPet(petName: String) {
        if (_uiState.value.matchupPet == petName && _uiState.value.matchupEntries.isNotEmpty()) return
        _uiState.value = _uiState.value.copy(matchupPet = petName, matchupLoading = true, matchupFailed = false)
        loadMatchups(petName)
    }

    /**
     * 拉取对位胜率矩阵（ADR-060 v1.9）：/analytics/matchups?pet_name=X
     * minSamples=5（服务端滤薄样本）；默认「天敌优先」= 胜率升序（X 打谁最输）。
     * 失败 → matchupFailed（UI 显示失败态，不污染榜单数据）。
     */
    private fun loadMatchups(petName: String) {
        viewModelScope.launch {
            try {
                // ADR-303 D2：对位随数据页时间轴（此前恒赛季窗口，客户端传参未接线）。
                val o = analyticsRepository.getMatchups(
                    petName,
                    seasonId = _uiState.value.seasonId,
                    limit = 200,
                    minSamples = 5,
                    timeRange = _uiState.value.timeRange.api,
                )
                val entries = o.getAsJsonArrayOrNull("entries")
                    ?.mapNotNull { el ->
                        if (el.isJsonObject) {
                            el.asJsonObject.let { so ->
                                MatchupEntryUi(
                                    opponentName = so.getStringOrEmpty("opponent_name"),
                                    totalMatches = so.getIntOr("total_matches", 0),
                                    winRate = so.getDoubleOr("win_rate", 0.0),
                                    winRatePlayer = runCatching {
                                        so.get("win_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                                    }.getOrNull(),
                                    winRateSufficient = runCatching {
                                        so.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                                    }.getOrNull(),
                                    winRateDecided = so.getIntOr(
                                        "win_rate_decided",
                                        so.getIntOr("win_count", 0) + so.getIntOr("loss_count", 0),
                                    ),
                                )
                            }
                        } else {
                            null
                        }
                    }
                    ?.sortedBy { it.effectiveWinRate }
                    .orEmpty()
                _uiState.value = _uiState.value.copy(matchupEntries = entries, matchupLoading = false)
            } catch (e: Exception) {
                Log.w("DataHubVM", "对位胜率拉取失败: $petName", e)
                _uiState.value = _uiState.value.copy(matchupLoading = false, matchupFailed = true)
            }
        }
    }

    /**
     * ADR-303 D2：`/analytics/teams` 响应的口径元信息（含窗口起止与计入局数）。
     * 取代原先的 Triple（新增字段全部带缺省，旧服务端自然为 null/0）。
     */
    private data class TeamResponseBundle(
        val entries: List<TeamCompositionEntry>,
        val sampleSufficient: Boolean,
        val activeUsers: Int,
        val windowSince: String?,
        val windowUntil: String?,
        val countedGames: Int?,
    )

    /** 切换时间范围（非赛季模式清空 seasonId，对齐 dataHubFilterProvider.setTimeRange）。 */
    fun setTimeRange(range: TimeRange) {
        if (_uiState.value.timeRange == range) return
        Log.d("LoyShowdown", "[DataHubVM] 时间筛选切换: $range")
        _uiState.value = _uiState.value.copy(
            timeRange = range,
            seasonId = if (range == TimeRange.Season) _uiState.value.seasonId else null,
        )
        loadData()
    }

    /** 切换历史赛季（赛季模式生效；null = 当前赛季）。 */
    fun setSeasonId(seasonId: Int?) {
        if (_uiState.value.seasonId == seasonId) return
        Log.d("LoyShowdown", "[DataHubVM] 赛季切换: $seasonId")
        _uiState.value = _uiState.value.copy(seasonId = seasonId)
        loadData()
    }

    /** ADR-305 AD-2：数据集切换已退役（公开面恒真实对局，自报撤出公开页）。 */

    fun loadData() {
        val hasOldData = _uiState.value.pets.isNotEmpty() || _uiState.value.teams.isNotEmpty()
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isLoading = !hasOldData,
                isRefreshing = hasOldData,
                error = null,
            )
            val seasonId = _uiState.value.seasonId
            val timeRange = _uiState.value.timeRange.api
            val dataset = _uiState.value.teamDataset

            // 2026-11-05 P0 加载编排：五段数据源并行拉取（launch 接收方即 CoroutineScope，
            // async 直接挂子任务）——原串行 await 最坏 4×15s 超时 ≈ 60s 骨架/刷新；
            // 现整页就绪时间 = 最慢单段（≈15s 上限），且各段独立 Result 互不吞并。
            // 赛季列表（时间筛选栏赛季选择器数据源；响应键 = "entries"，2026-09-16 修正；
            // 仅选择器数据源，失败静默降级空列表可接受）
            val seasonsRes = async {
                runCatching {
                    analyticsRepository.getSeasons()
                        .getAsJsonArrayOrNull("entries")
                        ?.mapNotNull { el ->
                            if (el.isJsonObject) {
                                el.asJsonObject.let { o ->
                                    SeasonEntry(
                                        id = o.getIntOr("id", 0),
                                        name = o.getStringOrEmpty("name"),
                                        isActive = o.getBooleanOr("is_active", false),
                                    )
                                }
                            } else {
                                null
                            }
                        }
                        ?.filter { it.id > 0 }
                        .orEmpty()
                }
            }

            // 精灵使用率（对齐 Flutter petUsageProvider：按服务端返回序）
            // [临时债 DBT-ANDROID-analytics-limit]：Rust battle-server limit 钳制 [1,200]，
            // 200 = 服务端上限；真全量需服务端支持后收敛（影响榜单 201+ 精灵缺失）。
            // ADR-176：同时读口径元信息（玩家口径 + 样本闸），供列表决定是否展示排名/百分比。
            // 失败 → petsFailed（分区错误态），不再伪装「暂无数据」。
            val petsRes = async {
                runCatching {
                    val resp = analyticsRepository.getPetAnalytics(
                        seasonId = seasonId,
                        limit = ANALYTICS_LIMIT_MAX,
                        timeRange = timeRange,
                    )
                    Triple(
                        parseEntries(resp) { PetUsageEntry.fromJson(it) },
                        resp.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean == true,
                        resp.get("active_users")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                    )
                }
            }

            // 热门阵容（阵容梯度百分位需全量；limit=服务端上限 200，临时债同上）。
            // 失败 → teamsFailed（分区错误态）。
            val teamsRes = async {
                runCatching {
                    val resp = analyticsRepository.getTeamAnalytics(
                        seasonId = seasonId,
                        limit = ANALYTICS_LIMIT_MAX,
                        timeRange = timeRange,
                        dataset = dataset,
                        // B31（ADR-251 D3）：阵容行弹层要 source_lineups / has_public_source；
                        // 不传则恒空 ⇒ 弹层永远显隐私占位（静默错，L1-019）。广场同参。
                        includeSources = true,
                    )
                    // ADR-241：顶层口径元信息（名次接闸 + 样本说明）；旧服务端缺字段按不充分处理。
                    // B24（ADR-233）：同响应的 skeletons（含随机位骨架；旧服务端无字段 = 空）。
                    // ADR-303 D2：同时取窗口起止与计入局数（数据来源信息条）。
                    TeamResponseBundle(
                        entries = parseEntries(resp) { TeamCompositionEntry.fromJson(it) },
                        sampleSufficient = resp.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean == true,
                        activeUsers = resp.get("active_users")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                        windowSince = resp.get("window_since")?.takeIf { !it.isJsonNull }?.asString,
                        windowUntil = resp.get("window_until")?.takeIf { !it.isJsonNull }?.asString,
                        countedGames = resp.get("counted_games")?.takeIf { !it.isJsonNull }?.asInt,
                    ) to resp.getAsJsonArrayOrNull("skeletons")
                        ?.mapNotNull { el ->
                            el.takeIf { it.isJsonObject }?.asJsonObject?.let { LineupSkeletonEntry.fromJson(it) }
                        }
                        .orEmpty()
                }
            }

            // 总对局数（使用率占比分母，对齐 Flutter analyticsOverviewProvider；失败降级 0）
            val overviewRes = async {
                runCatching {
                    analyticsRepository.getOverview(seasonId = seasonId, timeRange = timeRange)
                        .getIntOr("total_matches", 0)
                }
            }

            // ADR-305：技能使用面（出现局数；`name=null` 保留原 id，不猜名）。
            // 失败 → skillsFailed（诚实错误态，不伪装空态）。
            val skillUsageRes = async {
                runCatching {
                    val resp = analyticsRepository.getSkillUsage(
                        seasonId = seasonId,
                        limit = 0, // 全量（服务端钳制 1..=1000）
                        timeRange = timeRange,
                    )
                    SkillUsageFetch(
                        entries = parseEntries(resp) { o ->
                            SkillUsageUi(
                                skillId = o.getStringOrEmpty("skillId"),
                                name = o.get("name")?.takeIf { !it.isJsonNull }?.asString,
                                kind = o.get("kind")?.takeIf { !it.isJsonNull }?.asString,
                                battles = o.getIntOr("battles", 0),
                                uniqueUsers = o.getIntOr("uniqueUsers", 0),
                                pickRate = o.get("pickRate")?.takeIf { !it.isJsonNull }?.asDouble,
                                winRatePlayer = o.get("winRatePlayer")?.takeIf { !it.isJsonNull }?.asDouble,
                                winRateSufficient = o.getBooleanOr("winRateSufficient", false),
                            )
                        },
                        sufficient = resp.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean == true,
                        countedGames = resp.get("countedGames")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                        activeUsers = resp.get("activeUsers")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                        unresolved = resp.get("unresolvedEntries")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                    )
                }
            }

            // ADR-305：我方配置分布（性格 + 携带面；无客户端上报 ⇒ 两数组皆空 = 诚实空态）。
            val petConfigRes = async {
                runCatching {
                    val resp = analyticsRepository.getPetConfig(
                        seasonId = seasonId,
                        limit = 0,
                        timeRange = timeRange,
                    )
                    PetConfigFetch(
                        natures = parseArray(resp, "natures") { o ->
                            PetNatureUi(
                                formUid = o.getStringOrEmpty("formUid"),
                                petName = o.get("petName")?.takeIf { !it.isJsonNull }?.asString,
                                nature = o.getStringOrEmpty("nature"),
                                battles = o.getIntOr("battles", 0),
                                uniqueUsers = o.getIntOr("uniqueUsers", 0),
                            )
                        },
                        carriedSkills = parseArray(resp, "carriedSkills") { o ->
                            CarriedSkillUi(
                                formUid = o.getStringOrEmpty("formUid"),
                                petName = o.get("petName")?.takeIf { !it.isJsonNull }?.asString,
                                skillId = o.getStringOrEmpty("skillId"),
                                skillName = o.get("skillName")?.takeIf { !it.isJsonNull }?.asString,
                                battles = o.getIntOr("battles", 0),
                                uniqueUsers = o.getIntOr("uniqueUsers", 0),
                            )
                        },
                        countedGames = resp.get("countedGames")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                        activeUsers = resp.get("activeUsers")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                    )
                }
            }

            // 精灵名 → formUid 反查表（行点击跳详情；本地种子库，失败降级空表 = 行不可点）
            val petIdRes = async {
                runCatching {
                    petRepository.initialize()
                    val map = HashMap<String, String>()
                    for (p in petRepository.getAllPets()) {
                        if (!map.containsKey(p.petName)) map[p.petName] = p.id
                    }
                    map
                }
            }

            // ── 汇总（等全部段结束；失败段按分区语义降级，不再互相牵连）──
            val seasons = seasonsRes.await().getOrElse {
                Log.w("LoyShowdown", "[DataHubVM] 赛季加载失败，降级空列表", it)
                emptyList()
            }
            val petsResult = petsRes.await().getOrNull()
                .also { if (it == null) Log.w("LoyShowdown", "[DataHubVM] 精灵数据加载失败（分区错误态）") }
            val teamsResult = teamsRes.await().getOrNull()
                .also { if (it == null) Log.w("LoyShowdown", "[DataHubVM] 阵容数据加载失败（分区错误态）") }
            val petsFailed = petsResult == null
            val teamsFailed = teamsResult == null
            val pets = petsResult?.first ?: emptyList()
            val petSampleSufficient = petsResult?.second ?: false
            val petActiveUsers = petsResult?.third ?: 0
            val teams = teamsResult?.first?.entries ?: emptyList()
            val teamSampleSufficient = teamsResult?.first?.sampleSufficient ?: false
            val teamActiveUsers = teamsResult?.first?.activeUsers ?: 0
            val skeletons = teamsResult?.second ?: emptyList()
            // ADR-303 D2：窗口元数据（pets 响应兜底，缺失时用 teams；全缺 = null 不出条）。
            val windowSince = teamsResult?.first?.windowSince
            val windowUntil = teamsResult?.first?.windowUntil
            val countedGames = teamsResult?.first?.countedGames
            // ADR-303 D4：固定部分聚合（全固定 + 随机变体合并成一张卡，纯函数）。
            val teamGroups = TeamVariantGrouping.group(teams, skeletons)
            val totalMatches = overviewRes.await().getOrElse {
                Log.w("LoyShowdown", "[DataHubVM] 总览加载失败，占比降级 0", it)
                0
            }
            val petIdByName = petIdRes.await().getOrElse {
                Log.w("LoyShowdown", "[DataHubVM] 精灵图鉴加载失败，行点击降级不可跳", it)
                emptyMap()
            }
            val skillFetch = skillUsageRes.await().getOrNull()
                .also { if (it == null) Log.w("LoyShowdown", "[DataHubVM] 技能使用面加载失败（分区错误态）") }
            val configFetch = petConfigRes.await().getOrNull()
                .also { if (it == null) Log.w("LoyShowdown", "[DataHubVM] 我方配置面加载失败（分区错误态）") }
            val skillsFailed = skillFetch == null || configFetch == null

            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isRefreshing = false,
                seasons = seasons,
                pets = pets,
                teams = teams,
                skeletons = skeletons,
                totalMatches = totalMatches,
                petSampleSufficient = petSampleSufficient,
                petActiveUsers = petActiveUsers,
                teamSampleSufficient = teamSampleSufficient,
                teamActiveUsers = teamActiveUsers,
                windowSince = windowSince,
                windowUntil = windowUntil,
                countedGames = countedGames,
                teamGroups = teamGroups,
                petIdByName = petIdByName,
                skillUsage = skillFetch?.entries ?: emptyList(),
                skillCountedGames = skillFetch?.countedGames ?: 0,
                skillActiveUsers = skillFetch?.activeUsers ?: 0,
                skillSampleSufficient = skillFetch?.sufficient ?: false,
                skillUnresolved = skillFetch?.unresolved ?: 0,
                petNatures = configFetch?.natures ?: emptyList(),
                petCarriedSkills = configFetch?.carriedSkills ?: emptyList(),
                configCountedGames = configFetch?.countedGames ?: 0,
                configActiveUsers = configFetch?.activeUsers ?: 0,
                // 诚实错误态（L1-019）：分区失败标分区旗标（UI 显「加载失败 + 重试」）；
                // 各主榜全失败才置整页 error。
                petsFailed = petsFailed,
                teamsFailed = teamsFailed,
                skillsFailed = skillsFailed,
                error = if (petsFailed && teamsFailed && skillsFailed)
                    "数据服务暂不可用，请检查网络后重试" else null,
            )
            Log.i(
                "LoyShowdown",
                "[DataHubVM] 加载完成: seasons=${seasons.size}, pets=${pets.size}, teams=${teams.size}, " +
                    "skills=${skillFetch?.entries?.size ?: 0}, configNatures=${configFetch?.natures?.size ?: 0}, " +
                    "totalMatches=$totalMatches, petsFailed=$petsFailed, teamsFailed=$teamsFailed, " +
                    "skillsFailed=$skillsFailed",
            )
        }
    }

    /** 技能使用面抓取结果（一次请求的列表 + 元信息打包，避免嵌套 Triple）。 */
    private data class SkillUsageFetch(
        val entries: List<SkillUsageUi>,
        val sufficient: Boolean,
        val countedGames: Int,
        val activeUsers: Int,
        val unresolved: Int,
    )

    /** 我方配置面抓取结果。 */
    private data class PetConfigFetch(
        val natures: List<PetNatureUi>,
        val carriedSkills: List<CarriedSkillUi>,
        val countedGames: Int,
        val activeUsers: Int,
    )

    /** 非 `entries` 键的列表解析（pet-config 的 `natures` / `carriedSkills`）。 */
    private inline fun <T> parseArray(
        json: com.google.gson.JsonObject,
        key: String,
        crossinline fromJson: (com.google.gson.JsonObject) -> T,
    ): List<T> =
        json.getAsJsonArrayOrNull(key)
            ?.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
            .orEmpty()

    companion object {
        /**
         * /analytics/pets|teams 请求条数上限（Rust battle-server 钳制 [1,200]，
         * 200 = 服务端可返回最大条数；见 loadData 临时债登记）。
         */
        private const val ANALYTICS_LIMIT_MAX = 200
    }
}
