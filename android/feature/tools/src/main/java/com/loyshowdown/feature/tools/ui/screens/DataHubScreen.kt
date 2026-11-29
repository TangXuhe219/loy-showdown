package com.loyshowdown.feature.tools.ui.screens

import com.loyshowdown.core.data.model.TeamVariantGrouping
import android.content.Intent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.TextButton
import androidx.compose.ui.platform.LocalContext
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.PetDisplayName
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.AnalyticsTierCalculator
import com.loyshowdown.core.data.model.LineupSkeletonEntry
import com.loyshowdown.core.data.model.PetUsageEntry
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.data.model.TierLevel
import com.loyshowdown.core.data.model.gameUnitTypeToElementName
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.TypeIconWithLabel
import com.loyshowdown.core.ui.components.FilterDropdown
import com.loyshowdown.core.ui.components.PetAvatarKey
import com.loyshowdown.core.ui.components.PetAvatarRow
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.matchupSections
import com.loyshowdown.feature.tools.ui.components.MatchupUiState
import com.loyshowdown.feature.tools.viewmodel.DataHubViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SourceLineupsSheet
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 数据 Hub —— 精灵使用率/胜率 + 热门阵容（对齐 Flutter data_hub_page，2026-09-16 重构）。
 *
 * UI 结构（对齐 Flutter Phase C/D）：
 * - 主 Tab：精灵 / 阵容
 * - 精灵子 Tab：梯度 / 胜率&使用率 / 综合评价（评价子 Tab 无时间维度，不显示筛选栏）
 * - 阵容子 Tab：梯度 / 胜率&使用率
 * - 时间筛选栏（两 Tab 共用）：赛季 / 7天 / 1个月 SegmentedButton + 赛季选择器
 *   （赛季模式才显示，对齐 Flutter _TimeFilterBar）
 * - 梯度视图：T0-T3 分组（徽标 + 数量 + 横向滚动精灵项），精灵综合评分 =
 *   胜率×0.5 + 归一化使用率×0.5；阵容 = 平滑胜率×0.65 + 归一化使用率×0.35
 *   （[AnalyticsTierCalculator]，样本 <3 的阵容标「样本不足」）
 * - 胜率&使用率：表头排名/精灵/胜率/使用率，胜率与使用率列头可点击排序
 *   （同列切换方向 / 换列默认降序，对齐 Flutter _toggleSort）；使用率展示
 *   服务端加权值（0.8 对战 + 0.2 分享），缺字段回退对战口径 usageCount/totalMatches
 * - 行点击 → 精灵数据详情（pet_data/{petId}，精灵名反查 formUid）
 * - 下拉刷新（对齐 Flutter RefreshIndicator：重载当前筛选数据）
 *
 * ✅ 符合 L1-003（UI 零业务：梯度/排序均为展示层纯派生）、L1-006（数据驱动）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DataHubScreen(
    navController: NavController,
    viewModel: DataHubViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 主 Tab（精灵/阵容）+ 子 Tab（各自主 Tab 内独立状态，对齐 Flutter DefaultTabController）。
    // 2026-10-27：特性评级已抽为独立页（route=trait_rating），本页不再承载第 5 子 Tab
    // （ADR-201 D3「一功能一入口」；独立页也不再触发 analytics 后台加载）。
    var mainTab by remember { mutableIntStateOf(0) }
    var petSubTab by remember { mutableIntStateOf(0) }
    var teamSubTab by remember { mutableIntStateOf(0) }
    // ADR-305：技能主 Tab 子页（0=使用面 / 1=配置面；两面语义不同不可相加）。
    var skillSubTab by remember { mutableIntStateOf(0) }

    // 排序状态（胜率&使用率子 Tab；对齐 Flutter _sortColumn/_sortOrder：默认使用率列降序）。
    var sortColumn by remember { mutableIntStateOf(SORT_USAGE) }
    var sortAscending by remember { mutableStateOf(false) }

    // ADR-241：阵容榜低频分组展开态（null = 跟随默认：主列表为空时自动展开）。
    var teamLowFreqExpanded by remember { mutableStateOf<Boolean?>(null) }

    // B31（ADR-251 D4，2026-11-02）：阵容行点击 → 来源阵容 / 隐私占位弹层（与广场共用
    // `core/ui` SourceLineupsSheet）。null = 未展开。
    var sourceSheetEntry by remember { mutableStateOf<TeamCompositionEntry?>(null) }
    // ADR-303 D4：第二层变体弹层（一张卡内按随机构成分行；null = 未展开）。
    var variantSheetGroup by remember { mutableStateOf<TeamVariantGrouping.Group?>(null) }

    // 赛季选择器下拉展开态。
    var seasonExpanded by remember { mutableStateOf(false) }

    // 内容滚动状态（回到顶部浮球与内容共用）。
    val listState = rememberLazyListState()

    // 行点击 → 精灵数据详情（精灵名反查 formUid；未命中不跳转，对齐 Flutter 数据不一致容错）。
    val onClickPet: (String) -> Unit = { name ->
        uiState.petIdByName[name]?.let { petId ->
            navController.navigate("pet_data/$petId")
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_data_hub" },
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_data_hub" },
                title = { Text("数据") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 主 Tab：精灵 / 阵容（对齐 Flutter HarmonyTabBar）──
            TabRow(
                selectedTabIndex = mainTab,
                containerColor = MaterialTheme.colorScheme.surface,
                contentColor = LoyThemeColors.Primary,
            ) {
                Tab(
                    selected = mainTab == 0,
                    onClick = { mainTab = 0 },
                    text = { Text("精灵") },
                    selectedContentColor = LoyThemeColors.Primary,
                    unselectedContentColor = LoyThemeColors.TextSecondary,
                )
                Tab(
                    selected = mainTab == 1,
                    onClick = { mainTab = 1 },
                    text = { Text("阵容") },
                    selectedContentColor = LoyThemeColors.Primary,
                    unselectedContentColor = LoyThemeColors.TextSecondary,
                )
                Tab(
                    selected = mainTab == 2,
                    onClick = { mainTab = 2 },
                    text = { Text("技能") },
                    selectedContentColor = LoyThemeColors.Primary,
                    unselectedContentColor = LoyThemeColors.TextSecondary,
                )
            }

            // ── 子 Tab（精灵：梯度/胜率&使用率/对位/综合评价/社区评级；阵容：梯度/胜率&使用率）──
            val subTabLabels = when (mainTab) {
                // 社区评级标签走 strings（ADR-075 i18n 键 data_hub_subtab_trait_rating，与 Web 语义对齐）。
                // 培养参考已于 2026-10-14 迁至精灵图鉴详情-配置 Tab（TrainingReferenceSection）。
                0 -> PET_SUB_TABS
                1 -> TEAM_SUB_TABS
                else -> SKILL_SUB_TABS
            }
            val subTabIndex = when (mainTab) {
                0 -> petSubTab
                1 -> teamSubTab
                else -> skillSubTab
            }
            val onSubTabChange: (Int) -> Unit = { index ->
                when (mainTab) {
                    0 -> petSubTab = index
                    1 -> teamSubTab = index
                    else -> skillSubTab = index
                }
            }
            // 子 Tab 栏（可横向滚动，对齐 Flutter HarmonyTabBar isScrollable）。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surface)
                    .horizontalScroll(rememberScrollState()),
            ) {
                subTabLabels.forEachIndexed { index, label ->
                    val selected = subTabIndex == index
                    Column(
                        modifier = Modifier.clickable { onSubTabChange(index) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                        ) {
                            Text(
                                text = label,
                                fontSize = Tokens.Text.TitleSmallSize,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                            )
                        }
                        // 选中下划线（2dp 主色；未选中透明占位防跳动）。
                        Box(
                            modifier = Modifier
                                .width(32.dp)
                                .height(2.dp)
                                .background(if (selected) LoyThemeColors.Primary else Color.Transparent),
                        )
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = LoyThemeColors.Divider)

            // ── 时间筛选栏（评价 / 社区评级子 Tab 无时间维度不显示，对齐 Flutter evaluation 前置分支）──
            val isTimeFilterHidden = mainTab == 0 && subTabIndex >= 3
            if (!isTimeFilterHidden) {
                TimeFilterBar(
                    timeRange = uiState.timeRange,
                    seasons = uiState.seasons,
                    selectedSeasonId = uiState.seasonId,
                    seasonExpanded = seasonExpanded,
                    onSeasonExpandedChange = { seasonExpanded = it },
                    onTimeRangeChange = viewModel::setTimeRange,
                    onSeasonChange = viewModel::setSeasonId,
                )
            }

            // ── 口径说明（ADR-305 AD-1/AD-2 2026-11-07：公开面主口径统一为真实对局，
            //     dataset 切换 pill 已删除；自报 uploaded 撤出公开页，仅保留静态说明）──
            if (mainTab == 1) {
                CaliberNoteRow(text = "数据源：真实对局 · 玩家口径")
            }
            if (mainTab == 2) {
                // ADR-305：使用面 ≠ 携带面（两面口径各自说明，禁相加）。
                CaliberNoteRow(
                    text = if (skillSubTab == 0) {
                        "数据源：真实对局 · 口径：出现局数（仅我方）"
                    } else {
                        "数据源：真实对局 · 口径：性格与技能携带面（仅我方）"
                    } + if (uiState.skillUnresolved > 0) " · ${uiState.skillUnresolved} 个技能名未识别" else "",
                )
            }

            // ── 内容区 ──
            val isEvaluationTab = mainTab == 0 && subTabIndex == 3
            when {
                uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                uiState.error != null && uiState.pets.isEmpty() && uiState.teams.isEmpty() ->
                    EmptyState(
                        icon = Icons.Outlined.BarChart,
                        title = "加载失败",
                        subtitle = uiState.error,
                        actionLabel = "重试",
                        onAction = viewModel::loadData,
                        modifier = Modifier.fillMaxSize(),
                    )

                else -> PullToRefreshBox(
                    isRefreshing = uiState.isRefreshing,
                    onRefresh = viewModel::loadData,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    when {
                        // 综合评价子 Tab：本地离线评价数据，独立整屏（Android 为独立路由，
                        // 与 Flutter EvaluationRankingView 内嵌为等价入口形态）。
                        isEvaluationTab -> EvaluationEntryCard(onClick = { navController.navigate("evaluation") })
                        else -> {
                            val pets = uiState.pets
                            val teams = uiState.teams
                            // ADR-060 v1.9：进入对位子 Tab 自动选使用率首位精灵（仅一次，防重入）
                            LaunchedEffect(mainTab, subTabIndex, pets.isNotEmpty()) {
                                if (mainTab == 0 && subTabIndex == 2 && uiState.matchupPet == null && pets.isNotEmpty()) {
                                    viewModel.selectMatchupPet(pets.first().petName)
                                }
                            }
                            when {
                                // 分区错误态（2026-11-05 P0 诚实错误态）：失败与空态严格区分
                                // （L1-019），失败给重试入口；空态仅在请求成功且无数据时显示。
                                mainTab == 0 && pets.isEmpty() && uiState.petsFailed -> EmptyState(
                                    icon = Icons.Outlined.BarChart,
                                    title = "精灵数据加载失败",
                                    subtitle = "网络不可用或服务暂不可达，请重试",
                                    actionLabel = "重试",
                                    onAction = viewModel::loadData,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                mainTab == 1 && teams.isEmpty() && uiState.teamsFailed -> EmptyState(
                                    icon = Icons.Outlined.BarChart,
                                    title = "阵容数据加载失败",
                                    subtitle = "网络不可用或服务暂不可达，请重试",
                                    actionLabel = "重试",
                                    onAction = viewModel::loadData,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                mainTab == 0 && pets.isEmpty() -> EmptyView("暂无精灵数据")
                                mainTab == 1 && teams.isEmpty() -> EmptyView("暂无阵容数据")
                                mainTab == 2 && uiState.skillsFailed -> EmptyState(
                                    icon = Icons.Outlined.BarChart,
                                    title = "技能数据加载失败",
                                    subtitle = "网络不可用或服务暂不可达，请重试",
                                    actionLabel = "重试",
                                    onAction = viewModel::loadData,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                else -> LazyColumn(
                                    state = listState,
                                    modifier = Modifier.fillMaxSize(),
                                    contentPadding = PaddingValues(vertical = Tokens.Spacing.Sm),
                                ) {
                                    if (mainTab == 0) {
                                        when (subTabIndex) {
                                            0 -> petTierSections(pets, onClickPet)
                                            2 -> matchupSections(
                                                state = MatchupUiState(
                                                    petNames = pets.map { it.petName },
                                                    selectedPet = uiState.matchupPet,
                                                    entries = uiState.matchupEntries.map {
                                                        com.loyshowdown.feature.tools.ui.components.MatchupRow(
                                                            it.opponentName,
                                                            it.totalMatches,
                                                            it.winRate,
                                                            it.winRatePlayer,
                                                            it.winRateSufficient,
                                                        )
                                                    },
                                                    loading = uiState.matchupLoading,
                                                    failed = uiState.matchupFailed,
                                                ),
                                                onSelectPet = viewModel::selectMatchupPet,
                                            )
                                            else -> petWinRateUsageSections(
                                                pets = pets,
                                                totalMatches = uiState.totalMatches,
                                                sampleSufficient = uiState.petSampleSufficient,
                                                activeUsers = uiState.petActiveUsers,
                                                sortColumn = sortColumn,
                                                sortAscending = sortAscending,
                                                onToggleSort = { column ->
                                                    if (sortColumn == column) {
                                                        sortAscending = !sortAscending
                                                    } else {
                                                        sortColumn = column
                                                        sortAscending = false
                                                    }
                                                },
                                                onClickPet = onClickPet,
                                            )
                                        }
                                    } else if (mainTab == 2) {
                                        // ADR-305：技能使用面 / 我方配置分布。
                                        when (subTabIndex) {
                                            0 -> skillUsageSections(
                                                entries = uiState.skillUsage,
                                                sampleSufficient = uiState.skillSampleSufficient,
                                                activeUsers = uiState.skillActiveUsers,
                                                countedGames = uiState.skillCountedGames,
                                            )
                                            else -> petConfigSections(
                                                natures = uiState.petNatures,
                                                carriedSkills = uiState.petCarriedSkills,
                                                countedGames = uiState.configCountedGames,
                                                activeUsers = uiState.configActiveUsers,
                                            )
                                        }
                                    } else {
                                        when (subTabIndex) {
                                            0 -> teamTierSections(teams, onTeamClick = { sourceSheetEntry = it })
                                            // ADR-303 D4：固定部分相同的随机变体合并成一张卡；
                                            // 点卡进第二层变体（骨架区已并入卡内，不再单列）。
                                            else -> teamGroupedSections(
                                                groups = uiState.teamGroups,
                                                sampleSufficient = uiState.teamSampleSufficient,
                                                activeUsers = uiState.teamActiveUsers,
                                                lowFreqExpanded = teamLowFreqExpanded,
                                                onToggleLowFreq = { teamLowFreqExpanded = it },
                                                onGroupClick = { group ->
                                                    if (group.randomVariants.isNotEmpty()) {
                                                        variantSheetGroup = group
                                                    } else {
                                                        group.fixed?.let { sourceSheetEntry = it }
                                                    }
                                                },
                                            )
                                        }
                                    }
                                    // ADR-303 D2：数据来源信息条（窗口范围 + 局数 + 活跃玩家 + 分享）。
                                    // 字段全缺（旧服务端/无界窗口）时组件内部不出条（L1-019）。
                                    item(key = "data_provenance") {
                                        DataProvenanceBar(
                                            windowSince = uiState.windowSince,
                                            windowUntil = uiState.windowUntil,
                                            countedGames = uiState.countedGames,
                                            activeUsers = if (mainTab == 0) uiState.petActiveUsers else uiState.teamActiveUsers,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // B31（ADR-251 D3/D4）：来源阵容 / 隐私占位弹层——与广场共用 core/ui 同一实现。
    // 有公开来源 → 跳广场详情；无 → 单张不可点占位卡（没人公开过就不呈现完整配置）。
    // ADR-303 D4：第二层变体弹层（点卡内有随机变体时打开；行点击进第三层来源）。
    variantSheetGroup?.let { group ->
        TeamVariantsSheet(
            group = group,
            onDismiss = { variantSheetGroup = null },
            onOpenVariant = { variantEntry ->
                variantSheetGroup = null
                sourceSheetEntry = variantEntry
            },
        )
    }
    sourceSheetEntry?.let { entry ->
        SourceLineupsSheet(
            entry = entry,
            onDismiss = { sourceSheetEntry = null },
            onOpenLineup = { id ->
                sourceSheetEntry = null
                navController.navigate("plaza_lineup/$id")
            },
        )
    }
}

// ── 子 Tab 标签（对齐 Flutter PetDataTab / _FormationSubTab） ──
// 精灵 Tab 第 5 项「社区评级」（ADR-075）不在此表：文案走 strings（data_hub_subtab_trait_rating），
// 于 DataHubScreen 内拼接为第 5 项（index 4，无时间筛选维度，与综合评价同口径）。
private val PET_SUB_TABS = listOf("梯度", "胜率&使用率", "对位", "综合评价")
private val TEAM_SUB_TABS = listOf("梯度", "胜率&使用率")
/** ADR-305：技能主 Tab 子页（使用面 = 用过什么 / 配置面 = 带了什么）。 */
private val SKILL_SUB_TABS = listOf("使用", "配置")

/** 排序列标识（胜率&使用率子 Tab；对齐 Flutter _SortColumn）。 */
private const val SORT_WIN_RATE = 0
private const val SORT_USAGE = 1

// ── 口径说明行（ADR-305 AD-2：数据集切换 pill 已删，静默说明当前口径）──
@Composable
private fun CaliberNoteRow(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

// ── 时间筛选栏（对齐 Flutter _TimeFilterBar：SegmentedButton + 赛季选择器） ──

@Composable
private fun TimeFilterBar(
    timeRange: DataHubViewModel.TimeRange,
    seasons: List<DataHubViewModel.SeasonEntry>,
    selectedSeasonId: Int?,
    seasonExpanded: Boolean,
    onSeasonExpandedChange: (Boolean) -> Unit,
    onTimeRangeChange: (DataHubViewModel.TimeRange) -> Unit,
    onSeasonChange: (Int?) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        // 时间范围三段选择（赛季 / 7天 / 1个月）。
        SingleChoiceSegmentedButtonRow(modifier = Modifier.weight(1f)) {
            DataHubViewModel.TimeRange.entries.forEachIndexed { index, range ->
                SegmentedButton(
                    selected = timeRange == range,
                    onClick = { onTimeRangeChange(range) },
                    shape = SegmentedButtonDefaults.itemShape(index = index, count = DataHubViewModel.TimeRange.entries.size),
                    label = { Text(range.label, fontSize = Tokens.Text.CaptionSize) },
                )
            }
        }
        // 赛季选择器（仅赛季模式显示，对齐 Flutter _SeasonSelector）。
        if (timeRange == DataHubViewModel.TimeRange.Season) {
            val selectedLabel = selectedSeasonId?.let { id ->
                seasons.firstOrNull { it.id == id }?.name
            } ?: "当前赛季"
            FilterDropdown(
                label = "赛季",
                selectedLabel = selectedLabel,
                expanded = seasonExpanded,
                onExpandedChange = onSeasonExpandedChange,
                // 「当前赛季」选项传 null（服务端取活跃赛季），对齐 Flutter PopupMenuItem(value: null)。
                options = listOf<Pair<Int?, String>>(null to "当前赛季") +
                    seasons.map { it.id to it.name },
                onSelect = onSeasonChange,
            )
        }
    }
}

// ── 精灵梯度视图（对齐 Flutter _TierListView：T0-T3 分组 + 横向滚动精灵项） ──

private fun androidx.compose.foundation.lazy.LazyListScope.petTierSections(
    pets: List<PetUsageEntry>,
    onClickPet: (String) -> Unit,
) {
    val tiers = AnalyticsTierCalculator.calculatePetTiers(pets)
    if (tiers.isEmpty()) {
        item { EmptyView("暂无数据") }
        return
    }
    for (group in tiers) {
        // 梯度标题行：徽标 + 「N 只精灵」。
        item(key = "pet_tier_${group.tier.label}_header") {
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TierBadge(tier = group.tier, textSize = 14.sp)
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "${group.pets.size} 只精灵",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        // 横向滚动精灵项（56dp 宽：48dp 头像 + 名称；点击 → 精灵数据详情）。
        item(key = "pet_tier_${group.tier.label}_row") {
            LazyRow(
                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Lg),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                items(group.pets) { pet ->
                    TierPetItem(pet = pet, onClickPet = onClickPet)
                }
            }
        }
    }
}

/** 梯度列表单个精灵项（56dp 宽：48dp 头像 + 名称，点击 → 精灵数据详情，对齐 Flutter _TierPetItem）。 */
@Composable
private fun TierPetItem(pet: PetUsageEntry, onClickPet: (String) -> Unit) {
    Column(
        modifier = Modifier
            .width(56.dp)
            .clickable { onClickPet(pet.petName) },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PetSpriteImage(
            pinyin = PetAssetMap.getPinyin(pet.petName),
            petName = pet.petName,
            size = 48.dp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = pet.displayName,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}

// ── 精灵胜率&使用率视图（可排序表格，对齐 Flutter _WinRateUsageView） ──

private fun androidx.compose.foundation.lazy.LazyListScope.petWinRateUsageSections(
    pets: List<PetUsageEntry>,
    totalMatches: Int,
    sampleSufficient: Boolean,
    activeUsers: Int,
    sortColumn: Int,
    sortAscending: Boolean,
    onToggleSort: (Int) -> Unit,
    onClickPet: (String) -> Unit,
) {
    // 排序（对齐 Flutter _sortedPets：胜率列按 winRate；使用率列按加权使用率，
    // 缺字段回退对战口径 usageCount/totalMatches）。
    // ADR-246 D6：只有玩家口径参与使用率名次；weighted/count 是不同量纲，固定排末尾。
    // 方向在组内单独比较（不能整表 reversed——否则回退行会被翻到最前）。
    val sorted = pets.sortedWith(
        compareBy<PetUsageEntry> {
            if (sortColumn == SORT_USAGE && usageCaliber(it) != UsageCaliber.PLAYER) 1 else 0
        }.thenComparator { a, b ->
            val av = petSortKey(a, totalMatches, sortColumn)
            val bv = petSortKey(b, totalMatches, sortColumn)
            if (sortAscending) av.compareTo(bv) else bv.compareTo(av)
        },
    )

    // ADR-176：样本不足时明确告知并隐藏排名/百分比（与 Web 同口径）。
    if (!sampleSufficient) {
        item(key = "pet_usage_sample_note") {
            Text(
                text = "样本不足（$activeUsers 名活跃玩家）：暂不展示排名与百分比",
                fontSize = Tokens.Text.LabelMediumSize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(LoyThemeColors.SurfaceSecondary)
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            )
        }
    }

    // 表头（胜率/使用率列可点击排序）。
    item(key = "pet_usage_header") {
        // drawBehind 绘制期非组合上下文，主题色在组合期先取（2026-09-25）
        val headerDivider = LoyThemeColors.Divider
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(LoyThemeColors.SurfaceSecondary)
                .drawBehind {
                    val stroke = 0.5.dp.toPx()
                    val y = size.height - stroke / 2f
                    drawLine(headerDivider, Offset(0f, y), Offset(size.width, y), stroke)
                }
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (sampleSufficient) {
                Text(
                    text = "排名",
                    fontSize = Tokens.Text.LabelMediumSize,
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.width(32.dp),
                )
            }
            Text(
                text = "精灵",
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.W600,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.weight(1f),
            )
            SortableHeader(
                label = "胜率",
                isActive = sortColumn == SORT_WIN_RATE,
                isAscending = sortAscending,
                onClick = { onToggleSort(SORT_WIN_RATE) },
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // ADR-246 D6：列内可能按行回退口径，不再用固定「*」声明单一加权口径，
            // 由图例行说明（见 usage_legend）。
            SortableHeader(
                label = "使用率",
                isActive = sortColumn == SORT_USAGE,
                isAscending = sortAscending,
                onClick = { onToggleSort(SORT_USAGE) },
            )
        }
    }
    item(key = "pet_usage_caliber_legend") {
        Text(
            text = "使用率：玩家口径（每账号 1 票）优先；样本不足的精灵显示曝光次数，不参与排名。",
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
        )
    }
    itemsIndexed(sorted) { index, pet ->
        PetUsageRow(
            rank = index + 1,
            entry = pet,
            // ADR-176：样本不足时不展示百分比（-1 → 渲染「—」）。
            usagePercent = if (sampleSufficient) displayUsageRate(pet, totalMatches) * 100 else -1.0,
            usageCaliber = usageCaliber(pet),
            showRank = sampleSufficient,
            onClick = { onClickPet(pet.petName) },
        )
    }
}

/** 展示用使用率（0-1）：ADR-176 玩家口径优先（每账号每窗口 1 票）；否则服务端加权值
 *  （0.8 对战 + 0.2 分享），缺字段回退对战口径（usageCount/totalMatches，对齐 Flutter）。 */
private fun displayUsageRate(pet: PetUsageEntry, totalMatches: Int): Double {
    val playerRate = pet.pickRatePlayer
    if (pet.sampleSufficient && playerRate != null) return playerRate
    val weighted = pet.weightedUsageRate
    if (weighted != null && weighted > 0) return weighted
    return if (totalMatches > 0) pet.usageCount.toDouble() / totalMatches else 0.0
}

/** ADR-246 D6：使用率单元格的实际口径（三种量纲禁止混排/混名次）。 */
private enum class UsageCaliber { PLAYER, WEIGHTED, COUNT }

private fun usageCaliber(pet: PetUsageEntry): UsageCaliber {
    if (pet.sampleSufficient && pet.pickRatePlayer != null) return UsageCaliber.PLAYER
    val weighted = pet.weightedUsageRate
    if (weighted != null && weighted > 0) return UsageCaliber.WEIGHTED
    return UsageCaliber.COUNT
}

/** 列表排序键（胜率列 = 玩家口径胜率；使用率列 = 实际显示值）。 */
private fun petSortKey(pet: PetUsageEntry, totalMatches: Int, sortColumn: Int): Double =
    if (sortColumn == SORT_WIN_RATE) pet.effectiveWinRate else displayUsageRate(pet, totalMatches)

/**
 * 精灵使用率行（对齐 Flutter _buildRow：排名 + 36dp 头像 + 名称（可点击）+ 胜率 +
 * 加权使用率；有分享样本时追加「含分享N」小字溯源加权来源）。
 */
@Composable
private fun PetUsageRow(
    rank: Int,
    entry: PetUsageEntry,
    usagePercent: Double,
    usageCaliber: UsageCaliber,
    showRank: Boolean,
    onClick: () -> Unit,
) {
    // drawBehind 绘制期非组合上下文，主题色在组合期先取（2026-09-25）
    val rowDivider = LoyThemeColors.Divider
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .drawBehind {
                val stroke = 0.5.dp.toPx()
                val y = size.height - stroke / 2f
                drawLine(
                    rowDivider.copy(alpha = 0.5f),
                    Offset(0f, y),
                    Offset(size.width, y),
                    stroke,
                )
            }
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 排名（前 3 品牌色加粗，对齐 Flutter）。ADR-176：样本不足时不展示名次。
        if (showRank) {
            Text(
                text = "$rank",
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = if (rank <= 3) FontWeight.Bold else FontWeight.Normal,
                color = if (rank <= 3) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                modifier = Modifier.width(32.dp),
            )
        }
        // 头像 + 名称（可点击 → 精灵数据详情）
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PetSpriteImage(
                pinyin = PetAssetMap.getPinyin(entry.petName),
                petName = entry.petName,
                size = 36.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = entry.displayName,
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        // 胜率（语义色：>55% 绿 / <45% 红 / 中间橙）
        Text(
            text = entry.winRateDisplay,
            fontSize = Tokens.Text.TitleSmallSize,
            fontWeight = FontWeight.W600,
            color = if (entry.winRateSufficient == false) LoyThemeColors.TextTertiary else winRateColor(entry.effectiveWinRate),
            textAlign = TextAlign.End,
            modifier = Modifier.width(56.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 使用率（玩家口径 / 加权口径 / 曝光次数）+ 口径小字；样本不足显示「—」。
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.width(64.dp)) {
            Text(
                text = if (usagePercent < 0) "—" else "${"%.1f".format(usagePercent)}%",
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextSecondary,
                textAlign = TextAlign.End,
            )
            // ADR-246 D6：回退口径必须标注（不与玩家口径混排/混名次）。
            if (usageCaliber == UsageCaliber.WEIGHTED) {
                Text(
                    text = "加权口径",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                    textAlign = TextAlign.End,
                )
            } else if (usageCaliber == UsageCaliber.COUNT) {
                Text(
                    text = "曝光次数",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                    textAlign = TextAlign.End,
                )
            }
            if (usageCaliber == UsageCaliber.WEIGHTED && entry.shareUsageCount > 0) {
                Text(
                    text = "含分享${entry.shareUsageCount}",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                    textAlign = TextAlign.End,
                )
            }
        }
    }
}

// ── 阵容梯度视图（对齐 Flutter _TeamTierListView：百分位区间 + 平滑胜率尾部文案） ──

private fun androidx.compose.foundation.lazy.LazyListScope.teamTierSections(
    teams: List<TeamCompositionEntry>,
    onTeamClick: (TeamCompositionEntry) -> Unit,
) {
    val tiers = AnalyticsTierCalculator.calculateTeamTiers(teams)
    if (tiers.isEmpty()) {
        item { EmptyView("暂无数据") }
        return
    }
    // 贝叶斯平滑先验（平滑胜率尾部文案用，对齐 Flutter teamTierPoolPrior）。
    val prior = AnalyticsTierCalculator.teamTierPoolPrior(teams)
    for (group in tiers) {
        // 组标题：徽标 + 区间说明 + 「N套」。
        item(key = "team_tier_${group.tier.label}_header") {
            Row(
                modifier = Modifier.padding(
                    start = Tokens.Spacing.Lg,
                    end = Tokens.Spacing.Lg,
                    top = Tokens.Spacing.Sm,
                    bottom = Tokens.Spacing.Xs,
                ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TierBadge(tier = group.tier, textSize = 11.sp)
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = percentileLabel(group.tier),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = "${group.teams.size}套",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        // 组内阵容行（按综合评分降序，含排名 + 平滑胜率尾部文案）。
        itemsIndexed(group.teams) { index, team ->
            TeamCompositionRow(
                rank = index + 1,
                entry = team,
                tier = group.tier,
                trailingText = smoothedTrailing(team, prior),
                onClick = { onTeamClick(team) },
            )
        }
    }
}

/** 百分位区间说明（对齐 Flutter _percentileLabel）。 */
private fun percentileLabel(tier: TierLevel): String = when (tier) {
    TierLevel.T0 -> "前 10%"
    TierLevel.T1 -> "10%-25%"
    TierLevel.T2 -> "25%-50%"
    TierLevel.T3 -> "50%-100%"
}

/** 平滑胜率尾部文案（含原始胜率对照，对齐 Flutter _smoothedTrailing）。 */
private fun smoothedTrailing(entry: TeamCompositionEntry, prior: Double): String {
    val smoothed = AnalyticsTierCalculator.smoothedTeamWinRate(entry, prior) * 100
    val raw = entry.effectiveWinRate * 100
    return "平滑${"%.1f".format(smoothed)}% 原${"%.1f".format(raw)}%"
}

// ── 阵容胜率&使用率视图（对齐 Flutter _TeamWinRateUsageList：梯度徽标 / 样本不足标记） ──

/**
 * ADR-241 两条展示闸（与 Web `TeamUsageList` 同口径）：
 * - **名次接闸**：数据集级样本不足 ⇒ 不排名次（渲染「—」），与精灵表 `showRank` 一致；
 * - **低频折叠**：使用次数 < [AnalyticsTierCalculator.TEAM_TIER_MIN_GAMES] 的行折进
 *   「低频阵容」分组（默认折叠；主列表为空时自动展开，避免看起来像无数据）。
 */
/**
 * ADR-305：技能使用面（出现局数 / 使用率 · 账号 / 胜率）。
 *
 * 口径纪律（与 Web `SkillUsageTable` 同源）：
 * - `battles` = 出现局数（每局每技能 1 次、仅上传者本侧）；
 * - `name == null` ⇒ 显示「未识别（id）」，**不猜名字**（DBT-PROTO-019）；
 * - 样本不足 ⇒ 不展示使用率百分比（沿用 `sampleSufficient` 闸，L1-019）。
 */
private fun androidx.compose.foundation.lazy.LazyListScope.skillUsageSections(
    entries: List<DataHubViewModel.SkillUsageUi>,
    sampleSufficient: Boolean,
    activeUsers: Int,
    countedGames: Int,
) {
    if (!sampleSufficient) {
        item(key = "skill_sample_note") {
            Text(
                text = "样本不足（$activeUsers 名活跃玩家）：暂不展示使用率百分比",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.Warning,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
            )
        }
    }
    itemsIndexed(entries, key = { _, e -> e.skillId }) { index, e ->
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "${index + 1}",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.width(28.dp),
            )
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = e.name ?: "未识别（${e.skillId}）",
                        fontSize = Tokens.Text.BodySize,
                        color = if (e.name == null) LoyThemeColors.TextSecondary else LoyThemeColors.TextPrimary,
                    )
                    if (e.name != null && e.kind == "trait") {
                        Text(
                            text = "特性",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier
                                .padding(start = Tokens.Spacing.Xs)
                                .background(LoyThemeColors.PrimarySoft, RoundedCornerShape(Tokens.Radius.Sm))
                                .padding(horizontal = Tokens.Spacing.Xs, vertical = 1.dp),
                        )
                    }
                }
                Text(
                    text = buildString {
                        append("出现 ${e.battles} 局")
                        if (sampleSufficient && e.pickRate != null) {
                            append(" · 使用率 ${"%.1f%%".format(e.pickRate * 100)}")
                        }
                        append(" · ${e.uniqueUsers} 账号")
                    },
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
    }
    item(key = "skill_footer") {
        Text(
            text = "共 $countedGames 局 / $activeUsers 名活跃账号 · 展示 ${entries.size} 条",
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        )
    }
}

/**
 * ADR-305：我方配置面（性格分布 + 技能携带面）。两面**不可相加**；
 * 无 `myTeamConfig` 上报 ⇒ 两区皆空 ⇒ 出「尚未收到配置上报」说明，
 * 避免把「管道未通」误报为「没人用」（L1-019）。
 */
private fun androidx.compose.foundation.lazy.LazyListScope.petConfigSections(
    natures: List<DataHubViewModel.PetNatureUi>,
    carriedSkills: List<DataHubViewModel.CarriedSkillUi>,
    countedGames: Int,
    activeUsers: Int,
) {
    if (natures.isEmpty() && carriedSkills.isEmpty()) {
        item(key = "config_empty") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xxl),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("🧩", fontSize = 32.sp)
                Text(
                    text = "尚未收到我方配置上报",
                    fontSize = Tokens.Text.BodySize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(top = Tokens.Spacing.Sm),
                )
                Text(
                    text = "配置统计来自客户端上报的队伍配置，更新到新版客户端后开始累积（非「无人使用」）",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                )
            }
        }
        return
    }
    item(key = "config_nature_header") {
        Text(
            text = "性格分布",
            fontSize = Tokens.Text.BodySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        )
    }
    if (natures.isEmpty()) {
        item(key = "config_nature_empty") {
            Text(
                text = "该分区暂无样本",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
            )
        }
    }
    itemsIndexed(natures, key = { _, n -> "${n.formUid}|${n.nature}" }) { _, n ->
        ConfigRow(
            title = n.petName ?: "未识别形态",
            subtitle = "${n.nature} · ${n.battles} 局 · ${n.uniqueUsers} 账号",
        )
    }
    item(key = "config_carried_header") {
        Text(
            text = "技能携带面",
            fontSize = Tokens.Text.BodySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        )
    }
    if (carriedSkills.isEmpty()) {
        item(key = "config_carried_empty") {
            Text(
                text = "该分区暂无样本",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
            )
        }
    }
    itemsIndexed(carriedSkills, key = { _, c -> "${c.formUid}|${c.skillId}" }) { _, c ->
        ConfigRow(
            title = c.petName ?: "未识别形态",
            subtitle = "${c.skillName ?: "未识别（${c.skillId}）"} · ${c.battles} 局 · ${c.uniqueUsers} 账号",
        )
    }
    item(key = "config_footer") {
        Text(
            text = "共 $countedGames 局 / $activeUsers 名活跃账号",
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        )
    }
}

/** 配置面单行（标题 + 副标题；两区共用，避免复制粘贴）。 */
@Composable
private fun ConfigRow(title: String, subtitle: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = title, fontSize = Tokens.Text.BodySize, color = LoyThemeColors.TextPrimary)
            Text(
                text = subtitle,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

/**
 * ADR-303 D4：分组阵容列表——固定部分相同的随机变体合并成一张卡（复用完整阵容卡形态）。
 *
 * 点击语义：卡内有随机变体 ⇒ 第二层变体弹层（按随机构成分行）；纯全固定卡 ⇒ 直达来源弹层。
 * 低频折叠沿用 `TEAM_TIER_MIN_GAMES`（按聚合使用次数）。卡面统计由纯函数
 * `TeamVariantGrouping` 提供（usage 求和 / 胜率按已判定局数加权）。
 */
private fun androidx.compose.foundation.lazy.LazyListScope.teamGroupedSections(
    groups: List<TeamVariantGrouping.Group>,
    sampleSufficient: Boolean,
    activeUsers: Int,
    lowFreqExpanded: Boolean?,
    onToggleLowFreq: (Boolean?) -> Unit,
    onGroupClick: (TeamVariantGrouping.Group) -> Unit,
) {
    val threshold = AnalyticsTierCalculator.TEAM_TIER_MIN_GAMES
    val main = groups.filter { it.usageCount >= threshold }
    val lowFreq = groups.filter { it.usageCount < threshold }
    val expanded = lowFreqExpanded ?: main.isEmpty()

    if (!sampleSufficient) {
        item(key = "team_sample_note") {
            Text(
                text = "样本不足（$activeUsers 名活跃玩家）：暂不展示排名与百分比",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.Warning,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
            )
        }
    }
    main.forEachIndexed { index, group ->
        item(key = "team_group_${group.key}") {
            TeamGroupCard(
                rank = if (sampleSufficient) index + 1 else null,
                group = group,
                onClick = { onGroupClick(group) },
            )
        }
    }
    if (lowFreq.isNotEmpty()) {
        item(key = "team_low_freq_header") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "低频阵容（各 < $threshold 次）· ${lowFreq.size} 个",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { onToggleLowFreq(!expanded) }) {
                    Text(
                        text = if (expanded) "收起" else "展开",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
        }
        if (expanded) {
            lowFreq.forEach { group ->
                item(key = "team_low_${group.key}") {
                    TeamGroupCard(rank = null, group = group, onClick = { onGroupClick(group) })
                }
            }
        }
    }
}

/**
 * ADR-303 D4：分组卡（复用 [TeamCompositionRow] 的合成 entry 形态，避免新造卡片视觉）。
 * 卡面 = 固定位头像行 + 「含 N 种随机构成」角标 + 来源 badge + 聚合 usage/胜率。
 */
@Composable
private fun TeamGroupCard(
    rank: Int?,
    group: TeamVariantGrouping.Group,
    onClick: () -> Unit,
) {
    val synthetic = TeamCompositionEntry(
        teamIdentity = group.key,
        petNames = group.fixedPetNames,
        resonanceMagic = group.fixed?.resonanceMagic,
        usageCount = group.usageCount,
        winCount = group.fixed?.winCount ?: 0,
        lossCount = group.fixed?.lossCount ?: 0,
        winRate = group.winRate,
        winRateDecided = 0,
        winRatePlayer = group.winRatePlayer,
        winRateSufficient = group.winRateSufficient,
        hasPublicSource = group.hasPublicSource,
        sourceLineups = group.fixed?.sourceLineups ?: emptyList(),
        compositionKey = group.fixed?.compositionKey,
        formUids = group.fixed?.formUids ?: emptyList(),
    )
    Column {
        TeamCompositionRow(rank = rank, entry = synthetic, tier = null, trailingText = null, onClick = onClick)
        if (group.randomVariants.isNotEmpty()) {
            Text(
                text = "含 ${group.randomVariants.size} 种随机构成（最多 ${group.randomSlotCount} 个随机位）· 点击查看",
                fontSize = 11.sp,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(start = Tokens.Spacing.Xl, bottom = Tokens.Spacing.Xs),
            )
        }
    }
}

/**
 * ADR-303 D4：阵容变体弹层（第二层）——一张卡内按随机构成分行，点行继续进来源（第三层）。
 *
 * 随机位用 `PetAvatarKey(isRandom = true, randomType = 元素)` 走 core/ui 既有随机小头像
 * （实心爪印 + 真实属性角标，CORR-LINEUP-019 口径），与 Web `RandomPetAvatar` 同形。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TeamVariantsSheet(
    group: TeamVariantGrouping.Group,
    onDismiss: () -> Unit,
    onOpenVariant: (TeamCompositionEntry) -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Lg),
        ) {
            Text(
                text = "阵容变体",
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
            )
            Text(
                text = "同一固定部分的 ${group.randomVariants.size} 种随机构成（点某行查看来源阵容）",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(top = Tokens.Spacing.Xs, bottom = Tokens.Spacing.Sm),
            )
            group.fixed?.let { f ->
                VariantRow(
                    label = "全固定",
                    members = f.petNames.map { petAvatarKeyFromDisplayName(it) },
                    usageCount = f.usageCount,
                    winRate = f.effectiveWinRate,
                    winRateSufficient = f.winRateSufficient == true,
                    hasSource = f.hasPublicSource,
                    sourceCount = f.sourceLineups.size,
                    onClick = { onOpenVariant(f) },
                )
            }
            group.randomVariants.forEach { s ->
                val randomKeys = s.randomUnits.map { unit ->
                    PetAvatarKey(
                        petName = "",
                        isRandom = true,
                        randomType = unit?.let { gameUnitTypeToElementName[it] },
                    )
                }
                VariantRow(
                    label = "${s.fixedPetNames.size} 固定 + ${s.randomSlots} 随机",
                    members = s.fixedPetNames.map { petAvatarKeyFromDisplayName(it) } + randomKeys,
                    usageCount = s.usageCount,
                    winRate = s.effectiveWinRate,
                    winRateSufficient = s.winRateSufficient,
                    hasSource = s.hasPublicSource,
                    sourceCount = s.sourceLineups.size,
                    onClick = {
                        onOpenVariant(
                            TeamCompositionEntry(
                                teamIdentity = s.skeletonKey,
                                petNames = s.fixedPetNames,
                                resonanceMagic = null,
                                usageCount = s.usageCount,
                                winCount = s.winCount,
                                lossCount = s.lossCount,
                                winRate = s.winRate,
                                winRateDecided = s.winRateDecided,
                                winRatePlayer = s.winRatePlayer,
                                winRateSufficient = s.winRateSufficient,
                                hasPublicSource = s.hasPublicSource,
                                sourceLineups = s.sourceLineups,
                                compositionKey = s.compositionKey,
                                formUids = s.formUids,
                            )
                        )
                    },
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}

/** 变体行（固定位头像 + 随机爪印 + 聚合口径 + 来源标签）。 */
@Composable
private fun VariantRow(
    label: String,
    members: List<PetAvatarKey>,
    usageCount: Int,
    winRate: Double,
    winRateSufficient: Boolean,
    hasSource: Boolean,
    sourceCount: Int,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .clickable(onClick = onClick)
            .padding(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            SourceBadge(hasSource = hasSource, count = sourceCount)
            Spacer(Modifier.weight(1f))
            Text("${usageCount}次", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = if (winRateSufficient) "%.1f%%".format(winRate * 100) else "—",
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        PetAvatarRow(members = members, slotSize = 32.dp)
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.teamWinRateUsageSections(
    teams: List<TeamCompositionEntry>,
    sampleSufficient: Boolean,
    activeUsers: Int,
    lowFreqExpanded: Boolean?,
    onToggleLowFreq: (Boolean?) -> Unit,
    onTeamClick: (TeamCompositionEntry) -> Unit,
) {
    val tierMap = AnalyticsTierCalculator.buildTeamTierMap(teams)
    val threshold = AnalyticsTierCalculator.TEAM_TIER_MIN_GAMES
    val main = teams.filter { it.usageCount >= threshold }
    val lowFreq = teams.filter { it.usageCount < threshold }
    val expanded = lowFreqExpanded ?: main.isEmpty()

    if (!sampleSufficient) {
        item(key = "team_sample_note") {
            Text(
                text = "样本不足（$activeUsers 名活跃玩家）：暂不展示排名与百分比",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.Warning,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
            )
        }
    }
    itemsIndexed(main, key = { _, t -> t.teamIdentity }) { index, team ->
        TeamCompositionRow(
            rank = if (sampleSufficient) index + 1 else null,
            entry = team,
            tier = tierMap[team.teamIdentity],
            trailingText = null,
            onClick = { onTeamClick(team) },
        )
    }
    if (lowFreq.isNotEmpty()) {
        item(key = "team_low_freq_header") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onToggleLowFreq(!expanded) }
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "低频阵容（各 < $threshold 次）· ${lowFreq.size} 个",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = if (expanded) "收起" else "展开",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.Primary,
                )
            }
        }
        if (expanded) {
            itemsIndexed(lowFreq, key = { _, t -> t.teamIdentity }) { _, team ->
                TeamCompositionRow(
                    /* 低频组不参与名次（阈值内的行才排名） */
                    rank = null,
                    entry = team,
                    tier = tierMap[team.teamIdentity],
                    trailingText = null,
                    onClick = { onTeamClick(team) },
                )
            }
        }
    }
}

// ── 含随机位阵容骨架块（B24 · ADR-233，2026-11-02；对齐 Web SkeletonSection） ──

/**
 * 含随机位阵容（「固定位 + 随机属性多重集」骨架）。
 *
 * 为什么单列一块：随机槽每局抽到的具体精灵不同 ⇒ 完整键每局都是新键，只有骨架键能跨局
 * 累计样本；因此与完整阵容各自样本闸，**禁止混排**（L1-019）。无数据 = 整块不出。
 * 胜率口径与完整阵容一致：玩家口径优先（每账号一票），池化兜底；不足闸显「—」。
 */
private fun androidx.compose.foundation.lazy.LazyListScope.randomSkeletonSection(
    skeletons: List<LineupSkeletonEntry>,
) {
    if (skeletons.isEmpty()) return
    item(key = "random_skeleton_header") {
        Column(
            modifier = Modifier.padding(
                start = Tokens.Spacing.Lg,
                end = Tokens.Spacing.Lg,
                top = Tokens.Spacing.Lg,
                bottom = Tokens.Spacing.Xs,
            ),
        ) {
            Text(
                text = "含随机精灵阵容",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
            )
            Text(
                text = "固定位 + 随机属性统计（每局抽到哪只不影响归组）",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
    items(skeletons, key = { "skel:${it.skeletonKey}" }) { entry ->
        RandomSkeletonRow(entry = entry)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RandomSkeletonRow(entry: LineupSkeletonEntry) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surface)
            .padding(Tokens.Spacing.Md),
    ) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = "${entry.fixedPetNames.size} 固定 + ${entry.randomSlots} 随机",
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextSecondary,
            )
            // 随机属性 chips：unit_type → 元素枚举（gameUnitTypeToElementName 单源，L1-016）；
            // null = 属性未知（历史对局未采到开局帧）显「?」，不猜。
            entry.randomUnits.forEach { unit ->
                val element = unit?.let { gameUnitTypeToElementName[it] }
                if (element != null) {
                    TypeIconWithLabel(type = element, iconSize = 14.dp)
                } else {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(LoyThemeColors.SurfaceSecondaryStrong)
                            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                    ) {
                        Text(
                            text = "?",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "${entry.usageCount}次",
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = entry.winRateDisplay,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = if (!entry.winRateSufficient) LoyThemeColors.TextTertiary else winRateColor(entry.effectiveWinRate),
            )
        }
        if (entry.fixedPetNames.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            PetAvatarRow(
                members = entry.fixedPetNames.map { petAvatarKeyFromDisplayName(it) },
                slotSize = 40.dp,
            )
        }
    }
}

// ── 共用行组件 ──

/**
 * 热门阵容行（对齐 Flutter _TeamCompositionRow）：排名 + 梯度徽标/「样本不足」标记 +
 * 共鸣魔法 pill + 使用次数 + 胜率（或平滑胜率尾部文案）+ 40dp 精灵头像行。
 */
/**
 * ADR-303 D3：公开来源标签（有 = 绿底「有来源 N」；无 = 灰底「暂无来源」）。
 * 语义：来源 = 广场公开阵容中**形态级组成相同**的条目（不要求同一玩家），详见 ADR-251/303。
 */
@Composable
private fun SourceBadge(hasSource: Boolean, count: Int) {
    val color = if (hasSource) LoyThemeColors.Success else LoyThemeColors.TextTertiary
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = if (hasSource) "有来源 $count" else "暂无来源",
            fontSize = 11.sp,
            color = color,
            maxLines = 1,
        )
    }
}

/**
 * ADR-303 D2：数据来源信息条（对齐 Web `DataProvenanceBar`）——当前视图的窗口口径 + 分享入口。
 *
 * 字段全缺（旧服务端/无界窗口）时**不出条**（L1-019 不编造口径）。
 */
@Composable
private fun DataProvenanceBar(
    windowSince: String?,
    windowUntil: String?,
    countedGames: Int?,
    activeUsers: Int,
) {
    if (windowSince == null && windowUntil == null && (countedGames == null || countedGames <= 0)) return
    val context = LocalContext.current
    val shareText = "洛奕对决数据站 — 真实对局统计与阵容分析"
    val shareUrl = ServerConfig.BASE_URL
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = if (windowSince != null || windowUntil != null) {
                "数据范围 ${windowSince ?: "—"} ~ ${windowUntil ?: "—"} · 共 ${countedGames ?: 0} 局 · $activeUsers 名活跃玩家"
            } else {
                "共 ${countedGames ?: 0} 局 · $activeUsers 名活跃玩家"
            },
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, shareText + "\n" + shareUrl)
            }
            context.startActivity(Intent.createChooser(send, "分享应用"))
        }) {
            Icon(
                imageVector = Icons.Filled.Share,
                contentDescription = "分享应用，让更多人参与统计",
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(4.dp))
            Text("分享", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.Primary)
        }
    }
}

@Composable
/**
 * 展示名 → 头像 key（B52 · CORR-UI-029）：裸数字 conf（服务端 `conf_form_map` 未命中的
 * 回退值）显式转「未识别 + id」小卡（对齐 Web `PetAvatarByName` 的 `/^\d+$/` 分支与
 * `data_hub_unresolved_pet_tip` 语义：数据缺口可见且可审计，L1-019）。
 */
private fun petAvatarKeyFromDisplayName(raw: String): PetAvatarKey {
    val (petName, formName) = PetDisplayName.split(raw)
    return if (petName.isNotEmpty() && petName.all { it.isDigit() }) {
        PetAvatarKey(petName = petName, unresolvedId = petName)
    } else {
        PetAvatarKey(petName = petName, formName = formName)
    }
}

// 2026-11-21 编译修复：357ea8442 提交时漏标 @Composable（体内 Column/Row 组合调用），
// 断了 :feature:tools → 全分支 Android 构建；一行补标，语义零变化。
@Composable
private fun TeamCompositionRow(
    /** 名次：null = 不展示（数据集级样本不足 / 低频组，ADR-241）。 */
    rank: Int?,
    entry: TeamCompositionEntry,
    tier: TierLevel?,
    trailingText: String?,
    /** B31：行点击 → 来源阵容 / 隐私占位弹层（ plaza 与 DataHub 同语义）。 */
    onClick: (() -> Unit)? = null,
) {
    // ADR-303 D1：服务端 pet_names 是 display_label「名（形态）」——拆出 (物种, 形态) 才能
    // 命中形态级头像（禁止把整串直接查表，会落爪子占位）；裸数字 conf 走「未识别 + id」
    // 小卡（B52 · CORR-UI-029，见 petAvatarKeyFromDisplayName）。
    val avatarKeys = entry.petNames.map { petAvatarKeyFromDisplayName(it) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surface)
            .then(
                // B31：行可点（null 保持旧不可点形态，兼容潜在调用方）。
                if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier
            )
            .padding(Tokens.Spacing.Md),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 排名（ADR-241：样本不足/低频组 → 「—」，与 Web 同口径）
            Text(
                text = rank?.toString() ?: "—",
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = if (rank != null && rank <= 3) FontWeight.Bold else FontWeight.Normal,
                color = if (rank != null && rank <= 3) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                modifier = Modifier.width(28.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // ADR-303 D3：公开来源标签（有/无；点行进来源弹层看点赞/复制互动）
            SourceBadge(hasSource = entry.hasPublicSource, count = entry.sourceLineups.size)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 梯度徽标 / 样本不足标记（样本 <3 时显示，对齐 Flutter kTeamTierMinGames）
            if (tier != null) {
                TierBadge(tier = tier, textSize = 11.sp)
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            } else if (entry.usageCount < AnalyticsTierCalculator.TEAM_TIER_MIN_GAMES) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(LoyThemeColors.TextTertiary.copy(alpha = 0.1f))
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                ) {
                    Text(
                        text = "样本不足",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            // 共鸣魔法（如有）
            entry.resonanceMagic?.let { magic ->
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(LoyThemeColors.Primary.copy(alpha = 0.1f))
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                ) {
                    Text(
                        text = magic,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.Primary,
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            // ADR-228 / B20（2026-11-02）：平均对局回合（速攻 / 慢速直读）。null = 无数据
            // **不出示**（uploaded 手动录入无 total_turns；不冒充 0 回合，L1-019）。
            // 文案与 Web `data_hub_avg_rounds`「平均{n}回合」同义。
            entry.avgRounds?.let { avg ->
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(LoyThemeColors.TextSecondary.copy(alpha = 0.10f))
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                ) {
                    Text(
                        text = "平均${"%.1f".format(avg)}回合",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            Spacer(Modifier.weight(1f))
            Text(
                text = "${entry.usageCount}次",
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Text(
                text = trailingText ?: entry.winRateDisplay,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = if (entry.winRateSufficient == false) LoyThemeColors.TextTertiary else winRateColor(entry.effectiveWinRate),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 精灵头像行（40dp）
        PetAvatarRow(members = avatarKeys, slotSize = 40.dp)
    }
}

/**
 * 梯度徽标（对齐 Flutter _TierBadge / _TeamTierBadge 色板）：
 * T0 品牌蓝 / T1 确认绿 / T2 警示橙 / T3 弱灰，15% 透明底 + 同色文字。
 */
@Composable
private fun TierBadge(tier: TierLevel, textSize: androidx.compose.ui.unit.TextUnit) {
    val color = when (tier) {
        TierLevel.T0 -> LoyThemeColors.Primary
        TierLevel.T1 -> LoyThemeColors.Success
        TierLevel.T2 -> LoyThemeColors.Warning
        TierLevel.T3 -> LoyThemeColors.TextTertiary
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.15f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = tier.label,
            fontSize = textSize,
            fontWeight = FontWeight.Bold,
            color = color,
        )
    }
}

/** 可排序表头项（对齐 Flutter _SortableHeader：激活主色 + 方向箭头，未激活 unfold_more）。 */
@Composable
private fun SortableHeader(
    label: String,
    isActive: Boolean,
    isAscending: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .width(56.dp)
            .clickable(onClick = onClick),
        horizontalArrangement = Arrangement.End,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.LabelMediumSize,
            fontWeight = FontWeight.W600,
            color = if (isActive) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        Icon(
            imageVector = when {
                !isActive -> Icons.Filled.UnfoldMore
                isAscending -> Icons.Filled.ArrowUpward
                else -> Icons.Filled.ArrowDownward
            },
            contentDescription = null,
            tint = if (isActive) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            modifier = Modifier.size(12.dp),
        )
    }
}

/** 综合评价入口卡（对齐 Flutter 综合评价子 Tab 独立渲染 EvaluationRankingView；
 *  Android 端评价页为独立路由 + 独立 VM，此处为等价入口形态）。 */
@Composable
private fun EvaluationEntryCard(onClick: () -> Unit) {
    Column(modifier = Modifier.fillMaxSize().padding(Tokens.Spacing.Lg)) {
        Surface(
            onClick = onClick,
            modifier = Modifier
                .fillMaxWidth()
                .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            color = MaterialTheme.colorScheme.surface,
        ) {
            Row(
                modifier = Modifier.padding(Tokens.Spacing.Md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Filled.Psychology,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "精灵综合评价",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = Tokens.Text.LetterSpacing.Title,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        text = "梯度/Tier 排名与五维综合评价",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                Icon(
                    Icons.Default.ChevronRight,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                Icons.Filled.Pets,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = "评价数据为本地离线快照，不受赛季/时间筛选影响",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 空数据视图（对齐 Flutter _EmptyView：图表 icon + 「暂无数据」）。 */
@Composable
private fun EmptyView(message: String) {
    EmptyState(
        icon = Icons.Outlined.BarChart,
        title = message,
        modifier = Modifier.fillMaxWidth(),
    )
}

/**
 * 胜率语义色（对齐 Flutter winRateColor）：
 * - > 55%：成功绿（胜率较高）
 * - 45% ~ 55%：警示橙（势均力敌）
 * - < 45%：错误红（胜率较低）
 */
@Composable
private fun winRateColor(winRate: Double): Color {
    val percent = winRate * 100
    return when {
        percent > 55 -> LoyThemeColors.Success
        percent < 45 -> LoyThemeColors.Error
        else -> LoyThemeColors.Warning
    }
}
