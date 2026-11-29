package com.loyshowdown.feature.battleui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.core.data.model.SharedLineupMember
import com.loyshowdown.core.ui.components.SharedLineupCard
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * 广场阵容选择弹窗（ADR-064 AD-2）—— 战斗助手「从广场导入」敌方 6 槽数据源。
 *
 * 对齐 Web `components/battle/PlazaLineupPickerDialog.tsx` 交互：搜索（300ms 防抖）+
 * 最新/热门两档排序 + 滚动分页 + 加载/失败/空态；列表项复用 [SharedLineupCard]
 * （L2-011 禁止复制粘贴，与广场列表页同卡同视觉）。
 *
 * 选中回调携带**成员快照列表 + 标题**，由调用方（BattleAssistantScreen → VM
 * `fillEnemyFromPlaza`）执行 form 级匹配与填槽（UI 层零业务，L1-003）。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L2-009/L2-011（组件复用）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlazaLineupPickerSheet(
    onPick: (List<SharedLineupMember>, String) -> Unit,
    onDismiss: () -> Unit,
    viewModel: PlazaLineupPickerViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()

    // 滚动近底自动加载（对齐广场列表页/Web Picker 语义）
    LaunchedEffect(listState) {
        snapshotFlow {
            val info = listState.layoutInfo
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && lastVisible >= info.totalItemsCount - 3
        }
            .distinctUntilChanged()
            .collect { nearBottom -> if (nearBottom) viewModel.loadMore() }
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.85f),
        ) {
            Text(
                text = stringResource(R.string.battle_assistant_plaza_picker_title),
                fontWeight = FontWeight.SemiBold,
                fontSize = Tokens.Text.TitleTabSize,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
            )
            HorizontalDivider()

            // ── 搜索 + 排序 ──
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                OutlinedTextField(
                    value = uiState.keyword,
                    onValueChange = viewModel::setKeyword,
                    placeholder = {
                        Text(
                            stringResource(R.string.battle_assistant_plaza_search_placeholder),
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    },
                    leadingIcon = {
                        Icon(
                            Icons.Filled.Search,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(Tokens.Icon.Standard),
                        )
                    },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
            }
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                FilterChip(
                    selected = uiState.sortBy == PlazaLineupPickerViewModel.SORT_LATEST,
                    onClick = { viewModel.setSortBy(PlazaLineupPickerViewModel.SORT_LATEST) },
                    label = { Text(stringResource(R.string.battle_assistant_plaza_sort_latest)) },
                )
                FilterChip(
                    selected = uiState.sortBy == PlazaLineupPickerViewModel.SORT_POPULAR,
                    onClick = { viewModel.setSortBy(PlazaLineupPickerViewModel.SORT_POPULAR) },
                    label = { Text(stringResource(R.string.battle_assistant_plaza_sort_popular)) },
                )
            }

            // ── 列表 / 状态 ──
            when {
                uiState.isLoading -> SkeletonListRows(
                    rows = 4,
                    modifier = Modifier.fillMaxWidth().padding(Tokens.Spacing.Xl),
                )

                uiState.error != null -> PlazaPickerState(
                    icon = Icons.Outlined.CloudOff,
                    title = stringResource(R.string.battle_assistant_plaza_load_failed),
                    subtitle = uiState.error,
                    actionLabel = stringResource(R.string.battle_assistant_plaza_retry),
                    onAction = viewModel::load,
                )

                uiState.lineups.isEmpty() -> PlazaPickerState(
                    icon = Icons.Outlined.Explore,
                    title = stringResource(R.string.battle_assistant_plaza_empty),
                    subtitle = null,
                    actionLabel = null,
                    onAction = null,
                )

                else -> LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(
                        start = Tokens.Spacing.Lg,
                        end = Tokens.Spacing.Lg,
                        top = Tokens.Spacing.Sm,
                        bottom = Tokens.Spacing.Lg,
                    ),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    items(uiState.lineups, key = { it.id }) { lineup ->
                        // 复用广场列表卡片（同视觉同交互；点击即选，不做二次确认——对齐 Web）
                        SharedLineupCard(
                            lineup = lineup,
                            onClick = { onPick(lineup.members, lineup.title) },
                        )
                    }
                    if (uiState.hasMore) {
                        item(key = "plaza_picker_load_more") {
                            Box(
                                modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Md),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (uiState.isLoadingMore) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(Tokens.Icon.Standard),
                                        strokeWidth = 2.dp,
                                        color = LoyThemeColors.Primary,
                                    )
                                } else {
                                    Text(
                                        text = stringResource(R.string.battle_assistant_plaza_load_more),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = LoyThemeColors.TextTertiary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Picker 空态/错误态（居中图标 + 标题 + 可选副标题与动作按钮）。 */
@Composable
private fun PlazaPickerState(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String?,
    actionLabel: String?,
    onAction: (() -> Unit)?,
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(40.dp),
        )
        Text(text = title, fontSize = Tokens.Text.BodySmallSize, color = LoyThemeColors.TextSecondary)
        subtitle?.let {
            Text(text = it, fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
        }
        if (actionLabel != null && onAction != null) {
            androidx.compose.material3.TextButton(onClick = onAction) { Text(actionLabel) }
        }
    }
}
