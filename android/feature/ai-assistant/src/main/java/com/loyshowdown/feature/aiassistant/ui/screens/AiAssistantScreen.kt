package com.loyshowdown.feature.aiassistant.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Send
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.data.repository.AiAssistantRepository
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.SkeletonMessageBubbles
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.aiassistant.R
import com.loyshowdown.feature.aiassistant.viewmodel.AiAssistantViewModel
import kotlinx.coroutines.launch

/**
 * 通用 AI 助手页（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）。
 *
 * 实际实现效果：
 * - 左侧抽屉 = 会话列表（新建/切换/重命名/置顶/软删），中间 = 消息流（正文 + 可折叠思考 +
 *   接地告警 + 👍👎 反馈/删除/重新回答），底部 = 输入条；顶栏 = 档案切换 + 跳转「管理档案」。
 * - 加载态用共享 SkeletonMessageBubbles（B1 统一形态）；消息为纯文本渲染
 *   （markdown 渲染登记欠账清单 B2 收尾项，对齐 Web AiMarkdown 后补）。
 * ✅ 符合 L1-003（UI 只渲染）、L1-007（令牌化）、L2-011（复用共享骨架组件）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AiAssistantScreen(
    navController: androidx.navigation.NavController,
    viewModel: AiAssistantViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val keyboard = LocalSoftwareKeyboardController.current

    var profileMenuOpen by rememberSaveable { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<AiAssistantRepository.ConversationSummary?>(null) }

    // 新消息到达时滚到底
    LaunchedEffect(uiState.messages.size) {
        if (uiState.messages.isNotEmpty()) listState.animateScrollToItem(uiState.messages.size - 1)
    }

    // 抽屉露边修正（缺陷修复 2026-10-24）：外层 AdaptiveContent 给全部屏幕内容加了
    // Responsive.listPadding 横向内缩（手机 16dp），抽屉锚在内缩容器左缘，关闭态会
    // 左露一个内缩量（实测 42px 纯色条）。把抽屉面板左移「(窗口宽 − 容器宽)/2」
    // 补掉内缩：关闭态整面板滑出屏幕外，开启态同时贴到屏幕左缘（全出血形态）。
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val screenWidthPx = with(LocalDensity.current) {
            LocalConfiguration.current.screenWidthDp.dp.roundToPx()
        }
        val drawerLeftInsetPx = ((screenWidthPx - constraints.maxWidth) / 2).coerceAtLeast(0)
        ModalNavigationDrawer(
            drawerState = drawerState,
            drawerContent = {
                ConversationDrawer(
                    leftInsetPx = drawerLeftInsetPx,
                    uiState = uiState,
                    onNew = {
                        viewModel.newConversation()
                        scope.launch { drawerState.close() }
                    },
                    onSelect = {
                        viewModel.selectConversation(it)
                        scope.launch { drawerState.close() }
                    },
                    onRename = { renameTarget = it },
                    onTogglePin = viewModel::togglePinConversation,
                    onDelete = viewModel::deleteConversation,
                    onLoadMore = viewModel::loadMoreConversations,
                )
            },
        ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(stringResource(R.string.ai_assistant_title)) },
                    navigationIcon = {
                        IconButton(onClick = { navController.popBackStack() }) {
                            Icon(Icons.Outlined.ArrowBack, contentDescription = null)
                        }
                    },
                    actions = {
                        // 档案切换（服务端 model_profile_name 回显；未选显示「选择模型档案」）
                        val selected = uiState.profiles.firstOrNull { it.id == uiState.selectedProfileId }
                        TextButton(onClick = { profileMenuOpen = true }) {
                            Text(
                                text = selected?.name ?: stringResource(R.string.ai_select_profile),
                                maxLines = 1,
                            )
                        }
                        DropdownMenu(
                            expanded = profileMenuOpen,
                            onDismissRequest = { profileMenuOpen = false },
                        ) {
                            uiState.profiles.forEach { p ->
                                DropdownMenuItem(
                                    text = {
                                        Text(p.name + if (p.isDefault) " · " + stringResource(R.string.ai_profile_default_badge) else "")
                                    },
                                    onClick = {
                                        viewModel.selectProfile(p.id)
                                        profileMenuOpen = false
                                    },
                                )
                            }
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.ai_manage_profiles)) },
                                onClick = {
                                    profileMenuOpen = false
                                    navController.navigate("ai_assistant/models")
                                },
                            )
                        }
                        IconButton(onClick = { scope.launch { drawerState.open() } }) {
                            Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.ai_conversations))
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                )
            },
            bottomBar = {
                Composer(
                    value = uiState.input,
                    enabled = !uiState.streaming,
                    onValueChange = viewModel::setInput,
                    onSend = {
                        viewModel.send()
                        keyboard?.hide()
                    },
                )
            },
        ) { padding ->
            when {
                uiState.messagesLoading -> SkeletonMessageBubbles(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                )

                uiState.messages.isEmpty() -> Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = stringResource(
                            if (uiState.selectedProfileId == null) {
                                R.string.ai_profile_missing
                            } else {
                                R.string.ai_empty_messages
                            },
                        ),
                        color = LoyThemeColors.TextSecondary,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }

                else -> LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                ) {
                    items(uiState.messages, key = { it.localId }) { msg ->
                        MessageRow(
                            message = msg,
                            onFeedback = { viewModel.sendFeedback(msg, it) },
                            onDelete = { viewModel.deleteMessage(msg) },
                            onRegenerate = { viewModel.regenerate(msg) },
                        )
                    }
                }
            }
        }
        }
    }

    renameTarget?.let { target ->
        RenameDialog(
            initial = target.title,
            onConfirm = {
                viewModel.renameConversation(target.id, it)
                renameTarget = null
            },
            onDismiss = { renameTarget = null },
        )
    }
}

/**
 * 会话抽屉：新建按钮 + 会话行（标题/档案名/置顶/菜单）。
 * `leftInsetPx` = 外层 AdaptiveContent 内缩量（px），面板整体左移补掉内缩
 * ——关闭态整面板滑出屏幕外（无露边），开启态贴屏幕左缘。
 */
