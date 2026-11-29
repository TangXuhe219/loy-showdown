package com.loyshowdown.feature.tools.ui.screens

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Label
import androidx.compose.material.icons.outlined.ListAlt
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.EvaluationAsset
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.EvaluationViewModel

/**
 * 精灵综合评价（对齐 Flutter evaluation_page + evaluation_ranking_view 视觉）。
 * 数据经 EvaluationViewModel → EvaluationAssetRepository（assets/data/evaluation_results.json）加载。
 *
 * 实际实现效果（2026-08-21）：
 * - 数据源从 /analytics/pets 改为本地离线评价数据（对齐 Flutter evaluation_results.json）
 * - Tier 分组（T0-T3，五维均分）+ 仅最高阶形态 + 点击导航详情 evaluation_detail/{pokedexNo}
 *
 * 实际实现效果（2026-10-31 闪退修复）：列表行唯一键改用 `petName|formName`（pokedex_no 在多形态
 * 场景下不唯一，作 LazyColumn key 会抛「Key … was already used」导致切 Tier 闪退）；详情跳转
 * 追加 pet/form 查询参数，按形态身份定位详情数据（此前仅带图鉴号，多形态会打开同编号首条）。
 *
 * 视觉对齐（2026-08-22 逐页复刻）：
 * - Tier 筛选条容器对齐 Flutter _buildSortSelector：surface 底 + 底部 hairline + 横向滚动胶囊 chips
 * - 排行行对齐 Flutter _buildRankItem：排名徽章（前 3 金银铜圆）+ 44 立绘 + 精灵名/形态 +
 *   能力条（6dp，当前 Tier 内 overallScore 归一化）+ 分数（HarmonyUtilityCard 模式容器）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化；排名徽章金/银/铜为数据语义色）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EvaluationScreen(
    navController: NavController,
    viewModel: EvaluationViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val filtered = remember(uiState.selectedTier, uiState.evaluations) {
        viewModel.filteredEvaluations()
    }
    // 排行列表滚动状态（回到顶部浮球与列表共用同一 state）
    val listState = rememberLazyListState()

    Scaffold(
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                title = { Text("精灵综合评价") },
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
            modifier = Modifier.fillMaxSize().padding(padding),
        ) {
            // Tier 筛选条（对齐 Flutter EvaluationRankingView._buildSortSelector 容器：
            // surface 底 + 底部 0.5dp hairline + padding l12 t8 r4 b8 + 横向滚动胶囊 chips）。
            // drawBehind 绘制期非组合上下文，主题色在组合期先取（2026-09-25）
            val hairline = LoyThemeColors.Divider
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surface)
                    // 底边 hairline（替代已移除的 Border/BorderSide API，语义等价）
                    .drawBehind {
                        val stroke = 0.5.dp.toPx()
                        val y = size.height - stroke / 2f
                        drawLine(hairline, Offset(0f, y), Offset(size.width, y), stroke)
                    }
                    .padding(start = Tokens.Spacing.Md, end = Tokens.Spacing.Xs, top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Sm)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                viewModel.tiers.forEachIndexed { index, label ->
                    val selected = uiState.selectedTier == index
                    FilterChip(
                        selected = selected,
                        onClick = { viewModel.setTier(index) },
                        label = { Text(label) },
                        // 胶囊 chips 配色（对齐 Flutter 品牌色淡底 + 品牌字；未选中次级底 + 次级字）
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = LoyThemeColors.PrimarySoft,
                            selectedLabelColor = LoyThemeColors.Primary,
                            containerColor = LoyThemeColors.SurfaceSecondary,
                            labelColor = LoyThemeColors.TextSecondary,
                        ),
                        border = FilterChipDefaults.filterChipBorder(
                            enabled = true,
                            selected = selected,
                            selectedBorderColor = LoyThemeColors.Primary.copy(alpha = 0.5f),
                            borderColor = LoyThemeColors.Divider,
                        ),
                    )
                }
            }

            when {
                uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                uiState.error != null -> EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = "加载失败",
                    subtitle = uiState.error,
                    actionLabel = "重试",
                    onAction = viewModel::loadData,
                    modifier = Modifier.fillMaxSize(),
                )

                uiState.evaluations.isEmpty() -> EmptyState(
                    icon = Icons.Outlined.ListAlt,
                    title = "暂无评价数据",
                    subtitle = uiState.error ?: "本地评价数据加载失败或为空",
                    modifier = Modifier.fillMaxSize(),
                )

                filtered.isEmpty() -> EmptyState(
                    icon = Icons.Outlined.Label,
                    title = "该 Tier 暂无精灵",
                    subtitle = "切换其他 Tier 查看",
                    modifier = Modifier.fillMaxSize(),
                )

                else -> {
                    // 能力条归一化：当前 Tier 列表内最大 overallScore（对齐 Flutter maxScore 归一化）。
                    val maxScore = filtered.maxOfOrNull { it.overallScore } ?: 0.0
                    LazyColumn(
                        state = listState,
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        // key = petName|formName（**禁止用 pokedexNo**）：pokedex_no 是图鉴编号，
                        // 同一编号下可有多条形态（v2 引擎产物实测 T1~T3 分别有 7/12/4 组共用编号，
                        // 如 dex 236「圣代甜甜」9 条口味形态、dex 1「迪莫/圣光迪莫/…」5 条）。重复 key 会
                        // 触发 compose-ui `LayoutNodeSubcompositionsState.subcompose` 抛
                        // IllegalArgumentException「Key "…" was already used…」→ 整页闪退
                        // （2026-10-31 用户反馈：评价页切 T2/T3 崩，T0 因 5 条编号均唯一故正常）。
                        // 该键与 Web `EvaluationRankingView` 行 key、Repository 去重键同源（petName|formName）。
                        itemsIndexed(
                            filtered,
                            key = { _, item -> item.listKey },
                        ) { index, entry ->
                            val ratio = if (maxScore > 0) (entry.overallScore / maxScore).toFloat() else 0f
                            EvaluationRow(
                                entry = entry,
                                rank = index + 1,
                                ratio = ratio.coerceIn(0f, 1f),
                                onClick = {
                                    // 详情按形态身份定位（图鉴号非唯一：多形态共用同一编号）
                                    navController.navigate(
                                        "evaluation_detail/${entry.pokedexNo}" +
                                            "?pet=${Uri.encode(entry.petName)}" +
                                            "&form=${Uri.encode(entry.formName)}",
                                    )
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 评价列表行（对齐 Flutter _buildRankItem：排名徽章 + 立绘 + 精灵名/形态 + 能力条 + 分数）。
 * 容器 = HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 + 0 elevation）。
 */
