package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.AuthorAvatar
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.ConfirmDialog
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.message.viewmodel.AntiHarassmentViewModel
import com.loyshowdown.feature.message.viewmodel.MessageSettingsViewModel
import com.loyshowdown.core.ui.components.HarmonyCard

// ── 数据模型 ──
// 黑名单数据由 AntiHarassmentViewModel.BlockedUser 提供

// ── 国际化辅助常量（顶部 when 表达式不可调用 stringResource，需用中文常量匹配） ──
private const val CHINESE_ALL = "所有人"
private const val CHINESE_NONE = "不接收"
private const val CHINESE_FOLLOWING = "关注的人"
private const val CHINESE_MUTUAL = "互相关注的人"
private const val CHINESE_DURATION_7D = "7天"

/** 互动人群范围选项（API key + 中文标签），用于底部单选弹窗。 */
private data class AudienceOption(val apiKey: String, val label: String)

/**
 * 互动人群范围（对齐 Flutter AudienceScope 4 档）。
 * 服务端 who_can_comment/who_can_message 仅接受 all/following/none：
 * 「互相关注的人」本地近似映射为 following（服务端契约限制，[TODO-服务端] 与
 * Flutter 端 apiValue 的 mutual 存在潜在不一致，需服务端放开取值后对齐）。
 */
private val audienceOptions = listOf("所有人", "关注的人", "互相关注的人", "不接收")

private fun audienceLabelToApi(label: String): String = when (label) {
    CHINESE_ALL -> "all"
    CHINESE_NONE -> "none"
    else -> "following" // 关注的人 / 互相关注的人 → following（服务端无 mutual）
}

private fun apiToAudienceLabel(value: String): String = when (value) {
    "all" -> CHINESE_ALL
    "none" -> CHINESE_NONE
    else -> CHINESE_FOLLOWING
}

/** 一键防骚扰可选人群（仅 following / mutual，对齐 Flutter _OneClickAudienceSelector）。 */
private val oneClickAudienceOptions = listOf(CHINESE_FOLLOWING, CHINESE_MUTUAL)

private fun oneClickAudienceToApi(label: String): String = "following"

/** 防护时长 3 档（对齐 Flutter _OneClickDuration）。 */
private val durationOptions = listOf(CHINESE_DURATION_7D, "30天", "永久")

// ── 主 Composable ──

