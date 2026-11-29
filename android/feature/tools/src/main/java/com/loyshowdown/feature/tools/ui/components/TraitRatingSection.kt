package com.loyshowdown.feature.tools.ui.components

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.core.data.model.TraitRatingRow
import com.loyshowdown.core.data.model.TraitTierLabel
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TraitIcon
import com.loyshowdown.core.ui.components.traitTierBadgeTextColor
import com.loyshowdown.core.ui.components.traitTierLadderColor
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.core.ui.R as CoreR
import com.loyshowdown.feature.tools.viewmodel.TraitRatingViewModel
import kotlinx.coroutines.launch

/**
 * 特性社区评级视图（ADR-075 · B4-4 深化批重构为评级板形态，对齐 Web TraitRatingPage）。
 *
 * 实际实现效果（对齐 Web 语义，映射纠偏后本组件即 Web TraitRatingPage 的 Android 面）：
 * - **页头**：解锁进度「已解锁 X/Y」（解锁 = 已评，数据源 = 服务端 my_tier）+ 视角 pill
 *   （社区评价/我的评价，对齐 Web RatingBoardMode 双视角）；
 * - **全解锁庆祝横幅**（评满常驻，对齐 Web trait_board_all_unlocked）；
 * - **矛盾警示卡**（仅我的视角）：leader 对/完全前缀对结构校验（对齐 Web suspectPairs）；
 * - **评级板**：色阶条 sticky（5 档 + 暂无共识区计数，点击锚点滚动）→ 各档 sticky 区头 +
 *   瓦片墙（TraitIcon + 名，点击弹详情抽屉）；community 分档 = 票数≥10 共识分锚点反推 /
 *   <10 众数兜底 / 无票暂无共识区；mine 分档 = my_tier；
 * - **未评置灰区**：随机序（进页洗牌防排序泄漏）、置灰可点（纯净评价卡，揭晓前不出分布）；
 * - **详情抽屉**：ModalBottomSheet（图标/共识分·置信/描述/代表精灵→查看图鉴/分布/改票）；
 * - 搜索保留过滤行为（SearchCore ADR-121）；改票链路与 flashSettle 不变。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-005（数据经 ViewModel）、L1-006（LazyColumn）、L2-008（纯函数下沉 TraitRatingBoard）
 */
