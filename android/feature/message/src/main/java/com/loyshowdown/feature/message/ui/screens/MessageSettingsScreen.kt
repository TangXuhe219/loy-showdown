package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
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
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.feature.message.R
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.message.viewmodel.MessageSettingsViewModel

/**
 * 通知范围（3 档，对齐 Flutter NotifyScope：所有人 / 关注的人 / 不接收任何消息提醒）。
 * 服务端取值：all / following / none。
 */
private enum class NotifyScope(val label: String, val apiValue: String) {
    ALL("所有人", "all"),
    FOLLOWING("关注的人", "following"),
    NONE("不接收任何消息提醒", "none");

    companion object {
        val labels: List<String> = entries.map { it.label }
        fun fromLabel(label: String): NotifyScope = entries.firstOrNull { it.label == label } ?: ALL
        fun fromApi(value: String): NotifyScope = entries.firstOrNull { it.apiValue == value } ?: ALL
    }
}

/**
 * 新增粉丝提醒（2 档，对齐 Flutter FollowerNotifyScope：接收提醒 / 永不提醒）。
 * 服务端取值：on / none。
 */
private enum class FollowerScope(val label: String, val apiValue: String) {
    ON("接收提醒", "on"),
    NEVER("永不提醒", "none");

    companion object {
        val labels: List<String> = entries.map { it.label }
        fun fromLabel(label: String): FollowerScope = entries.firstOrNull { it.label == label } ?: ON
        fun fromApi(value: String): FollowerScope = entries.firstOrNull { it.apiValue == value } ?: ON
    }
}

/**
 * 范围选择弹窗目标（null = 未展示）。
 */
private enum class ScopeTarget { REPLY, LIKE, FOLLOWER }