/**
 * 防骚扰和互动人群设置页（对齐 Flutter lib/pages/message/anti_harassment_page.dart）。
 *
 * 2026-08-23 接通真实服务端：
 * - 黑名单管理：GET /social/blacklist 真实列表 + 取消拉黑确认弹窗 → DELETE /social/users/{id}/block
 * - 长期防护（谁可以发评论/私信）：GET/PUT /social/interaction-settings 持久化
 * - 一键防骚扰开关/人群：GET/PUT /social/interaction-settings 持久化
 *
 * 视觉保持 2026-08-23 复刻 Flutter AntiHarassmentPage 的既有实现（3 个区块）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn）
 * ✅ 符合 L2-011（复用 SectionTitle / EmptyState / ConfirmDialog）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AntiHarassmentScreen(
    navController: NavController,
    antiHarassmentViewModel: AntiHarassmentViewModel = hiltViewModel(),
    settingsViewModel: MessageSettingsViewModel = hiltViewModel(),
) {
    // ── 互动人群设置（服务端持久化：GET/PUT /social/interaction-settings） ──
    val settingsState by settingsViewModel.uiState.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) {
        settingsViewModel.loadSettings()
    }
    val interaction = settingsState.interactionSettings
    val oneClickEnabled = interaction.oneClickAntiHarassment
    val whoCanCommentLabel = apiToAudienceLabel(interaction.whoCanComment)
    val whoCanMessageLabel = apiToAudienceLabel(interaction.whoCanMessage)

    // ── 国际化显示文本（composable 作用域内可调用 stringResource） ──
    val scopeDisplayOptions = listOf(
        AudienceOption("all", stringResource(R.string.anti_harass_scope_option_all)),
        AudienceOption("following", stringResource(R.string.anti_harass_scope_option_following)),
        AudienceOption("mutual", stringResource(R.string.anti_harass_scope_option_mutual)),
        AudienceOption("none", stringResource(R.string.anti_harass_scope_option_none)),
    )
    val durationDisplayOptions = listOf(
        CHINESE_DURATION_7D,
        stringResource(R.string.anti_harass_duration_option_30d),
        stringResource(R.string.anti_harass_duration_option_permanent),
    )

    // ── 黑名单 ──
    val uiState by antiHarassmentViewModel.uiState.collectAsStateWithLifecycle()
    var unblockTarget by remember { mutableStateOf<AntiHarassmentViewModel.BlockedUser?>(null) }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_anti_harassment" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_anti_harassment" },
                title = { Text(stringResource(R.string.anti_harass_title)) },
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
        LazyColumn(
            state = listState,
            contentPadding = PaddingValues(
                start = Tokens.Spacing.Md,
                end = Tokens.Spacing.Md,
                top = Tokens.Spacing.Sm,
                bottom = Tokens.Spacing.Xl,
            ),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 区域1：短期防护（一键防骚扰，对齐 Flutter _ShortTermProtectionSection） ──
            item {
                SectionTitle(title = stringResource(R.string.anti_harass_section_short_term))
            }

            item {
                HarmonyCard(contentPadding = PaddingValues(0.dp)) {
                    OneClickSwitchRow(
                        checked = oneClickEnabled,
                        onCheckedChange = { settingsViewModel.setOneClickAntiHarassment(it) },
                    )

                    if (oneClickEnabled) {
                        HorizontalDivider(
                            thickness = 1.dp,
                            color = LoyThemeColors.Divider,
                            modifier = Modifier.padding(start = Tokens.Spacing.Lg),
                        )
                        // 防护时长选择（3 档 chips，本地交互；到期时间以服务端 one_click_expires_at 为准）。
                        var oneClickDuration by remember { mutableStateOf(CHINESE_DURATION_7D) }
                        ChipSelector(
                            label = stringResource(R.string.anti_harass_duration_label),
                            options = durationDisplayOptions,
                            current = oneClickDuration,
                            onSelect = { oneClickDuration = it },
                        )
                        HorizontalDivider(
                            thickness = 1.dp,
                            color = LoyThemeColors.Divider,
                            modifier = Modifier.padding(start = Tokens.Spacing.Lg),
                        )
                        // 防护人群选择（2 档 chips，服务端持久化）。
                        val oneClickAudienceLabel = when (interaction.oneClickAudience) {
                            "none" -> stringResource(R.string.anti_harass_audience_mutual)
                            else -> stringResource(R.string.anti_harass_audience_following)
                        }
                        ChipSelector(
                            label = stringResource(R.string.anti_harass_audience_label),
                            options = oneClickAudienceOptions,
                            current = oneClickAudienceLabel,
                            onSelect = {
                                // 服务端 one_click_audience 仅接受 following/none，
                                // 两档均映射为 following（[TODO-服务端] 放开取值后精确对齐）。
                                settingsViewModel.setOneClickAudience(oneClickAudienceToApi(it))
                            },
                        )
                        HorizontalDivider(
                            thickness = 1.dp,
                            color = LoyThemeColors.Divider,
                            modifier = Modifier.padding(start = Tokens.Spacing.Lg),
                        )
                        // 到期时间显示（服务端返回则展示，否则「永久有效」）。
                        ExpiryRow(
                            expiryText = interaction.oneClickExpiresAt
                                ?.takeIf { it.isNotBlank() }
                                ?.let { stringResource(R.string.anti_harass_expiry_format, it) }
                                ?: stringResource(R.string.anti_harass_permanently_valid),
                        )
                    }
                }
            }

            // ── 区域2：长期防护（互动人群设置，对齐 Flutter _LongTermProtectionSection） ──
            item {
                SectionTitle(title = stringResource(R.string.anti_harass_section_long_term))
            }

            item {
                HarmonyCard(contentPadding = PaddingValues(0.dp)) {
                    ScopeRow(
                        title = stringResource(R.string.anti_harass_who_comment),
                        subtitle = stringResource(R.string.anti_harass_who_comment_desc),
                        current = whoCanCommentLabel,
                        options = scopeDisplayOptions,
                        onSelect = { label ->
                            settingsViewModel.setWhoCanComment(audienceLabelToApi(label))
                        },
                    )
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = LoyThemeColors.Divider,
                        modifier = Modifier.padding(start = Tokens.Spacing.Lg),
                    )
                    ScopeRow(
                        title = stringResource(R.string.anti_harass_who_message),
                        subtitle = stringResource(R.string.anti_harass_who_message_desc),
                        current = whoCanMessageLabel,
                        options = scopeDisplayOptions,
                        onSelect = { label ->
                            settingsViewModel.setWhoCanMessage(audienceLabelToApi(label))
                        },
                    )
                }
            }

            // ── 区域3：黑名单管理（对齐 Flutter _BlacklistSection） ──
            item {
                SectionTitle(title = stringResource(R.string.anti_harass_section_blacklist))
            }

            item {
                HarmonyCard(contentPadding = PaddingValues(0.dp)) {
                    when {
                        uiState.isLoading -> SkeletonListRows(
                            rows = 3,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(Tokens.Spacing.Xxl),
                        )

                        uiState.error != null -> InlineError(
                            message = uiState.error ?: "",
                            onRetry = { antiHarassmentViewModel.loadBlockedUsers() },
                        )

                        uiState.blockedUsers.isEmpty() -> EmptyState(
                            icon = Icons.Outlined.Shield,
                            title = stringResource(R.string.anti_harass_no_blocked_users),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(200.dp),
                        )

                        else -> Column {
                            uiState.blockedUsers.forEachIndexed { index, user ->
                                if (index > 0) {
                                    HorizontalDivider(
                                        thickness = 1.dp,
                                        color = LoyThemeColors.Divider,
                                        modifier = Modifier.padding(start = Tokens.Spacing.Lg),
                                    )
                                }
                                BlockedUserRow(
                                    user = user,
                                    onUnblock = { unblockTarget = user },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    // ── 取消拉黑确认框（对齐 Flutter _confirmUnblock） ──
    unblockTarget?.let { user ->
        ConfirmDialog(
            title = stringResource(R.string.anti_harass_unblock_title),
            message = stringResource(R.string.anti_harass_unblock_message, user.username),
            confirmLabel = stringResource(R.string.anti_harass_unblock_confirm),
            dismissLabel = stringResource(R.string.cancel),
            onConfirm = {
                antiHarassmentViewModel.unblockUser(user.userId)
                unblockTarget = null
            },
            onDismiss = { unblockTarget = null },
        )
    }
}

// ── 子组件 ──

/**
 * 一键防骚扰开关行（对齐 Flutter SwitchListTile：bodyLarge 标题 + bodySmall 副标题 + 主色开关）。
 */
