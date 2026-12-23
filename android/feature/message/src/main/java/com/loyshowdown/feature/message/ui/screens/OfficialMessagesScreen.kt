package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.background
import com.loyshowdown.core.common.utils.formatEpochMillisTime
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
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.Lock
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
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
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
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import com.loyshowdown.feature.message.ui.components.LoginGuideState
import com.loyshowdown.feature.message.viewmodel.MessageViewModel
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 将官方消息类型字符串映射为中文标签（对齐 Flutter _TypeChip 文案）。
 *
 * - "announcement" → "系统公告"
 * - "system" → "系统更新"
 * - "event" → "活动通知"
 * - 其他 → "政策变更"（兜底）
 */
private fun messageTypeLabel(context: android.content.Context, type: String): String = when (type) {
    "announcement" -> context.getString(R.string.official_msg_type_announcement)
    "system" -> context.getString(R.string.official_msg_type_system)
    "event" -> context.getString(R.string.official_msg_type_event)
    else -> context.getString(R.string.official_msg_type_other)
}

/**
 * 官方消息页（忠实复刻 Flutter official_messages_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 数据源：GET /api/messages（真实数据 + 分页 footer + 下拉刷新）
 * - 进入页面：POST /api/messages/read-all 批量标记已读（清除入口角标）
 * - 展开未读消息：POST /api/messages/{id}/read 单条标记已读（未读蓝点消失）
 *
 * 视觉保持 2026-08-23 复刻 Flutter official_messages_page 的既有实现。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OfficialMessagesScreen(
    navController: NavController,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.loadOfficialMessages()
        // 进入页面批量标记已读（对齐 Flutter _loadOfficialMessages 后的 markAllOfficialMessagesRead）。
        viewModel.markAllOfficialRead()
    }

    // 各消息的展开状态（id → 是否展开正文，对齐 Flutter _expanded Map）。
    val expandedIds = remember { mutableStateListOf<String>() }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_official_messages" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_official_messages" },
                title = { Text(stringResource(R.string.official_msg_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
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
            uiState.isLoading && uiState.officialMessages.isEmpty() -> Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            }

            // 未登录引导（对齐 Flutter official_messages_page：错误含「登录」→
            // _LoginPrompt，lock_outline 64 + 错误文案 + 「去登录」按钮；
            // 此前落「加载失败+重试」兜底，属登录分支缺失回归）。
            uiState.error?.contains("登录") == true && uiState.officialMessages.isEmpty() -> LoginGuideState(
                icon = Icons.Outlined.Lock,
                title = uiState.error ?: "请先登录",
                buttonText = stringResource(R.string.conversation_login_button),
                onLogin = { navController.navigate("login") },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 首次加载失败：错误兜底 + 重试。
            uiState.error != null && uiState.officialMessages.isEmpty() -> EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = stringResource(R.string.loading_failed),
                subtitle = uiState.error,
                actionLabel = stringResource(R.string.retry),
                onAction = viewModel::loadOfficialMessages,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 空状态：暂无消息（对齐 Flutter _EmptyState）。
            uiState.officialMessages.isEmpty() -> EmptyState(
                icon = Icons.Outlined.Inbox,
                title = stringResource(R.string.official_msg_empty),
                subtitle = stringResource(R.string.official_msg_empty_subtitle),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 列表：下拉刷新 + 分页 footer。
            else -> PullToRefreshBox(
                isRefreshing = uiState.isRefreshing,
                onRefresh = { viewModel.loadOfficialMessages(refresh = true) },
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
                    items(uiState.officialMessages, key = { it.id }) { message ->
                        val isExpanded = message.id in expandedIds
                        OfficialMessageCard(
                            message = message,
                            isExpanded = isExpanded,
                            claiming = uiState.claimingMessageId == message.id,
                            claimError = if (uiState.claimErrorId == message.id) uiState.claimError else null,
                            onClaim = { viewModel.claimOfficialCoin(message) },
                            // ADR-523：关联反馈对话直达（我的提交 Tab + 自动展开目标反馈）。
                            onOpenFeedback = { feedbackId ->
                                navController.navigate("feedback?tab=mine&feedbackId=$feedbackId")
                            },
                            onToggleExpand = {
                                if (isExpanded) {
                                    expandedIds.remove(message.id)
                                } else {
                                    expandedIds.add(message.id)
                                    // 展开未读消息 → 单条标记已读（未读蓝点消失）。
                                    if (!message.isRead) {
                                        viewModel.markAsRead(message.id)
                                    }
                                }
                            },
                        )
                    }
                    // 分页 footer：滚到可见时加载下一页。
                    if (uiState.hasMoreOfficial) {
                        item(key = "official_footer") {
                            OfficialListFooter(
                                isLoading = uiState.isLoadingMore,
                                onLoadMore = viewModel::loadMoreOfficialMessages,
                            )
                        }
                    } else {
                        item {
                            ListFooter(count = uiState.officialMessages.size, suffix = stringResource(R.string.official_msg_count_suffix))
                        }
                    }
                }
            }
        }
    }
}

/**
 * 单条官方消息卡片（对齐 Flutter _MessageCard）：
 * 未读蓝点 + 类型标签 + 时间（顶部行）→ 标题 → 正文（收起/展开）→ 展开/收起按钮。
 *
 * HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影（ambient/spot 0x1A000000），无 M3 elevation。
 */
