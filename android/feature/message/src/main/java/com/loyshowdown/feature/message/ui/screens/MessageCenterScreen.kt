package com.loyshowdown.feature.message.ui.screens

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Campaign
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.ClearAll
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.MailOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PersonAddAlt
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import com.loyshowdown.feature.message.viewmodel.MessageCenterViewModel

private val NoticeContentIndent = 72.dp // 布局常量：官方消息内容对齐缩进

/**
 * 消息中心（对齐 Flutter message_center_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 三张快捷入口卡未读角标：GET /social/notifications/unread-count（reply+mention / like / follow）
 * - 官方消息入口角标：GET /api/messages/unread-count；私信入口角标：GET /social/messages/unread-count
 * - 清除提醒：POST /social/notifications/read-all + POST /api/messages/read-all → 角标归零
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MessageCenterScreen(
    navController: NavController,
    viewModel: MessageCenterViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "[MessageCenterScreen] 页面加载")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    var showClearDialog by remember { mutableStateOf(false) }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_message_center" },
        topBar = {
            HarmonyTopBar(
                title = { Text(stringResource(R.string.msg_center_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                // 对齐 Flutter MessageCenterPage AppBar actions：清除提醒 + 三点菜单。
                actions = {
                    // 清除消息提醒（对齐 Flutter clear_all IconButton + _showClearConfirmDialog）。
                    IconButton(onClick = { showClearDialog = true }) {
                        Icon(Icons.Outlined.ClearAll, contentDescription = stringResource(R.string.msg_center_clear_reminders))
                    }
                    // 三点菜单（对齐 Flutter PopupMenuButton：消息设置/通讯录/防骚扰和互动人群设置）。
                    var menuExpanded by remember { mutableStateOf(false) }
                    Box {
                        IconButton(onClick = { menuExpanded = true }) {
                            Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.msg_center_more))
                        }
                        DropdownMenu(
                            expanded = menuExpanded,
                            onDismissRequest = { menuExpanded = false },
                        ) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.msg_center_settings)) },
                                onClick = {
                                    menuExpanded = false
                                    navController.navigate("message_settings")
                                },
                            )
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.msg_center_contacts)) },
                                onClick = {
                                    menuExpanded = false
                                    navController.navigate("contacts")
                                },
                            )
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.msg_center_anti_harass)) },
                                onClick = {
                                    menuExpanded = false
                                    navController.navigate("anti_harassment")
                                },
                            )
                        }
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
            when {
                uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                uiState.error != null -> EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = stringResource(R.string.loading_failed),
                    subtitle = uiState.error,
                    actionLabel = stringResource(R.string.retry),
                    onAction = viewModel::loadMessages,
                    modifier = Modifier.fillMaxSize(),
                )

                else -> {
                    // 区域2：快捷入口（未读角标 = 互动通知按类型分组未读数）。
                    QuickEntriesRow(
                        unreadReplyMention = uiState.notificationUnread.replyAndMention,
                        unreadLike = uiState.notificationUnread.like,
                        unreadFollow = uiState.notificationUnread.follow,
                        onNavigate = { route -> navController.navigate(route) },
                    )
                    // 分隔线（对齐 Flutter Divider(height: 1)）。
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = LoyThemeColors.Divider,
                    )
                    // 区域3：消息列表（官方消息 + 私信，未读角标 = 服务端未读数）。
                    MessageEntryList(
                        listState = listState,
                        officialUnread = uiState.officialUnread,
                        conversationUnread = uiState.conversationUnread,
                        onOfficialClick = { navController.navigate("official_messages") },
                        onConversationClick = { navController.navigate("conversations") },
                    )
                }
            }
        }
    }

    // 清除消息提醒确认框（对齐 Flutter _showClearConfirmDialog）。
    if (showClearDialog) {
        AlertDialog(
            onDismissRequest = { showClearDialog = false },
            title = { Text(stringResource(R.string.msg_center_clear_reminders)) },
                text = { Text(stringResource(R.string.msg_center_clear_confirm_text)) },
            confirmButton = {
                Button(
                    onClick = {
                        showClearDialog = false
                        // POST /social/notifications/read-all + POST /api/messages/read-all，
                        // 成功后角标归零（对齐 Flutter _clearAllNotifications）。
                        viewModel.clearAllReminders()
                    },
                ) {
                    Text(stringResource(R.string.confirm))
                }
            },
            dismissButton = {
                TextButton(onClick = { showClearDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }
}

// ──────────────────────────────────────────────────────────────
// 区域2：快捷入口（对齐 Flutter _QuickEntries / _QuickEntryCard）
// ──────────────────────────────────────────────────────────────

/**
 * 三张快捷入口卡片横排（回复与@ / 收到喜欢 / 新增粉丝）。
 *
 * 未读角标：GET /social/notifications/unread-count 按类型分组
 * （reply+mention / like / follow，99+ 截断），对齐 Flutter unreadSummaryProvider。
 */
