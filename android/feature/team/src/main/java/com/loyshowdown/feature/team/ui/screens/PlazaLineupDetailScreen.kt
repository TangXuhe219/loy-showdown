package com.loyshowdown.feature.team.ui.screens

import android.util.Log
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoFixHigh
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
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
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.CommentEntry
import com.loyshowdown.core.data.model.CoverageResult
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedLineupComment
import com.loyshowdown.core.data.model.SharedLineupMember
import com.loyshowdown.core.data.model.TeamCoverage
import com.loyshowdown.core.ui.components.ArticleContentRenderer
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.GameEmbedData
import com.loyshowdown.core.ui.components.CommentSection
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.PlazaBottomBar
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SharedLineupCard
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.SkillDetailOverlay
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.TeamWeaknessCoverage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.PlazaLineupDetailViewModel
import kotlinx.coroutines.launch

/**
 * 阵容广场详情页（对齐 Flutter plaza_lineup_detail_page）。
 *
 * UI 结构（对齐 Flutter v1.2 PRD）：
 * 1. 作者信息行（头像+用户名+时间，可点击跳作者主页）
 * 2. 精灵切换栏（6 只精灵小头像横向排列，默认选中第一个）
 * 3. 精灵配置详情卡片（立绘、名称、属性、性格、个体加点、技能）
 * 4. 阵容六维分析（TeamWeaknessCoverage，数据由 VM 经 PetPositionAnalyzer 计算）
 * 5. 打击面覆盖展示（18 系图标网格：已覆盖/未覆盖/优势/劣势对抗）
 * 6. 完整描述区（ArticleContentRenderer：Delta JSON 富文本，纯文本自动兜底）
 * 7. 评论区（通用 CommentSection：点赞/回复/举报/拉黑/作者点击）
 * 底部固定：快捷功能栏（评论输入框 + 点赞/点踩/分享按钮）
 *
 * 实际实现效果（2026-08-21）：
 * - 数据源切换为服务端 GET /social/lineups/{id} + comments
 * - 互动（点赞/点踩/复制）为 toggle 语义，成功后刷新详情
 * - 发评论支持回复（parentCommentId）；未登录弹「请先登录」提示
 * - 精灵立绘按成员 petName 经 PetAssetMap 映射 pinyin 加载（未知名回退首字占位）
 * - 作者可见 AppBar 操作：编辑 [TODO-编辑分享]（Android 无 team_edit 公开模式路由）、
 *   取消分享（DELETE /social/lineups/{id}，二次确认）
 * - 六维分析：chart 取 Rust getFullTypeChart，成员本地反查（缺数据成员跳过，对齐 Flutter）
 * - 评论举报 [TODO-服务端]（Flutter 同为「开发中」提示）；拉黑接入 /social/blacklist/{id}
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-007（StateFlow）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlazaLineupDetailScreen(
    lineupId: String,
    navController: NavController,
    viewModel: PlazaLineupDetailViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "PlazaLineupDetailScreen 页面加载 lineupId=$lineupId")
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 技能详情浮层（技能格点击 → VM 反查完整 Skill；null = 关闭）。
    val skillDetail by viewModel.skillDetail.collectAsStateWithLifecycle()
    var selectedMemberIndex by remember { mutableIntStateOf(0) }
    var commentText by remember { mutableStateOf("") }
    var replyTarget by remember { mutableStateOf<CommentEntry?>(null) }
    var showUnshareDialog by remember { mutableStateOf(false) }
    // 拉黑评论作者确认（状态驱动：onBlockCommentAuthor 为非 Composable 回调，不能直接调 @Composable showBlockDialog）。
    var blockComment by remember { mutableStateOf<CommentEntry?>(null) }
    // B4-8 评论举报：目标 + 理由输入（POST /comments/report，替换「开发中」占位）。
    var reportTarget by remember { mutableStateOf<CommentEntry?>(null) }
    var reportReason by remember { mutableStateOf("") }
    // 详情内容滚动状态（在此提升，供回到顶部浮球判定显隐）。
    val scrollState = rememberScrollState()

    // 首次进入加载详情（VM 内幂等）。
    LaunchedEffect(lineupId) { viewModel.loadDetail(lineupId) }

    // 操作结果 SnackBar（互动/发评论成功或失败提示）。
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.actionMessage) {
        uiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeActionMessage()
        }
    }

    val lineup = uiState.lineup

    Scaffold(
        // USS 统一标识（§4.7）：与 Flutter PlazaLineupDetailPage scaffold_plaza_lineup_detail key 同名配对。
        modifier = Modifier.semantics { testTag = "scaffold_plaza_lineup_detail" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_plaza_lineup_detail" },
                title = { Text(lineup?.title?.ifBlank { "阵容详情" } ?: "阵容详情") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                // 作者可见：编辑 / 取消分享（对齐 Flutter AppBar actions）。
                actions = {
                    if (lineup != null && uiState.isOwner) {
                        IconButton(onClick = {
                            // S18 编辑（B4-2-尾）：本地队伍命中直跳 / 快照重建落库后跳编辑页
                            //（对齐 Web S18 / Flutter _onEditLineup；见 VM prepareEdit）。
                            viewModel.prepareEdit(
                                onReady = { localTeamId ->
                                    scope.launch {
                                        navController.navigate("team_edit?teamId=$localTeamId")
                                    }
                                },
                                onUnavailable = { msg ->
                                    scope.launch { snackbarHostState.showSnackbar(msg) }
                                },
                            )
                        }) {
                            Icon(
                                imageVector = Icons.Default.Edit,
                                contentDescription = "编辑",
                                tint = LoyThemeColors.TextSecondary,
                            )
                        }
                        IconButton(onClick = { showUnshareDialog = true }) {
                            Icon(
                                imageVector = Icons.Default.Delete,
                                contentDescription = "取消分享",
                                tint = LoyThemeColors.TextSecondary,
                            )
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        bottomBar = {
            if (lineup != null) {
                // 公共底部快捷栏（2026-09-01 抽取 PlazaBottomBar，与投稿详情页共用）。
                PlazaBottomBar(
                    commentText = commentText,
                    replyTarget = replyTarget,
                    onCommentChange = { commentText = it },
                    onCancelReply = { replyTarget = null },
                    onSendComment = {
                        val content = commentText.trim()
                        if (content.isNotEmpty()) {
                            viewModel.postComment(content, replyTarget?.id)
                            commentText = ""
                            replyTarget = null
                        }
                    },
                    liked = lineup.likedByMe,
                    likeCount = lineup.likeCount,
                    disliked = lineup.dislikedByMe,
                    copyCount = lineup.copyCount,
                    shareCount = lineup.shareCount,
                    isActionLoading = uiState.isActionLoading,
                    onToggleLike = viewModel::toggleLike,
                    onToggleDislike = viewModel::toggleDislike,
                    onCopy = {
                        // 复制阵容码：VM 生成 → 写入剪贴板 → SnackBar（对齐 Flutter _onCopyLineupCode）。
                        scope.launch {
                            val code = viewModel.buildLineupCodeFromShared(lineup)
                            if (code != null) {
                                val clipboard = context.getSystemService(
                                    android.content.Context.CLIPBOARD_SERVICE
                                ) as android.content.ClipboardManager
                                clipboard.setPrimaryClip(
                                    android.content.ClipData.newPlainText("阵容码", code)
                                )
                                snackbarHostState.showSnackbar("阵容码已复制")
                            } else {
                                snackbarHostState.showSnackbar("无法生成阵容码")
                            }
                        }
                    },
                    onShare = {
                        val shareIntent = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(android.content.Intent.EXTRA_SUBJECT, lineup.title)
                            putExtra(
                                android.content.Intent.EXTRA_TEXT,
                                "来看看「${lineup.title}」阵容吧！"
                            )
                        }
                        context.startActivity(android.content.Intent.createChooser(shareIntent, "分享阵容"))
                    },
                )
            }
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize()) {
            when {
                uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

                lineup == null -> Box(
                    modifier = Modifier.fillMaxSize().padding(padding),
                    contentAlignment = Alignment.Center,
                ) {
                    EmptyState(
                        icon = Icons.Outlined.ErrorOutline,
                        title = "阵容未找到",
                        subtitle = uiState.error ?: "该阵容可能已取消分享",
                        actionLabel = "返回",
                        onAction = { navController.popBackStack() },
                    )
                }

                else -> PlazaLineupDetailContent(
                    lineup = lineup,
                    comments = uiState.comments,
                    uiState = uiState,
                    selectedMemberIndex = selectedMemberIndex,
                    onSelectMember = { selectedMemberIndex = it },
                    onSkillClick = { member, name -> viewModel.onSkillDetailClick(member, name) },
                    onReply = { replyTarget = it },
                    onToggleCommentLike = viewModel::toggleCommentLike,
                    // B58：描述资源引用（pet/skill）跳详情（uid 优先/名称兜底，对齐 Web deep-link）。
                    onGameEmbedClick = { embed ->
                        scope.launch {
                            viewModel.resolveGameEmbedRoute(embed)?.let(navController::navigate)
                        }
                    },
                    onOpenAuthorProfile = { accountId ->
                        navController.navigate("user_profile?userId=$accountId")
                    },
                    onOpenCommentAuthorProfile = { accountId ->
                        navController.navigate("user_profile?userId=$accountId")
                    },
                    onReportComment = { comment ->
                        // B4-8 接真实端点（POST /comments/report）：理由输入弹窗 → VM 提交。
                        reportTarget = comment
                    },
                    onBlockCommentAuthor = { comment ->
                        blockComment = comment
                    },
                    scrollState = scrollState,
                    modifier = Modifier.padding(padding),
                )
            }

            // 技能详情浮层（页面顶部悬浮，不改变底层布局；对齐 TeamEditScreen 的 SkillDetailOverlay 用法）。
            skillDetail?.let { detail ->
                SkillDetailOverlay(
                    skill = detail.skill,
                    onClose = viewModel::dismissSkillDetail,
                    fetchSkillEffects = viewModel::skillEffectsForSkill,
                    // 「传动」名词跳转传动模拟页：携带反查命中的形态（?form= 形态级预选）
                    // 与来源页 key（返回浮球「返回阵容广场详情」）。
                    onTermTransmissionClick = {
                        navController.navigate(
                            transmissionRoute(
                                form = detail.formUid,
                                from = TransmissionSourcePages.PLAZA_LINEUP_DETAIL,
                            ),
                        )
                    },
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .padding(padding)
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                )
            }
        }
    }

    // 取消分享确认对话框（对齐 Flutter _onDeleteLineup 二次确认）。
    if (showUnshareDialog && lineup != null) {
        AlertDialog(
            onDismissRequest = { showUnshareDialog = false },
            title = { Text("取消分享") },
            text = {
                Text(
                    "取消分享后，广场将不再展示此阵容。\n" +
                        "本地阵容配置不会被删除。\n\n" +
                        "确定要取消分享吗？",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    showUnshareDialog = false
                    viewModel.unshareLineup()
                }) { Text("确定取消分享") }
            },
            dismissButton = {
                TextButton(onClick = { showUnshareDialog = false }) { Text("取消") }
            },
        )
    }

    // 拉黑评论作者确认对话框（状态驱动渲染，对齐 Flutter _onBlockCommentAuthor）。
    blockComment?.let { target ->
        showBlockDialog(
            authorName = target.authorName,
            onConfirm = {
                viewModel.blockUser(target.authorAccountId)
                blockComment = null
            },
        )
    }

    // B4-8 举报理由弹窗（对齐 Web prompt 收理由 → POST /comments/report；同 PlazaPetBuildDetail 模式）。
    reportTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { reportTarget = null },
            title = { Text("举报评论") },
            text = {
                OutlinedTextField(
                    value = reportReason,
                    onValueChange = { reportReason = it },
                    placeholder = { Text("请填写举报理由") },
                    minLines = 2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val target0 = target
                        val reason = reportReason.trim()
                        reportTarget = null
                        reportReason = ""
                        viewModel.reportComment(target0.id, reason) { ok ->
                            scope.launch {
                                snackbarHostState.showSnackbar(
                                    if (ok) "已提交举报，感谢反馈" else "举报提交失败，请稍后重试",
                                )
                            }
                        }
                    },
                    enabled = reportReason.trim().isNotEmpty(),
                ) { Text("提交") }
            },
            dismissButton = {
                TextButton(onClick = { reportTarget = null }) { Text("取消") }
            },
        )
    }
}

/** 拉黑评论作者确认对话框（对齐 Flutter _onBlockCommentAuthor）。 */
@Composable
private fun showBlockDialog(
    authorName: String,
    onConfirm: () -> Unit,
) {
    var show by remember { mutableStateOf(true) }
    if (!show) return
    AlertDialog(
        onDismissRequest = { show = false },
        title = { Text("加入黑名单") },
        text = {
            Text(
                "拉黑 $authorName 后，对方发布的阵容将不再出现在广场。\n\n" +
                    "确定要拉黑该用户吗？",
            )
        },
        confirmButton = {
            TextButton(onClick = {
                show = false
                onConfirm()
            }) { Text("确定拉黑") }
        },
        dismissButton = {
            TextButton(onClick = { show = false }) { Text("取消") }
        },
    )
}

