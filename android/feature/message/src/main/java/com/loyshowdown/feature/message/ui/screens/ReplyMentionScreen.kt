package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.background
import com.loyshowdown.core.common.utils.formatEpochMillisTime
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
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
import com.loyshowdown.feature.message.ui.components.navigateToSource
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 回复与@列表页（对齐 Flutter reply_mention_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 数据源：GET /social/notifications/replies?filter=all|mention（分页 + 未读蓝点）
 * - 进入页面：POST /social/notifications/read-by-type（reply + mention）批量已读
 * - 点击条目：POST /social/notifications/{id}/read 单条已读 + 跳转源内容
 * - 真实头像：sender_avatar_url 用 AsyncImage 渲染
 * - 筛选切换：「全部 / 仅@我」→ filter=all / filter=mention
 *
 * 视觉保持 2026-08-23 复刻 Flutter reply_mention_page 的既有实现（左 3 / 右 2 分栏）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReplyMentionScreen(
    navController: NavController,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    // 筛选模式：false = 全部，true = 仅@我（对齐 Flutter ReplyMentionFilter）。
    var mentionOnly by remember { mutableStateOf(false) }
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        // 进入页面按类型批量已读（reply + mention）。
        viewModel.markReplyMentionsRead()
    }

    // 加载列表 + 切换筛选 → 重新拉取对应 filter。
    LaunchedEffect(mentionOnly) {
        viewModel.loadReplyMentions(filter = if (mentionOnly) "mention" else "all")
    }

    val shown = uiState.replyMentions

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_reply_mention" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_reply_mention" },
                title = { Text(stringResource(R.string.reply_mention_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
                // 右上角设置入口（对齐 Flutter AppBar actions：跳转消息设置页）。
                actions = {
                    IconButton(onClick = { navController.navigate("message_settings") }) {
                        Icon(Icons.Filled.Settings, contentDescription = stringResource(R.string.reply_mention_notification_settings))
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
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // 筛选切换条（对齐 Flutter _FilterBar）。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FilterPill(
                    label = stringResource(R.string.reply_mention_filter_all),
                    selected = !mentionOnly,
                    onClick = { mentionOnly = false },
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                FilterPill(
                    label = stringResource(R.string.reply_mention_filter_mention),
                    selected = mentionOnly,
                    onClick = { mentionOnly = true },
                )
            }
            // 筛选条与列表之间的分隔线（对齐 Flutter Divider(height: 1)）。
            HorizontalDivider(
                thickness = 1.dp,
                color = LoyThemeColors.Divider,
            )

            // 列表区域。
            when {
                // 初始加载：全屏 loading。
                uiState.isLoading && shown.isEmpty() -> Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    SkeletonListRows(modifier = Modifier.fillMaxSize())
                }

                // 首次加载失败：错误兜底 + 重试。
                uiState.error != null && shown.isEmpty() -> EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = "加载失败",
                    subtitle = uiState.error,
                    actionLabel = "重试",
                    onAction = { viewModel.loadReplyMentions(filter = if (mentionOnly) "mention" else "all") },
                    modifier = Modifier.fillMaxSize(),
                )

                // 空状态：暂无回复与@（对齐 Flutter _EmptyState，无副标题）。
                shown.isEmpty() -> EmptyState(
                    icon = Icons.Outlined.ChatBubbleOutline,
                    title = "暂无回复与@",
                    modifier = Modifier.fillMaxSize(),
                )

                // 列表：padding 16/8/16/24，条目间距 8 + 分页 footer。
                else -> PullToRefreshBox(
                    isRefreshing = uiState.isRefreshing,
                    onRefresh = { viewModel.loadReplyMentions(filter = if (mentionOnly) "mention" else "all", refresh = true) },
                    modifier = Modifier.fillMaxSize(),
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
                        items(shown, key = { it.id }) { notification ->
                            ReplyMentionCard(
                                notification = notification,
                                onClick = {
                                    // 单条标记已读 + 跳转源内容（B4-8：携带 comment_id 定位评论）。
                                    if (!notification.isRead) {
                                        viewModel.markNotificationRead(notification.id)
                                    }
                                    navigateToSource(
                                        navController,
                                        notification.sourceType,
                                        notification.sourceId,
                                        notification.commentId,
                                    )
                                },
                            )
                        }
                        // 分页 footer：滚到可见时加载下一页。
                        if (uiState.hasMoreReplies) {
                            item(key = "reply_footer") {
                                ReplyListFooter(
                                    isLoading = uiState.isLoadingMore,
                                    onLoadMore = viewModel::loadMoreReplyMentions,
                                )
                            }
                        } else {
                            item {
                                ListFooter(count = shown.size, suffix = stringResource(R.string.count_suffix))
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * 筛选胶囊（对齐 Flutter _FilterChip）：
 * 选中 = 品牌 12% 底 + 品牌 30% 边框 + 品牌字 w600；未选中 = 二级背景 + 弱灰字。
 */
@Composable
private fun FilterPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(
                if (selected) LoyThemeColors.Primary.copy(alpha = 0.12f)
                else LoyThemeColors.BackgroundSecondary,
            )
            .border(
                width = 1.dp,
                color = if (selected) LoyThemeColors.Primary.copy(alpha = 0.3f) else Color.Transparent,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        )
    }
}

/**
 * 单条回复与@卡片（对齐 Flutter _ReplyMentionCard，左 3 / 右 2 分栏）：
 * 左侧：发送者头像 + 昵称（未读蓝点）+ 回复内容 + 时间；
 * 右侧：源内容灰底容器（源类型标签 + 源标题）。
 */
@Composable
private fun ReplyMentionCard(
    notification: MessageViewModel.NotificationUi,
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
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
            verticalAlignment = Alignment.Top,
        ) {
            // ── 左侧（flex 3）：发送者信息 + 回复内容 ──
            Column(modifier = Modifier.weight(3f)) {
                // 发送者头像（32dp 真实头像/首字占位）+ 昵称 + 未读蓝点。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .background(LoyThemeColors.Primary.copy(alpha = 0.15f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        // ADR-049：通知 `sender_avatar_url` 为真实头像，经共享解析器兼容 data URL。
                        val avatarModel = rememberAvatarImageModel(notification.avatarUrl)
                        if (avatarModel == null) {
                            Text(
                                text = notification.username.take(1).ifEmpty { "?" },
                                fontSize = Tokens.Text.LabelMediumSize,
                                fontWeight = FontWeight.SemiBold,
                                color = LoyThemeColors.Primary,
                            )
                        } else {
                            AsyncImage(
                                model = avatarModel,
                                contentDescription = null,
                                modifier = Modifier.size(32.dp).clip(CircleShape),
                            )
                        }
                    }
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = notification.username,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    // 未读蓝点（对齐 Flutter 未读圆点）。
                    if (!notification.isRead) {
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(LoyThemeColors.Primary),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 回复/@ 内容（最多 3 行）。
                Text(
                    text = notification.text,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = 18.sp,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 时间。
                Text(
                    text = formatFullTime(notification.timestamp),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // ── 右侧（flex 2）：源内容标题 + 源类型标签 ──
            Column(
                modifier = Modifier
                    .weight(2f)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.BackgroundSecondary)
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            ) {
                // 源类型标签（品牌 12% 底 + 品牌字）。
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                ) {
                    val ctx = androidx.compose.ui.platform.LocalContext.current
                    Text(
                        text = sourceTypeLabel(ctx, notification.sourceType),
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 源标题（最多 2 行）。
                Text(
                    text = notification.sourceTitle,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 源类型 → 中文标签（对齐 Flutter NotificationSourceType.label）。 */
private fun sourceTypeLabel(context: android.content.Context, sourceType: String): String = when (sourceType) {
    "lineup" -> context.getString(R.string.source_type_lineup)
    "pet_build" -> context.getString(R.string.source_type_pet_build)
    "article" -> context.getString(R.string.source_type_article)
    "comment" -> context.getString(R.string.source_type_comment)
    "user" -> context.getString(R.string.source_type_user)
    else -> context.getString(R.string.source_type_other)
}

/**
 * 分页 footer（可见时加载下一页）。
 */
@Composable
private fun ReplyListFooter(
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

/**
 * 列表底部 footer（对齐 Flutter _ListFooter 无更多态：「共 N 条」）。
 */
@Composable
private fun ListFooter(count: Int, suffix: String) {
    Text(
        text = stringResource(R.string.list_footer_count, count, suffix),
        style = MaterialTheme.typography.bodySmall,
        color = LoyThemeColors.TextTertiary,
        textAlign = TextAlign.Center,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Lg),
    )
}

/** 格式化时间戳为统一 `yyyy年MM月dd日 HH:mm`（本地时区）。 */
private fun formatFullTime(timestamp: Long): String = formatEpochMillisTime(timestamp)
