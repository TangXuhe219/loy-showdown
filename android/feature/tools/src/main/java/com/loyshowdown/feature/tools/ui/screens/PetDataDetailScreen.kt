package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.CompareArrows
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Group
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.PieChart
import androidx.compose.material.icons.filled.TrendingUp
import androidx.compose.material.icons.filled.QueryStats
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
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
import com.loyshowdown.core.data.model.PetBuildEntry
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetUsageEntry
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.data.model.AnalyticsTierCalculator
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyCard
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetAvatarKey
import com.loyshowdown.core.ui.components.PetAvatarRow
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.PetDataDetailViewModel
import com.loyshowdown.feature.tools.viewmodel.PetDetailViewModel

/**
 * 精灵数据详情页 —— 忠实复刻 Flutter pet_data_detail_page（2026-08-22 逐页复刻）。
 *
 * 视觉规范（对齐 Flutter Phase E 实现）：
 * - 头部 [HeaderCard]：HarmonyUtilityCard（白底 16dp 圆角 + 右下中性阴影）+ 64dp 头像 +
 *   名称 headlineSmall bold 字距-0.2 + 梯度徽章（T0 金 / T1 紫 / T2 蓝 / T3 灰；数据不足显示「数据不足」）
 * - 核心数据 [CoreStatsCard]：HarmonyUtilityCard + 2×2 统计块网格
 *   （icon 18dp 弱灰 + label bodySmall -0.14 + value titleLarge bold -0.2；胜率值走胜率语义色）
 * - 对位胜率 [MatchupSection]：标题行（compare_arrows + 「对位胜率」 + 赛季 pill + 升/降序切换）
 *   + 灰底空态卡（query_stats + 「样本不足」）；数据经 GET /analytics/matchups 接入
 *   （2026-09-16 补齐行点击跳对手详情 + 分组小字「在线X%/助手Y%」（服务端缺分组字段时
 *   回退「N次」，对齐 Flutter _groupSubtitle 回退分支））
 * - 分区标题 [SectionHeaderTitle]：icon 18dp 品牌色 + titleMedium bold -0.15
 * - 常见队友 [_TeammateRow 复刻]：HarmonyUtilityCard h12/v10，排名（28w，前3 品牌色加粗）+ 36dp 头像 +
 *   名称 titleSmall w600 -0.15（头像+名称可点击跳精灵详情）+ 「N次 (P%)」
 * - 热门阵容 [_FormationRow 复刻]：HarmonyUtilityCard p12，排名（28w/16sp）+ 共鸣魔法 pill（品牌 10% 底）+
 *   使用次数 + 胜率（语义色）+ 40dp 精灵头像行（每个头像可点击跳详情）
 * - 空态：无阵容时居中「暂无包含X的阵容数据」（对齐 Flutter 空状态文案）
 *
 * 数据差距：无（使用率/胜率/队友/阵容/梯度/对位胜率均接真实接口，2026-09-16 对位链路补齐）。
 * 注意：使用率/阵容全量口径受服务端 limit 钳制 [1,200]（见 PetDataDetailViewModel 临时债登记）。
 * 原「种族值」区块为 Android 独有（Flutter 无），严格 1:1 已移除。
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-014（未完成功能标注）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetDataDetailScreen(
    petId: String,
    navController: NavController,
    /** B4-8 时间范围（对齐 Web URL 入参 range：season/7d/30d，默认 season）。 */
    range: String = "season",
    /** B4-8 赛季 id（null = 服务端活跃赛季，对齐 Web seasonParam 缺省语义）。 */
    seasonId: Int? = null,
) {
    val viewModel: PetDetailViewModel = hiltViewModel()
    val dataViewModel: PetDataDetailViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val dataUiState by dataViewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(petId) {
        viewModel.loadPet(petId)
    }

    // 拿到精灵名后加载使用/队友/阵容数据（幂等，VM 内防重；B4-8 range/season 变更触发重拉）。
    val petName = uiState.pet?.petName
    LaunchedEffect(petName, range, seasonId) {
        petName?.let { dataViewModel.loadData(it, range = range, seasonId = seasonId) }
    }

    // 队友/阵容精灵名 → formUid 导航（对齐 Flutter navigateToPetDetail 按名查 petListProvider）。
    val onClickPet: (String) -> Unit = { name ->
        dataUiState.allPets.firstOrNull { it.petName == name }?.let { pet ->
            navController.navigate("pets/${pet.id}")
        }
    }

    // 详情内容滚动状态（提升到页面层，供内容与回到顶部浮球共用）
    val scrollState = rememberScrollState()

    Scaffold(
        // USS 统一标识（§4.7）：与 Flutter PetDataDetailPage scaffold_pet_data_detail key 同名配对。
        modifier = Modifier.semantics { testTag = "scaffold_pet_data_detail" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_pet_data_detail" },
                // 对齐 Flutter AppBar title：const Text('精灵数据')。
                title = { Text("精灵数据") },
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
        when {
            uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

            uiState.error != null -> Box(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = uiState.error.orEmpty(),
                    actionLabel = "重试",
                    onAction = { viewModel.loadPet(petId) },
                )
            }

            uiState.pet != null -> PetDataDetailContent(
                pet = uiState.pet!!,
                usage = dataUiState.usage,
                tier = dataUiState.petTier,
                tierPoints = dataUiState.tierPoints,
                teammates = dataUiState.teammates,
                hotTeams = dataUiState.hotTeams,
                matchups = dataUiState.matchups,
                builds = dataUiState.builds,
                totalMatches = dataUiState.totalMatches,
                onClickPet = onClickPet,
                scrollState = scrollState,
                modifier = Modifier.padding(padding),
            )
        }
    }
}