/**
 * 消息提醒设置页（忠实复刻 Flutter message_settings_page）。
 *
 * 2026-08-23 接通真实服务端（设置持久化）：
 * - GET/PUT /social/message-settings：通知提醒范围 / 新增粉丝 / 其他提醒 / 屏蔽词 全量持久化
 * - 每次变更乐观更新 → PUT 全量回传；失败回滚（MessageSettingsViewModel）
 * - 未登录时保持默认值并提示「请先登录」
 *
 * 视觉保持 2026-08-23 复刻 Flutter message_settings_page 的既有实现（4 个设置区块）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MessageSettingsScreen(
    navController: NavController,
    viewModel: MessageSettingsViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.loadSettings()
    }

    // ── 通知提醒范围（服务端持久化） ──
    val replyMentionScope = NotifyScope.fromApi(uiState.messageSettings.replyMentionNotify)
    val likeScope = NotifyScope.fromApi(uiState.messageSettings.likeNotify)
    val followerScope = FollowerScope.fromApi(uiState.messageSettings.followerNotify)

    // ── 其他提醒开关 ──
    val officialNotify = uiState.messageSettings.officialNotify
    val strangerMsgNotify = uiState.messageSettings.strangerMsgNotify
    val badgeAlert = uiState.messageSettings.badgeAlert
    val smartFilter = uiState.messageSettings.smartFilter

    // ── 屏蔽词管理 ──
    val blockWords = uiState.messageSettings.blockWords
    var blockWordInput by remember { mutableStateOf("") }

    // ── 范围选择弹窗状态 ──
    var pickerTarget by remember { mutableStateOf<ScopeTarget?>(null) }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_message_settings" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_message_settings" },
                title = { Text(stringResource(R.string.msg_settings_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.msg_settings_back))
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
            contentPadding = PaddingValues(vertical = Tokens.Spacing.Sm),
        ) {
            // ── 区块1：通知提醒范围 ──
            item {
                Column {
                    SettingsSectionHeader(title = stringResource(R.string.msg_settings_section_notify_scope))
                    HarmonyUtilityCard {
                        ScopeTile(
                            title = stringResource(R.string.msg_settings_scope_reply),
                            subtitle = stringResource(R.string.msg_settings_scope_reply_subtitle),
                            currentLabel = replyMentionScope.label,
                            onClick = { pickerTarget = ScopeTarget.REPLY },
                        )
                        SettingsDivider()
                        ScopeTile(
                            title = stringResource(R.string.msg_settings_scope_like),
                            subtitle = stringResource(R.string.msg_settings_scope_like_subtitle),
                            currentLabel = likeScope.label,
                            onClick = { pickerTarget = ScopeTarget.LIKE },
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── 区块2：新增粉丝 ──
            item {
                Column {
                    SettingsSectionHeader(title = stringResource(R.string.msg_settings_section_follower))
                    HarmonyUtilityCard {
                        ScopeTile(
                            title = stringResource(R.string.msg_settings_scope_follower),
                            subtitle = stringResource(R.string.msg_settings_scope_follower_subtitle),
                            currentLabel = followerScope.label,
                            onClick = { pickerTarget = ScopeTarget.FOLLOWER },
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── 区块3：其他提醒 ──
            item {
                Column {
                    SettingsSectionHeader(title = stringResource(R.string.msg_settings_section_other))
                    HarmonyUtilityCard {
                        SwitchTile(
                            title = stringResource(R.string.msg_settings_official_title),
                            subtitle = stringResource(R.string.msg_settings_official_subtitle),
                            checked = officialNotify,
                            onCheckedChange = viewModel::setOfficialNotify,
                        )
                        SettingsDivider()
                        SwitchTile(
                            title = stringResource(R.string.msg_settings_stranger_title),
                            subtitle = stringResource(R.string.msg_settings_stranger_subtitle),
                            checked = strangerMsgNotify,
                            onCheckedChange = viewModel::setStrangerMsgNotify,
                        )
                        SettingsDivider()
                        SwitchTile(
                            title = stringResource(R.string.msg_settings_badge_title),
                            subtitle = stringResource(R.string.msg_settings_badge_subtitle),
                            checked = badgeAlert,
                            onCheckedChange = viewModel::setBadgeAlert,
                        )
                        SettingsDivider()
                        SwitchTile(
                            title = stringResource(R.string.msg_settings_smart_title),
                            subtitle = stringResource(R.string.msg_settings_smart_subtitle),
                            checked = smartFilter,
                            onCheckedChange = viewModel::setSmartFilter,
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── 区块4：屏蔽词 ──
            item {
                Column {
                    SettingsSectionHeader(title = stringResource(R.string.msg_settings_section_block_words))
                    HarmonyUtilityCard {
                        BlockWordsTile(
                            blockWords = blockWords,
                            input = blockWordInput,
                            onInputChange = { blockWordInput = it },
                            onAdd = {
                                val word = blockWordInput.trim()
                                if (word.isNotEmpty()) {
                                    viewModel.addBlockWord(word)
                                }
                                blockWordInput = ""
                            },
                            onRemove = { word -> viewModel.removeBlockWord(word) },
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Xxl)) }
        }
    }

    // ── 范围选择弹窗（对齐 Flutter _showScopePicker）──
    val target = pickerTarget
    if (target != null) {
        val (title, options, selected) = when (target) {
            ScopeTarget.REPLY -> Triple(stringResource(R.string.msg_settings_scope_reply), NotifyScope.labels, replyMentionScope.label)
            ScopeTarget.LIKE -> Triple(stringResource(R.string.msg_settings_scope_like), NotifyScope.labels, likeScope.label)
            ScopeTarget.FOLLOWER -> Triple(stringResource(R.string.msg_settings_scope_follower), FollowerScope.labels, followerScope.label)
        }
        ScopePickerSheet(
            title = title,
            options = options,
            selected = selected,
            onSelect = { label ->
                when (target) {
                    ScopeTarget.REPLY -> viewModel.setReplyMentionNotify(NotifyScope.fromLabel(label).apiValue)
                    ScopeTarget.LIKE -> viewModel.setLikeNotify(NotifyScope.fromLabel(label).apiValue)
                    ScopeTarget.FOLLOWER -> viewModel.setFollowerNotify(FollowerScope.fromLabel(label).apiValue)
                }
                pickerTarget = null
            },
            onDismiss = { pickerTarget = null },
        )
    }
}

// ── 子组件 ──

/**
 * 设置分区标题（对齐 Flutter _SettingsSection 标题：labelMedium w600 三级文字色，padding 20/16/20/8）。
 */
@Composable
private fun SettingsSectionHeader(title: String) {
    Text(
        text = title,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = LoyThemeColors.TextTertiary,
        modifier = Modifier.padding(start = Tokens.Spacing.Xl, end = Tokens.Spacing.Xl, top = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Sm),
    )
}

