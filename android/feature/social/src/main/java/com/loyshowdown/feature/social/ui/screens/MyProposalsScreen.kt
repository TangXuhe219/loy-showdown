package com.loyshowdown.feature.social.ui.screens

import androidx.compose.animation.AnimatedVisibility
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.outlined.ListAlt
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.res.stringResource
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
import com.loyshowdown.feature.social.R
import com.loyshowdown.feature.social.viewmodel.ProposalViewModel

/**
 * 我的提案页。
 *
 * 功能（2026-08-23，Mock 链路接通真实服务端 GET /proposals/mine）：
 * - 状态筛选 chips：全部 / 待审核 / 已通过 / 已拒绝 / 已应用 / 已撤回（对齐 Flutter _StatusFilterOption）
 * - 提案卡片：头部 #ID + 状态色标 + 创建时间；摘要（目标类型/ID + 数据包族@版本 + 字段变更数）
 * - 展开详情：字段变更 diff（字段/原值/新值）+ 理由 + 来源引用 + 审核信息 + 应用信息
 * - 撤回操作：仅 pending 显示「撤回」按钮，二次确认（AlertDialog）后 DELETE /proposals/{id}
 * - 下拉刷新（RefreshIndicator，对齐 Flutter RefreshIndicator）
 * - 空状态兜底 + 错误状态重试
 *
 * 状态色（对齐 Flutter _StatusTag HarmonyOS 语义色）：
 * - pending 待审核 → warning 橙
 * - approved 已通过 → success 绿
 * - rejected 已拒绝 → error 红
 * - applied 已应用 → primary 蓝
 * - withdrawn 已撤回 → 中性灰
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L1-010（LazyColumn 惰性构建）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */

// ── 状态 Chip 颜色映射（对齐 Flutter _StatusTag 语义色） ──
// 主题感知取色须在组合期（@Composable 函数），故由顶层 val 改函数（2026-09-25）。

@Composable
private fun statusChipColors() = mapOf(
    ProposalViewModel.ProposalStatus.PENDING to LoyThemeColors.Warning,   // 待审核 → 橙
    ProposalViewModel.ProposalStatus.APPROVED to LoyThemeColors.Success,  // 已通过 → 绿
    ProposalViewModel.ProposalStatus.REJECTED to LoyThemeColors.Error,    // 已拒绝 → 红
    ProposalViewModel.ProposalStatus.APPLIED to LoyThemeColors.Primary,   // 已应用 → 蓝
    ProposalViewModel.ProposalStatus.WITHDRAWN to LoyThemeColors.TextTertiary, // 已撤回 → 灰
)

@Composable
private fun statusChipBgColors() = mapOf(
    ProposalViewModel.ProposalStatus.PENDING to LoyThemeColors.Warning.copy(alpha = 0.12f),
    ProposalViewModel.ProposalStatus.APPROVED to LoyThemeColors.Success.copy(alpha = 0.12f),
    ProposalViewModel.ProposalStatus.REJECTED to LoyThemeColors.Error.copy(alpha = 0.12f),
    ProposalViewModel.ProposalStatus.APPLIED to LoyThemeColors.Primary.copy(alpha = 0.12f),
    ProposalViewModel.ProposalStatus.WITHDRAWN to LoyThemeColors.TextTertiary.copy(alpha = 0.12f),
)

/** 状态筛选选项（对齐 Flutter _StatusFilterOption：status=null 为「全部」）。 */
private class StatusFilterOption(
    val status: ProposalViewModel.ProposalStatus?,
    val labelRes: Int,
)

