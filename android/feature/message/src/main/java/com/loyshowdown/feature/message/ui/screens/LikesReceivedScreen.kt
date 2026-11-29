package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.background
import com.loyshowdown.core.common.utils.formatEpochMillisTime
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import com.loyshowdown.feature.message.viewmodel.MessageViewModel
import com.loyshowdown.feature.message.ui.components.ListFooter
import com.loyshowdown.feature.message.ui.components.navigateToSource
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 收到喜欢列表页（对齐 Flutter likes_received_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 数据源：GET /social/notifications/likes（12 小时分组聚合，likeCount + representativeUsers 头像簇）
 * - 进入页面：POST /social/notifications/read-by-type?type=like 批量已读
 * - 点击卡片：跳转源内容（阵容 plaza_lineup / 精灵配置 pet_build_detail / 文章 article_detail）
 *
 * 视觉保持 2026-08-23 复刻 Flutter likes_received_page 的既有实现（_LikeGroupCard 布局）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LikesReceivedScreen(
    navController: NavController,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.loadLikesReceived()
        // 进入页面按类型批量已读（like）。
        viewModel.markNotificationsReadByType("like")
    }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_likes_received" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_likes_received" },
                title = { Text("收到喜欢") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "返回",
                        )
                    }
                },
                // 右上角设置入口（对齐 Flutter AppBar actions：跳转消息设置页）。
                actions = {
                    IconButton(onClick = { navController.navigate("message_settings") }) {
                        Icon(Icons.Filled.Settings, contentDescription = "消息提醒设置")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
    ) { padding ->
        when {
            // 初始加载：全屏 loading。
            uiState.isLoading && uiState.likesReceived.isEmpty() -> Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            }

            // 首次加载失败：错误兜底 + 重试。
            uiState.error != null && uiState.likesReceived.isEmpty() -> EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = "加载失败",
                subtitle = uiState.error,
                actionLabel = "重试",
                onAction = viewModel::loadLikesReceived,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 空状态：暂无喜欢（对齐 Flutter _EmptyState，无副标题）。
            uiState.likesReceived.isEmpty() -> EmptyState(
                icon = Icons.Outlined.FavoriteBorder,
                title = stringResource(R.string.likes_received_empty),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 列表：下拉刷新 + 分页 footer。
            else -> PullToRefreshBox(
                isRefreshing = uiState.isRefreshing,
                onRefresh = { viewModel.loadLikesReceived(refresh = true) },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(
                        start = Tokens.Spacing.Lg,
                        end = Tokens.Spacing.Lg,
                        top = Tokens.Spacing.Sm,
                        bottom = Tokens.Spacing.Xxl,
                    ),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(uiState.likesReceived, key = { it.id }) { group ->
                        LikeGroupCard(
                            group = group,
                            onClick = {
                                navigateToSource(navController, group.sourceType, group.sourceId)
                            },
                        )
                    }
                    // 分页 footer：滚到可见时加载下一页。
                    if (uiState.hasMoreLikes) {
                        item(key = "likes_footer") {
                            LikesListFooter(
                                isLoading = uiState.isLoadingMore,
                                onLoadMore = viewModel::loadMoreLikesReceived,
                            )
                        }
                    } else {
                        item {
                            ListFooter(count = uiState.likesReceived.size, suffix = stringResource(R.string.count_suffix))
                        }
                    }
                }
            }
        }
    }
}

/**
 * 单条「收到喜欢」聚合卡片（对齐 Flutter _LikeGroupCard 布局）：
 * 顶部行：源类型标签 + 「X人喜欢」→ 中部：源标题 → 底部行：代表性用户头像簇 + 最新点赞时间。
 *
 * HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影（ambient/spot 0x1A000000），无 M3 elevation。
 */
@Composable
private fun LikeGroupCard(
    group: MessageViewModel.LikeGroupUi,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        ) {
            // 顶部行：源类型标签 + 「N人喜欢」。
            Row(verticalAlignment = Alignment.CenterVertically) {
                // 本文件已有单参 sourceTypeLabel；勿用 ReplyMentionScreen 的两参 private 版本（跨文件不可访问）。
                SourceTypeChip(label = sourceTypeLabel(group.sourceType))
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "${group.likeCount}人喜欢",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 中部：源标题。
            Text(
                text = group.sourceTitle,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.TextPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Md))
            // 底部行：代表性用户头像簇（最多 3 个，对齐 Flutter representativeUsers）+ 最新点赞时间。
            Row(verticalAlignment = Alignment.CenterVertically) {
                val users = group.representativeUsers.take(3)
                users.forEachIndexed { index, user ->
                    AvatarWithBorder(
                        avatarUrl = user.avatarUrl,
                        nickname = user.nickname,
                        // 头像簇重叠：第 2 个起左移 10dp（对齐 Flutter Stack + Positioned 偏移）。
                        modifier = Modifier.offset(x = if (index == 0) 0.dp else (-10).dp),
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Md))
                if (group.latestCreatedAt > 0L) {
                    Text(
                        text = formatFullTime(group.latestCreatedAt),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }
        }
    }
}

/**
 * 带卡片色描边的圆形头像（28dp，对齐 Flutter _AvatarCircle）。
 */
@Composable
private fun AvatarWithBorder(
    avatarUrl: String?,
    nickname: String?,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(LoyThemeColors.Primary.copy(alpha = 0.15f))
            .border(
                width = 1.5.dp,
                color = MaterialTheme.colorScheme.surface,
                shape = CircleShape,
            ),
        contentAlignment = Alignment.Center,
    ) {
        // ADR-049：`representative_users[].avatar_url` 为真实头像，经共享解析器兼容 data URL。
        val avatarModel = rememberAvatarImageModel(avatarUrl)
        if (avatarModel == null) {
            Text(
                text = nickname?.take(1).orEmpty().ifEmpty { "?" },
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.Primary,
            )
        } else {
            AsyncImage(
                model = avatarModel,
                contentDescription = null,
                modifier = Modifier.size(28.dp).clip(CircleShape),
            )
        }
    }
}

/**
 * 源类型标签 chip（对齐 Flutter _SourceTypeChip）：品牌 12% 底 + 品牌文字，圆角 4，padding 6/2，10sp w600。
 */
@Composable
private fun SourceTypeChip(label: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Primary,
        )
    }
}

/** 源类型 → 中文标签（对齐 Flutter NotificationSourceType.label：阵容 / 精灵配置 / 文章 / 评论 / 用户）。 */
private fun sourceTypeLabel(sourceType: String): String = when (sourceType) {
    "lineup" -> "阵容"
    "pet_build" -> "精灵配置"
    "article" -> "文章"
    "comment" -> "评论"
    "user" -> "用户"
    else -> "内容"
}

/**
 * 分页 footer（可见时加载下一页）。
 */
@Composable
private fun LikesListFooter(
    isLoading: Boolean,
    onLoadMore: () -> Unit,
) {
    LaunchedEffect(Unit) {
        if (!isLoading) onLoadMore()
    }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Md),
        contentAlignment = Alignment.Center,
    ) {
        if (isLoading) {
            CircularProgressIndicator(
                color = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
        } else {
            Text(
                text = "加载更多…",
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 格式化时间（epoch millis → 统一 `yyyy年MM月dd日 HH:mm`）。 */
private fun formatFullTime(timestamp: Long): String = formatEpochMillisTime(timestamp)
