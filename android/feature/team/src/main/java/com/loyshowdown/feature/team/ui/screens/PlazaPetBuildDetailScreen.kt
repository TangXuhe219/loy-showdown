package com.loyshowdown.feature.team.ui.screens

import android.util.Log
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.CommentEntry
import com.loyshowdown.core.data.model.SharedPetBuild
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.CommentSection
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PlazaBottomBar
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.PlazaPetBuildDetailViewModel
import com.loyshowdown.feature.team.viewmodel.PlazaPetBuildDetailViewModel.SnapshotInfo
import kotlinx.coroutines.launch
import com.loyshowdown.feature.team.ui.components.InfoRow

/**
 * 精灵培养投稿详情页（P0-3，对齐 Flutter pet_build_detail_page）。
 *
 * UI 结构（对齐 Flutter v1.3）：
 * 1. 作者信息行（头像+用户名+时间，可点击跳作者主页）
 * 2. 精灵培养配置详情卡片（快照：精灵名/属性/性格/个体加点/血脉/咕噜球/技能）
 * 3. 完整描述区（投稿描述）
 * 4. 评论区（通用 CommentSection：回复/举报/拉黑/作者点击）
 * 底部固定：快捷功能栏（评论输入框 + 点赞/点踩/复制/分享）
 *
 * 实际实现效果（2026-09-01）：
 * - 数据源：服务端 GET /social/pet-builds/{id} + comments
 * - 快照解析兼容 Flutter 旧契约与 Web/Android 新契约（见 VM SnapshotInfo）
 * - 互动（点赞/点踩/复制）toggle 后本地维护状态与计数（Rust 详情无个性化状态）
 * - 发评论支持回复（parentCommentId）；未登录 VM 抛「请先登录」SnackBar 提示
 *   （对齐 PlazaLineupDetail 现有交互，未重复实现 Flutter 登录对话框）
 * - 作者可见 AppBar 操作：编辑（Flutter 同为「开发中」TODO）、撤回（DELETE 二次确认）
 * - 评论举报 [TODO]（Flutter 同为「开发中」）；拉黑接入 /social/users/{id}/block
 * - 复制：复制投稿标题 + recordCopy（对齐 Flutter _onCopyBuild，导入功能 TODO）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-007（StateFlow）、L2-011（组件复用）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlazaPetBuildDetailScreen(
    buildId: String,
    navController: NavController,
    viewModel: PlazaPetBuildDetailViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "PlazaPetBuildDetailScreen 页面加载 buildId=$buildId")
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    /** 导入/举报失败的统一 SnackBar 文案（B4-2）。 */
    val importFailedMsg = "操作失败，请重试"
    var commentText by remember { mutableStateOf("") }
    var replyTarget by remember { mutableStateOf<CommentEntry?>(null) }
    var showWithdrawDialog by remember { mutableStateOf(false) }
    // 拉黑评论作者确认（状态驱动：onBlockCommentAuthor 为非 Composable 回调）。
    var blockComment by remember { mutableStateOf<CommentEntry?>(null) }
    // 详情内容滚动状态（在此提升，供回到顶部浮球判定显隐）。
    val scrollState = rememberScrollState()

    // 首次进入加载详情（VM 内幂等）。
    LaunchedEffect(buildId) { viewModel.loadDetail(buildId) }

    // 操作结果 SnackBar（互动/发评论/撤回成功或失败提示）。
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.actionMessage) {
        uiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeActionMessage()
        }
    }

    // 撤回成功 → pop 返回（对齐 Flutter 撤回成功 Navigator.pop）。
    LaunchedEffect(uiState.withdrawn) {
        if (uiState.withdrawn) {
            viewModel.consumeWithdrawn()
            navController.popBackStack()
        }
    }

    val build = uiState.build

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                title = { Text(build?.title?.ifBlank { "精灵培养详情" } ?: "精灵培养详情") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                // 作者可见：编辑 / 撤回投稿（对齐 Flutter AppBar actions）。
                actions = {
                    if (build != null && uiState.isOwner) {
                        IconButton(onClick = {
                            // 对齐 Flutter _onEditBuild「编辑功能开发中」（跳转编辑页共享模式 TODO）。
                            scope.launch { snackbarHostState.showSnackbar("编辑功能开发中，敬请期待") }
                        }) {
                            Icon(
                                imageVector = Icons.Default.Edit,
                                contentDescription = "编辑",
                                tint = LoyThemeColors.TextSecondary,
                            )
                        }
                        IconButton(onClick = { showWithdrawDialog = true }) {
                            Icon(
                                imageVector = Icons.Default.Delete,
                                contentDescription = "撤回投稿",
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
            if (build != null) {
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
                    liked = build.likedByMe,
                    likeCount = build.likeCount,
                    disliked = build.dislikedByMe,
                    copyCount = build.copyCount,
                    shareCount = build.shareCount,
                    isActionLoading = uiState.isActionLoading,
                    onToggleLike = viewModel::toggleLike,
                    onToggleDislike = viewModel::toggleDislike,
                    onCopy = {
                        // 复制配置标题 + 记录复制（对齐 Flutter _onCopyBuild：导入功能 TODO）。
                        val clipboard = context.getSystemService(
                            android.content.Context.CLIPBOARD_SERVICE
                        ) as android.content.ClipboardManager
                        clipboard.setPrimaryClip(
                            android.content.ClipData.newPlainText("配置标题", build.title)
                        )
                        viewModel.recordCopy()
                        scope.launch { snackbarHostState.showSnackbar("配置标题已复制（导入功能开发中）") }
                    },
                    onShare = {
                        // B4-8 分享链接接真（对齐 Web handleShareLink）：复制/分享
                        // {origin}/app/builds/{id}（**必须带 /app/ 基路径**——旧写法 /builds/{id}
                        // 会命中后端 JSON 接口，见 Web utils/shareUrl.ts 注释）。
                        val shareLink = com.loyshowdown.core.data.constants.ServerConfig.BASE_URL.trimEnd('/') +
                            "/app/builds/" + build.id
                        val clipboard = context.getSystemService(
                            android.content.Context.CLIPBOARD_SERVICE
                        ) as android.content.ClipboardManager
                        clipboard.setPrimaryClip(
                            android.content.ClipData.newPlainText("配置链接", shareLink)
                        )
                        val shareIntent = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(android.content.Intent.EXTRA_SUBJECT, build.title)
                            putExtra(
                                android.content.Intent.EXTRA_TEXT,
                                "来看看「${build.title}」精灵配置吧！$shareLink"
                            )
                        }
                        context.startActivity(android.content.Intent.createChooser(shareIntent, "分享配置"))
                        scope.launch { snackbarHostState.showSnackbar("链接已复制，可粘贴给好友") }
                    },
                )
            }
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

            build == null -> Box(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = "投稿不存在",
                    subtitle = uiState.error ?: "该投稿可能已被作者撤回",
                    actionLabel = "返回",
                    onAction = { navController.popBackStack() },
                )
            }

            else -> {
                // 导入执行态 + 举报目标/理由（B4-2：快照导入 + 评论举报接真实端点）。
                var importing by remember { mutableStateOf(false) }
                var reportTarget by remember { mutableStateOf<CommentEntry?>(null) }
                var reportReason by remember { mutableStateOf("") }

                PlazaPetBuildDetailContent(
                    build = build,
                    snapshot = uiState.snapshot,
                    comments = uiState.comments,
                    importing = importing,
                    onImport = {
                        if (importing) return@PlazaPetBuildDetailContent
                        importing = true
                        viewModel.importSnapshotToBuilds { newId ->
                            importing = false
                            if (newId != null) {
                                navController.navigate("pet_build_edit/$newId")
                            } else {
                                scope.launch {
                                    snackbarHostState.showSnackbar(importFailedMsg)
                                }
                            }
                        }
                    },
                    onReply = { replyTarget = it },
                    onOpenAuthorProfile = { accountId ->
                        navController.navigate("user_profile?userId=$accountId")
                    },
                    onOpenCommentAuthorProfile = { accountId ->
                        navController.navigate("user_profile?userId=$accountId")
                    },
                    onReportComment = { comment ->
                        // 举报是输入型操作：弹理由框后走真实端点（POST /comments/report）。
                        reportTarget = comment
                    },
                    onBlockCommentAuthor = { comment -> blockComment = comment },
                    scrollState = scrollState,
                    modifier = Modifier.padding(padding),
                )

                // 举报理由弹窗（对齐 Web prompt 收理由）。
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
                                    viewModel.reportComment(target0.id, reason) { ok ->
                                        scope.launch {
                                            snackbarHostState.showSnackbar(
                                                if (ok) "已提交举报，感谢反馈" else importFailedMsg,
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
        }
    }

    // 撤回投稿确认对话框（对齐 Flutter _onDeleteBuild 二次确认）。
    if (showWithdrawDialog && build != null) {
        AlertDialog(
            onDismissRequest = { showWithdrawDialog = false },
            title = { Text("撤回投稿") },
            text = {
                Text(
                    "撤回投稿后，广场将不再展示此精灵培养配置。\n" +
                        "本地精灵配置不会被删除。\n\n" +
                        "确定要撤回投稿吗？",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    showWithdrawDialog = false
                    viewModel.unshareBuild()
                }) { Text("确定撤回") }
            },
            dismissButton = {
                TextButton(onClick = { showWithdrawDialog = false }) { Text("取消") }
            },
        )
    }

    // 拉黑评论作者确认对话框（状态驱动渲染，对齐 PlazaLineupDetail.showBlockDialog）。
    blockComment?.let { target ->
        PetBuildBlockDialog(
            authorName = target.authorName,
            onConfirm = {
                viewModel.blockUser(target.authorAccountId)
                blockComment = null
            },
        )
    }
}

/** 拉黑评论作者确认对话框（对齐 PlazaLineupDetailScreen.showBlockDialog）。 */
@Composable
private fun PetBuildBlockDialog(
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
                "拉黑 $authorName 后，对方发布的配置将不再出现在广场。\n\n" +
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

// ═══════════════════════════════════════════════════════════════════════════════
// 详情主体内容
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun PlazaPetBuildDetailContent(
    build: SharedPetBuild,
    snapshot: SnapshotInfo?,
    comments: List<com.loyshowdown.core.data.model.SharedPetBuildComment>,
    importing: Boolean,
    onImport: () -> Unit,
    onReply: (CommentEntry) -> Unit,
    onOpenAuthorProfile: (String) -> Unit,
    onOpenCommentAuthorProfile: (String) -> Unit,
    onReportComment: (CommentEntry) -> Unit,
    onBlockCommentAuthor: (CommentEntry) -> Unit,
    scrollState: ScrollState,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    ) {
        // ── 1. 作者信息行（头像 + 用户名 + 时间 + 标签，可点击跳作者主页，对齐 Flutter _buildAuthorHeader） ──
        PetBuildAuthorCard(
            build = build,
            onAuthorClick = { onOpenAuthorProfile(build.authorAccountId) },
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 2. 精灵培养配置详情卡片（快照解析，对齐 Flutter _buildBuildDetailCard） ──
        if (snapshot != null) {
            PetBuildSnapshotCard(snapshot = snapshot)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // ── 导入此配置（B4-2 补 [TODO-导入]）：快照 → 本地配装 → 跳编辑页复核/补全。
            //    导入执行态与导航由调用方持有（内容层无 VM/导航作用域，L1-005）。
            Button(
                onClick = onImport,
                enabled = !importing,
                colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("导入此配置")
            }
        } else {
            HarmonyCard2 {
                Text(
                    text = "配置快照缺失",
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Md),
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 3. 完整描述区（投稿描述，对齐 Flutter _buildDescriptionSection） ──
        val description = build.description
        if (!description.isNullOrEmpty()) {
            HarmonyCard2 {
                Text(
                    text = "投稿描述",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = description,
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }

        // ── 4. 评论区（通用 CommentSection，输入框在底部固定栏故 showInput=false） ──
        Column(modifier = Modifier.fillMaxWidth()) {
            SectionTitle(title = "评论（${comments.size}）")
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            CommentSection(
                comments = comments,
                onReply = onReply,
                onReport = { comment -> onReportComment(comment) },
                onBlock = onBlockCommentAuthor,
                onAuthorClick = onOpenCommentAuthorProfile,
                showInput = false,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xl))
    }
}

/** 统一卡壳适配器（B5 尾批 · 2026-10-28）：裸 Surface 壳改委托 LoyCard（描边 + 令牌卡影，
 *  与 PlazaLineupDetail 同形态）；内边距 Md 保持本页历史密度。 */
@Composable
private fun HarmonyCard2(
    content: @Composable ColumnScope.() -> Unit,
) {
    LoyCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
        content = content,
    )
}

// ═══════════════════════════════════════════════════════════════════════════════
// 作者信息行
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun PetBuildAuthorCard(
    build: SharedPetBuild,
    onAuthorClick: () -> Unit,
) {
    HarmonyCard2 {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 作者头像（首字母降级，对齐 Flutter CircleAvatar）。
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(LoyThemeColors.Primary.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = build.authorName.firstOrNull()?.toString() ?: "?",
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = build.authorName,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    text = formatIsoTime(build.createdAt),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            // 作者行整体可点击跳作者主页（对齐 Flutter 2026-08-06 头像/用户名可点击）。
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = "作者主页",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Primary,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .clickable(onClick = onAuthorClick)
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            )
        }
        // 标签（对齐 Flutter PetBuildShareCard 标签行）。
        if (build.tags.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                build.tags.forEach { tag ->
                    Surface(
                        shape = RoundedCornerShape(Tokens.Radius.Chip),
                        color = LoyThemeColors.Primary.copy(alpha = 0.1f),
                    ) {
                        Text(
                            text = tag,
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        )
                    }
                }
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 精灵培养配置详情卡片（快照）
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun PetBuildSnapshotCard(snapshot: SnapshotInfo) {
    HarmonyCard2 {
        Column(modifier = Modifier.fillMaxWidth()) {
            // ── 精灵名 + 形态 + 属性图标（TypeIcon，对齐 UI 规范 3.3） ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = snapshot.petName,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    modifier = Modifier.weight(1f, fill = false),
                )
                snapshot.types.forEach { type ->
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    TypeIcon(
                        type = type.lowercase(),
                        zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
                        size = 16.dp,
                    )
                }
            }
            if (snapshot.formName.isNotBlank()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = snapshot.formName,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Hairline2()
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 性格 / 个体加点 / 血脉 / 咕噜球（对齐 Flutter _BuildDetailCard _InfoRow） ──
            if (snapshot.nature.isNotBlank()) {
                InfoRow(label = "性格", value = snapshot.nature)
            }
            if (snapshot.ivBoostedStats.isNotEmpty()) {
                InfoRow(label = "个体加点", value = snapshot.ivBoostedStats.joinToString("  "))
            }
            snapshot.bloodline?.let { InfoRow(label = "血脉", value = it) }
            snapshot.ballType?.let { InfoRow(label = "咕噜球", value = it) }

            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Hairline2()
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 技能列表（名称 + 属性图标，对齐 Flutter _SkillRow） ──
            Text(
                text = "技能",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            if (snapshot.skills.isEmpty()) {
                Text(
                    text = "无技能",
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                snapshot.skills.forEach { skill ->
                    Row(
                        modifier = Modifier.padding(vertical = Tokens.Spacing.Chip),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (skill.type != null) {
                            TypeIcon(
                                type = skill.type.lowercase(),
                                zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                                size = 16.dp,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                        }
                        Text(
                            text = skill.name,
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
        }
    }
}

/** hairline 分隔线（对齐 PlazaLineupDetail HorizontalHairline）。 */
@Composable
private fun Hairline2() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(LoyThemeColors.Divider),
    )
}