@OptIn(
    ExperimentalLayoutApi::class,
    ExperimentalMaterial3Api::class,
    androidx.compose.foundation.ExperimentalFoundationApi::class,
)
@Composable
fun TraitRatingSection(
    modifier: Modifier = Modifier,
    onNavigateToDex: ((String) -> Unit)? = null,
    /** B4-4 2b：勾选子集 → 生成分享图（DataHubScreen 持导航，传已选名单）。 */
    onNavigateToShare: ((List<String>) -> Unit)? = null,
    viewModel: TraitRatingViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val loggedIn = remember { viewModel.isLoggedIn() }
    var selectedTrait by remember { mutableStateOf<TraitRatingRow?>(null) }
    val listState = rememberLazyListState()

    LaunchedEffect(Unit) { viewModel.load() }

    // 改票结果一次性事件 → toast（文案在组合期先取，collect 内不可调 stringResource）。
    val savedText = stringResource(R.string.trait_rating_saved)
    val failedText = stringResource(R.string.trait_rating_vote_failed)
    LaunchedEffect(viewModel) {
        viewModel.events.collect { event ->
            val message = when (event) {
                TraitRatingViewModel.TraitRatingEvent.Saved -> savedText
                TraitRatingViewModel.TraitRatingEvent.Failed -> failedText
            }
            Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
        }
    }

    // 展示层纯派生：搜索过滤（特性名 + 描述纯文本）+ 票数降序（零票沉底，统一搜索核心 ADR-121）。
    val filtered = remember(uiState.rows, uiState.search) {
        SearchCore.filter(uiState.rows, uiState.search) {
            listOf(it.traitName, TraitRatingViewModel.stripTermMarkup(it.description))
        }.sortedByDescending { it.totalVotes }
    }

    // 评级板（B4-4：视角分档 + 解锁计数；搜索命中集内构建）。
    val board = remember(filtered, uiState.mode) {
        TraitRatingBoard.buildRatingBoard(filtered, uiState.mode)
    }

    // 未评置灰区随机序（进页/行集变化洗牌一次，防排序泄漏；投票只移出不重排）；
    // 爆料期特性置顶（2026-10-25 用户拍板，组内仍随机——对齐 Web orderUnratedPool）。
    val lockedTiles = remember(filtered) {
        TraitRatingBoard.orderUnratedPool(
            filtered.filter { it.myTier == null },
            isSpoiler = { it.isSpoiler },
        )
    }

    Column(modifier = modifier.fillMaxSize()) {
        // ── 搜索框（对齐工具 Hub 胶囊搜索：40dp 高 + Full 圆角 + 清除钮）──
        OutlinedTextField(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            value = uiState.search,
            onValueChange = viewModel::onSearch,
            placeholder = {
                Text(
                    text = stringResource(R.string.trait_rating_search_placeholder),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
            },
            leadingIcon = {
                Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(18.dp))
            },
            trailingIcon = {
                if (uiState.search.isNotEmpty()) {
                    IconButton(onClick = { viewModel.onSearch("") }) {
                        Icon(Icons.Default.Clear, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                }
            },
            singleLine = true,
            shape = RoundedCornerShape(Tokens.Radius.Full),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { }),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = LoyThemeColors.Primary,
                unfocusedBorderColor = LoyThemeColors.Divider,
                focusedContainerColor = MaterialTheme.colorScheme.surface,
                unfocusedContainerColor = MaterialTheme.colorScheme.surface,
            ),
        )
        // 未登录提示（改票按钮组同态禁用）。
        if (!loggedIn) {
            Text(
                text = stringResource(R.string.trait_rating_login_hint),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextSecondary,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
            )
        }
        // ── 选择分享底栏（B4-4 2b：MINE 视角选择模式，对齐 Web trait_board_select_bar）──
        if (uiState.selectMode && onNavigateToShare != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.PrimarySoft)
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.trait_board_selected_count, uiState.selectedNames.size),
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = stringResource(R.string.trait_board_select_cancel),
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier
                        .clickable { viewModel.setSelectMode(false) }
                        .padding(horizontal = Tokens.Spacing.Sm),
                )
                Text(
                    text = stringResource(R.string.trait_board_select_generate),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = if (uiState.selectedNames.isEmpty()) LoyThemeColors.TextTertiary else LoyThemeColors.Primary,
                    modifier = Modifier
                        .clickable(enabled = uiState.selectedNames.isNotEmpty()) {
                            onNavigateToShare(uiState.selectedNames.toList())
                        }
                        .padding(horizontal = Tokens.Spacing.Sm),
                )
            }
        }
        when {
            uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize(), rows = 5)

            uiState.error != null && uiState.rows.isEmpty() -> EmptyState(
                icon = Icons.Outlined.BarChart,
                title = stringResource(R.string.trait_rating_load_failed),
                subtitle = uiState.error,
                actionLabel = stringResource(R.string.retry),
                onAction = viewModel::load,
                modifier = Modifier.fillMaxSize(),
            )

            filtered.isEmpty() -> EmptyState(
                icon = Icons.Outlined.BarChart,
                title = stringResource(R.string.trait_rating_empty),
                modifier = Modifier.fillMaxSize(),
            )

            else -> {
                val labels = uiState.labels.sortedByDescending { it.tier }
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(
                        start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg,
                        top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Xxl,
                    ),
                ) {
                    // ── 页头：解锁进度 + 视角 pill（对齐 Web trait_board_unlock_progress + 双视角）──
                    item {
                        BoardHeader(
                            rated = board.ratedCount,
                            total = board.total,
                            mode = uiState.mode,
                            selectMode = uiState.selectMode,
                            selectedCount = uiState.selectedNames.size,
                            onStartSelect = { viewModel.setSelectMode(true) },
                            onExitSelect = { viewModel.setSelectMode(false) },
                            onModeChange = viewModel::setMode,
                        )
                    }
                    // ── 全解锁庆祝横幅（评满常驻，对齐 Web trait_board_all_unlocked）──
                    if (board.allUnlocked) {
                        item {
                            Text(
                                text = stringResource(R.string.trait_board_all_unlocked),
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = LoyThemeColors.Primary,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = Tokens.Spacing.Sm),
                            )
                        }
                    }
                    // ── 矛盾警示卡（仅我的视角，对齐 Web suspectPairs 横幅）──
                    if (uiState.mode == TraitRatingBoard.RatingBoardMode.MINE && uiState.suspectPairs.isNotEmpty()) {
                        item { SuspectCard(pairs = uiState.suspectPairs) }
                    }
                    // ── 色阶条 sticky（5 档 + 暂无共识区计数，点击锚点滚动）──
                    stickyHeader {
                        TierColorBar(
                            sections = board.sections,
                            labels = labels,
                            onSelect = { tier ->
                                val index = board.sections.indexOfFirst { it.tier == tier }
                                if (index >= 0) {
                                    // 列表 item 偏移 = 页头(1) + 横幅/警示可变项…直接按区块序锚定：
                                    // sticky 区头 item 序 = 前置固定 item 数 + 区块索引 × 2（区头 + 瓦片墙）。
                                    // 简化锚定：滚到「区头 item」，前置 item 数 = 区块索引 × 2（区头 + 瓦片墙各 1）。
                                    val before = index * 2 // 区头 + 瓦片墙各 1
                                    val headerOffset = 1 // 页头
                                    scope.launch {
                                        listState.animateScrollToItem(headerOffset + before + 1)
                                    }
                                }
                            },
                        )
                    }
                    // ── 各档分区（sticky 区头 + 瓦片墙；选择模式下点击 = 勾选）──
                    board.sections.forEach { section ->
                        stickyHeader(key = "trait-tier-${section.tier}") {
                            SectionHeader(tier = section.tier, count = section.entries.size, labels = labels)
                        }
                        item(key = "trait-tiles-${section.tier}") {
                            TileWall(
                                rows = section.entries,
                                selectMode = uiState.selectMode && uiState.mode == TraitRatingBoard.RatingBoardMode.MINE,
                                selectedNames = uiState.selectedNames,
                                onTileClick = { row ->
                                    if (uiState.selectMode && uiState.mode == TraitRatingBoard.RatingBoardMode.MINE) {
                                        viewModel.toggleSelect(row.traitName)
                                    } else {
                                        selectedTrait = row
                                    }
                                },
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Md))
                        }
                    }
                    // ── 未评置灰区（随机序 + 纯净评价卡入口，对齐 Web lockedCount 置灰区）──
                    if (board.lockedCount > 0) {
                        stickyHeader(key = "trait-locked-header") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(MaterialTheme.colorScheme.surface)
                                    .padding(vertical = Tokens.Spacing.Xs),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    Icons.Filled.Lock,
                                    contentDescription = null,
                                    tint = LoyThemeColors.TextTertiary,
                                    modifier = Modifier.size(14.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                Text(
                                    text = stringResource(R.string.trait_board_locked_count, board.lockedCount),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = LoyThemeColors.TextTertiary,
                                )
                            }
                        }
                        item(key = "trait-locked-tiles") {
                            LockedTileWall(rows = lockedTiles, onTileClick = { selectedTrait = it })
                        }
                    }
                }
            }
        }
    }

    // ── 详情抽屉（对齐 Web trait_board_detail_popup：揭晓闸 + 共识分 + 跳图鉴 + 改票）──
    // 选择模式下不弹抽屉（点击 = 勾选）。
    if (!uiState.selectMode) {
        selectedTrait?.let { row ->
            ModalBottomSheet(onDismissRequest = { selectedTrait = null }) {
                TraitDetailSheet(
                    row = row,
                    labels = uiState.labels.sortedByDescending { it.tier },
                    loggedIn = loggedIn,
                    voting = uiState.votingTrait != null,
                    repFormUid = uiState.repFormUidByTrait[row.traitName],
                    onVote = { tier -> viewModel.vote(row, tier) },
                    onNavigateToDex = { uid ->
                        selectedTrait = null
                        onNavigateToDex?.invoke(uid)
                    },
                )
            }
        }
    }
}

