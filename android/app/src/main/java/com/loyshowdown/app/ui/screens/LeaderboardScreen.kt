package com.loyshowdown.app.ui.screens

import android.util.Log
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.EmojiEvents
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.model.LeaderboardEntry
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.battleui.BattleListViewModel
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.LeaderboardViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * 排行榜（对齐 Flutter leaderboard_page，严格 1:1 单列表）。
 *
 * UI 结构（对齐 Flutter v1.2，2026-08-22 逐页复刻 / 2026-09-16 分页与刷新对齐）：
 * - 顶部固定胜率卡片（总场次/胜/负 + 胜率，数据与「对局记录」同源：
 *   BattleListViewModel 本地对局，对齐 Flutter _battleStatsOf）
 * - 列表：排名徽章（前 3 金银铜圆）+ 头像 + 昵称 + AI/我 标签 + 评分 + 胜率
 * - 我的排名行品牌色高亮；不在当前列表时底部「我的排名」固定区（对齐 Flutter _FixedMyEntrySection）；
 *   榜内时自动滚动垂直居中（对齐 Flutter _centerMyRow 两段式）
 * - 下拉刷新（PullToRefreshBox，对齐 Flutter RefreshIndicator：保留旧数据防闪烁）
 * - 分页：每页 20 滚动近底部追加 + footer 三态（loading spinner / 失败重试 / 共 N 人上榜，
 *   对齐 Flutter _ListFooter）；我的排名不在列表时自动补页至多 400 条（对齐 _loadUntilMyEntry）
 *
 * 实际实现效果（2026-08-21）：
 * - 端点修正为 GET /leaderboard（生产契约，裸数组 + page/page_size 分页），移除原 Android 双 Tab「精灵排行」扩展
 * - 数据经 LeaderboardViewModel → LeaderboardRepository 加载
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-006（LazyColumn）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LeaderboardScreen(
    navController: NavController,
    viewModel: LeaderboardViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "[LeaderboardScreen] 页面加载")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 顶部胜率卡片的场次统计（与「对局记录」同源；ADR-293：统一视图 = 云端 PVP + 本机记录）。
    // 场次口径：wins = result=='win'，losses = result=='loss'，其余（未判定/进行中）
    // 只计入「总场次」展示、不进胜率分母（见 WinRateCard；ADR-252 三端同式）。
    val battleListViewModel: BattleListViewModel = hiltViewModel()
    val battleState by battleListViewModel.uiState.collectAsStateWithLifecycle()
    val battleStats = remember(battleState.items) {
        Triple(
            battleState.items.size,
            battleState.items.count { it.result == "win" },
            battleState.items.count { it.result == "loss" },
        )
    }

    // 榜单列表滚动状态（供右下角「回到顶部」浮球判定显隐）。
    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_leaderboard" },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(listState = listState)
        },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_leaderboard" },
                title = { Text(stringResource(R.string.leaderboard_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.leaderboard_back))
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
            // 顶部胜率卡片：固定在滚动列表之外，加载/空/错误/列表状态都常驻（对齐 Flutter build 中 WinRateCard）。
            WinRateCard(
                total = battleStats.first,
                wins = battleStats.second,
                losses = battleStats.third,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            )

            when {
                uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                uiState.error != null && uiState.entries.isEmpty() -> EmptyState(
                    icon = Icons.Outlined.BarChart,
                    title = stringResource(R.string.leaderboard_load_failed),
                    subtitle = uiState.error,
                    actionLabel = stringResource(R.string.leaderboard_retry),
                    onAction = viewModel::refresh,
                    modifier = Modifier.fillMaxSize(),
                )

                uiState.entries.isEmpty() -> {
                    // 空态可下拉刷新（对齐 Flutter 空态 RefreshIndicator 包裹）。
                    PullToRefreshBox(
                        isRefreshing = uiState.isRefreshing,
                        onRefresh = viewModel::refresh,
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        EmptyState(
                            // 对齐 Flutter _EmptyState：排行榜尚未生成，每日 4:00 更新
                            icon = Icons.Outlined.EmojiEvents,
                            title = stringResource(R.string.leaderboard_not_generated),
                            subtitle = stringResource(R.string.leaderboard_update_time),
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }

                else -> {
                    val myEntry = uiState.myEntry
                    // 我的排名是否已在当前列表中（对齐 Flutter myEntryInList）。
                    val myEntryInList = myEntry != null &&
                        uiState.entries.any { it.playerId == myEntry.playerId }

                    // 滚动近底部预加载（对齐 Flutter ScrollController 距底 200px 触发 loadMore；
                    // 以「剩余不足 3 项」近似阈值）。
                    val nearBottom by remember {
                        derivedStateOf {
                            val info = listState.layoutInfo
                            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: 0
                            lastVisible >= info.totalItemsCount - 3
                        }
                    }
                    LaunchedEffect(nearBottom) {
                        if (nearBottom) viewModel.loadMore()
                    }

                    // 「我的排名」自动滚动居中（对齐 Flutter _centerMyRow 两段式定位：
                    // 先 animateScrollToItem 跳至目标项触发构建，再按视口垂直居中微调；
                    // 仅在本次数据周期执行一次，由 VM 的 autoScrollPending 守卫，
                    // 补页至 400 条仍未上榜时自然放弃（index 恒 <0，不滚动不清标记）。
                    val myPlayerId = myEntry?.playerId
                    LaunchedEffect(myPlayerId, uiState.autoScrollPending, uiState.entries.size) {
                        if (!uiState.autoScrollPending || myPlayerId == null) return@LaunchedEffect
                        val index = uiState.entries.indexOfFirst { it.playerId == myPlayerId }
                        if (index < 0) return@LaunchedEffect
                        listState.animateScrollToItem(index)
                        val itemInfo = listState.layoutInfo.visibleItemsInfo
                            .firstOrNull { it.index == index }
                        if (itemInfo != null) {
                            val viewportCenter = (
                                listState.layoutInfo.viewportStartOffset +
                                    listState.layoutInfo.viewportEndOffset
                                ) / 2
                            val delta = itemInfo.offset + itemInfo.size / 2 - viewportCenter
                            if (abs(delta) > 4) {
                                listState.animateScrollBy(delta.toFloat(), tween(durationMillis = 300))
                            }
                        }
                        viewModel.onMyRowScrolled()
                    }

                    // 下拉刷新：重置到首页并同步我的排名（对齐 Flutter RefreshIndicator；旧数据保留防闪烁）。
                    PullToRefreshBox(
                        isRefreshing = uiState.isRefreshing,
                        onRefresh = viewModel::refresh,
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxSize(),
                            // 对齐 Flutter ListView.padding fromLTRB(16, 8, 16, 24)，item 间距 8
                            contentPadding = PaddingValues(
                                start = Tokens.Spacing.Lg,
                                end = Tokens.Spacing.Lg,
                                top = Tokens.Spacing.Sm,
                                bottom = Tokens.Spacing.Xxl,
                            ),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            items(uiState.entries, key = { it.playerId }) { entry ->
                                LeaderboardRow(
                                    entry = entry,
                                    isMe = entry.playerId == myEntry?.playerId,
                                )
                            }

                            // 我的排名不在当前列表时，底部固定「我的排名」区块（对齐 Flutter _FixedMyEntrySection）。
                            if (myEntry != null && !myEntryInList) {
                                item(key = "my_entry") {
                                    FixedMyEntrySection(entry = myEntry)
                                }
                            }

                            // 列表底部 footer（对齐 Flutter _ListFooter：loading / error+重试 / 共 N 人上榜）。
                            item(key = "footer") {
                                ListFooter(
                                    isLoadingMore = uiState.isLoadingMore,
                                    error = uiState.error,
                                    hasMore = uiState.hasMore,
                                    total = uiState.entries.size,
                                    onRetry = viewModel::loadMore,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * 顶部胜率卡片（对齐 Flutter WinRateCard）：
 * HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 0x1A000000 + 0 elevation）。
 * 左区：胜率标签 + 品牌色大数字；竖分隔线；右区：总场次/胜/负 三列统计。
 */
@Composable
private fun WinRateCard(
    total: Int,
    wins: Int,
    losses: Int,
    modifier: Modifier = Modifier,
) {
    // 胜率分母 = wins + losses（已判定局）。未判定局（result 既非 win 也非 loss）
    // 不进分子也不进分母——用户口径「不然没法统计的会污染池子」（ADR-252 / Web
    // LeaderboardPage 同式）。total 仍展示为「总场次」，含未判定局，两者语义不同。
    // 2026-11-08 修正：原式 wins/total 会把未判定局当败局稀释胜率，且注释自述「对齐
    // Flutter」= 基准倒置（Flutter 参考端已冻结，不再作基准）。
    val decided = wins + losses
    val winRateText = if (decided == 0) "--" else "${(wins * 100.0 / decided).roundToInt()}%"

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 左区：胜率（品牌色大数字，对齐 Flutter 左区 Column）
            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.Start,
            ) {
                Text(
                    text = stringResource(R.string.leaderboard_win_rate),
                    style = MaterialTheme.typography.bodySmall,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = winRateText,
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Display,
                    color = LoyThemeColors.Primary,
                )
            }
            // 竖向分隔线（1dp 宽 48dp 高，对齐 Flutter Container(width:1, height:48)）
            Box(
                modifier = Modifier
                    .width(1.dp)
                    .height(48.dp)
                    .background(LoyThemeColors.Divider),
            )
            Spacer(Modifier.width(Tokens.Spacing.Lg))
            // 右区：场次统计三列
            Row(modifier = Modifier.weight(1f)) {
                WinRateStatColumn(label = stringResource(R.string.leaderboard_stats_total), value = "$total")
                WinRateStatColumn(label = stringResource(R.string.leaderboard_stats_wins), value = "$wins")
                WinRateStatColumn(label = stringResource(R.string.leaderboard_stats_losses), value = "$losses")
            }
        }
    }
}

/** 胜率卡片右侧单列统计（数值 + 标签，对齐 Flutter _WinRateStatColumn）。 */
@Composable
private fun RowScope.WinRateStatColumn(label: String, value: String) {
    Column(
        modifier = Modifier.weight(1f),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.W700,
            letterSpacing = Tokens.Text.LetterSpacing.Title,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/** 「我的排名」固定区块：分隔标题 + 我的排名行（对齐 Flutter _FixedMyEntrySection）。 */
@Composable
private fun FixedMyEntrySection(entry: LeaderboardEntry) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        SectionTitle(title = stringResource(R.string.leaderboard_my_rank))
        LeaderboardRow(entry = entry, isMe = true)
        Spacer(Modifier.height(Tokens.Spacing.Sm))
    }
}

/**
 * 列表底部 footer（对齐 Flutter _ListFooter 三态，分支优先级一致）：
 * 加载更多中 → spinner；加载失败 → 错误文案 + 重试（保留已加载列表）；无更多 → 「共 N 人上榜」。
 * hasMore 为 true 且无错误无加载时 footer 不渲染（对齐 Flutter SizedBox.shrink）。
 */
@Composable
private fun ListFooter(
    isLoadingMore: Boolean,
    error: String?,
    hasMore: Boolean,
    total: Int,
    onRetry: () -> Unit,
) {
    when {
        isLoadingMore -> Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Lg),
            contentAlignment = Alignment.Center,
        ) {
            CircularProgressIndicator(
                color = LoyThemeColors.Primary,
                modifier = Modifier.size(24.dp),
                strokeWidth = 2.5.dp,
            )
        }

        error != null -> Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Md),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = error,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.Error,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            OutlinedButton(
                onClick = onRetry,
                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md),
            ) {
                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(stringResource(R.string.leaderboard_retry))
            }
        }

        !hasMore -> Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Lg),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = stringResource(R.string.leaderboard_footer_format, total),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/**
 * 单行排行条目（对齐 Flutter _LeaderboardRow：排名徽章 + 头像 + 昵称 + 评分 + 胜率）。
 * 普通行 = HarmonyUtilityCard 模式；我的行 = 品牌色半透明底 + 1px 边框高亮
 * （对齐 Flutter 毛玻璃 BackdropFilter 高亮，模糊过渡在 Compose 端以半透明底近似）。
 */
@Composable
private fun LeaderboardRow(
    entry: LeaderboardEntry,
    isMe: Boolean,
) {
    val context = LocalContext.current
    val isTop3 = entry.rank in 1..3

    val rowContent: @Composable () -> Unit = {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 排名徽章（前 3 金银铜圆，其余数字；对齐 Flutter _RankBadge）
            RankBadge(rank = entry.rank)

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 头像（36 圆，对齐 Flutter _LeaderboardAvatar）
            LeaderboardAvatar(entry = entry)

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 昵称 + AI/我 标签 + 场次胜率
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = if (entry.isAnonymous) stringResource(R.string.leaderboard_anonymous) else entry.nickname,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (entry.isAi) {
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        AiTag()
                    }
                    if (isMe) {
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        MeTag()
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = context.getString(R.string.leaderboard_battle_stats_format, entry.totalGames, entry.winRate),
                    style = MaterialTheme.typography.bodySmall,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextTertiary,
                )
            }

            // 评分（前 3 名用奖牌色，对齐 Flutter 右列 Column）
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    text = "${entry.rating.toInt()}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = if (isTop3) MedalColor(entry.rank) else LoyThemeColors.TextPrimary,
                )
                Text(
                    text = stringResource(R.string.leaderboard_rating),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }

    if (isMe) {
        // 我的行：品牌色 14% 底 + 1px 品牌色边框 + 16 圆角（对齐 Flutter 毛玻璃高亮 Container 装饰）。
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Xl))
                .background(LoyThemeColors.Primary.copy(alpha = 0.14f))
                .border(1.dp, LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Xl)),
        ) {
            rowContent()
        }
    } else {
        // 普通行：HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 + 0 elevation）。
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            color = MaterialTheme.colorScheme.surface,
        ) {
            rowContent()
        }
    }
}