/**
 * 统一卡壳适配器（B5 卡壳收敛 · 2026-10-28）：原 HarmonyUtilityCard 模式私有壳
 * 委托 LoyCard（描边 + 令牌卡影，Web 主力卡形态）；内容自带内边距，卡壳不另加。
 */
@Composable
private fun HarmonyUtilityCard(
    content: @Composable ColumnScope.() -> Unit,
) {
    LoyCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(0.dp),
        content = content,
    )
}

/**
 * 设置项之间的分隔线（对齐 Flutter Divider(height: 1, indent: 16)）。
 */
@Composable
private fun SettingsDivider() {
    HorizontalDivider(
        thickness = 1.dp,
        color = LoyThemeColors.Divider,
        modifier = Modifier.padding(start = Tokens.Spacing.Lg),
    )
}

/**
 * 通知范围设置项（对齐 Flutter _NotifyScopeTile：标题 + 副标题 + 右侧当前档位，点击弹出选择弹窗）。
 */
@Composable
private fun ScopeTile(
    title: String,
    subtitle: String,
    currentLabel: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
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
        Text(
            text = currentLabel,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.Primary,
        )
    }
}

/**
 * 开关设置项（对齐 Flutter _SwitchTile：SwitchListTile 标题 + 副标题 + Switch）。
 */
@Composable
private fun SwitchTile(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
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
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
        )
    }
}

/**
 * 屏蔽词管理项（对齐 Flutter _BlockWordsTile：标题 + 说明 + 输入框/添加按钮 + 已添加词 chip 列表）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BlockWordsTile(
    blockWords: List<String>,
    input: String,
    onInputChange: (String) -> Unit,
    onAdd: () -> Unit,
    onRemove: (String) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
    ) {
        // 标题 + 说明。
        Text(
            text = stringResource(R.string.msg_settings_block_words_title),
            style = MaterialTheme.typography.bodyLarge,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.msg_settings_block_words_subtitle),
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))

        // 输入框 + 添加按钮（对齐 Flutter Row：TextField + IconButton.filled(Add)）。
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextField(
                value = input,
                onValueChange = onInputChange,
                placeholder = { Text(stringResource(R.string.msg_settings_block_words_placeholder)) },
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            FilledIconButton(
                onClick = onAdd,
                modifier = Modifier.size(40.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.Add,
                    contentDescription = stringResource(R.string.msg_settings_block_words_add),
                    modifier = Modifier.size(20.dp),
                )
            }
        }

        // 已添加的屏蔽词列表（chip 形式，对齐 Flutter Chip + deleteIcon）。
        if (blockWords.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Md))
            androidx.compose.foundation.layout.FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                blockWords.forEach { word ->
                    BlockWordChip(word = word, onDelete = { onRemove(word) })
                }
            }
        }
    }
}

/**
 * 单个屏蔽词 chip（对齐 Flutter Chip + deleteIcon：灰色圆角底 + 词文本 + 删除图标）。
 */
@Composable
private fun BlockWordChip(
    word: String,
    onDelete: () -> Unit,
) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(start = Tokens.Spacing.Md, end = Tokens.Spacing.Xs, top = Tokens.Spacing.Xs, bottom = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = word,
            style = MaterialTheme.typography.labelLarge,
            color = LoyThemeColors.TextPrimary,
        )
        IconButton(
            onClick = onDelete,
            modifier = Modifier.size(24.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.Close,
                contentDescription = stringResource(R.string.msg_settings_block_words_delete_format, word),
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

/**
 * 范围选择底部弹窗（对齐 Flutter _showScopePicker：标题 + 分隔线 + 选项列表）。
 * 选项用 FilterChip 胶囊呈现（material3 2024.12.01 SegmentedButton 有 API 问题，改用 FilterChip）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScopePickerSheet(
    title: String,
    options: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Lg),
            )
            HorizontalDivider(
                thickness = 1.dp,
                color = LoyThemeColors.Divider,
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Lg),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                options.forEach { option ->
                    // 基座药丸（B54 W1）：此前 5 项自涂色 + 自定圆角，规格与 LoyFilterPill 重复
                    LoyFilterPill(
                        text = option,
                        selected = option == selected,
                        onClick = { onSelect(option) },
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}