// ── 页面 Composable ──

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MyProposalsScreen(
    navController: NavController,
    viewModel: ProposalViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 状态筛选（null = 全部）与展开详情 ID 集合为 UI 局部状态（对齐 Flutter 局部 state）。
    var statusFilter by remember { mutableStateOf<ProposalViewModel.ProposalStatus?>(null) }
    val expandedIds = remember { mutableStateOf<Set<Int>>(emptySet()) }
    // 撤回二次确认弹窗的目标提案 ID（对齐 Flutter showDialog 流程）。
    var pendingWithdrawId by remember { mutableStateOf<Int?>(null) }

    val snackbarHostState = remember { SnackbarHostState() }

    // 提案列表滚动源（供回到顶部浮球复用）
    val listState = rememberLazyListState()

    // 一次性操作结果（提交/撤回成功失败）经 SnackBar 消费。
    LaunchedEffect(uiState.actionMessage) {
        uiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeActionMessage()
        }
    }

    // 加载提案数据
    LaunchedEffect(Unit) {
        viewModel.loadMyProposals()
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_my_proposals" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_my_proposals" },
                title = { Text(stringResource(R.string.proposal_my_proposals)) },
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
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            // ── 状态筛选 chips（水平滚动，对齐 Flutter _buildStatusFilter）──
            StatusFilterRow(
                selected = statusFilter,
                onSelect = { statusFilter = it },
            )

            when {
                uiState.isLoading -> {
                    SkeletonListRows(modifier = Modifier.fillMaxSize())
                }
                uiState.error != null -> {
                    EmptyState(
                        icon = Icons.Outlined.Warning,
                        title = stringResource(R.string.proposal_load_failed),
                        subtitle = uiState.error ?: stringResource(R.string.proposal_unknown_error),
                        actionLabel = stringResource(R.string.retry),
                        onAction = { viewModel.loadMyProposals() },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                else -> {
                    // 应用状态筛选
                    val filtered = if (statusFilter == null) {
                        uiState.proposals
                    } else {
                        uiState.proposals.filter { it.status == statusFilter }
                    }

                    if (filtered.isEmpty()) {
                        EmptyState(
                            icon = Icons.Outlined.ListAlt,
                            title = if (statusFilter == null) stringResource(R.string.proposal_empty) else stringResource(R.string.proposal_empty_filtered),
                            subtitle = stringResource(R.string.proposal_empty_hint),
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        // 下拉刷新（RefreshIndicator + LazyColumn）
                        PullToRefreshBox(
                            isRefreshing = uiState.isRefreshing,
                            onRefresh = { viewModel.refreshMyProposals() },
                        ) {
                            LazyColumn(
                                state = listState,
                                contentPadding = PaddingValues(
                                    start = Tokens.Spacing.Md,
                                    end = Tokens.Spacing.Md,
                                    top = Tokens.Spacing.Md,
                                    bottom = Tokens.Spacing.Xxl,
                                ),
                                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                                modifier = Modifier.fillMaxSize(),
                            ) {
                                items(filtered, key = { it.id }) { proposal ->
                                    ProposalCard(
                                        proposal = proposal,
                                        isExpanded = proposal.id in expandedIds.value,
                                        isWithdrawing = proposal.id in uiState.withdrawingIds,
                                        onClick = {
                                            expandedIds.value = if (proposal.id in expandedIds.value) {
                                                expandedIds.value - proposal.id
                                            } else {
                                                expandedIds.value + proposal.id
                                            }
                                        },
                                        onWithdraw = {
                                            pendingWithdrawId = proposal.id
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 撤回二次确认弹窗（对齐 Flutter showDialog；确认后调 ViewModel 撤回）。
    pendingWithdrawId?.let { id ->
        ConfirmWithdrawDialog(
            proposalId = id,
            onConfirm = {
                viewModel.withdrawProposal(id)
                pendingWithdrawId = null
            },
            onDismiss = { pendingWithdrawId = null },
        )
    }
}

/** 撤回二次确认弹窗（对齐 Flutter _showWithdrawConfirm）。 */
@Composable
private fun ConfirmWithdrawDialog(
    proposalId: Int,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.proposal_withdraw_title)) },
        text = { Text(stringResource(R.string.proposal_withdraw_message, proposalId)) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(stringResource(R.string.proposal_withdraw_confirm)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

// ── 状态筛选 chips 行 ──

@Composable
private fun StatusFilterRow(
    selected: ProposalViewModel.ProposalStatus?,
    onSelect: (ProposalViewModel.ProposalStatus?) -> Unit,
) {
    val options = listOf(
        StatusFilterOption(null, R.string.proposal_status_all),
        StatusFilterOption(ProposalViewModel.ProposalStatus.PENDING, R.string.proposal_status_pending),
        // B4-8：补 reviewing 态（5 档 → 7 档对齐 Web MyDataProposalsPage filters）。
        StatusFilterOption(ProposalViewModel.ProposalStatus.REVIEWING, R.string.proposal_status_reviewing),
        StatusFilterOption(ProposalViewModel.ProposalStatus.APPROVED, R.string.proposal_status_approved),
        StatusFilterOption(ProposalViewModel.ProposalStatus.REJECTED, R.string.proposal_status_rejected),
        StatusFilterOption(ProposalViewModel.ProposalStatus.APPLIED, R.string.proposal_status_applied),
        StatusFilterOption(ProposalViewModel.ProposalStatus.WITHDRAWN, R.string.proposal_status_withdrawn),
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        options.forEach { opt ->
            val isSelected = selected == opt.status
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(if (isSelected) LoyThemeColors.Primary else LoyThemeColors.SurfaceSecondary)
                    .border(
                        width = if (isSelected) 2.dp else 1.dp,
                        color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    )
                    .clickable { onSelect(opt.status) }
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            ) {
                Text(
                    text = stringResource(opt.labelRes),
                    style = MaterialTheme.typography.labelMedium,
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = if (isSelected) FontWeight.W600 else FontWeight.Normal,
                    color = if (isSelected) MaterialTheme.colorScheme.onPrimary else LoyThemeColors.TextPrimary,
                )
            }
        }
    }
}

// ── 提案卡片 ──

@Composable
private fun ProposalCard(
    proposal: ProposalViewModel.ProposalUi,
    isExpanded: Boolean,
    isWithdrawing: Boolean,
    onClick: () -> Unit,
    onWithdraw: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl))
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            // ── 头部：#ID + 状态 Chip + 创建时间 + 展开图标（对齐 Flutter _buildHeader）──
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "#${proposal.id}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Surface(
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    color = statusChipBgColors()[proposal.status] ?: LoyThemeColors.PrimarySoft,
                ) {
                    Text(
                        text = proposal.status.label,
                        style = MaterialTheme.typography.labelSmall,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        fontWeight = FontWeight.W600,
                        color = statusChipColors()[proposal.status] ?: LoyThemeColors.Primary,
                        modifier = Modifier.padding(
                            horizontal = Tokens.Spacing.Sm,
                            vertical = Tokens.Spacing.Chip,
                        ),
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = formatTime(proposal.createdAt),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Chip))
                Icon(
                    imageVector = if (isExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (isExpanded) stringResource(R.string.proposal_collapse) else stringResource(R.string.proposal_expand),
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(20.dp),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 摘要：目标类型/ID + 数据包 + 字段变更数（对齐 Flutter _buildSummary）──
            SummaryRow(label = stringResource(R.string.proposal_label_target), value = "${proposal.targetType.label} · ${proposal.targetId}")
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            SummaryRow(label = stringResource(R.string.proposal_label_pack), value = "${proposal.packFamilyId} @ ${proposal.packVersion}")
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            SummaryRow(label = stringResource(R.string.proposal_label_changes), value = stringResource(R.string.proposal_changes_count_format, proposal.fieldChanges.size))

            // ── 展开详情 ──
            AnimatedVisibility(
                visible = isExpanded,
                enter = expandVertically(expandFrom = Alignment.Top),
                exit = shrinkVertically(shrinkTowards = Alignment.Top),
            ) {
                Column {
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    HorizontalDivider(color = LoyThemeColors.Divider, thickness = 0.5.dp)
                    Spacer(Modifier.height(Tokens.Spacing.Md))

                    // 字段变更 diff（对齐 Flutter _buildFieldChanges）
                    DetailTitle(stringResource(R.string.proposal_detail_field_changes))
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    proposal.fieldChanges.forEach { change ->
                        FieldChangeRow(change = change)
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    DetailTitle(stringResource(R.string.proposal_detail_reason))
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = proposal.reason,
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    DetailTitle(stringResource(R.string.proposal_detail_source))
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = proposal.sourceReference,
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                    )

                    // 审核信息（有则展示）
                    if (proposal.reviewerAccountId != null || proposal.reviewComment != null) {
                        Spacer(Modifier.height(Tokens.Spacing.Md))
                        DetailTitle(stringResource(R.string.proposal_detail_review))
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        proposal.reviewerAccountId?.let {
                            SummaryRow(label = stringResource(R.string.proposal_label_reviewer), value = it)
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                        }
                        proposal.reviewedAt?.let {
                            SummaryRow(label = stringResource(R.string.proposal_label_review_time), value = formatTime(it))
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                        }
                        proposal.reviewComment?.takeIf { it.isNotBlank() }?.let {
                            SummaryRow(label = stringResource(R.string.proposal_label_review_note), value = it)
                        }
                    }

                    // 应用信息（有则展示）
                    proposal.appliedAt?.let {
                        Spacer(Modifier.height(Tokens.Spacing.Md))
                        DetailTitle(stringResource(R.string.proposal_detail_applied))
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        SummaryRow(label = stringResource(R.string.proposal_label_apply_time), value = formatTime(it))
                        proposal.appliedReleaseId?.let { releaseId ->
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            SummaryRow(label = stringResource(R.string.proposal_label_release_id), value = "$releaseId")
                        }
                    }

                    // 撤回按钮（仅 pending，对齐 Flutter _buildWithdrawButton）
                    if (proposal.status == ProposalViewModel.ProposalStatus.PENDING) {
                        Spacer(Modifier.height(Tokens.Spacing.Md))
                        OutlinedButton(
                            onClick = onWithdraw,
                            enabled = !isWithdrawing,
                            colors = ButtonDefaults.outlinedButtonColors(
                                contentColor = LoyThemeColors.Error,
                            ),
                            border = BorderStroke(1.dp, LoyThemeColors.Error),
                        ) {
                            Text(if (isWithdrawing) stringResource(R.string.proposal_withdrawing) else stringResource(R.string.proposal_withdraw_button))
                        }
                    }
                }
            }
        }
    }
}

// ── 小组件 ──

/** 摘要行：label + value（对齐 Flutter _SummaryRow）。 */
@Composable
private fun SummaryRow(label: String, value: String) {
    Row(verticalAlignment = Alignment.Top) {
        Text(
            text = "$label：",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.width(64.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.weight(1f),
        )
    }
}

/** 详情分区小标题（对齐 Flutter titleSmall w600）。 */
@Composable
private fun DetailTitle(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.W600,
        color = LoyThemeColors.TextPrimary,
    )
}

/** 字段变更行：字段名 + 原值 → 新值（对齐 Flutter _FieldChangeRow）。 */
@Composable
private fun FieldChangeRow(change: ProposalViewModel.FieldChangeUi) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = change.field,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.W600,
            color = LoyThemeColors.TextPrimary,
            modifier = Modifier.width(96.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = change.oldValue ?: stringResource(R.string.proposal_empty_value),
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Icon(
            imageVector = Icons.AutoMirrored.Filled.ArrowForward,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(14.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = change.newValue ?: stringResource(R.string.proposal_empty_value),
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.W600,
            color = LoyThemeColors.Primary,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** ISO 8601 → 统一 `yyyy年MM月dd日 HH:mm`（本地时区；解析失败原样返回）。 */
private fun formatTime(iso8601: String): String = formatIsoTime(iso8601)
