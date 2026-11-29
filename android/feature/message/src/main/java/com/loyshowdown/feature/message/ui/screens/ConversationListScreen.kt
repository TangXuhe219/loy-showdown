package com.loyshowdown.feature.message.ui.screens

import android.net.Uri
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.outlined.AddComment
import androidx.compose.material.icons.outlined.MailOutline
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import com.loyshowdown.core.ui.components.ConfirmDialog
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.message.ui.components.LoginGuideState
import com.loyshowdown.feature.message.viewmodel.MessageViewModel
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import java.util.Locale
import com.loyshowdown.core.ui.components.SkeletonListRows

/**
 * 会话列表（对齐 Flutter conversation_list_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 数据源 GET /social/messages（分页 + 服务端置顶优先排序 + 未读角标 99+）
 * - 「发起私信」对话框 → POST /social/messages → 成功跳转 Chat（带 peer 昵称/头像参数）
 * - 长按会话弹出底部菜单（置顶/取消置顶、删除会话）→ POST pin / DELETE
 * - 下拉刷新（PullToRefreshBox）+ 底部 footer 分页加载更多
 * - 未登录引导：列表空且未登录时展示「请先登录」+ 去登录按钮
 * - 最后消息「我: 」前缀由 ViewModel 依据 is_last_message_from_me 生成
 * - 真实头像：会话对端 avatar_url 存在时用 AsyncImage 渲染
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConversationListScreen(
    navController: NavController,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    var showStartConversationDialog by remember { mutableStateOf(false) }
    // 长按选中的会话（弹出底部操作菜单）。
    var menuConversation by remember { mutableStateOf<MessageViewModel.ConversationUi?>(null) }
    var deleteTarget by remember { mutableStateOf<MessageViewModel.ConversationUi?>(null) }

    val listState = rememberLazyListState()

    LaunchedEffect(Unit) {
        viewModel.loadConversations()
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_conversation_list" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_conversation_list" },
                title = { Text(stringResource(R.string.conversation_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.conversation_cd_back))
                    }
                },
                // 右上角「发起私信」按钮（对齐 Flutter add_comment_outlined IconButton）。
                actions = {
                    IconButton(onClick = { showStartConversationDialog = true }) {
                        Icon(Icons.Outlined.AddComment, contentDescription = stringResource(R.string.conversation_cd_new_message))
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
        // 未登录引导（对齐 Flutter 未登录空态：引导登录后使用私信）。
        if (uiState.error == "请先登录") {
            LoginGuideState(
                icon = Icons.Outlined.MailOutline,
                title = stringResource(R.string.conversation_login_title),
                subtitle = stringResource(R.string.conversation_login_subtitle),
                buttonText = stringResource(R.string.conversation_login_button),
                onLogin = { navController.navigate("login") },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )
        } else if (uiState.conversations.isEmpty() && !uiState.isLoading && !uiState.isRefreshing) {
            // 空状态（对齐 Flutter _EmptyState：mail_outline 64 + 「暂无私信」+ 引导文案）。
            ConversationEmptyState(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )
        } else {
            PullToRefreshBox(
                isRefreshing = uiState.isRefreshing,
                onRefresh = { viewModel.loadConversations(refresh = true) },
                modifier = Modifier.fillMaxSize().padding(padding),
            ) {
                if (uiState.conversations.isEmpty() && uiState.isLoading) {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center,
                    ) { SkeletonListRows(modifier = Modifier.fillMaxSize()) }
                } else {
                    LazyColumn(
                        state = listState,
                        // 平铺列表：无水平 padding、无卡片、无项间距（对齐 Flutter ListView.builder vertical 4）。
                        contentPadding = PaddingValues(vertical = Tokens.Spacing.Xs),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(uiState.conversations, key = { it.id }) { conversation ->
                            ConversationItem(
                                conversation = conversation,
                                onClick = {
                                    navController.navigate(chatRoute(conversation))
                                },
                                onLongClick = { menuConversation = conversation },
                            )
                        }
                        // 分页 footer：滚到可见时加载下一页。
                        if (uiState.hasMoreConversations) {
                            item(key = "conversation_footer") {
                                ListLoadingFooter(
                                    isLoading = uiState.isLoadingMore,
                                    onLoadMore = viewModel::loadMoreConversations,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    // ── 发起私信对话框（对齐 Flutter _showStartConversationDialog：输入对方账号 ID） ──
    if (showStartConversationDialog) {
        var peerId by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showStartConversationDialog = false },
            title = { Text(stringResource(R.string.conversation_start_title)) },
            text = {
                // 基座输入框（B54 W1 回填）：LoyTextField 已补 label 槽位（静态标签，渲染在框上方）
                LoyTextField(
                    value = peerId,
                    onValueChange = { peerId = it },
                    label = stringResource(R.string.conversation_peer_id_label),
                    placeholder = stringResource(R.string.conversation_peer_id_placeholder),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    enabled = peerId.isNotBlank(),
                    onClick = {
                        val target = peerId.trim()
                        showStartConversationDialog = false
                        // POST /social/messages → 拿到会话 ID 后跳转 Chat。
                        viewModel.startConversation(target) { conversationId ->
                            navController.navigate(
                                "chat/$conversationId?peerName=${Uri.encode(target)}&peerAvatar=",
                            )
                        }
                    },
                ) {
                    Text(stringResource(R.string.conversation_confirm))
                }
            },
            dismissButton = {
                TextButton(onClick = { showStartConversationDialog = false }) {
                    Text(stringResource(R.string.conversation_cancel))
                }
            },
        )
    }

    // ── 长按会话底部操作菜单（置顶/取消置顶 + 删除，对齐 Flutter _showConversationActions） ──
    menuConversation?.let { conversation ->
        ModalBottomSheet(onDismissRequest = { menuConversation = null }) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = conversation.username,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
                )
                HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
                // 置顶 / 取消置顶（乐观更新 + 失败回滚由 ViewModel 处理）。
                SheetActionRow(
                    icon = Icons.Filled.PushPin,
                    label = stringResource(if (conversation.isPinned) R.string.conversation_unpin else R.string.conversation_pin),
                    tint = LoyThemeColors.TextPrimary,
                    onClick = {
                        viewModel.togglePinConversation(conversation.id, !conversation.isPinned)
                        menuConversation = null
                    },
                )
                HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
                // 删除会话（软删除，仅对当前用户不可见）。
                SheetActionRow(
                    icon = Icons.Filled.Delete,
                    label = stringResource(R.string.conversation_delete),
                    tint = LoyThemeColors.Error,
                    onClick = {
                        menuConversation = null
                        deleteTarget = conversation
                    },
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
        }
    }

    // ── 删除会话确认框 ──
    deleteTarget?.let { conversation ->
        ConfirmDialog(
            title = stringResource(R.string.conversation_delete),
            message = stringResource(R.string.conversation_delete_message_format, conversation.username),
            confirmLabel = stringResource(R.string.conversation_delete_confirm),
            dismissLabel = stringResource(R.string.conversation_cancel),
            onConfirm = {
                viewModel.deleteConversation(conversation.id)
                deleteTarget = null
            },
            onDismiss = { deleteTarget = null },
        )
    }
}

/** 会话路由：chat/{id}?peerName=&peerAvatar=。 */
private fun chatRoute(conversation: MessageViewModel.ConversationUi): String {
    val peerName = Uri.encode(conversation.username)
    val peerAvatar = Uri.encode(conversation.avatarUrl.orEmpty())
    return "chat/${conversation.id}?peerName=$peerName&peerAvatar=$peerAvatar"
}