@Composable
private fun OneClickSwitchRow(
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
                text = stringResource(R.string.anti_harass_one_click_title),
                style = MaterialTheme.typography.bodyLarge,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = stringResource(R.string.anti_harass_one_click_desc),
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
 * 选项 chips 选择器（对齐 Flutter ChoiceChip：标签 + Wrap 横排，选中品牌色淡底 + 品牌色文字）。
 */
@Composable
private fun ChipSelector(
    label: String,
    options: List<String>,
    current: String,
    onSelect: (String) -> Unit,
) {
    Column(
        modifier = Modifier.padding(
            horizontal = Tokens.Spacing.Lg,
            vertical = Tokens.Spacing.Sm,
        ),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            options.forEach { option ->
                // 基座药丸（B54 W1）：消掉本处自涂的 selected 色（= 重复 LoyFilterPill 规格）
                LoyFilterPill(
                    text = option,
                    selected = option == current,
                    onClick = { onSelect(option) },
                )
            }
        }
    }
}

/**
 * 到期时间显示（对齐 Flutter _ExpiryDisplay：schedule 图标 16 弱灰 + 弱灰文案）。
 */
@Composable
private fun ExpiryRow(expiryText: String) {
    Row(
        modifier = Modifier.padding(
            horizontal = Tokens.Spacing.Lg,
            vertical = Tokens.Spacing.Sm,
        ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Outlined.Schedule,
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = expiryText,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 互动人群范围行（对齐 Flutter _AudienceScopeTile）。
 *
 * 左侧标题 + 副标题，右侧当前范围（品牌色 w500）；点击弹出底部单选弹窗（4 档）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScopeRow(
    title: String,
    subtitle: String,
    current: String,
    options: List<AudienceOption>,
    onSelect: (String) -> Unit,
) {
    var showSheet by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { showSheet = true }
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = current,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.Primary,
        )
    }

    if (showSheet) {
        // 底部单选弹窗（对齐 Flutter showModalBottomSheet + RadioListTile）。
        ModalBottomSheet(
            onDismissRequest = { showSheet = false },
        ) {
            ScopePickerSheet(
                title = title,
                options = options,
                current = current,
                onSelect = {
                    showSheet = false
                    onSelect(it)
                },
            )
        }
    }
}

/**
 * 底部单选弹窗内容（对齐 Flutter _showScopePicker：标题 + 分隔线 + RadioListTile 列表）。
 *
 * @param options 互动人群选项（API key + 显示标签），显示标签由 stringResource 提供以支持国际化。
 */
@Composable
private fun ScopePickerSheet(
    title: String,
    options: List<AudienceOption>,
    current: String,
    onSelect: (String) -> Unit,
) {
    Column {
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(Tokens.Spacing.Lg),
        )
        HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
        options.forEach { option ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onSelect(option.label) }
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Chip),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(
                    selected = option.label == current,
                    onClick = { onSelect(option.label) },
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = option.label,
                    style = MaterialTheme.typography.bodyLarge,
                    color = LoyThemeColors.TextPrimary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
    }
}