/** 页面主体（对齐 Flutter ListView padding LTRB(16, 8, 16, 24) 的段落顺序）。 */
@Composable
private fun PetDataDetailContent(
    pet: PetForm,
    usage: PetUsageEntry?,
    tier: String?,
    tierPoints: List<AnalyticsTierCalculator.TierPoint>,
    teammates: List<PetDataDetailViewModel.TeammateEntry>,
    hotTeams: List<TeamCompositionEntry>,
    matchups: List<PetDataDetailViewModel.MatchupEntry>,
    builds: List<PetBuildEntry>,
    totalMatches: Int,
    onClickPet: (String) -> Unit,
    scrollState: ScrollState,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Xl),
    ) {
        // 1. 头部：头像 + 名称 + 梯度徽章（对齐 Flutter _buildHeader）。
        HeaderCard(pet = pet, tier = tier)
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 2. 核心数据卡（对齐 Flutter _buildCoreStatsCard 2×2 统计块）。
        CoreStatsCard(usage = usage, totalMatches = totalMatches)
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 2.5 梯度变化（ADR-133 P6）：梯度综合评分随时间波动（赛季周点；有数据才渲染）。
        if (tierPoints.any { it.score != null }) {
            TierTrendSection(tierPoints = tierPoints)
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // 3. 对位胜率分区（对齐 Flutter _MatchupSection；行点击跳对手精灵详情）。
        MatchupSection(matchups = matchups, onClickPet = onClickPet)
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 3.5 主流配装（DBT-STATS-009 配装胜率面：携带率 + 玩家口径胜率 + 样本闸；仅非空显示）。
        if (builds.isNotEmpty()) {
            BuildSection(builds = builds)
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // 4. 常见队友（仅非空显示，对齐 Flutter `if (teammates.isNotEmpty)`）。
        if (teammates.isNotEmpty()) {
            SectionHeaderTitle(icon = Icons.Filled.Group, title = "常见队友")
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            teammates.forEachIndexed { index, teammate ->
                TeammateRow(
                    rank = index + 1,
                    petName = teammate.petName,
                    coOccurrence = teammate.coCount,
                    totalTeams = hotTeams.size,
                    onTap = { onClickPet(teammate.petName) },
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // 5. 热门阵容（仅非空显示；空则居中空态文案，对齐 Flutter）。
        if (hotTeams.isNotEmpty()) {
            SectionHeaderTitle(icon = Icons.Filled.SportsEsports, title = "热门阵容（含${pet.petName}）")
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            hotTeams.forEachIndexed { index, team ->
                FormationRow(
                    rank = index + 1,
                    team = team,
                    onTapMember = { key -> onClickPet(key.petName) },
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
        } else {
            Spacer(Modifier.height(Tokens.Spacing.Xxxl))
            Text(
                text = "暂无包含${pet.petName}的阵容数据",
                style = MaterialTheme.typography.bodyMedium,
                color = LoyThemeColors.TextTertiary,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** 梯度变化分区（ADR-133 P6）：TrendLineChart 单线 + 档位变化文案（如「T2 → T1」）。 */
@Composable
private fun TierTrendSection(tierPoints: List<AnalyticsTierCalculator.TierPoint>) {
    val tiers = tierPoints.filter { it.tier != null }.map { it.tier!!.label }
    val delta = if (tiers.size >= 2) "${tiers.first()} → ${tiers.last()}" else null
    Column {
        SectionHeaderTitle(icon = Icons.Filled.TrendingUp, title = "梯度变化")
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "梯度综合评分（胜率 + 使用率）· 周粒度" + (delta?.let { " · $it" } ?: ""),
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        TrendLineChart(
            series = listOf(
                TrendSeries(
                    values = tierPoints.map { it.score?.let { s -> (s * 100).toInt() } },
                    color = LoyThemeColors.Primary,
                ),
            ),
        )
    }
}

/** 头部：精灵头像 + 名称 + 梯度徽章（对齐 Flutter _buildHeader）。 */
@Composable
private fun HeaderCard(pet: PetForm, tier: String?) {
    HarmonyCard(modifier = Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            PetSpriteImage(
                pinyin = pet.spritePinyin,
                petName = pet.petName,
                type = pet.primaryType,
                size = 64.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Lg))
            Column {
                Text(
                    text = pet.petName,
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                if (tier != null) {
                    TierBadge(tier = tier)
                } else {
                    Text(
                        text = "数据不足",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }
        }
    }
}

/**
 * 梯度徽章（对齐 Flutter _TierBadge）：
 * T0=金色 #FFD700 15% 底 + #FFA000 字；T1=紫 #9C27B0；T2=蓝 #2196F3；T3=灰底 + 弱灰字。
 */
@Composable
private fun TierBadge(tier: String) {
    val (bg, fg) = when (tier) {
        // @theme-fixed: 特性档位是数据语义色板（金/紫/蓝/灰），暗色不变；T0 金取 Ranking 令牌，紫色无对应令牌故固定值
        "T0" -> Tokens.Ranking.MedalGold.copy(alpha = 0.15f) to Color(0xFFFFA000) // @theme-fixed
        "T1" -> Color(0xFF9C27B0).copy(alpha = 0.15f) to Color(0xFF9C27B0) // @theme-fixed
        "T2" -> LoyThemeColors.Info.copy(alpha = 0.15f) to LoyThemeColors.Info
        else -> LoyThemeColors.Background to LoyThemeColors.TextSecondary
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(bg)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
    ) {
        Text(
            text = tier,
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.Bold,
            color = fg,
        )
    }
}

/** 核心数据卡：2×2 统计块网格（对齐 Flutter _buildCoreStatsCard）。 */
@Composable
private fun CoreStatsCard(usage: PetUsageEntry?, totalMatches: Int) {
    // 使用率占比（对齐 Flutter：totalMatches > 0 ? (usage/total*100).toStringAsFixed(1) : '0.0'）。
    val usageShare = if (usage != null && totalMatches > 0) {
        "${"%.1f".format(usage.usageCount * 100.0 / totalMatches)}%"
    } else {
        "--"
    }

    HarmonyCard {
        Row {
            StatBlock(
                label = "使用次数",
                value = usage?.usageCount?.toString() ?: "暂无数据",
                icon = Icons.Filled.BarChart,
            )
            StatBlock(
                label = "胜率",
                value = usage?.winRateDisplay ?: "--",
                icon = Icons.Filled.EmojiEvents,
                valueColor = if (usage != null) winRateColor(usage.winRate) else null,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Row {
            StatBlock(
                label = "胜场/负场",
                value = if (usage != null) "${usage.winCount} / ${usage.lossCount}" else "-- / --",
                icon = Icons.Filled.CompareArrows,
            )
            StatBlock(
                label = "使用率",
                value = usageShare,
                icon = Icons.Filled.PieChart,
            )
        }
    }
}

/** 核心数据单块（icon + label + value；对齐 Flutter _StatBlock）。 */
@Composable
private fun RowScope.StatBlock(
    label: String,
    value: String,
    icon: ImageVector,
    valueColor: Color? = null,
) {
    Row(
        modifier = Modifier.weight(1f),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Column {
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                letterSpacing = Tokens.Text.LetterSpacing.Body,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = value,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
                color = valueColor ?: LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * 对位胜率分区（对齐 Flutter _MatchupSection）。
 *
 * 数据源：GET /analytics/matchups（petName + 当前赛季，对阵 ≥3 次才计入）。
 * 数据区在空列表时渲染「样本不足」空态；有数据时渲染白卡列表
 * （排名 / 对手精灵 / 胜率色值 + 分组小字），排序切换升/降序（对齐 Flutter）。
 * 行点击 → 跳转对手精灵详情（2026-09-16 接通，对齐 Flutter _MatchupRow.onTap）。
 */
@Composable
private fun MatchupSection(
    matchups: List<PetDataDetailViewModel.MatchupEntry>,
    onClickPet: (String) -> Unit,
) {
    var ascending by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxWidth()) {
        // 标题行：图标 + 标题 + 赛季 pill + 排序切换。
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                Icons.Filled.CompareArrows,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = "对位胜率",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                letterSpacing = Tokens.Text.LetterSpacing.Body,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 赛季口径标注（对位矩阵仅支持赛季查询）。
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(LoyThemeColors.Primary.copy(alpha = 0.1f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
            ) {
                Text(
                    text = "赛季",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.Primary,
                )
            }
            Spacer(Modifier.weight(1f))
            // 排序切换（降序默认，可切换升序）。
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .clickable { ascending = !ascending }
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = if (ascending) Icons.Filled.ArrowUpward else Icons.Filled.ArrowDownward,
                    contentDescription = null,
                    tint = LoyThemeColors.TextSecondary,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Chip))
                Text(
                    text = if (ascending) "升序" else "降序",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))

        if (matchups.isEmpty()) {
            // 数据区空态（对齐 Flutter _buildEmpty：灰底 + 12dp 圆角 + hairline 边框 + query_stats 32dp）。
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
                    .background(LoyThemeColors.Background)
                    .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(Tokens.Radius.Ctrl))
                    .padding(vertical = Tokens.Spacing.Xl),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(
                    Icons.Filled.QueryStats,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(32.dp),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = "样本不足（对阵≥3次才计入排名）",
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        } else {
            // 数据列表（对齐 Flutter HarmonyUtilityCard：白底 16dp 圆角 + 右下中性阴影 + 行分隔线）。
            val sorted = if (ascending) {
                matchups.sortedBy { it.winRate }
            } else {
                matchups.sortedByDescending { it.winRate }
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Xl))
                    .background(LoyThemeColors.Surface)
                    .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
            ) {
                sorted.forEachIndexed { index, entry ->
                    if (index > 0) {
                        HorizontalDivider(
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                            thickness = 1.dp,
                            color = LoyThemeColors.Divider,
                        )
                    }
                    MatchupRow(
                        rank = index + 1,
                        entry = entry,
                        onClick = { onClickPet(entry.opponentName) },
                    )
                }
            }
        }
    }
}

/**
 * 对位胜率行（对齐 Flutter _MatchupRow：排名 / 对手精灵 / 胜率色值 + 分组小字）。
 *
 * [onClick]：整行可点击 → 跳转对手精灵详情（2026-09-16 接通，对齐 Flutter onTap）。
 */
@Composable
private fun MatchupRow(
    rank: Int,
    entry: PetDataDetailViewModel.MatchupEntry,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 排名（前 3 品牌色加粗，对齐 Flutter rank <= 3 强调）。
        Box(modifier = Modifier.width(28.dp), contentAlignment = Alignment.Center) {
            Text(
                text = "$rank",
                fontSize = Tokens.Text.BodySecondarySize,
                fontWeight = FontWeight.Bold,
                color = if (rank <= 3) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 对手精灵。
        Text(
            text = entry.opponentName,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 右侧列：胜率（语义色，1 位小数对齐 Flutter winRateDisplay）+ 分组小字。
        Column(horizontalAlignment = Alignment.End) {
            Text(
                text = entry.winRateDisplay,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                color = if (entry.winRateSufficient == false) {
                    LoyThemeColors.TextTertiary
                } else if (entry.effectiveWinRate >= 0.5) {
                    LoyThemeColors.Success
                } else {
                    LoyThemeColors.Error
                },
            )
            Text(
                text = groupSubtitle(entry),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/**
 * 分组小字标注（对齐 Flutter _MatchupRow._groupSubtitle，可溯源「含战斗助手对局」）：
 * 在线/助手口径均有样本时展示两者（「N次 · 在线X% 助手Y%」），否则仅对阵次数。
 */
private fun groupSubtitle(entry: PetDataDetailViewModel.MatchupEntry): String {
    val parts = buildList {
        entry.onlineWinRate?.let { add("在线${"%.0f".format(it * 100)}%") }
        entry.uploadedWinRate?.let { add("助手${"%.0f".format(it * 100)}%") }
    }
    return if (parts.isEmpty()) "${entry.totalMatches}次"
    else "${entry.totalMatches}次 · ${parts.joinToString(" ")}"
}

/**
 * 主流配装分区（DBT-STATS-009 配装胜率面）。
 *
 * 行 = 排名 + 技能组（「·」连接）+ 性格/携带率/已判定样本小字 + 右侧胜率（玩家口径优先，
 * win_rate_sufficient=false 显「—」，色值口径同对位行：≥50% Success / 否则 Error）。
 */
@Composable
private fun BuildSection(builds: List<PetBuildEntry>) {
    SectionHeaderTitle(icon = Icons.Filled.Inventory2, title = "主流配装")
    Spacer(Modifier.height(Tokens.Spacing.Sm))
    builds.forEachIndexed { index, build ->
        HarmonyCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "${index + 1}",
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = if (index < 3) FontWeight.Bold else FontWeight.Normal,
                    color = if (index < 3) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    modifier = Modifier.width(28.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = build.skillsSummary,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = build.natureName
                            ?.let { "性格 $it · 携带率 ${"%.0f".format(build.share * 100)}%" }
                            ?: "携带率 ${"%.0f".format(build.share * 100)}%",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Text(
                        text = "已判定 ${build.winRateDecided} 局 · ${build.uniqueDecidedUsers} 人",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                Text(
                    text = build.winRateDisplay,
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = FontWeight.SemiBold,
                    color = when {
                        build.winRateDisplay == "—" -> LoyThemeColors.TextTertiary
                        build.effectiveWinRate >= 0.5 -> LoyThemeColors.Success
                        else -> LoyThemeColors.Error
                    },
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
    }
}

/** 分区标题（icon 18dp 品牌色 + titleMedium bold -0.15；对齐 Flutter _buildSectionTitle）。 */
@Composable
private fun SectionHeaderTitle(icon: ImageVector, title: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = LoyThemeColors.Primary,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            letterSpacing = Tokens.Text.LetterSpacing.Body,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

/**
 * 常见队友单行（对齐 Flutter _TeammateRow）：
 * 排名（28w，前3 品牌色加粗）+ 36dp 头像 + 名称 titleSmall w600（头像+名称可点击跳详情）+ 「N次 (P%)」。
 */
@Composable
private fun TeammateRow(
    rank: Int,
    petName: String,
    coOccurrence: Int,
    totalTeams: Int,
    onTap: (() -> Unit)?,
) {
    // 共现占比（对齐 Flutter：coOccurrence / totalTeams * 100 取整）。
    val sharePercent = if (totalTeams > 0) (coOccurrence * 100.0 / totalTeams).toInt() else 0

    HarmonyCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 排名
            Text(
                text = "$rank",
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = if (rank <= 3) FontWeight.Bold else FontWeight.Normal,
                color = if (rank <= 3) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                modifier = Modifier.width(28.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 头像 + 名称（可点击跳精灵详情，对齐 Flutter GestureDetector 仅包此段）。
            Row(
                modifier = Modifier
                    .weight(1f)
                    .let { m -> if (onTap != null) m.clickable(onClick = onTap) else m },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PetSpriteImage(
                    pinyin = PetAssetMap.getPinyin(petName),
                    petName = petName,
                    size = 36.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Text(
                    text = petName,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            // 共现次数 + 占比
            Text(
                text = "${coOccurrence}次 ($sharePercent%)",
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

/**
 * 热门阵容单行（对齐 Flutter _FormationRow）：
 * 排名（28w/16sp）+ 共鸣魔法 pill + 使用次数 + 胜率（语义色）+ 40dp 精灵头像行（可点击跳详情）。
 */
@Composable
private fun FormationRow(
    rank: Int,
    team: TeamCompositionEntry,
    onTapMember: ((PetAvatarKey) -> Unit)?,
) {
    val avatarKeys = team.petNames.map { PetAvatarKey(petName = it) }

    HarmonyCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(Tokens.Spacing.Md)) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // 排名
                Text(
                    text = "$rank",
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = if (rank <= 3) FontWeight.Bold else FontWeight.Normal,
                    color = if (rank <= 3) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    modifier = Modifier.width(28.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                // 共鸣魔法 pill（品牌 10% 底 + 11sp 品牌字，对齐 Flutter）。
                // 局部 val：resonanceMagic 为跨模块（:core:data）公共 API 属性，智能转换不可行。
                val resonanceMagic = team.resonanceMagic
                if (resonanceMagic != null) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(LoyThemeColors.Primary.copy(alpha = 0.1f))
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                    ) {
                        Text(
                            text = resonanceMagic,
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.Primary,
                        )
                    }
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = "${team.usageCount}次",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Text(
                    text = team.winRateDisplay,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = winRateColor(team.winRate),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 精灵头像行（每个头像可点击跳详情，对齐 Flutter PetAvatarRow onTapMember）。
            PetAvatarRow(
                members = avatarKeys,
                slotSize = 40.dp,
                onTapMember = onTapMember,
            )
        }
    }
}

/** 胜率语义色（对齐 Flutter winRateColor：>55% 绿 / <45% 红 / 中间橙）。 */
@Composable
private fun winRateColor(winRate: Double): Color {
    val percent = winRate * 100
    return when {
        percent > 55 -> LoyThemeColors.Success
        percent < 45 -> LoyThemeColors.Error
        else -> LoyThemeColors.Warning
    }
}