/**
 * 单条会话项（对齐 Flutter _ConversationTile）。
 *
 * 布局：左侧 48dp 圆形头像（带未读角标）→ 中间昵称 + 最后消息预览 → 右侧时间。
 * 头像有 avatar_url 时渲染真实头像，否则以用户名首字占位（品牌色）。
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ConversationItem(
    conversation: MessageViewModel.ConversationUi,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 左侧：头像 + 未读角标（对齐 Flutter Stack + Positioned 角标）。
        Box {
            // ADR-049：会话对端头像（v1 other_avatar_url / v2 peer_avatar_url）经共享解析器兼容 data URL。
            val avatarModel = rememberAvatarImageModel(conversation.avatarUrl)
            if (avatarModel != null) {
                AsyncImage(
                    model = avatarModel,
                    contentDescription = null,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape),
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.PrimarySoft),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = conversation.username.take(1).ifEmpty { "?" },
                        fontSize = Tokens.Text.TitleLargeSize,
                        color = LoyThemeColors.Primary,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            if (conversation.unreadCount > 0) {
                // 未读角标（对齐 Flutter：error 底、圆角 10、白字 10sp w600、minWidth 18、白描边 1.5dp）。
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 4.dp, y = (-4).dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Lg))
                        .background(LoyThemeColors.Error)
                        .border(1.5.dp, Color.White, RoundedCornerShape(Tokens.Radius.Lg))
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (conversation.unreadCount > 99) "99+" else "${conversation.unreadCount}",
                        style = MaterialTheme.typography.labelSmall,
                        color = Color.White,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = Tokens.Text.TinySize,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }

        Spacer(Modifier.width(Tokens.Spacing.Md))

        // 中间：昵称 + 最后消息预览。
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = conversation.username,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = conversation.lastMessage,
                style = MaterialTheme.typography.bodySmall,
                color = if (conversation.unreadCount > 0) {
                    LoyThemeColors.TextPrimary
                } else {
                    LoyThemeColors.TextTertiary
                },
                fontWeight = if (conversation.unreadCount > 0) {
                    FontWeight.Medium
                } else {
                    FontWeight.Normal
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Spacer(Modifier.width(Tokens.Spacing.Sm))

        // 右侧：时间（对齐 Flutter labelSmall + fontTertiary）。
        Text(
            text = formatTimestamp(conversation.timestamp),
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
            fontSize = Tokens.Text.CaptionSecondarySize,
        )
    }
}

/**
 * 空状态（对齐 Flutter _EmptyState：mail_outline 64 弱灰 + 「暂无私信」+ 引导文案）。
 */