@Composable
private fun ConversationDrawer(
    leftInsetPx: Int,
    uiState: AiAssistantViewModel.UiState,
    onNew: () -> Unit,
    onSelect: (String) -> Unit,
    onRename: (AiAssistantRepository.ConversationSummary) -> Unit,
    onTogglePin: (AiAssistantRepository.ConversationSummary) -> Unit,
    onDelete: (String) -> Unit,
    onLoadMore: () -> Unit,
) {
    ModalDrawerSheet(
        modifier = Modifier
            .width(300.dp)
            .offset { IntOffset(-leftInsetPx, 0) },
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = stringResource(R.string.ai_conversations),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Spacer(Modifier.weight(1f))
            IconButton(onClick = onNew) {
                Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.ai_new_conversation))
            }
        }
        HorizontalDivider()
        if (uiState.conversations.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = stringResource(R.string.ai_empty_conversations),
                    color = LoyThemeColors.TextTertiary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        } else {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                items(uiState.conversations, key = { it.id }) { conv ->
                    var menuOpen by rememberSaveable(conv.id) { mutableStateOf(false) }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelect(conv.id) }
                            .background(
                                if (conv.id == uiState.currentConversationId) {
                                    LoyThemeColors.PrimarySoft
                                } else {
                                    LoyThemeColors.Surface
                                },
                            )
                            .padding(Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = conv.title.ifBlank { stringResource(R.string.ai_conversation_unnamed) },
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            conv.modelProfileName?.let {
                                Text(
                                    text = it,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextTertiary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        if (conv.pinned) {
                            Text(text = "📌", modifier = Modifier.padding(end = Tokens.Spacing.Xs))
                        }
                        IconButton(onClick = { menuOpen = true }, modifier = Modifier.size(28.dp)) {
                            Icon(
                                Icons.Outlined.MoreVert,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                        }
                        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.ai_rename)) },
                                onClick = { menuOpen = false; onRename(conv) },
                            )
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        stringResource(
                                            if (conv.pinned) R.string.ai_unpin else R.string.ai_pin,
                                        ),
                                    )
                                },
                                onClick = { menuOpen = false; onTogglePin(conv) },
                            )
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.ai_delete)) },
                                onClick = { menuOpen = false; onDelete(conv.id) },
                            )
                        }
                    }
                }
                item {
                    TextButton(onClick = onLoadMore, modifier = Modifier.fillMaxWidth()) {
                        Text(stringResource(R.string.ai_retry_load))
                    }
                }
            }
        }
    }
}

