package com.loyshowdown.feature.social.ui.screens

import android.util.Log
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.RemoveRedEye
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.feature.social.R
import androidx.navigation.NavController
import com.google.gson.JsonObject
import com.loyshowdown.core.data.model.CommentEntry
import com.loyshowdown.core.ui.components.ArticleContentRenderer
import com.loyshowdown.core.ui.components.AuthorAvatar
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.CommentSection
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.common.utils.formatIsoTime
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.viewmodel.ArticleDetailViewModel
import kotlinx.coroutines.launch

/**
 * 文章详情（对齐 Flutter article_detail_page，2026-08-23 接入真实服务端契约）。
 *
 * 视觉规范（对齐 Flutter）：
 * - 顶部：标题在 AppBar；作者信息行（头像 36 + 用户名 + 相对时间 + 分类标签，可点击跳用户主页）
 * - 正文：ArticleContentRenderer 富文本渲染（content_json Quill Delta，白底 16dp 圆角 HarmonyUtilityCard）
 * - 互动统计：白卡 浏览/点赞/评论/分享 四列（对齐 Flutter _buildInteractionStats）
 * - 底部栏：surface 底 + top hairline，点赞（品牌色高亮）+ 分享
 *
 * 真实端点（2026-08-23）：
 * - 进入即 POST /social/articles/{id}/view 记录浏览（ViewModel.loadArticle 内触发）
 * - 点赞/点踩 POST /social/articles/{id}/like|dislike；分享 POST /social/articles/{id}/share + 系统分享面板
 * - 评论：点赞/点踩（乐观更新）、发评论/回复、删除（作者可见）、举报（开发中提示）、拉黑（二次确认）
 * - 作者可见 AppBar 编辑/删除按钮；删除成功返回上一页
 * - 未登录互动触发「登录后X」引导弹窗（对齐 Flutter _requireLogin）
 * - 二级回复保持展开式展示（对齐 Flutter CommentSectionWidget 的回复树折叠入口，
 *   Android 侧采用评论区内展开，见 CommentSection 组件说明）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArticleDetailScreen(
    articleId: String? = null,
    navController: NavController,
    /** B4-8 `?comment=` 深链：定位到该评论（副评论回落其主评论，仅滚一次）。 */
    deepCommentId: String? = null,
    viewModel: ArticleDetailViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "[ArticleDetailScreen] 页面加载 articleId=$articleId")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 正文滚动源（供回到顶部浮球复用）
    val scrollState = rememberScrollState()

    LaunchedEffect(articleId) {
        Log.d("LoyShowdown", "[ArticleDetailScreen] 开始加载文章: articleId=$articleId")
        articleId?.let { viewModel.loadArticle(it) }
    }

    LaunchedEffect(uiState.article) {
        if (uiState.article != null) {
            val a = uiState.article!!
            Log.d("LoyShowdown", "[ArticleDetailScreen] 文章加载完成: title=${a.get("title")?.asString}, author=${a.get("author_name")?.asString}")
        }
    }

    // 回复目标（点击某条评论「回复」后设置，发送时作为 parentCommentId）。
    var replyTarget by remember { mutableStateOf<CommentEntry?>(null) }
    // 待删除的评论（二次确认后调用删除）。
    var commentToDelete by remember { mutableStateOf<String?>(null) }
    // 举报目标评论 + 理由输入（B4-2：POST /comments/report，服务端 feedback 表落库）。
    var reportTarget by remember { mutableStateOf<CommentEntry?>(null) }
    var reportReason by remember { mutableStateOf("") }
    // 删除文章二次确认。
    var showDeleteArticleConfirm by remember { mutableStateOf(false) }

    // 分享/系统交互上下文
    val context = androidx.compose.ui.platform.LocalContext.current

    // 操作结果 SnackBar（发评论/点赞/删除等提示）。
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.actionMessage) {
        uiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeActionMessage()
        }
    }

    // 删除文章成功 → 提示后返回上一页。
    // ADR-010 S2：SnackBar 文案在 @Composable 作用域预取（LaunchedEffect 内不可调 stringResource）。
    val articleDetailDeletedMsg = stringResource(R.string.article_detail_deleted)
    LaunchedEffect(uiState.deleted) {
        if (uiState.deleted) {
            snackbarHostState.showSnackbar(articleDetailDeletedMsg)
            navController.popBackStack()
        }
    }

    // 登录引导弹窗（未登录点互动，对齐 Flutter _showLoginGuideDialog）。
    uiState.loginRequiredAction?.let { action ->
        AlertDialog(
            onDismissRequest = { viewModel.consumeLoginRequired() },
            icon = { Icon(Icons.Default.FavoriteBorder, contentDescription = null) },
            title = { Text(stringResource(R.string.article_detail_login_title_format, action)) },
            text = { Text(stringResource(R.string.article_detail_login_desc_format, action)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.consumeLoginRequired()
                        navController.navigate("login")
                    },
                ) { Text(stringResource(R.string.article_detail_go_login)) }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.consumeLoginRequired() }) { Text(stringResource(R.string.article_detail_cancel)) }
            },
        )
    }

    // 拉黑二次确认弹窗（对齐 Flutter _onBlockCommentAuthor）。
    uiState.blockCandidate?.let { candidate ->
        AlertDialog(
            onDismissRequest = { viewModel.consumeBlockCandidate() },
            title = { Text(stringResource(R.string.article_detail_block_title)) },
            text = { Text(stringResource(R.string.article_detail_block_desc_format, candidate.userName)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.consumeBlockCandidate()
                        viewModel.blockUser(candidate.userId)
                    },
                ) { Text(stringResource(R.string.article_detail_block_confirm)) }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.consumeBlockCandidate() }) { Text(stringResource(R.string.article_detail_block_cancel)) }
            },
        )
    }

    // 删除评论二次确认。
    commentToDelete?.let { commentId ->
        AlertDialog(
            onDismissRequest = { commentToDelete = null },
            title = { Text(stringResource(R.string.article_detail_delete_comment_title)) },
            text = { Text(stringResource(R.string.article_detail_delete_comment_desc)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        commentToDelete = null
                        viewModel.deleteComment(commentId)
                    },
                ) { Text(stringResource(R.string.article_detail_delete_comment_confirm)) }
            },
            dismissButton = {
                TextButton(onClick = { commentToDelete = null }) { Text(stringResource(R.string.article_detail_delete_comment_cancel)) }
            },
        )
    }

    // 举报评论（B4-2 接真实端点）：理由输入 + 提交（对齐 Web prompt 收理由 → POST /comments/report）。
    reportTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { reportTarget = null },
            title = { Text(stringResource(R.string.comment_report_title)) },
            text = {
                // 举报理由（B54 W1）：裸 OTF 56dp → 基座 LoyTextField（多行）
                LoyTextField(
                    value = reportReason,
                    onValueChange = { reportReason = it },
                    placeholder = stringResource(R.string.comment_report_hint),
                    singleLine = false,
                    minLines = 2,
                    maxLines = Int.MAX_VALUE,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val target0 = target
                        reportTarget = null
                        viewModel.reportComment(target0.id, reportReason)
                        reportReason = ""
                    },
                    enabled = reportReason.trim().isNotEmpty(),
                ) { Text(stringResource(R.string.comment_report_submit)) }
            },
            dismissButton = {
                TextButton(onClick = { reportTarget = null }) {
                    Text(stringResource(R.string.article_detail_delete_comment_cancel))
                }
            },
        )
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_article_detail" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_article_detail" },
                title = { Text(uiState.article?.str("title")?.ifBlank { stringResource(R.string.article_detail_title) } ?: stringResource(R.string.article_detail_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.article_detail_back))
                    }
                },
                actions = {
                    // 作者可见：编辑/删除按钮（对齐 Flutter AppBar actions）。
                    if (uiState.isAuthor && uiState.article != null) {
                        val id = uiState.article!!.str("id")
                        IconButton(
                            onClick = {
                                Log.d("LoyShowdown", "[ArticleDetailScreen] 编辑文章: id=$id")
                                navController.navigate("article_editor?articleId=$id")
                            },
                        ) {
                            Icon(Icons.Default.Edit, contentDescription = stringResource(R.string.article_detail_edit))
                        }
                        IconButton(
                            onClick = { showDeleteArticleConfirm = true },
                            enabled = !uiState.isDeleting,
                        ) {
                            Icon(Icons.Default.Delete, contentDescription = stringResource(R.string.article_detail_delete))
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        bottomBar = {
            // 底部固定栏（对齐 Flutter _buildBottomBar：surface 底 + top hairline 分隔线，无阴影）。
            Surface(color = MaterialTheme.colorScheme.surface) {
                Column {
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = LoyThemeColors.Divider,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        // 点赞（真实 toggle：POST /social/articles/{id}/like，未登录弹引导）。
                        IconButton(onClick = { viewModel.toggleLike() }) {
                            Icon(
                                if (uiState.isLiked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                                contentDescription = stringResource(R.string.article_detail_like),
                                tint = if (uiState.isLiked) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                            )
                        }
                        Text(
                            "${uiState.likeCount}",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (uiState.isLiked) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                        )
                        // 点踩（B4-2 补入口：POST /social/articles/{id}/dislike，与点赞互斥由服务端保证，
                        // 单向语义=点赞不清点踩；对齐 Web article_dislike 互动位）。
                        IconButton(onClick = { viewModel.toggleDislike() }) {
                            Icon(
                                if (uiState.isDisliked) Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown,
                                contentDescription = stringResource(R.string.article_detail_dislike),
                                tint = if (uiState.isDisliked) LoyThemeColors.Error else LoyThemeColors.TextSecondary,
                            )
                        }
                        Text(
                            "${uiState.dislikeCount}",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (uiState.isDisliked) LoyThemeColors.Error else LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.weight(1f))
                        IconButton(onClick = {
                            // 分享：系统分享面板 + 登录态记录分享计数（尽力而为，对齐 Flutter _onShare）。
                            val title = uiState.article?.str("title") ?: context.getString(R.string.article_detail_share_default_title)
                            val shareIntent = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(android.content.Intent.EXTRA_SUBJECT, title)
                                putExtra(android.content.Intent.EXTRA_TEXT, context.getString(R.string.article_detail_share_text_format, title))
                            }
                            context.startActivity(android.content.Intent.createChooser(shareIntent, context.getString(R.string.article_detail_share_chooser)))
                            uiState.article?.str("id")?.let { viewModel.recordShare(it) }
                        }) {
                            Icon(Icons.Default.Share, contentDescription = stringResource(R.string.article_detail_share), tint = LoyThemeColors.TextSecondary)
                        }
                    }
                }
            }
        },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

            uiState.error != null -> EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = stringResource(R.string.article_detail_load_failed),
                subtitle = uiState.error,
                actionLabel = stringResource(R.string.article_detail_retry),
                onAction = { articleId?.let(viewModel::loadArticle) },
                modifier = Modifier.fillMaxSize().padding(padding),
            )

            uiState.article != null -> {
                val article = uiState.article!!
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .verticalScroll(scrollState)
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                ) {
                    // 作者信息行（对齐 Flutter _buildAuthorHeader：头像 36 + 用户名 + 相对时间 + 分类标签，
                    // 作者可点击跳用户主页，对齐 Flutter onTap: openUserProfile）。
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.clickable {
                            val authorId = article.str("author_account_id")
                            if (authorId.isNotEmpty()) {
                                navController.navigate("user_profile?userId=$authorId")
                            }
                        },
                    ) {
                        AuthorAvatar(
                            avatarUrl = article.strOrNull("author_avatar_url"),
                            name = article.str("author_name").ifBlank { stringResource(R.string.article_detail_unknown_author) },
                            size = 36.dp,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = article.str("author_name").ifBlank { stringResource(R.string.article_detail_unknown_author) },
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.W500,
                                color = LoyThemeColors.TextPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Chip))
                            Text(
                                text = formatIsoTime(article.str("created_at")),
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        ArticleCategoryBadge(category = article.str("category"))
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Lg))

                    // 正文（对齐 Flutter ArticleContentRenderer：读 content_json 富文本渲染，
                    // HarmonyUtilityCard 白底 16dp 圆角 + 右下中性阴影 + 0 elevation）。
                    // 兼容生产旧服务端：只返回 content 列（Delta JSON 原文）、无 content_json，
                    // 故经 articleBodyJson() 做 content_json -> content 兜底。
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        color = MaterialTheme.colorScheme.surface,
                    ) {
                        // B58：正文资源引用（pet/skill）可点击跳详情（uid 优先/名称兜底解析，
                        // 对齐 Web deep-link；解析失败静默不跳转，不阻塞阅读）。
                        val scope = rememberCoroutineScope()
                        ArticleContentRenderer(
                            contentJson = article.articleBodyJson(),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(Tokens.Spacing.Md),
                            onGameEmbedClick = { embed ->
                                scope.launch {
                                    viewModel.resolveGameEmbedRoute(embed)?.let(navController::navigate)
                                }
                            },
                        )
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Lg))

                    // 互动统计卡（对齐 Flutter _buildInteractionStats：浏览/点赞/评论/分享 四列）。
                    ArticleStatCard(
                        viewCount = article.int("view_count"),
                        likeCount = uiState.likeCount,
                        commentCount = article.int("comment_count"),
                        shareCount = article.int("share_count"),
                        isLiked = uiState.isLiked,
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Lg))

                    // 评论区（真实服务端评论：点赞/点踩/回复/发送/删除/举报/拉黑）。
                    SectionTitle(title = stringResource(R.string.article_detail_comments_format, uiState.comments.size))
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    CommentSection(
                        comments = uiState.comments,
                        deepCommentId = deepCommentId,
                        onLike = viewModel::toggleCommentLike,
                        onDislike = viewModel::toggleCommentDislike,
                        onReply = { comment -> replyTarget = comment },
                        onSendComment = { content ->
                            viewModel.postComment(content, replyTarget?.id)
                            replyTarget = null
                        },
                        onReport = { comment -> reportTarget = comment },
                        onBlock = { comment ->
                            viewModel.requestBlockConfirmation(comment.authorAccountId, comment.authorName)
                        },
                        onDelete = { comment -> commentToDelete = comment.id },
                        canDelete = { comment ->
                            comment.authorAccountId == viewModel.currentAccountId
                        },
                        onAuthorClick = { authorId ->
                            navController.navigate("user_profile?userId=$authorId")
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }

    // 删除文章二次确认（作者 AppBar 删除按钮触发）。
    if (showDeleteArticleConfirm) {
        AlertDialog(
            onDismissRequest = { showDeleteArticleConfirm = false },
            title = { Text(stringResource(R.string.article_detail_delete_article_title)) },
            text = { Text(stringResource(R.string.article_detail_delete_article_desc)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteArticleConfirm = false
                        viewModel.deleteArticle()
                    },
                ) { Text(stringResource(R.string.article_detail_delete_article_confirm)) }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteArticleConfirm = false }) { Text(stringResource(R.string.article_detail_delete_article_cancel)) }
            },
        )
    }
}

