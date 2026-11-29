package com.loyshowdown.feature.social.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.HowToVote
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.data.model.CommunityProposal
import androidx.compose.foundation.layout.PaddingValues
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTabRow
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyCardVariant
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.R
import com.loyshowdown.feature.social.viewmodel.CommunityProposalViewModel
import kotlinx.coroutines.launch

/**
 * 社区提案中心（B4-6，对齐 Web ProposalPage 单页三态）。
 *
 * 实际实现效果：
 * - 列表态：全部/我的 tab（我的=客户端过滤，未登录锁态）+ 提案卡（标题/分类/状态/内容截断/
 *   作者/赞成反对计数/日期）+ 顶栏「＋」展开内嵌新建表单（标题/内容/分类 chips，登录门）。
 * - 详情态：正文 + 投票区（赞成/反对幂等改票，登录门，成功重拉详情+时间线）+ 时间线列表。
 * - 登录门：未登录点新建/投票 → 「前往登录」确认框（对齐 Web ConfirmModal）。
 * - 服务端零校验：标题/内容 trim 非空为唯一防线（对齐 Web）。
 * ✅ 符合 L1-003（UI 只渲染）、L1-013（IO 收敛 Repository）、L2-008（单屏职责单一）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommunityProposalScreen(
    navController: androidx.navigation.NavController,
    viewModel: CommunityProposalViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    var showLoginConfirm by rememberSaveable { mutableStateOf(false) }

    // 单次性操作提示（发布成功/已投票/错误）。
    LaunchedEffect(uiState.actionMessage) {
        uiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.clearActionMessage()
        }
    }

    // 登录引导确认框（新建/投票未登录时）。
    uiState.loginRequiredAction?.let { action ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = viewModel::clearLoginRequired,
            title = { Text(stringResource(R.string.community_proposal_login_title)) },
            text = { Text(stringResource(R.string.community_proposal_login_desc, action)) },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.clearLoginRequired()
                    navController.navigate("login")
                }) { Text(stringResource(R.string.community_proposal_go_login)) }
            },
            dismissButton = {
                TextButton(onClick = viewModel::clearLoginRequired) {
                    Text(stringResource(R.string.community_proposal_cancel))
                }
            },
        )
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        stringResource(
                            if (uiState.selectedId != null) {
                                R.string.community_proposal_detail_title
                            } else {
                                R.string.community_proposal_title
                            },
                        ),
                    )
                },
                navigationIcon = {
                    IconButton(onClick = {
                        if (uiState.selectedId != null) viewModel.backToList() else navController.popBackStack()
                    }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
                actions = {
                    // 列表态才显示「＋发布提案」（对齐 Web 顶部按钮 toggle 内嵌表单）。
                    if (uiState.selectedId == null) {
                        IconButton(onClick = { viewModel.toggleCreate(!uiState.showCreate) }) {
                            Icon(Icons.Filled.Add, contentDescription = stringResource(R.string.community_proposal_new))
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        when {
            // ── 详情态 ──
            uiState.selectedId != null -> {
                if (uiState.detailLoading) {
                    Box(Modifier.fillMaxSize().padding(padding)) { SkeletonListRows(Modifier.fillMaxSize()) }
                } else {
                    uiState.detail?.let { detail ->
                        ProposalDetailContent(
                            proposal = detail,
                            timeline = uiState.timeline,
                            voting = uiState.voting,
                            onVote = viewModel::vote,
                            modifier = Modifier.fillMaxSize().padding(padding),
                        )
                    }
                }
            }

            // ── 列表态 ──
            else -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                // 全部/我的 tab（对齐 Web myTab 双 tab）。
                HarmonyTabRow(
                    tabs = listOf(
                        stringResource(R.string.community_proposal_tab_all),
                        stringResource(R.string.community_proposal_tab_mine),
                    ),
                    selectedIndex = if (uiState.myTab) 1 else 0,
                    onSelect = { viewModel.setMyTab(it == 1) },
                )

                // 内嵌新建表单（顶栏「＋」toggle 展开，对齐 Web showCreate）。
                if (uiState.showCreate) {
                    CreateProposalForm(
                        submitting = uiState.submitting,
                        onSubmit = { title, content, category ->
                            viewModel.submitProposal(title, content, category)
                        },
                    )
                }

                when {
                    uiState.isLoading -> Box(Modifier.fillMaxSize()) { SkeletonListRows(Modifier.fillMaxSize()) }

                    uiState.error != null && uiState.proposals.isEmpty() -> EmptyState(
                        icon = Icons.Outlined.HowToVote,
                        title = stringResource(R.string.community_proposal_load_failed),
                        subtitle = uiState.error,
                        actionLabel = stringResource(R.string.community_proposal_retry),
                        onAction = viewModel::load,
                        modifier = Modifier.fillMaxSize(),
                    )

                    else -> {
                        val filtered = if (uiState.myTab) {
                            viewModel.myProposals(uiState.proposals)
                        } else {
                            uiState.proposals
                        }
                        if (uiState.myTab && !viewModel.isLoggedIn) {
                            // 「我的」tab 未登录：锁态空态 + 登录按钮（对齐 Web 🔒 空态）。
                            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Text(stringResource(R.string.community_proposal_mine_locked))
                                    Spacer(Modifier.height(Tokens.Spacing.Md))
                                    Button(onClick = { navController.navigate("login") }) {
                                        Text(stringResource(R.string.community_proposal_go_login))
                                    }
                                }
                            }
                        } else if (filtered.isEmpty()) {
                            EmptyState(
                                icon = Icons.Outlined.HowToVote,
                                title = stringResource(
                                    if (uiState.myTab) R.string.community_proposal_mine_empty else R.string.community_proposal_empty,
                                ),
                                modifier = Modifier.fillMaxSize(),
                            )
                        } else {
                            LazyColumn(
                                modifier = Modifier.fillMaxSize(),
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(Tokens.Spacing.Lg),
                                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            ) {
                                items(filtered, key = { it.id }) { proposal ->
                                    ProposalCard(
                                        proposal = proposal,
                                        onClick = { viewModel.selectProposal(proposal.id) },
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

/** 提案列表卡（标题/分类 chip/状态 chip/内容两行/作者/赞成反对计数/日期，对齐 Web ProposalCard）。 */
@Composable
private fun ProposalCard(proposal: CommunityProposal, onClick: () -> Unit) {
    // 卡壳收编（B54 W1）：裸 M3 Card + 外层 clickable → LoyCard(onClick)（自带按压 + 令牌影）
    LoyCard(
        variant = LoyCardVariant.Elevated,
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
        modifier = Modifier.fillMaxWidth(),
    ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CategoryChip(proposal.category)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                StatusChip(proposal.status)
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = proposal.title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = proposal.content,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = proposal.authorName,
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "👍 ${proposal.votesFor}  👎 ${proposal.votesAgainst}",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = proposal.createdAt.take(10),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
    }
}

