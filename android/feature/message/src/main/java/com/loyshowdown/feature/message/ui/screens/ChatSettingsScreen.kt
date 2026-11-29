package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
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
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import com.loyshowdown.feature.message.viewmodel.MessageViewModel
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.HarmonyCard

private val SettingsContentIndent = 56.dp // 布局常量：设置项内容对齐缩进

/**
 * 聊天设置页（对齐 Flutter lib/pages/message/chat_settings_page.dart）。
 *
 * 2026-08-23 接通真实服务端：
 * - 置顶会话开关：POST /social/messages/{id}/pin（乐观更新 + 失败回滚由 ViewModel 处理）
 * - 清空聊天记录：DELETE /social/messages/{id} 软删除会话 → 返回会话列表
 * - 对方昵称/头像：路由 peerName/peerAvatar 参数（无参数时兜底「未知用户」/首字占位）
 * - 置顶初始态：从会话列表缓存读取（conversationId 查 VM conversations）
 *
 * 视觉保持 2026-08-23 复刻 Flutter ChatSettingsPage 的既有实现。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatSettingsScreen(
    conversationId: String,
    navController: NavController,
    peerName: String? = null,
    peerAvatar: String? = null,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    // ── 状态 ──
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 置顶初始态：优先从会话列表缓存读取；找不到则默认 false。
    val conversation = remember(uiState.conversations, conversationId) {
        uiState.conversations.firstOrNull { it.id == conversationId }
    }
    var isPinned by remember(conversation?.isPinned) { mutableStateOf(conversation?.isPinned ?: false) }
    var showClearDialog by remember { mutableStateOf(false) }
    // 操作反馈协程作用域（showSnackbar 为 suspend，须在协程内调用）。
    val scope = rememberCoroutineScope()

    // 操作反馈 SnackBar
    val snackbarHostState = remember { SnackbarHostState() }
    // onClick 为非 @Composable 上下文，字符串资源需在 Composable 体内先行提取。
    val context = androidx.compose.ui.platform.LocalContext.current

    val displayName = peerName?.takeIf { it.isNotBlank() } ?: conversation?.username ?: stringResource(R.string.chat_settings_unknown_user)

    // ── 清空聊天记录确认对话框（对齐 Flutter _onClearChat 文案） ──
    if (showClearDialog) {
        ConfirmDialog(
            title = stringResource(R.string.chat_settings_clear_chat),
            message = stringResource(R.string.chat_settings_clear_chat_message),
            confirmLabel = stringResource(R.string.chat_settings_clear),
            dismissLabel = stringResource(R.string.cancel),
            onConfirm = {
                showClearDialog = false
                // DELETE /social/messages/{id} 软删除会话 → 返回会话列表。
                viewModel.deleteConversation(conversationId) {
                    navController.popBackStack()
                }
            },
            onDismiss = { showClearDialog = false },
        )
    }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_chat_settings" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_chat_settings" },
                title = { Text("聊天设置") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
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
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(
                top = Tokens.Spacing.Sm,
                bottom = Tokens.Spacing.Xxl,
            ),
        ) {
            // ── 对方信息卡（对齐 Flutter _PeerInfoCard） ──
            item {
                PeerInfoCard(
                    peerName = displayName,
                    peerAvatar = peerAvatar,
                )
            }

            item {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }

            // ── 置顶会话开关（对齐 Flutter _SettingsSection + SwitchListTile） ──
            item {
                HarmonyCard(contentPadding = PaddingValues(0.dp), 
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                ) {
                    PinnedSwitchRow(
                        checked = isPinned,
                        onCheckedChange = { checked ->
                            // 本地先更新（Switch 即时反馈），失败由 VM 回滚 + error 提示。
                            isPinned = checked
                            viewModel.togglePinConversation(conversationId, checked)
                        },
                    )
                }
            }

            item {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }

            // ── 危险操作（清空聊天记录 / 拉黑对方，对齐 Flutter 第二张卡） ──
            item {
                HarmonyCard(contentPadding = PaddingValues(0.dp), 
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                ) {
                    DangerActionRow(
                        icon = Icons.Filled.Delete,
                        label = stringResource(R.string.chat_settings_clear_chat),
                        subtitle = stringResource(R.string.chat_settings_clear_chat_desc),
                        onClick = { showClearDialog = true },
                    )

                    // 分隔线 indent 56（对齐 Flutter Divider(indent: 56)）。
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = LoyThemeColors.Divider,
                        modifier = Modifier.padding(start = SettingsContentIndent),
                    )

                    DangerActionRow(
                        icon = Icons.Filled.Block,
                        label = stringResource(R.string.chat_settings_block),
                        subtitle = stringResource(R.string.chat_settings_block_desc),
                        onClick = {
                            // 对齐 Flutter _onBlockPeer：提示「拉黑功能即将上线」。
                            scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.chat_settings_block_coming_soon)) }
                        },
                    )
                }
            }

            item {
                Spacer(Modifier.height(Tokens.Spacing.Xxl))
            }
        }
    }
}

// ── 子组件 ──

/**
 * 对方信息卡（对齐 Flutter _PeerInfoCard）。
 *
 * 全宽浅底容器（无圆角/阴影），64dp 圆形头像（avatar_url 真实头像 / 首字占位），
 * 右侧昵称 titleMedium w600。
 */
@Composable
private fun PeerInfoCard(
    peerName: String,
    peerAvatar: String?,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(LoyThemeColors.Background)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xl),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 头像（64dp 圆：avatar_url 真实头像，否则主色淡底 + 首字主色）。
        Box(
            modifier = Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(LoyThemeColors.PrimarySoft),
            contentAlignment = Alignment.Center,
        ) {
            // ADR-049：经共享解析器（兼容 http(s) URL 与客户端上送的 data URL，L2-011 单一实现）。
            val avatarModel = rememberAvatarImageModel(peerAvatar)
            if (avatarModel != null) {
                AsyncImage(
                    model = avatarModel,
                    contentDescription = null,
                    modifier = Modifier.size(64.dp).clip(CircleShape),
                )
            } else {
                Text(
                    text = peerName.take(1).ifEmpty { "?" },
                    fontSize = Tokens.Text.H2Size,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                )
            }
        }
        Spacer(Modifier.width(Tokens.Spacing.Lg))
        Text(
            text = peerName,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * 置顶会话开关行（对齐 Flutter SwitchListTile：标题 bodyLarge + 副标题 bodySmall + 主色开关）。
 */
@Composable
private fun PinnedSwitchRow(
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stringResource(R.string.chat_settings_pin),
                style = MaterialTheme.typography.bodyLarge,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = stringResource(R.string.chat_settings_pin_desc),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = LoyThemeColors.Primary,
                checkedTrackColor = LoyThemeColors.Primary.copy(alpha = 0.3f),
            ),
        )
    }
}

/**
 * 危险操作行（对齐 Flutter ListTile：错误色图标 + 错误色标题 + 弱灰副标题，无右箭头）。
 *
 * @param icon 行图标（错误色）
 * @param label 行标题（错误色）
 * @param subtitle 行副标题（弱灰）
 * @param onClick 点击回调
 */
@Composable
private fun DangerActionRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = LoyThemeColors.Error,
            modifier = Modifier.size(22.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Md))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.Error,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}