/** 单条消息（自己右对齐主色气泡 / 助手左对齐表面气泡 + 思考折叠 + 行内操作）。 */
@Composable
private fun MessageRow(
    message: AiAssistantViewModel.ChatMessageUi,
    onFeedback: (String) -> Unit,
    onDelete: () -> Unit,
    onRegenerate: () -> Unit,
) {
    val isSelf = message.role == "user"
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
        horizontalArrangement = if (isSelf) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Top,
    ) {
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            color = if (isSelf) LoyThemeColors.Primary else LoyThemeColors.BackgroundSecondary,
            modifier = Modifier.widthIn(max = 300.dp),
        ) {
            Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                if (message.thinking?.isNotEmpty() == true) {
                    var expanded by rememberSaveable(message.localId) { mutableStateOf(false) }
                    Text(
                        text = stringResource(R.string.ai_thinking) + if (expanded) " ▾" else " ▸",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier.clickable { expanded = !expanded },
                    )
                    if (expanded) {
                        Text(
                            text = message.thinking,
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                }
                if (message.content.isNotEmpty()) {
                    Text(
                        text = message.content,
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (isSelf) LoyThemeColors.TextFourth.copy(alpha = 1f) else LoyThemeColors.TextPrimary,
                    )
                }
                if (message.status == "error") {
                    Text(
                        text = message.error ?: "",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.Error,
                    )
                }
                message.groundedWarning?.let { entities ->
                    Text(
                        text = stringResource(R.string.ai_grounded_warning, entities.joinToString("、")),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Warning,
                    )
                }
            }
        }
    }
    if (!isSelf && message.status == "done") {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = Tokens.Spacing.Lg),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            FeedbackIcon(
                active = message.feedback == "like",
                onClick = { onFeedback("like") },
                content = Icons.Outlined.ThumbUp,
            )
            FeedbackIcon(
                active = message.feedback == "dislike",
                onClick = { onFeedback("dislike") },
                content = Icons.Outlined.ThumbDown,
            )
            if (message.serverId != null) {
                FeedbackIcon(active = false, onClick = onDelete, content = Icons.Outlined.Delete)
            }
            FeedbackIcon(active = false, onClick = onRegenerate, content = Icons.Outlined.Refresh)
        }
    }
}

@Composable
private fun FeedbackIcon(
    active: Boolean,
    onClick: () -> Unit,
    content: androidx.compose.ui.graphics.vector.ImageVector,
) {
    IconButton(onClick = onClick, modifier = Modifier.size(28.dp)) {
        Icon(
            content,
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = if (active) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        )
    }
}

/** 输入条。 */
@Composable
private fun Composer(
    value: String,
    enabled: Boolean,
    onValueChange: (String) -> Unit,
    onSend: () -> Unit,
) {
    Surface(color = MaterialTheme.colorScheme.surface) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .imePadding()
                .padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 输入栏（B54 W2）：裸 OTF → 基座输入框（最多 4 行，发送键 = IME Send）
            LoyTextField(
                value = value,
                onValueChange = onValueChange,
                modifier = Modifier.weight(1f),
                placeholder = stringResource(R.string.ai_input_hint),
                singleLine = false,
                maxLines = 4,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { if (enabled) onSend() }),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            IconButton(onClick = onSend, enabled = enabled && value.isNotBlank()) {
                Icon(
                    Icons.Outlined.Send,
                    contentDescription = stringResource(R.string.ai_send),
                    tint = if (enabled && value.isNotBlank()) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/** 重命名弹层（title ≤30 字，服务端超限 400 前置约束）。 */
@Composable
private fun RenameDialog(
    initial: String,
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var text by rememberSaveable { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.ai_rename_title)) },
        text = {
            // 重命名输入（B54 W2：基座输入框）
            LoyTextField(
                value = text,
                onValueChange = { text = it.take(30) },
                singleLine = true,
                placeholder = stringResource(R.string.ai_rename_hint),
            )
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(text) },
                enabled = text.trim().isNotEmpty(),
            ) { Text(stringResource(R.string.ai_confirm)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.ai_cancel)) }
        },
    )
}