/**
 * 黑名单列表项（对齐 Flutter _BlacklistItemTile）。
 *
 * 布局：44dp 圆形头像（真实头像 → 首字兜底）→ 用户名 + 拉黑时间 → 取消拉黑 TextButton。
 *
 * ADR-049（2026-09-20）：服务端 `GET /social/blacklist` 已回填 username/avatar_url，
 * 头像复用公共 [AuthorAvatar]（网络图 + data URL 兼容 + 首字兜底，L2-011 不重复实现）；
 * 缺失（账号已删除）时回落占位，禁止伪造。
 */
@Composable
private fun BlockedUserRow(
    user: AntiHarassmentViewModel.BlockedUser,
    onUnblock: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(
                start = Tokens.Spacing.Lg,
                top = Tokens.Spacing.Sm,
                bottom = Tokens.Spacing.Sm,
                end = Tokens.Spacing.Sm,
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 头像（44dp 圆，真实头像；缺失时主色淡底 + 用户名首字，对齐 Flutter CircleAvatar radius 22）。
        AuthorAvatar(
            avatarUrl = user.avatarUrl,
            name = user.username,
            size = 44.dp,
        )

        Spacer(Modifier.width(Tokens.Spacing.Md))

        // ── 用户名 + 拉黑时间 ──
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = user.username,
                style = MaterialTheme.typography.bodyLarge,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = stringResource(R.string.anti_harass_blocked_time, user.blockedAt),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }

        Spacer(Modifier.width(Tokens.Spacing.Sm))

        // ── 取消拉黑（对齐 Flutter trailing TextButton，点击先弹确认框） ──
        TextButton(onClick = onUnblock) {
            Text(stringResource(R.string.anti_harass_unblock_button))
        }
    }
}

/**
 * 黑名单内联错误（非致命，保留卡片框架 + 重试按钮，对齐 Flutter _InlineError）。
 */
@Composable
private fun InlineError(
    message: String,
    onRetry: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xxl, horizontal = Tokens.Spacing.Lg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = message,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        TextButton(onClick = onRetry) {
            Icon(
                Icons.Filled.Refresh,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(stringResource(R.string.retry))
        }
    }
}
