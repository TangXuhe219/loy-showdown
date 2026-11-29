package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.feature.message.R
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.ConfirmDialog
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.message.viewmodel.MessageViewModel
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SkeletonMessageBubbles

// ── 主 Composable ──

/**
 * 聊天详情页（对齐 Flutter lib/pages/message/chat_page.dart）。
 *
 * 2026-08-23 接通真实服务端：
 * - 消息数据：GET /social/messages/{conversationId}/messages（分页向上加载历史，保持位置）
 * - 发送：POST /social/messages/{conversationId}/messages（服务端返回后追加）
 * - 进入会话：POST /social/messages/{conversationId}/read 标记已读
 * - 撤回：长按自己的消息（2 分钟内）→ POST /social/messages/messages/{id}/recall，
 *   撤回后居中显示「消息已撤回」
 * - 对方昵称/头像：路由 peerName/peerAvatar 参数（无参数时兜底「未知用户」/首字占位）
 * - 顶栏手动刷新按钮（聊天实时推送已通过在场 WS 连接接入，手动刷新作为兜底）
 *
 * 视觉保持 2026-08-23 复刻 Flutter ChatPage 的既有实现。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    conversationId: String,
    navController: NavController,
    peerName: String? = null,
    peerAvatar: String? = null,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    // ── 状态 ──
    var inputText by remember { mutableStateOf("") }
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val configuration = LocalConfiguration.current
    val screenWidthDp = configuration.screenWidthDp.dp
    // 长按待撤回的消息（弹确认框）。
    var recallTarget by remember { mutableStateOf<MessageViewModel.MessageUi?>(null) }

    // 加载消息 + 进入会话标记已读。
    LaunchedEffect(Unit) {
        viewModel.loadMessages(conversationId)
        viewModel.markConversationRead(conversationId)
    }

    // 自动滚动到底部：仅「首屏加载 / 新消息追加」时触发；
    // 向上加载更早历史（消息头部插入）时保持当前位置，不滚动。
    val lastMessageId = uiState.messages.lastOrNull()?.id
    var previousLastMessageId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(uiState.messages.size, lastMessageId) {
        if (uiState.messages.isNotEmpty()) {
            val isHistoryPrepend = previousLastMessageId != null && lastMessageId == previousLastMessageId
            if (!isHistoryPrepend) {
                listState.animateScrollToItem(uiState.messages.size - 1)
            }
            previousLastMessageId = lastMessageId
        }
    }

    // 向上加载更早历史：滚动到接近顶部时触发（items 带 key，插入后 LazyColumn 保持锚定项位置）。
    val shouldLoadOlder by remember {
        derivedStateOf { listState.firstVisibleItemIndex <= 2 }
    }
    LaunchedEffect(shouldLoadOlder) {
        if (shouldLoadOlder && uiState.messages.isNotEmpty()) {
            viewModel.loadMoreMessages(conversationId)
        }
    }

    val displayName = peerName?.takeIf { it.isNotBlank() } ?: stringResource(R.string.chat_unknown_user)

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = {
                    Column {
                        Text(
                            text = displayName,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            fontSize = Tokens.Text.TitleLargeSize,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = stringResource(R.string.chat_status_online),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.Success,
                            fontSize = Tokens.Text.CaptionSecondarySize,
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.chat_cd_back),
                        )
                    }
                },
                // 右上角：手动刷新（兜底，实时推送已通过在场 WS 接入）+ 聊天设置。
                actions = {
                    IconButton(onClick = { viewModel.loadMessages(conversationId) }) {
                        Icon(
                            Icons.Filled.Refresh,
                            contentDescription = stringResource(R.string.chat_cd_refresh),
                            tint = LoyThemeColors.TextSecondary,
                        )
                    }
                    IconButton(onClick = {
                        navController.navigate(
                            "chat_settings/$conversationId?peerName=${android.net.Uri.encode(displayName)}" +
                                "&peerAvatar=${android.net.Uri.encode(peerAvatar.orEmpty())}",
                        )
                    }) {
                        Icon(
                            Icons.Filled.MoreHoriz,
                            contentDescription = stringResource(R.string.chat_cd_settings),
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
        bottomBar = {
            // ── 底部输入栏（对齐 Flutter _buildInputArea） ──
            Surface(
                tonalElevation = 0.dp,
                shadowElevation = 0.dp,
                color = LoyThemeColors.Background,
            ) {
                Column {
                    // 顶部 hairline（对齐 Flutter Border(top: compDivider 0.5)）。
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = LoyThemeColors.Divider,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(
                                horizontal = Tokens.Spacing.Md,
                                vertical = Tokens.Spacing.Sm,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        // 输入框：二级背景填充 + 20dp 圆角 + 无边框（对齐 Flutter TextField border: none）。
                        TextField(
                            value = inputText,
                            onValueChange = { inputText = it },
                            placeholder = {
                                Text(
                                    stringResource(R.string.chat_input_placeholder),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = LoyThemeColors.TextTertiary,
                                )
                            },
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(Tokens.Radius.Xxl),
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                            keyboardActions = KeyboardActions(
                                onSend = {
                                    if (inputText.isNotBlank()) {
                                        viewModel.sendMessage(conversationId, inputText.trim())
                                        inputText = ""
                                    }
                                },
                            ),
                            textStyle = MaterialTheme.typography.bodyMedium.copy(
                                color = LoyThemeColors.TextPrimary,
                            ),
                            colors = TextFieldDefaults.colors(
                                focusedContainerColor = LoyThemeColors.BackgroundSecondary,
                                unfocusedContainerColor = LoyThemeColors.BackgroundSecondary,
                                disabledContainerColor = LoyThemeColors.BackgroundSecondary,
                                cursorColor = LoyThemeColors.Primary,
                                focusedIndicatorColor = Color.Transparent,
                                unfocusedIndicatorColor = Color.Transparent,
                                disabledIndicatorColor = Color.Transparent,
                            ),
                        )

                        Spacer(Modifier.width(Tokens.Spacing.Sm))

                        // 发送按钮：可发送时主色实心，否则四级灰（对齐 Flutter IconButton.filled）。
                        val canSend = inputText.isNotBlank()
                        FilledIconButton(
                            onClick = {
                                if (canSend) {
                                    viewModel.sendMessage(conversationId, inputText.trim())
                                    inputText = ""
                                }
                            },
                            modifier = Modifier.size(40.dp),
                            shape = CircleShape,
                            enabled = canSend,
                            colors = IconButtonDefaults.filledIconButtonColors(
                                containerColor = LoyThemeColors.Primary,
                                contentColor = Color.White,
                                disabledContainerColor = LoyThemeColors.TextFourth,
                                disabledContentColor = Color.White,
                            ),
                        ) {
                            Icon(
                                Icons.AutoMirrored.Filled.Send,
                                contentDescription = stringResource(R.string.chat_cd_send),
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        // ── 消息列表（含空态 / 错误态，对齐 Flutter _buildMessageList） ──
        when {
            uiState.isLoading -> SkeletonMessageBubbles(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            uiState.error != null && uiState.messages.isEmpty() -> ChatErrorView(
                message = uiState.error ?: "",
                onRetry = { viewModel.loadMessages(conversationId) },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            uiState.messages.isEmpty() -> ChatEmptyState(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            else -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .background(LoyThemeColors.Background),
            ) {
                // 非致命错误提示条（保留消息列表，对齐 Flutter _ErrorBanner）。
                if (uiState.error != null) {
                    ChatErrorBanner(error = uiState.error ?: "")
                }
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(
                        horizontal = Tokens.Spacing.Md,
                        vertical = Tokens.Spacing.Sm,
                    ),
                ) {
                    items(uiState.messages, key = { it.id }) { message ->
                        ChatBubble(
                            message = message,
                            screenWidth = screenWidthDp,
                            peerAvatar = peerAvatar,
                            onLongPressSelf = {
                                // 仅自己的消息、2 分钟内可撤回（服务端同样校验）。
                                if (message.isSelf &&
                                    System.currentTimeMillis() - message.timestamp <= RECALL_LIMIT_MS
                                ) {
                                    recallTarget = message
                                }
                            },
                        )
                    }

                    // 底部留白，避免最后一条被输入栏遮挡
                    item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
                }
            }
        }
    }

    // ── 撤回确认框（对齐 Flutter _onRecallMessage：仅自己 2 分钟内） ──
    recallTarget?.let { message ->
        ConfirmDialog(
            title = stringResource(R.string.chat_recall_title),
            message = stringResource(R.string.chat_recall_message),
            confirmLabel = stringResource(R.string.chat_recall_confirm),
            dismissLabel = stringResource(R.string.chat_recall_cancel),
            onConfirm = {
                viewModel.recallMessage(conversationId, message.id)
                recallTarget = null
            },
            onDismiss = { recallTarget = null },
        )
    }
}

/** 撤回时限：2 分钟（与服务端 ConversationRepository._recallTimeLimitSeconds 对齐）。 */
private const val RECALL_LIMIT_MS = 120_000L