@Composable
private fun EvaluationRow(
    entry: EvaluationAsset,
    rank: Int,
    ratio: Float,
    onClick: () -> Unit,
) {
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
            // 排名徽章（前 3 金银铜圆，对齐 Flutter _buildRankBadge）
            EvaluationRankBadge(rank = rank)

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 精灵立绘 44（对齐 Flutter _EvaluationAvatar size 44，Android 用 PetSpriteImage 近似）
            // 形态级优先（2026-11-06，CORR-LINEUP-029）：评价资产是形态级记录，带 formName 时
            // 必须按形态取图——否则同一图鉴号下多个形态（圣代甜甜 9 种口味等）全画默认形态。
            PetSpriteImage(
                pinyin = PetAssetMap.getPinyinByFormName(entry.petName, entry.formName)
                    ?: PetAssetMap.getPinyin(entry.petName),
                petName = entry.petName,
                size = 44.dp,
            )

            Spacer(Modifier.width(Tokens.Spacing.Sm))

            // 精灵名 + 形态 + 能力条
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = entry.petName,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                if (entry.formName.isNotBlank()) {
                    Text(
                        text = entry.formName,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 能力条（6dp 圆角 4，底 = 品牌淡色 30%，对齐 Flutter LinearProgressIndicator）
                LinearProgressIndicator(
                    progress = { ratio },
                    color = LoyThemeColors.Primary,
                    trackColor = LoyThemeColors.PrimarySoft.copy(alpha = 0.3f),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .height(6.dp),
                )
            }

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 分数（百分制整数显示，对齐 Flutter titleLarge bold primary）
            Text(
                text = "${entry.overallScore.toInt()}",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
                textAlign = TextAlign.End,
            )
        }
    }
}

/**
 * 排名徽章（对齐 Flutter evaluation_ranking_view._buildRankBadge）：
 * 金 #FFD700 / 银 #C0C0C0 / 铜 #CD7F32 圆底白字，其余灰底次级字。
 */
@Composable
private fun EvaluationRankBadge(rank: Int) {
    val badgeColor: Color
    val textColor: Color
    when (rank) {
        1 -> {
            badgeColor = Tokens.Ranking.MedalGold
            textColor = Color.White
        }
        2 -> {
            badgeColor = Tokens.Ranking.MedalSilver
            textColor = Color.White
        }
        3 -> {
            badgeColor = Tokens.Ranking.MedalBronze
            textColor = Color.White
        }
        else -> {
            badgeColor = LoyThemeColors.SurfaceSecondary
            textColor = LoyThemeColors.TextSecondary
        }
    }

    Box(
        modifier = Modifier
            .size(32.dp)
            .clip(CircleShape)
            .background(badgeColor),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = "$rank",
            fontSize = Tokens.Text.TitleSmallSize,
            fontWeight = FontWeight.Bold,
            color = textColor,
        )
    }
}