/** 详情可滚动内容区。 */
@Composable
private fun PlazaLineupDetailContent(
    lineup: SharedLineup,
    comments: List<SharedLineupComment>,
    uiState: PlazaLineupDetailViewModel.UiState,
    selectedMemberIndex: Int,
    onSelectMember: (Int) -> Unit,
    onSkillClick: (SharedLineupMember, String) -> Unit,
    onReply: (CommentEntry) -> Unit,
    onToggleCommentLike: (String) -> Unit,
    onOpenAuthorProfile: (String) -> Unit,
    onOpenCommentAuthorProfile: (String) -> Unit,
    onReportComment: (CommentEntry) -> Unit,
    onBlockCommentAuthor: (CommentEntry) -> Unit,
    /** B58：描述资源引用（pet/skill）点击回调（跳详情，对齐 Web deep-link）。 */
    onGameEmbedClick: (GameEmbedData) -> Unit,
    scrollState: ScrollState,
    modifier: Modifier = Modifier,
) {
    val members = lineup.members

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    ) {
        // ── 1. 作者信息行（复用 SharedLineupCard：作者头像/用户名/时间 + 共鸣魔法 +
        //       6 精灵头像行；头像可点击切换下方精灵配置，对齐 Flutter _buildAuthorHeader
        //       2026-08-06 改造 —— 原独立作者卡 + 精灵切换栏已移除） ──
        SharedLineupCard(
            lineup = lineup,
            onClick = {},
            onAuthorClick = { onOpenAuthorProfile(lineup.authorAccountId) },
            onMemberClick = { onSelectMember(it) },
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 2. 精灵配置详情卡片（对齐 Flutter _buildMemberDetailCard：仿阵容导出图样式） ──
        if (members.isNotEmpty()) {
            val safeIndex = selectedMemberIndex.coerceIn(0, members.size - 1)
            members.getOrNull(safeIndex)?.let { member ->
                MemberDetailCard(
                    member = member,
                    onSkillClick = { name -> onSkillClick(member, name) },
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // ── 3. 阵容六维分析（对齐 Flutter _LineupAnalysisSection；本地缺数据时隐藏） ──
        if (uiState.analysisMemberCount > 0 && uiState.teamPositions != null) {
            TeamWeaknessCoverage(
                memberCount = uiState.analysisMemberCount,
                positions = uiState.teamPositions,
                weaknessCounts = uiState.teamWeaknessCounts,
                resistanceCounts = uiState.teamResistanceCounts,
                // 打击面已由下方服务端「打击面覆盖」板块单独呈现，此处关闭。
                coverage = uiState.teamPetCoverage ?: TeamCoverage(emptySet(), emptySet()),
                // ADR-312：抵抗面 chip 点击轻提示（克制表加载后由 VM 预生成）
                typeHints = uiState.typeHints,
                showCoverage = false,
            )
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // ── 4. 打击面覆盖展示（对齐 Flutter _buildCoverageSection：白卡 + 卡内标题「打击面覆盖」） ──
        lineup.coverage?.let { coverage ->
            CoverageCard(coverage = coverage)
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // ── 5. 完整描述区（对齐 Flutter _buildDescriptionSection：白卡 + 卡内标题「阵容描述」） ──
        // 局部 val：description 为跨模块（:core:data）公共 API 属性，智能转换不可行。
        val description = lineup.description
        if (!description.isNullOrEmpty()) {
            DescriptionCard(description = description, onGameEmbedClick = onGameEmbedClick)
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // ── 6. 评论区（保留 Android 通用 CommentSection，对齐 Flutter wrappedInCard 语义） ──
        Column(modifier = Modifier.fillMaxWidth()) {
            SectionTitle(title = "评论（${comments.size}）")
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            CommentSection(
                comments = comments,
                onLike = onToggleCommentLike,
                onReply = onReply,
                onReport = onReportComment,
                onBlock = onBlockCommentAuthor,
                onAuthorClick = onOpenCommentAuthorProfile,
                // 输入框在底部固定栏，评论区不再内置。
                showInput = false,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xl))
    }
}

/** 统一卡壳适配器（B5 卡壳收敛 · 2026-10-28）：原 HarmonyUtilityCard 复刻私有壳委托
 *  LoyCard（描边 + 令牌卡影，Web 主力卡形态）；默认内边距 Md 保持本页历史密度不变。 */
@Composable
private fun HarmonyCard(
    contentPadding: PaddingValues = PaddingValues(Tokens.Spacing.Md),
    content: @Composable ColumnScope.() -> Unit,
) {
    LoyCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = contentPadding,
        content = content,
    )
}

/** 详情信息标签（「性格」「个体」「咕噜球」：品牌淡底 + 品牌字 w600；对齐 Flutter 标签样式）。 */
@Composable
private fun DetailLabel(text: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.Primary.copy(alpha = 0.1f))
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Primary,
        )
    }
}

/**
 * 精灵配置详情卡片（对齐 Flutter plaza_lineup_detail_page._MemberDetailCard，
 * 仿阵容导出图样式）：
 * - 第一行：精灵名 + 属性 TypeChip + 血脉文字
 * - 分隔线
 * - 性格行：「性格」标签 + 性格名 + 增减属性（绿↑ / 红↓）
 * - 个体加点行：「个体」标签 + 加点属性（绿字）
 * - 咕噜球行：「咕噜球」标签 + 球名（仅持有者）
 * - 分隔线
 * - 技能网格：32dp 图标 + 深底技能名标签（80 宽，超 4 字省略）
 * - 技能格可点击：弹通用技能详情浮层 [SkillDetailOverlay]（2026-09-30，对齐 Web 通用弹窗；
 *   本地反查未命中时由 VM 侧静默不弹）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MemberDetailCard(
    member: SharedLineupMember,
    onSkillClick: (String) -> Unit,
) {
    // 解析性格名与增减项（"固执 物攻+ 魔攻-" → 固执 / 物攻↑ / 魔攻↓，对齐 Flutter）。
    val natureParts = member.natureName.split(" ")
    val natureName = natureParts.firstOrNull() ?: ""
    var incStat: String? = null
    var decStat: String? = null
    natureParts.drop(1).forEach { part ->
        if (part.endsWith("+")) incStat = part.dropLast(1)
        else if (part.endsWith("-")) decStat = part.dropLast(1)
    }

    HarmonyCard {
        Column(modifier = Modifier.fillMaxWidth()) {
            // ── 第一行：精灵名 + 属性 TypeChip + 血脉文字 ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = member.petName,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                member.types.forEach { type ->
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    TypeIcon(type = type, zhName = Tokens.Type.zhNames[type.lowercase()] ?: type, size = 16.dp)
                }
                // 血脉文字（Android 无血脉图标资源，仅文字；对齐 Flutter 首领血脉/X系血脉）。
                if (!member.bloodlineType.isNullOrEmpty()) {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = bloodlineText(member),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))
            HorizontalHairline()
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 性格行（「性格」标签 + 名 + 绿↑红↓） ──
            if (natureName.isNotBlank()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    DetailLabel(text = "性格")
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = natureName,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = LoyThemeColors.TextPrimary,
                    )
                    if (incStat != null) {
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = incStat,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                            color = LoyThemeColors.Success,
                        )
                        Text(
                            text = "↑",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Bold,
                            color = LoyThemeColors.Success,
                        )
                    }
                    if (decStat != null) {
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = decStat,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                            color = LoyThemeColors.Warning,
                        )
                        Text(
                            text = "↓",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Bold,
                            color = LoyThemeColors.Warning,
                        )
                    }
                }
            }

            // ── 个体加点行（「个体」标签 + 加点属性绿字） ──
            if (member.ivBoostedStats.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    DetailLabel(text = "个体")
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = member.ivBoostedStats.joinToString("  "),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = LoyThemeColors.Success,
                        maxLines = 1,
                    )
                }
            }

            // ── 咕噜球行（「咕噜球」标签 + 球名） ──
            // 局部 val：ballType 为跨模块（:core:data）公共 API 属性，智能转换不可行。
            val ballType = member.ballType
            if (!ballType.isNullOrEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    DetailLabel(text = "咕噜球")
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = ballType,
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))
            HorizontalHairline()
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 技能网格（图标 32 + 深底名称标签，对齐 Flutter _buildSkillGrid） ──
            val validSkills = member.skillNames.mapIndexedNotNull { i, name ->
                if (name != null) name to member.skillTypes.getOrNull(i) else null
            }
            if (validSkills.isEmpty()) {
                Text(
                    text = "无技能",
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    validSkills.forEach { (name, type) ->
                        Column(
                            modifier = Modifier
                                .width(80.dp)
                                .clickable { onSkillClick(name) },
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            if (type != null) {
                                SkillIcon(
                                    pinyin = SkillAssetMap.getPinyin(name),
                                    skillName = name,
                                    type = type,
                                    size = 32.dp,
                                )
                            } else {
                                // 无属性信息 → 灰底占位图标（对齐 Flutter AutoFixHigh 兜底）。
                                Box(
                                    modifier = Modifier
                                        .size(32.dp)
                                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                        .background(LoyThemeColors.SurfaceSecondary),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Default.AutoFixHigh,
                                        contentDescription = null,
                                        tint = LoyThemeColors.TextTertiary,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            // 技能名深底标签（80 宽，超 4 字省略，对齐 Flutter 截断）。
                            Box(
                                modifier = Modifier
                                    .width(80.dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                    .background(LoyThemeColors.SurfaceSecondary)
                                    .padding(vertical = Tokens.Spacing.Chip),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = if (name.length > 4) name.take(4) + "…" else name,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = LoyThemeColors.TextSecondary,
                                    maxLines = 1,
                                    textAlign = TextAlign.Center,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** hairline 分隔线（对齐 Flutter Divider thickness 0.5 compDivider）。 */
@Composable
private fun HorizontalHairline() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(LoyThemeColors.Divider),
    )
}