/**
 * 排名徽章（对齐 Flutter _RankBadge）：
 * 前 3 名奖牌色圆底（金 #FFD700 / 银 #C0C0C0 / 铜 #CD7F32）+ 白字 16 bold；
 * 其余 32 宽数字 titleMedium w600 次级色居中。
 */
@Composable
private fun RankBadge(rank: Int) {
    val isTop3 = rank in 1..3
    if (isTop3) {
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(CircleShape)
                .background(MedalColor(rank)),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = "$rank",
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.Bold,
                color = Color.White,
            )
        }
    } else {
        Box(
            modifier = Modifier.width(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = "$rank",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextSecondary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** 前 3 名奖牌色（金/银/铜，对齐 Flutter _medalColors）。 */
private fun MedalColor(rank: Int): Color = when (rank) {
    1 -> Tokens.Ranking.MedalGold
    2 -> Tokens.Ranking.MedalSilver
    else -> Tokens.Ranking.MedalBronze
}

/**
 * 排行榜头像（对齐 Flutter _LeaderboardAvatar）：
 * 匿名 → 灰底 person 图标；有头像 URL → 真实头像（失败回退首字母）；否则品牌淡底首字母。
 *
 * ADR-049（2026-09-20）：`entry.avatarUrl` 为服务端真实头像；**AI 玩家 / 已删除账号为 null**
 * → 保持首字母占位（合法语义，禁止伪造）。URL 经 [rememberAvatarImageModel] 解析，
 * 兼容 http(s) 与客户端上送的 `data:` URL 两种形态（L2-011 单一实现）。
 */
@Composable
private fun LeaderboardAvatar(entry: LeaderboardEntry) {
    if (entry.isAnonymous) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(LoyThemeColors.Background),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Filled.Person,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(20.dp),
            )
        }
        return
    }

    val initial = entry.nickname.take(1).uppercase()
    Box(
        modifier = Modifier
            .size(36.dp)
            .clip(CircleShape)
            .background(LoyThemeColors.Primary.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center,
    ) {
        val avatarModel = rememberAvatarImageModel(entry.avatarUrl)
        if (avatarModel != null) {
            SubcomposeAsyncImage(
                model = avatarModel,
                contentDescription = entry.nickname,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(36.dp)
                    .clip(CircleShape),
                error = { AvatarInitial(initial) },
                loading = { AvatarInitial(initial) },
            )
        } else {
            AvatarInitial(initial)
        }
    }
}

/** 头像首字母占位（对齐 Flutter CircleAvatar child 首字母 14 bold 品牌色）。 */
@Composable
private fun AvatarInitial(initial: String) {
    Text(
        text = initial,
        fontSize = Tokens.Text.TitleSmallSize,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.Primary,
    )
}

/** AI 玩家标签（对齐 Flutter _AiTag：warning 15% 底 + warning 字 10 w600）。 */
@Composable
private fun AiTag() {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = LoyThemeColors.Warning.copy(alpha = 0.15f),
    ) {
        Text(
            text = "AI",
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Warning,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
        )
    }
}

/** 「我」标签（对齐 Flutter _MeTag：primary 15% 底 + primary 字 10 w600）。 */
@Composable
private fun MeTag() {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = LoyThemeColors.Primary.copy(alpha = 0.15f),
    ) {
        Text(
            text = stringResource(R.string.leaderboard_me_tag),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Primary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
        )
    }
}