/**
 * 互动统计卡（对齐 Flutter _buildInteractionStats 的 HarmonyUtilityCard）：
 * 白底 16dp 圆角 + 右下中性阴影 + 0 elevation；浏览/点赞/评论/分享 四列，
 * 每列 icon 20dp + 计数（labelSmall 次文字）+ 标签（labelSmall 10sp 弱灰）。
 */
@Composable
private fun ArticleStatCard(
    viewCount: Int,
    likeCount: Int,
    commentCount: Int,
    shareCount: Int,
    isLiked: Boolean,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
            horizontalArrangement = Arrangement.SpaceAround,
        ) {
            ArticleStatItem(
                icon = Icons.Filled.RemoveRedEye,
                count = viewCount,
                label = stringResource(R.string.article_detail_stat_views),
                color = LoyThemeColors.TextTertiary,
            )
            ArticleStatItem(
                icon = if (isLiked) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                count = likeCount,
                label = stringResource(R.string.article_detail_stat_likes),
                color = if (isLiked) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            )
            ArticleStatItem(
                icon = Icons.Filled.ChatBubbleOutline,
                count = commentCount,
                label = stringResource(R.string.article_detail_stat_comments),
                color = LoyThemeColors.TextTertiary,
            )
            ArticleStatItem(
                icon = Icons.Filled.Share,
                count = shareCount,
                label = stringResource(R.string.article_detail_stat_shares),
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 互动统计单项（对齐 Flutter _StatItem：icon 20 + 计数 + 标签，竖向排列）。 */
@Composable
private fun RowScope.ArticleStatItem(
    icon: ImageVector,
    count: Int,
    label: String,
    color: Color,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.weight(1f),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = color,
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "$count",
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextSecondary,
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 取文章正文的富文本 JSON 字符串：
 * 优先读 `content_json`（服务端最新契约，Delta JSON 原文）；缺失时兜底读旧版 `content`
 * 列（生产旧服务端只返回 content、无 content_json，否则详情页显示「正文内容为空」）。
 *
 * 字符串字段用 `asString` 取原始值（避免 Gson `toString()` 产出带引号的 JSON 字面量，
 * 被 ArticleContentRenderer 的「JSON 字符串 → 纯文本」分支误判）；对象/数组用 `toString()`
 * 保留 Delta 结构，供 renderer 按 `{"ops":[...]}` 或 `[...]` 解析。
 */
private fun JsonObject.articleBodyJson(): String? {
    for (key in listOf("content_json", "content")) {
        if (!has(key)) continue
        val el = get(key) ?: continue
        if (el.isJsonNull) continue
        return if (el.isJsonPrimitive) el.asString else el.toString()
    }
    return null
}