/** 页头：解锁进度（已解锁 X/Y，解锁 = 已评）+ 视角 pill（社区/我的）+ 选择分享入口（MINE）。 */
@Composable
private fun BoardHeader(
    rated: Int,
    total: Int,
    mode: TraitRatingBoard.RatingBoardMode,
    selectMode: Boolean,
    selectedCount: Int,
    onStartSelect: () -> Unit,
    onExitSelect: () -> Unit,
    onModeChange: (TraitRatingBoard.RatingBoardMode) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = stringResource(R.string.trait_board_unlock_progress, rated, total),
            style = MaterialTheme.typography.labelMedium,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.weight(1f),
        )
        // 选择分享入口（仅 MINE 视角 + 已有评级；对齐 Web trait_board_select_start）。
        if (mode == TraitRatingBoard.RatingBoardMode.MINE) {
            Text(
                text = stringResource(
                    if (selectMode) R.string.trait_board_select_cancel else R.string.trait_board_select_share,
                ),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Primary,
                modifier = Modifier
                    .clickable { if (selectMode) onExitSelect() else onStartSelect() }
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            )
        }
        ModePill(
            label = stringResource(R.string.trait_board_mode_community),
            selected = mode == TraitRatingBoard.RatingBoardMode.COMMUNITY,
            onClick = { onModeChange(TraitRatingBoard.RatingBoardMode.COMMUNITY) },
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        ModePill(
            label = stringResource(R.string.trait_board_mode_mine),
            selected = mode == TraitRatingBoard.RatingBoardMode.MINE,
            onClick = { onModeChange(TraitRatingBoard.RatingBoardMode.MINE) },
        )
    }
}