@Composable
private fun QuickEntriesRow(
    unreadReplyMention: Int,
    unreadLike: Int,
    unreadFollow: Int,
    onNavigate: (String) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
    ) {
        QuickEntryCard(
            icon = Icons.Outlined.ChatBubbleOutline,
            label = stringResource(R.string.msg_center_reply_mention),
            unreadCount = unreadReplyMention,
            onClick = { onNavigate("reply_mention") },
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(Tokens.Spacing.Md))
        QuickEntryCard(
            icon = Icons.Outlined.FavoriteBorder,
            label = stringResource(R.string.msg_center_likes_received),
            unreadCount = unreadLike,
            onClick = { onNavigate("likes_received") },
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(Tokens.Spacing.Md))
        QuickEntryCard(
            icon = Icons.Outlined.PersonAddAlt,
            label = stringResource(R.string.msg_center_new_followers),
            unreadCount = unreadFollow,
            onClick = { onNavigate("new_followers") },
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * 单个快捷入口卡片。
 *
 * HarmonyUtilityCard 模式（对齐 Flutter HarmonyUtilityCard）：
 * 白底 16dp 圆角 + 右下中性阴影（shadow 4dp / ambient+spot 0x1A000000），无 M3 elevation。
 * 内容 padding 对齐 Flutter：vertical 14 / horizontal 8。
 * 未读角标（[unreadCount] > 0 时显示）：error 底、圆角 8、白字 10sp w600、99+ 截断
 *（对齐 Flutter _QuickEntryCard 角标 Stack，叠加在图标右上角）。
 */
@Composable
private fun QuickEntryCard(
    icon: ImageVector,
    label: String,
    unreadCount: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Md + Tokens.Spacing.Chip, horizontal = Tokens.Spacing.Sm),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // 图标 + 未读角标（对齐 Flutter _QuickEntryCard Stack）。
            Box {
                Icon(
                    imageVector = icon,
                    contentDescription = label,
                    modifier = Modifier.size(28.dp),
                    tint = LoyThemeColors.Primary,
                )
                if (unreadCount > 0) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = 6.dp, y = (-4).dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Md))
                            .background(LoyThemeColors.Error)
                            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = if (unreadCount > 99) "99+" else "$unreadCount",
                            style = MaterialTheme.typography.labelSmall,
                            color = Color.White,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = Tokens.Text.TinySize,
                        )
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// ──────────────────────────────────────────────────────────────
// 区域3：消息列表（对齐 Flutter _MessageListArea）
// ──────────────────────────────────────────────────────────────

/**
 * 官方消息入口 + 私信入口（ListTile 样式）。
 *
 * 未读角标：官方消息 = GET /api/messages/unread-count；私信 = GET /social/messages/unread-count。
 * 视觉对齐 Flutter _MessageListArea（头像 40dp、标题 titleSmall w600、hairline 分隔线）。
 */
@Composable
private fun MessageEntryList(
    listState: LazyListState,
    officialUnread: Int,
    conversationUnread: Int,
    onOfficialClick: () -> Unit,
    onConversationClick: () -> Unit,
) {
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
        item {
            MessageEntryItem(
                icon = Icons.Outlined.Campaign,
                title = stringResource(R.string.msg_center_official),
                subtitle = stringResource(R.string.msg_center_official_subtitle),
                unread = officialUnread,
                onClick = onOfficialClick,
            )
        }
        item {
            HorizontalDivider(
                thickness = 1.dp,
                color = LoyThemeColors.Divider,
                modifier = Modifier.padding(start = NoticeContentIndent),
            )
        }
        item {
            MessageEntryItem(
                icon = Icons.Outlined.MailOutline,
                title = stringResource(R.string.msg_center_private_msg),
                subtitle = stringResource(R.string.msg_center_private_msg_subtitle),
                unread = conversationUnread,
                onClick = onConversationClick,
            )
        }
    }
}

/**
 * 单条消息入口（官方消息 / 私信）。
 */
@Composable
private fun MessageEntryItem(
    icon: ImageVector,
    title: String,
    subtitle: String,
    unread: Int,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 头像（对齐 Flutter CircleAvatar：40dp 圆，Primary 12% 底 + 品牌色图标）。
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(LoyThemeColors.PrimarySoft),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = LoyThemeColors.Primary,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Lg))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (unread > 0) {
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 未读角标（对齐 Flutter：error 底、圆角 10、白字 11sp w600、padding 6/2）。
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Lg))
                    .background(LoyThemeColors.Error)
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = if (unread > 99) "99+" else "$unread",
                    style = MaterialTheme.typography.labelSmall,
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                )
            }
        }
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Icon(
            Icons.Outlined.ChevronRight,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
        )
    }
}