// ── 子组件 ──

/**
 * 单条消息气泡（对齐 Flutter _MessageBubble）。
 *
 * - 自己：右对齐主色气泡（primary），无头像，右侧留白 32dp
 * - 对方：左对齐灰白气泡（backgroundSecondary），左侧 32dp 圆形头像（peerAvatar 真实头像/占位）
 * - 撤回消息：居中弱灰文字「消息已撤回」（对齐 Flutter 撤回展示）
 * - 圆角：自己 bottomEnd 4 / 对方 bottomStart 4（尾部小圆角）
 * - 时间戳在气泡内（10sp：自己白 70%，对方弱灰）
 *
 * @param message 消息数据
 * @param screenWidth 屏幕宽度，用于限制气泡最大宽度（70%）
 * @param peerAvatar 对方头像 URL（路由参数，可能为空）
 * @param onLongPressSelf 长按自己的消息（撤回入口）
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ChatBubble(
    message: MessageViewModel.MessageUi,
    screenWidth: Dp,
    peerAvatar: String?,
    onLongPressSelf: () -> Unit,
) {
    // 撤回消息：居中弱灰文字（对齐 Flutter 撤回居中展示）。
    if (message.isRecalled) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Sm),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = stringResource(R.string.chat_recalled_text),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
        return
    }

    val isSelf = message.isSelf
    val bubbleColor = if (isSelf) LoyThemeColors.Primary else LoyThemeColors.BackgroundSecondary
    val textColor = if (isSelf) Color.White else LoyThemeColors.TextPrimary
    val bubbleShape = if (isSelf) {
        RoundedCornerShape(
            topStart = Tokens.Radius.Xl,
            topEnd = Tokens.Radius.Xl,
            bottomStart = Tokens.Radius.Xl,
            bottomEnd = Tokens.Radius.Sm,
        )
    } else {
        RoundedCornerShape(
            topStart = Tokens.Radius.Sm,
            topEnd = Tokens.Radius.Xl,
            bottomStart = Tokens.Radius.Xl,
            bottomEnd = Tokens.Radius.Xl,
        )
    }

    // 将 Long 时间戳格式化为 "HH:mm"
    val timeText = remember(message.timestamp) {
        SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(message.timestamp))
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xs),
        horizontalArrangement = if (isSelf) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Top,
    ) {
        // 对方消息：左侧头像（32dp 圆形，主色淡底 + 首字占位，对齐 Flutter CircleAvatar radius 16）。
        if (!isSelf) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(LoyThemeColors.PrimarySoft),
                contentAlignment = Alignment.Center,
            ) {
                // ADR-049：对端头像经共享解析器（兼容 http(s) URL 与 data URL，L2-011 单一实现）。
                val avatarModel = rememberAvatarImageModel(peerAvatar)
                if (avatarModel == null) {
                    Icon(
                        Icons.Filled.Person,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(16.dp),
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
        }

        // 气泡 + 时间戳（无 M3 elevation，对齐 Flutter Container 纯色气泡）。
        // 自己的消息长按可撤回（combinedClickable 仅作用于气泡区域）。
        Surface(
            shape = bubbleShape,
            color = bubbleColor,
            shadowElevation = 0.dp,
            modifier = Modifier
                .widthIn(max = (screenWidth.value * 0.7f).dp)
                .then(
                    if (isSelf) {
                        Modifier.combinedClickable(onClick = {}, onLongClick = onLongPressSelf)
                    } else {
                        Modifier
                    },
                ),
        ) {
            Column(
                modifier = Modifier.padding(
                    horizontal = Tokens.Spacing.Lg,
                    vertical = Tokens.Spacing.Md,
                ),
                horizontalAlignment = if (isSelf) Alignment.End else Alignment.Start,
            ) {
                Text(
                    text = message.text,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        color = textColor,
                        lineHeight = 22.4.sp, // bodyMedium 16sp * 1.4（对齐 Flutter height: 1.4）
                    ),
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = timeText,
                    style = MaterialTheme.typography.bodySmall,
                    fontSize = Tokens.Text.TinySize,
                    color = if (isSelf) {
                        Color.White.copy(alpha = 0.7f)
                    } else {
                        LoyThemeColors.TextTertiary
                    },
                )
            }
        }

        // 自己消息：右侧留空（对称布局，对齐 Flutter SizedBox(width: 32)）。
        if (isSelf) Spacer(Modifier.width(Tokens.Spacing.Xxxl))
    }
}

// ── 状态组件（对齐 Flutter chat_page 状态区块） ──

/**
 * 非致命错误提示条（对齐 Flutter _ErrorBanner：error 8% 底 + labelSmall 居中省略）。
 */
@Composable
private fun ChatErrorBanner(error: String) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(LoyThemeColors.ErrorBg)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    ) {
        Text(
            text = error,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.Error,
        )
    }
}

/**
 * 空状态（对齐 Flutter _ChatEmptyState：chat_bubble_outline 56 弱灰 + 引导文案）。
 */
@Composable
private fun ChatEmptyState(modifier: Modifier = Modifier) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            Icons.Outlined.ChatBubbleOutline,
            contentDescription = null,
            modifier = Modifier.size(56.dp),
            tint = LoyThemeColors.TextFourth,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = stringResource(R.string.chat_empty_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 初始加载失败视图（对齐 Flutter _ErrorView：cloud_off 64 + 错误信息 + 重试按钮）。
 */
@Composable
private fun ChatErrorView(
    message: String,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(Tokens.Spacing.Xxxl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            Icons.Outlined.CloudOff,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = LoyThemeColors.TextFourth,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Text(
            text = message,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Button(
            onClick = onRetry,
            colors = ButtonDefaults.buttonColors(
                containerColor = LoyThemeColors.Primary,
            ),
        ) {
            Icon(
                Icons.Filled.Refresh,
                contentDescription = null,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(stringResource(R.string.chat_retry))
        }
    }
}