/** 详情态：正文 + 投票区（赞成/反对幂等改票）+ 时间线（对齐 Web ProposalDetail）。 */
@Composable
private fun ProposalDetailContent(
    proposal: CommunityProposal,
    timeline: List<com.loyshowdown.core.data.model.CommunityTimelineEvent>,
    voting: Boolean,
    onVote: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyColumn(
        modifier = modifier,
        contentPadding = androidx.compose.foundation.layout.PaddingValues(Tokens.Spacing.Lg),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CategoryChip(proposal.category)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                StatusChip(proposal.status)
            }
        }
        item {
            Text(
                text = proposal.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
        }
        item {
            Text(
                text = proposal.content,
                style = MaterialTheme.typography.bodyMedium,
                color = LoyThemeColors.TextPrimary,
            )
        }
        item {
            // 投票区（任何状态可投票，对齐 Web 无按状态禁投；幂等改票）。
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                Button(onClick = { onVote(true) }, enabled = !voting, modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.community_proposal_vote_for) + " ${proposal.votesFor}")
                }
                OutlinedButton(onClick = { onVote(false) }, enabled = !voting, modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.community_proposal_vote_against) + " ${proposal.votesAgainst}")
                }
            }
        }
        item {
            Text(
                text = stringResource(R.string.community_proposal_timeline_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
        }
        if (timeline.isEmpty()) {
            item {
                Text(
                    text = stringResource(R.string.community_proposal_timeline_empty),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        } else {
            items(timeline, key = { it.id }) { event ->
                // 时间线条目卡（B54 W1）：裸 M3 Card → LoyCard(Elevated)（同 Md 圆角 + 令牌影）
                LoyCard(
                    variant = LoyCardVariant.Elevated,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    contentPadding = PaddingValues(Tokens.Spacing.Md),
                ) {
                        Text(
                            text = event.content ?: event.eventType,
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextPrimary,
                        )
                        Text(
                            text = listOfNotNull(event.userName, event.createdAt.take(10)).joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                }
            }
        }
    }
}

/** 内嵌新建表单（标题/内容/分类 chips 四选，默认 feature，对齐 Web 新建块）。 */
@Composable
private fun CreateProposalForm(
    submitting: Boolean,
    onSubmit: (title: String, content: String, category: String) -> Unit,
) {
    var title by rememberSaveable { mutableStateOf("") }
    var content by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf("feature") }
    val categories = listOf(
        "feature" to R.string.community_proposal_category_feature,
        "balance" to R.string.community_proposal_category_balance,
        "rule" to R.string.community_proposal_category_rule,
        "other" to R.string.community_proposal_category_other,
    )
    // 新建表单卡（B54 W1）：卡壳/输入框收编基座（裸 OTF 56dp → LoyTextField 40dp）
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            LoyTextField(
                value = title,
                onValueChange = { title = it.take(60) },
                placeholder = stringResource(R.string.community_proposal_field_title),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            LoyTextField(
                value = content,
                onValueChange = { content = it.take(2000) },
                placeholder = stringResource(R.string.community_proposal_field_content),
                singleLine = false,
                minLines = 3,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                categories.forEach { (key, label) ->
                    val selected = category == key
                    Text(
                        text = stringResource(label),
                        style = MaterialTheme.typography.labelSmall,
                        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                        modifier = Modifier
                            .clipSelected(selected)
                            .clickable { category = key }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    )
                }
            }
            Button(
                onClick = {
                    onSubmit(title, content, category)
                    title = ""
                    content = ""
                    category = "feature"
                },
                enabled = !submitting && title.trim().isNotEmpty() && content.trim().isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(stringResource(R.string.community_proposal_submit))
            }
        }
    }
}

@Composable
private fun CategoryChip(category: String) {
    val label = when (category) {
        "balance" -> R.string.community_proposal_category_balance
        "feature" -> R.string.community_proposal_category_feature
        "rule" -> R.string.community_proposal_category_rule
        else -> R.string.community_proposal_category_other
    }
    Text(
        text = stringResource(label),
        style = MaterialTheme.typography.labelSmall,
        color = LoyThemeColors.Primary,
        modifier = Modifier
            .background(LoyThemeColors.PrimarySoft, RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = 2.dp),
    )
}

/** 状态 chip 配色（对齐 Web statusMeta：voting 主色 / approved·implemented 绿 / rejected 红 / draft 灰）。 */
@Composable
private fun StatusChip(status: String) {
    val (label, color) = when (status) {
        "voting" -> R.string.community_proposal_status_voting to LoyThemeColors.Primary
        "approved", "implemented" -> R.string.community_proposal_status_approved to LoyThemeColors.Success
        "rejected" -> R.string.community_proposal_status_rejected to LoyThemeColors.Error
        else -> R.string.community_proposal_status_draft to LoyThemeColors.TextTertiary
    }
    Text(
        text = stringResource(label),
        style = MaterialTheme.typography.labelSmall,
        color = color,
        modifier = Modifier
            .background(color.copy(alpha = 0.12f), RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = 2.dp),
    )
}

/** 选中态分类 chip 背景（LoyThemeColors 为组合local属性，须 @Composable 上下文）。 */
@Composable
private fun Modifier.clipSelected(selected: Boolean): Modifier =
    this.background(
        if (selected) LoyThemeColors.PrimarySoft else LoyThemeColors.Surface,
        RoundedCornerShape(Tokens.Radius.Sm),
    )