@Composable
private fun ConversationEmptyState(modifier: Modifier = Modifier) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            Icons.Outlined.MailOutline,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Text(
            text = stringResource(R.string.conversation_empty_title),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = stringResource(R.string.conversation_empty_hint),
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 底部操作菜单行（对齐 Flutter BottomSheet ListTile）。
 */
@Composable
private fun SheetActionRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    tint: Color,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Lg),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(22.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Md))
        Text(
            text = label,
            style = MaterialTheme.typography.bodyLarge,
            color = tint,
        )
    }
}

/**
 * 列表底部加载 footer：可见时触发加载下一页；加载中显示进度条。
 */
@Composable
private fun ListLoadingFooter(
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
                text = stringResource(R.string.conversation_load_more),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

// ── 时间戳格式化（对齐 Flutter _formatConversationTime）──────────────────────────────

/**
 * 将时间戳（epoch millis）格式化为显示文本，规则对齐 Flutter conversation_list_page：
 *
 * - 1 分钟内 → 「刚刚」
 * - 1 小时内 → 「X 分钟前」
 * - 今天内 → 「HH:mm」
 * - 昨天 → 「昨天」
 * - 本周内 → 「周X」（周一~周日）
 * - 更早 → 「MM-DD」
 */
@Composable
private fun formatTimestamp(timestamp: Long): String {
    val context = LocalContext.current
    val now = System.currentTimeMillis()
    val date = Date(timestamp)
    val calendar = Calendar.getInstance().apply { time = date }
    val todayCalendar = Calendar.getInstance()

    val diffMillis = now - timestamp
    val diffMinutes = diffMillis / 60_000
    if (diffMinutes < 1) return context.getString(R.string.conversation_time_just_now)
    if (diffMinutes < 60) return context.getString(R.string.conversation_time_minutes_ago_format, diffMinutes.toInt())

    val sdfTime = SimpleDateFormat("HH:mm", Locale.getDefault())
    val sdfDate = SimpleDateFormat("MM-DD", Locale.getDefault())

    val weekDays = context.resources.getStringArray(R.array.conversation_time_weekdays)
    return when {
        isSameDay(calendar, todayCalendar) -> sdfTime.format(date)
        isYesterday(calendar, todayCalendar) -> context.getString(R.string.conversation_time_yesterday)
        isSameWeek(calendar, todayCalendar) -> {
            val dayOfWeek = calendar.get(Calendar.DAY_OF_WEEK)
            weekDays[dayOfWeek - 1]
        }
        else -> sdfDate.format(date)
    }
}

private fun isSameDay(cal1: Calendar, cal2: Calendar): Boolean {
    return cal1.get(Calendar.YEAR) == cal2.get(Calendar.YEAR) &&
            cal1.get(Calendar.DAY_OF_YEAR) == cal2.get(Calendar.DAY_OF_YEAR)
}

private fun isYesterday(cal: Calendar, today: Calendar): Boolean {
    val yesterday = today.clone() as Calendar
    yesterday.add(Calendar.DAY_OF_YEAR, -1)
    return cal.get(Calendar.YEAR) == yesterday.get(Calendar.YEAR) &&
            cal.get(Calendar.DAY_OF_YEAR) == yesterday.get(Calendar.DAY_OF_YEAR)
}

private fun isSameWeek(cal: Calendar, today: Calendar): Boolean {
    return cal.get(Calendar.YEAR) == today.get(Calendar.YEAR) &&
            cal.get(Calendar.WEEK_OF_YEAR) == today.get(Calendar.WEEK_OF_YEAR)
}