@Composable
private fun ModePill(label: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        text = label,
        style = MaterialTheme.typography.labelSmall,
        fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(if (selected) LoyThemeColors.PrimarySoft else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    )
}

/** 矛盾警示卡（红底横幅，最多列 3 条 + … +N；纯提示无一键改票，对齐 Web）。 */
@Composable
private fun SuspectCard(pairs: List<TraitRatingBoard.SuspectPair>) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.Error.copy(alpha = 0.08f))
            .padding(Tokens.Spacing.Md),
    ) {
        Text(
            text = stringResource(R.string.trait_board_suspect_title, pairs.size),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Error,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        pairs.take(3).forEach { pair ->
            Text(
                text = when (pair.kind) {
                    TraitRatingBoard.SuspectKind.LEADER ->
                        stringResource(R.string.trait_board_suspect_leader, pair.higher, pair.lower)
                    TraitRatingBoard.SuspectKind.PREFIX ->
                        stringResource(R.string.trait_board_suspect_prefix, pair.higher, pair.lower)
                },
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Error,
            )
        }
        if (pairs.size > 3) {
            Text(
                text = "… +${pairs.size - 3}",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Error,
            )
        }
    }
}

/** 色阶条（5 档 + 暂无共识区；恒显示各区计数，点击锚点滚动，对齐 Web 分级色阶条）。 */
@Composable
private fun TierColorBar(
    sections: List<TraitRatingBoard.RatingTierSection>,
    labels: List<TraitTierLabel>,
    onSelect: (Int) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surface)
            .padding(vertical = Tokens.Spacing.Xs),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        (5 downTo 0).forEach { tier ->
            val count = sections.firstOrNull { it.tier == tier }?.entries?.size ?: 0
            val color = if (tier == 0) LoyThemeColors.Divider else traitTierLadderColor(tier)
            val label = if (tier == 0) {
                stringResource(R.string.trait_board_no_consensus)
            } else {
                labels.firstOrNull { it.tier == tier }?.label ?: "T$tier"
            }
            Column(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(color.copy(alpha = 0.15f))
                    .clickable(enabled = count > 0) { onSelect(tier) }
                    .padding(vertical = Tokens.Spacing.Xs),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = label,
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 1,
                )
                Text(
                    text = "$count",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/** 档区 sticky 区头（档 pill + 条目数，对齐 Web trait_board_section_count）。 */
@Composable
private fun SectionHeader(tier: Int, count: Int, labels: List<TraitTierLabel>) {
    val label = if (tier == 0) {
        stringResource(R.string.trait_board_no_consensus)
    } else {
        labels.firstOrNull { it.tier == tier }?.label ?: "T$tier"
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(if (tier == 0) LoyThemeColors.Divider else traitTierLadderColor(tier))
                .padding(horizontal = Tokens.Spacing.Sm, vertical = 1.dp),
        ) {
            Text(
                text = label,
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.Bold,
                color = traitTierBadgeTextColor(tier),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = stringResource(R.string.trait_board_section_count, count),
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 爆料角标（版本未上线；对齐 Web `trait_spoiler_badge_short`「爆」/「NEW」）。
 * 底色取主题 Error（= tokens speedTier.high「值同 error」，与 Web 同源，不新造色值）。
 */
@Composable
private fun SpoilerBadge(modifier: Modifier = Modifier) {
    Text(
        text = stringResource(R.string.trait_spoiler_badge_short),
        fontSize = Tokens.Text.TinySize,
        fontWeight = FontWeight.Bold,
        color = Color.White,
        modifier = modifier
            .offset(x = (-3).dp, y = (-3).dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.Error)
            .padding(horizontal = 3.dp, vertical = 1.dp),
    )
}

/** 瓦片墙（已解锁：TraitIcon + 特性名；选择模式下点击 = 勾选并显示 ✓ 角标，对齐 Web selectMode）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TileWall(
    rows: List<TraitRatingRow>,
    selectMode: Boolean,
    selectedNames: Set<String>,
    onTileClick: (TraitRatingRow) -> Unit,
) {
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        rows.forEach { row ->
            val isSelected = row.traitName in selectedNames
            Column(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f))
                    .let { m ->
                        if (selectMode && isSelected) {
                            m.border(2.dp, LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Md))
                        } else {
                            m
                        }
                    }
                    .clickable { onTileClick(row) }
                    .padding(Tokens.Spacing.Sm)
                    .width(64.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box {
                    TraitIcon(traitName = row.traitName, size = 40.dp, iconUrl = row.spoilerIconUrl)
                    // 爆料角标（对齐 Web TraitTile「爆」角标；爆料身份公开，故未评池可置顶）
                    if (row.isSpoiler) SpoilerBadge(Modifier.align(Alignment.TopStart))
                    if (selectMode && isSelected) {
                        Text(
                            text = "✓",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = androidx.compose.ui.graphics.Color.White,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .background(LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Pill))
                                .padding(horizontal = 4.dp),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = row.traitName,
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 未评置灰瓦片墙（降透明 + 随机序 + 可点击弹纯净评价卡，对齐 Web 未评区 ADR-130 口径①）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LockedTileWall(rows: List<TraitRatingRow>, onTileClick: (TraitRatingRow) -> Unit) {
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        rows.forEach { row ->
            Column(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.2f))
                    .clickable { onTileClick(row) }
                    .padding(Tokens.Spacing.Sm)
                    .width(64.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box {
                    TraitIcon(
                        traitName = row.traitName,
                        size = 40.dp,
                        modifier = Modifier.alpha(0.5f),
                        iconUrl = row.spoilerIconUrl,
                    )
                    // 爆料角标不随置灰降透明（身份信息保留，与 Web 同口径）
                    if (row.isSpoiler) SpoilerBadge(Modifier.align(Alignment.TopStart))
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = row.traitName,
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * 详情抽屉内容（对齐 Web trait_board_detail_popup）：
 * 图标 + 名称 + 共识分·置信（已评且服务端下发时）+ 描述 + 代表精灵行（查看图鉴）+
 * 参与数/我的评级 + 分布条（揭晓闸）+ 图例 + 改票按钮组。
 */
@Composable
private fun TraitDetailSheet(
    row: TraitRatingRow,
    labels: List<TraitTierLabel>,
    loggedIn: Boolean,
    voting: Boolean,
    repFormUid: String?,
    onVote: (Int) -> Unit,
    onNavigateToDex: (String) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .padding(bottom = Tokens.Spacing.Xxl),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TraitIcon(traitName = row.traitName, size = 48.dp, iconUrl = row.spoilerIconUrl)
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = row.traitName,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                // 共识分·置信（已评且服务端下发时显示，对齐 Web trait_board_score）。
                val score = row.consensusScore
                if (row.myTier != null && score != null) {
                    val confidenceLabel = when (row.confidence) {
                        "high" -> stringResource(R.string.trait_board_confidence_high)
                        "medium" -> stringResource(R.string.trait_board_confidence_medium)
                        else -> stringResource(R.string.trait_board_confidence_low)
                    }
                    Text(
                        text = stringResource(R.string.trait_board_score, score) + " · " + confidenceLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
        }
        TermRichText(
            text = row.description,
            style = MaterialTheme.typography.bodySmall.copy(color = LoyThemeColors.TextSecondary),
        )
        // 代表精灵行（uid 可解析才显示，对齐 Web goto_dex）。
        row.representativePet?.let { rep ->
            if (repFormUid != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(LoyThemeColors.SurfaceSecondary)
                        .clickable { onNavigateToDex(repFormUid) }
                        .padding(Tokens.Spacing.Md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    PetHeadImage(
                        petName = rep.petName,
                        formName = rep.formName.ifEmpty { null },
                        size = 32.dp,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = if (rep.formName.isNotEmpty()) "${rep.petName}（${rep.formName}）" else rep.petName,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextPrimary,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = stringResource(R.string.trait_board_goto_dex),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
        }
        Text(
            text = stringResource(CoreR.string.trait_rating_votes, row.totalVotes) +
                row.myTier?.let { my ->
                    val label = labels.firstOrNull { it.tier == my }?.label
                    " · " + stringResource(R.string.trait_rating_my_vote) + "：" + label.orEmpty()
                }.orEmpty(),
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
        // 盲评揭晓闸（AD-16）：未评/待复评只出占位，防锚定。
        if (row.resultsHidden) {
            Text(
                text = stringResource(
                    if (row.myTier != null) R.string.trait_rating_hidden_reeval else R.string.trait_rating_hidden,
                ),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
            )
        } else {
            TierDistributionBar(row = row)
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            TierLegend(labels = labels, row = row)
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        // 档位选择 + 提交形态 = 共享件 TraitTierVoteRow（ADR-408 AD-2 同批抽出；
        // 图鉴详情纯净评价卡两处消费，改一处即两处生效）。
        TraitTierVoteRow(
            labels = labels,
            myTier = row.myTier,
            enabled = loggedIn && !voting,
            onVote = onVote,
        )
    }
}

/** 五档分布条（宽度 = 票数占比；零票档不占段，色阶 traitTierLadderColor 单点复用）。 */
@Composable
private fun TierDistributionBar(row: TraitRatingRow) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(20.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.SurfaceSecondary),
    ) {
        // weight 相对占比 = count / Σcount，天然等于票数百分比；零票档不占段。
        (5 downTo 1).forEach { tier ->
            val count = row.votesOf(tier)
            if (count > 0) {
                Box(
                    modifier = Modifier
                        .weight(count.toFloat())
                        .fillMaxSize()
                        .background(traitTierLadderColor(tier)),
                )
            }
        }
    }
}

/** 图例（五档：色块 + 档位文案 + 票数，FlowRow 换行）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TierLegend(labels: List<TraitTierLabel>, row: TraitRatingRow) {
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        labels.forEach { label ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(traitTierLadderColor(label.tier)),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = "${label.label} ${row.votesOf(label.tier)}",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
    }
}