@Composable
private fun OfficialMessageCard(
    message: MessageViewModel.OfficialMessageUi,
    isExpanded: Boolean,
    claiming: Boolean,
    claimError: String?,
    onClaim: () -> Unit,
    onOpenFeedback: (String) -> Unit,
    onToggleExpand: () -> Unit,
) {
    Surface(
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
            // ── 顶部行：未读蓝点 + 类型标签 + 时间 ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                // 未读蓝点（已读消息不显示，保持视觉简洁）。
                if (!message.isRead) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(LoyThemeColors.Primary),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                TypeChip(type = message.type)
                Spacer(Modifier.weight(1f))
                Text(
                    text = formatFullTime(message.timestamp),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // ── 标题（未读加粗，与已读视觉区分）──
            Text(
                text = message.title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = if (message.isRead) FontWeight.Medium else FontWeight.Bold,
                letterSpacing = Tokens.Text.LetterSpacing.Body,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 正文（收起最多 2 行，展开全量）──
            Text(
                text = message.body,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
                lineHeight = 18.sp,
                maxLines = if (isExpanded) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
            )

            // ── 币附件（B4-1 对齐 Web claimOfficialMessageCoin）：金额行 + 领取/已领取态 ──
            if (message.hasGrant) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = stringResource(
                            R.string.official_msg_coin_grant,
                            message.coinGrantAmount ?: 0L,
                        ),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = LoyThemeColors.Accent,
                    )
                    Spacer(Modifier.weight(1f))
                    when {
                        message.isClaimed -> Text(
                            text = stringResource(R.string.official_msg_coin_claimed),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                        claiming -> Text(
                            text = stringResource(R.string.official_msg_coin_claiming),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                        else -> Text(
                            text = stringResource(R.string.official_msg_coin_claim),
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(LoyThemeColors.PrimarySoft)
                                .clickable(onClick = onClaim)
                                .padding(
                                    horizontal = Tokens.Spacing.Md,
                                    vertical = Tokens.Spacing.Xs,
                                ),
                        )
                    }
                }
                if (claimError != null) {
                    Text(
                        text = claimError,
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Error,
                        modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                    )
                }
            }

            // ── ADR-523：关联会话直达入口（仅服务端结构化 link_type/link_id 命中时渲染）──
            val feedbackLinkId = message.linkId?.takeIf { message.linkType == "feedback" && it.isNotBlank() }
            if (feedbackLinkId != null) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = stringResource(R.string.official_msg_view_conversation),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Pill))
                        .background(LoyThemeColors.PrimarySoft)
                        .clickable { onOpenFeedback(feedbackLinkId) }
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                )
            }

            // ── 展开/收起按钮（正文较长时显示）──
            if (shouldShowToggle(message.body)) {
                Row(
                    modifier = Modifier
                        .clickable(onClick = onToggleExpand)
                        .padding(top = Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(if (isExpanded) R.string.collapse else R.string.expand),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.Primary,
                )
                Icon(
                    imageVector = if (isExpanded) {
                        Icons.Filled.KeyboardArrowUp
                    } else {
                        Icons.Filled.KeyboardArrowDown
                    },
                    contentDescription = stringResource(if (isExpanded) R.string.collapse else R.string.expand),
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
        }
    }
}

/**
 * 消息类型标签 chip（对齐 Flutter _TypeChip）：品牌 15% 底 + 品牌文字，圆角 4，padding 8/3，11sp w600。
 */
@Composable
private fun TypeChip(type: String) {
    val context = androidx.compose.ui.platform.LocalContext.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.Primary.copy(alpha = 0.15f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
    ) {
        Text(
            text = messageTypeLabel(context, type),
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Primary,
        )
    }
}

/**
 * 是否需要「展开/收起」按钮：含换行符或长度 > 80（对齐 Flutter _shouldShowToggleButton）。
 */
private fun shouldShowToggle(content: String): Boolean =
    content.contains('\n') || content.length > 80

/**
 * 分页 footer（可见时加载下一页）。
 */
@Composable
private fun OfficialListFooter(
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
                text = stringResource(R.string.load_more),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/**
 * 列表底部 footer（对齐 Flutter _ListFooter 无更多态：「共 N 条消息」）。
 */
@Composable
private fun ListFooter(count: Int, suffix: String) {
    Text(
        text = "共 $count $suffix",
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