/** 血脉文字（对齐 Flutter _buildBloodlineWidget：leader → 首领血脉；type → X系血脉）。 */
private fun bloodlineText(member: SharedLineupMember): String = when {
    member.bloodlineType == "leader" -> "首领血脉"
    member.bloodlineType == "type" && !member.bloodlineElement.isNullOrEmpty() -> {
        val zh = Tokens.Type.zhNames[member.bloodlineElement!!.lowercase()]
        "${zh ?: member.bloodlineElement}系血脉"
    }
    else -> ""
}

/** 完整描述区（对齐 Flutter _buildDescriptionSection：白卡 + 卡内标题「阵容描述」）。 */
@Composable
private fun DescriptionCard(
    description: String,
    onGameEmbedClick: (GameEmbedData) -> Unit,
) {
    HarmonyCard {
        Text(
            text = "阵容描述",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // Delta JSON（新格式）→ 富文本渲染；历史纯文本 → 渲染器自动兜底普通文本。
        // B58：资源引用行内「图标 + 名称」，pet/skill 可点击跳详情（对齐 Web 水合形态）。
        ArticleContentRenderer(contentJson = description, onGameEmbedClick = onGameEmbedClick)
    }
}

/**
 * 打击面覆盖卡片（对齐 Flutter _buildCoverageSection：白卡 + 卡内标题「打击面覆盖」）。
 *
 * 四段展示，每段为 18 系属性图标 + 中文名网格：
 * - 已覆盖：标题主文字色，图标正常
 * - 未覆盖：标题弱文字色，整体透明度 0.5 灰显（对齐 Flutter dimmed）
 * - 优势对抗（非空时）：标题成功色
 * - 劣势对抗（非空时）：标题警示色
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CoverageCard(coverage: CoverageResult) {
    HarmonyCard {
        Text(
            text = "打击面覆盖",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        CoverageGrid(
            label = "已覆盖",
            types = coverage.coveredTypes,
            titleColor = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        CoverageGrid(
            label = "未覆盖",
            types = coverage.uncoveredTypes,
            titleColor = LoyThemeColors.TextTertiary,
            dimmed = true,
        )
        if (coverage.advantageMatchups.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Md))
            CoverageGrid(
                label = "优势对抗",
                types = coverage.advantageMatchups,
                titleColor = LoyThemeColors.Success,
            )
        }
        if (coverage.disadvantageMatchups.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            CoverageGrid(
                label = "劣势对抗",
                types = coverage.disadvantageMatchups,
                titleColor = LoyThemeColors.Warning,
            )
        }
    }
}

/** 单个覆盖分组网格（对齐 Flutter _CoverageGrid：标题 + Wrap 图标标签）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CoverageGrid(
    label: String,
    types: List<String>,
    titleColor: Color,
    dimmed: Boolean = false,
) {
    if (types.isEmpty()) return
    Column {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = titleColor,
            fontWeight = FontWeight.Medium,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            types.forEach { type ->
                CoverageTypeChip(type = type, dimmed = dimmed)
            }
        }
    }
}

/** 属性图标 + 中文名标签（对齐 Flutter TypeChip 的图标+文字形态；dimmed 灰显）。 */
@Composable
private fun CoverageTypeChip(type: String, dimmed: Boolean) {
    val zhName = Tokens.Type.zhNames[type.lowercase()] ?: type
    Surface(
        modifier = if (dimmed) Modifier.alpha(0.5f) else Modifier,
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Chip,
            ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TypeIcon(type = type.lowercase(), zhName = zhName, size = 16.dp)
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = zhName,
                style = MaterialTheme.typography.bodySmall,
                color = if (dimmed) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
            )
        }
    }
}

/** 详情页时间格式化（统一 `yyyy年MM月dd日 HH:mm`，解析失败原样返回）。 */
private fun formatDetailTime(iso: String): String = formatIsoTime(iso)
