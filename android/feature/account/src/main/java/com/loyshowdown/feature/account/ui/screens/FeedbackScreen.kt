package com.loyshowdown.feature.account.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.AsyncImage
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.account.R
import com.loyshowdown.core.data.model.FeedbackItem
import com.loyshowdown.core.data.model.FeedbackMessage
import com.loyshowdown.core.data.model.FeedbackStatus
import com.loyshowdown.core.data.model.FeedbackType
import com.loyshowdown.core.data.model.ProposalSummary
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.viewmodel.FeedbackViewModel
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.common.utils.formatIsoTime

/**
 * 反馈页 —— 登录门禁 + Tab1「提交反馈」+ Tab2「我的提交」。
 *
 * 实际实现效果（2026-08-23，对齐 Flutter feedback_page.dart）：
 * - 登录门禁：未登录显示锁图标 + 「登录后提交反馈」引导 + 「去登录」按钮
 *   （点击跳转 login 页，返回后经 refreshLoginState 重新判断）；
 * - Tab1 提交反馈：反馈类型（FeedbackType 4 类，apiValue 对齐服务端 snake_case）
 *   + 内容 + 截图选择（最多 5 张，相册多选，预览缩略图可删除）+ 环境快照提示 + 提交按钮；
 *   提交成功 SnackBar（含可能重复提示）后重置表单；
 * - Tab2 我的提交：反馈卡时间线（#id + 类型标签 + 状态标签 + 时间 + 描述 + 管理员最新回复），
 *   pending_verification 状态展示「确认已解决 / 未解决」操作按钮；空态展示「暂无提交记录」。
 *
 * 视觉：分区卡片沿用 HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 + 0 elevation）；
 * 分类胶囊沿用 CategoryPill（选中 = Primary 10% 底 + Primary 字/边框）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化 UI）、L2-005~008（Compose 编码规范）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun FeedbackScreen(
    navController: NavController,
    /** ADR-523：外部深链初始 Tab（0=提交反馈 / 1=我的提交；官方消息「查看对话」传 1）。 */
    initialTab: Int = 0,
    /** ADR-523：外部深链目标反馈 id（非空时自动展开该反馈会话并滚动到位）。 */
    initialFeedbackId: Int? = null,
    viewModel: FeedbackViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    // 两个 Tab 各自的滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用；
    // 提升到本层可让切换 Tab 后仍保留各自滚动位置）
    val formScrollState = rememberScrollState()
    val submissionsListState = rememberLazyListState()
    // ADR-010 S2：SnackBar 文案在 @Composable 作用域预取（LaunchedEffect 内不可调 stringResource）。
    val feedbackConfirmMsg = stringResource(R.string.feedback_confirm)

    // 进入页面时刷新登录态（从登录页返回后门禁自动解除）。
    LaunchedEffect(Unit) {
        viewModel.refreshLoginState()
    }

    // ADR-523：官方消息「查看对话」深链 → 切到「我的提交」并打开目标反馈会话。
    LaunchedEffect(initialTab, initialFeedbackId) {
        if (initialFeedbackId != null) {
            viewModel.openFeedbackThread(initialFeedbackId)
        } else if (initialTab == 1) {
            viewModel.setTab(1)
        }
    }

    // 提交成功 → SnackBar 提示 + 重置表单。
    LaunchedEffect(uiState.isSubmitted) {
        if (uiState.isSubmitted) {
            uiState.submitMessage?.let { message ->
                snackbarHostState.showSnackbar(
                    message = message,
                    actionLabel = feedbackConfirmMsg,
                    withDismissAction = true,
                )
            }
            viewModel.reset()
        }
    }

    // 全局错误（SnackBar）。
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    // 全局成功/提示消息（如 Tab2 confirm/reopen 成功）。
    LaunchedEffect(uiState.toastMessage) {
        uiState.toastMessage?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearToast()
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_feedback" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_feedback" },
                title = { Text(stringResource(R.string.feedback_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.feedback_back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = {
            when (uiState.selectedTab) {
                1 -> BackToTopFab(listState = submissionsListState)
                else -> BackToTopFab(scrollState = formScrollState)
            }
        },
    ) { padding ->
        if (!uiState.isLoggedIn) {
            // ── 登录门禁（对齐 Flutter _buildLoginRequired）──
            FeedbackLoginRequired(
                onLogin = { navController.navigate("login") },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )
            return@Scaffold
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 顶部 TabBar：提交反馈 / 我的提交（对齐 Flutter HarmonyTabBar）──
            FeedbackTabBar(
                selectedTab = uiState.selectedTab,
                onSelect = viewModel::setTab,
            )

            when (uiState.selectedTab) {
                1 -> MySubmissionsTab(viewModel = viewModel, listState = submissionsListState)
                else -> FeedbackFormTab(viewModel = viewModel, scrollState = formScrollState)
            }
        }
    }
}

// ──────────────────────────────────────────
// 顶部 TabBar + 登录门禁
// ──────────────────────────────────────────

/** 顶部 Tab 栏（药丸样式，对齐项目 HarmonyTabRow 与 Flutter HarmonyTabBar）。 */
@Composable
private fun FeedbackTabBar(
    selectedTab: Int,
    onSelect: (Int) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        listOf(stringResource(R.string.feedback_tab_submit), stringResource(R.string.feedback_tab_mine)).forEachIndexed { index, title ->
            val selected = selectedTab == index
            Surface(
                onClick = { onSelect(index) },
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                color = if (selected) LoyThemeColors.Primary else Color.Transparent,
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (selected) Color.White else LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Sm,
                    ),
                )
            }
        }
    }
}

/** 未登录引导（对齐 Flutter feedback_page._buildLoginRequired）。 */
@Composable
private fun FeedbackLoginRequired(
    onLogin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(Tokens.Spacing.Lg),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            imageVector = Icons.Default.Lock,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(48.dp),
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = stringResource(R.string.feedback_login_required_title),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.feedback_login_required_desc),
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextTertiary,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Button(
            onClick = onLogin,
            shape = RoundedCornerShape(Tokens.Radius.Pill),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
        ) {
            Text(stringResource(R.string.feedback_go_login), color = MaterialTheme.colorScheme.onPrimary)
        }
    }
}

// ──────────────────────────────────────────
// Tab1：提交反馈
// ──────────────────────────────────────────

/** 反馈表单 Tab（对齐 Flutter feedback_page._FeedbackFormTab）。 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
private fun FeedbackFormTab(
    viewModel: FeedbackViewModel,
    scrollState: ScrollState,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 相册多选（最多 5 张，系统照片选择器，无需存储权限）。
    val photoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(FeedbackViewModel.MAX_SCREENSHOTS),
    ) { uris ->
        uris.forEach { viewModel.addScreenshot(it) }
    }

    // 拍照（2026-09-16 对齐 Flutter feedback_page 截图来源「拍照」）：TakePicture 写
    // FileProvider 缓存文件（feedback_images/，免 CAMERA 权限），拍摄结果与相册
    // 共用 addScreenshot（压缩/上限校验/上送开关门禁一致）。
    var cameraUri by remember { mutableStateOf<android.net.Uri?>(null) }
    val cameraPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture(),
    ) { success ->
        if (success) cameraUri?.let(viewModel::addScreenshot)
    }

    // 截图来源选择弹层（对齐 Flutter showModalBottomSheet：从相册选择 / 拍照）。
    var showSourceSheet by remember { mutableStateOf(false) }
    val context = androidx.compose.ui.platform.LocalContext.current

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(horizontal = Tokens.Spacing.Md),
    ) {
        Spacer(Modifier.height(Tokens.Spacing.Md))

        // ── 反馈内容（HarmonyUtilityCard 分区）──
        FeedbackSection(title = stringResource(R.string.feedback_section_content)) {
            // 反馈正文（B54 W2：基座输入框；120dp 书写区保留，不限行数）
            LoyTextField(
                value = uiState.content,
                onValueChange = { viewModel.setContent(it) },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 120.dp),
                placeholder = stringResource(R.string.feedback_content_placeholder),
                singleLine = false,
                maxLines = Int.MAX_VALUE,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 反馈类型（4 类，apiValue 对齐服务端 snake_case）──
        FeedbackSection(title = stringResource(R.string.feedback_section_type)) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                FeedbackType.entries.forEach { type ->
                    FeedbackTypePill(
                        label = type.label,
                        selected = uiState.category == type,
                        enabled = !uiState.isSubmitting,
                        onClick = { viewModel.setCategory(type) },
                    )
                }
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 截图选择（最多 5 张 ≤2MB，对齐 Flutter 截图区）──
        FeedbackSection(title = stringResource(R.string.feedback_section_screenshot)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.feedback_screenshot_limit, FeedbackViewModel.MAX_SCREENSHOTS),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = "${uiState.screenshots.size}/${FeedbackViewModel.MAX_SCREENSHOTS}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            if (uiState.screenshots.isNotEmpty()) {
                // 缩略图网格（Coil 加载 content uri + 右上角删除按钮）。
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    uiState.screenshots.forEachIndexed { index, screenshot ->
                        ScreenshotThumbnail(
                            uri = screenshot.uri,
                            onRemove = { viewModel.removeScreenshot(index) },
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }

            if (uiState.screenshots.size < FeedbackViewModel.MAX_SCREENSHOTS) {
                OutlinedButton(
                    onClick = { showSourceSheet = true },
                    enabled = !uiState.isSubmitting,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    Icon(
                        Icons.Default.AddPhotoAlternate,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(stringResource(R.string.feedback_add_screenshot))
                }
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 环境快照提示（对齐 Flutter _buildEnvInfoHint）──
        FeedbackEnvInfoHint()

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // ── 提交按钮 ──
        Button(
            onClick = {
                if (uiState.content.isBlank()) return@Button
                viewModel.submit()
            },
            enabled = uiState.content.isNotBlank() && !uiState.isSubmitting,
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            colors = ButtonDefaults.buttonColors(
                containerColor = LoyThemeColors.Primary,
            ),
        ) {
            if (uiState.isSubmitting) {
                CircularProgressIndicator(
                    modifier = Modifier.size(20.dp),
                    color = MaterialTheme.colorScheme.onPrimary,
                    strokeWidth = 2.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            Text(
                text = if (uiState.isSubmitting) stringResource(R.string.feedback_submitting) else stringResource(R.string.feedback_submit),
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xxl))
    }

    // 截图来源选择弹层（对齐 Flutter _pickScreenshot 底部弹窗：相册 / 拍照）。
    if (showSourceSheet) {
        ModalBottomSheet(onDismissRequest = { showSourceSheet = false }) {
            ListItem(
                headlineContent = { Text(stringResource(R.string.feedback_source_gallery)) },
                leadingContent = {
                    Icon(Icons.Default.PhotoLibrary, contentDescription = null)
                },
                modifier = Modifier.clickable {
                    showSourceSheet = false
                    photoPicker.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                    )
                },
            )
            ListItem(
                headlineContent = { Text(stringResource(R.string.feedback_source_camera)) },
                leadingContent = {
                    Icon(Icons.Default.PhotoCamera, contentDescription = null)
                },
                modifier = Modifier.clickable {
                    showSourceSheet = false
                    // TakePicture 写 FileProvider 缓存文件（feedback_images/），免 CAMERA 权限。
                    val dir = java.io.File(context.cacheDir, "feedback_images").apply { mkdirs() }
                    val file = java.io.File(dir, "feedback_camera_${System.currentTimeMillis()}.jpg")
                    val uri = androidx.core.content.FileProvider.getUriForFile(
                        context,
                        "${context.packageName}.fileprovider",
                        file,
                    )
                    cameraUri = uri
                    cameraPicker.launch(uri)
                },
            )
            Spacer(Modifier.height(Tokens.Spacing.Md))
        }
    }
}

/** 截图缩略图（Coil 加载 + 右上角删除按钮，对齐 Flutter _ScreenshotThumbnail）。 */
@Composable
private fun ScreenshotThumbnail(
    uri: android.net.Uri,
    onRemove: () -> Unit,
) {
    Box {
        AsyncImage(
            model = uri,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(80.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(LoyThemeColors.SurfaceSecondary),
        )
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(Color.Black.copy(alpha = 0.6f))
                .clickable(onClick = onRemove)
                .padding(Tokens.Spacing.Chip),
        ) {
            Icon(
                imageVector = Icons.Default.Close,
                contentDescription = stringResource(R.string.feedback_delete_screenshot),
                tint = Color.White,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

// ──────────────────────────────────────────
// Tab2：我的提交（反馈 + 提案统一时间线）
// ──────────────────────────────────────────

/** 时间线条目（sealed，类型安全混合渲染，对齐 Flutter TimelineEntry）。 */
private sealed class TimelineEntryUi(val sortKey: String) {
    class Feedback(val item: FeedbackItem) : TimelineEntryUi(item.createdAt)
    class Proposal(val summary: ProposalSummary) : TimelineEntryUi(summary.createdAt)
}

/** 时间线条目唯一 key（反馈/提案 ID 空间独立，前缀防冲突）。 */
private val TimelineEntryUi.key: String
    get() = when (this) {
        is TimelineEntryUi.Feedback -> "f${item.id}"
        is TimelineEntryUi.Proposal -> "p${summary.id}"
    }

/**
 * 我的提交 Tab（反馈 + 提案统一时间线，对齐 Flutter MySubmissionsTimelineView）：
 * 类型筛选 chips（全部/反馈/提案）+ 按创建时间倒序混合列表；
 * 反馈卡 pending_verification 展示「确认已解决/未解决」；提案卡 pending 展示「撤回提案」（二次确认）。
 */
@Composable
@OptIn(ExperimentalMaterial3Api::class)
private fun MySubmissionsTab(
    viewModel: FeedbackViewModel,
    listState: LazyListState,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 撤回提案二次确认的目标 ID（对齐 Flutter _confirmWithdraw）。
    var pendingWithdrawId by remember { mutableStateOf<Int?>(null) }

    // 首次进入加载列表（切换 Tab 不重复请求）。
    LaunchedEffect(Unit) {
        if (!uiState.feedbacksLoaded) {
            viewModel.loadMyFeedbacks()
        }
    }

    // 展开详情的提案 ID 集合（UI 局部状态，对齐 Flutter _expandedProposalIds）。
    val expandedIds = remember { mutableStateOf<Set<Int>>(emptySet()) }

    Column(modifier = Modifier.fillMaxSize()) {
        // 类型筛选 chips（全部/反馈/提案，对齐 Flutter _buildFilterChips）。
        TimelineFilterRow(
            selected = uiState.timelineFilter,
            onSelect = viewModel::setTimelineFilter,
        )

        when {
            uiState.isLoadingFeedbacks -> {
                SkeletonListRows(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(vertical = Tokens.Spacing.Xxl),
                )
            }

            uiState.feedbacksError != null &&
                uiState.myFeedbacks.isEmpty() && uiState.myProposals.isEmpty() -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(Tokens.Spacing.Xl),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = uiState.feedbacksError ?: stringResource(R.string.feedback_load_failed),
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    OutlinedButton(
                        onClick = { viewModel.loadMyFeedbacks() },
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    ) {
                        Text(stringResource(R.string.feedback_retry))
                    }
                }
            }

            else -> {
                // 合并反馈 + 提案（应用类型筛选），按创建时间倒序（对齐 Flutter）。
                val entries = buildList<TimelineEntryUi> {
                    if (uiState.timelineFilter != FeedbackViewModel.FILTER_PROPOSAL) {
                        uiState.myFeedbacks.forEach { add(TimelineEntryUi.Feedback(it)) }
                    }
                    if (uiState.timelineFilter != FeedbackViewModel.FILTER_FEEDBACK) {
                        uiState.myProposals.forEach { add(TimelineEntryUi.Proposal(it)) }
                    }
                }.sortedByDescending { it.sortKey }

                // ADR-523：深链展开某条反馈后滚动到其卡片（目标不在当前筛选列表内则忽略）。
                LaunchedEffect(uiState.expandedFeedbackId, uiState.timelineFilter, uiState.myFeedbacks.size, uiState.myProposals.size) {
                    val targetId = uiState.expandedFeedbackId ?: return@LaunchedEffect
                    val index = entries.indexOfFirst {
                        it is TimelineEntryUi.Feedback && it.item.id == targetId
                    }
                    if (index >= 0) {
                        listState.animateScrollToItem(index)
                    }
                }

                // 下拉刷新（2026-09-16 对齐 Flutter 时间线 RefreshIndicator）：
                // 已加载过时指示条驱动，重新拉取反馈+提案时间线。
                PullToRefreshBox(
                    isRefreshing = uiState.isLoadingFeedbacks && uiState.feedbacksLoaded,
                    onRefresh = { viewModel.loadMyFeedbacks() },
                    modifier = Modifier.fillMaxSize(),
                ) {
                if (entries.isEmpty()) {
                    // 空态（对齐 Flutter _buildEmptyState）。
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(Tokens.Spacing.Xl),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Icon(
                            imageVector = Icons.Default.Info,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary.copy(alpha = 0.4f),
                            modifier = Modifier.size(40.dp),
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        Text(
                            text = stringResource(R.string.feedback_empty_title),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.TextPrimary,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = stringResource(R.string.feedback_empty_hint),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextTertiary,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        )
                    }
                } else {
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
                        items(entries, key = { it.key }) { entry ->
                            when (entry) {
                                is TimelineEntryUi.Feedback -> FeedbackCard(
                                    item = entry.item,
                                    acting = uiState.actingFeedbackId == entry.item.id,
                                    onConfirm = if (entry.item.status == FeedbackStatus.pendingVerification) {
                                        { viewModel.confirmFeedback(entry.item.id) }
                                    } else {
                                        null
                                    },
                                    onReopen = if (entry.item.status == FeedbackStatus.pendingVerification) {
                                        { viewModel.reopenFeedback(entry.item.id) }
                                    } else {
                                        null
                                    },
                                    threadExpanded = uiState.expandedFeedbackId == entry.item.id,
                                    threadMessages = uiState.threadMessages,
                                    threadLoading = uiState.isLoadingThread,
                                    threadError = uiState.threadError,
                                    replyDraft = uiState.replyDraft,
                                    replySending = uiState.isSendingReply,
                                    onToggleThread = { viewModel.toggleThread(entry.item.id) },
                                    onReplyDraftChange = viewModel::setReplyDraft,
                                    onSendReply = viewModel::sendReply,
                                )
                                is TimelineEntryUi.Proposal -> ProposalCard(
                                    summary = entry.summary,
                                    expanded = entry.summary.id in expandedIds.value,
                                    acting = uiState.withdrawingProposalId == entry.summary.id,
                                    onToggleExpand = {
                                        val id = entry.summary.id
                                        expandedIds.value = if (id in expandedIds.value) {
                                            expandedIds.value - id
                                        } else {
                                            expandedIds.value + id
                                        }
                                    },
                                    // 仅 pending 可撤回（对齐 Flutter onWithdraw）。
                                    onWithdraw = if (entry.summary.status == "pending") {
                                        { pendingWithdrawId = entry.summary.id }
                                    } else {
                                        null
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

    // 撤回提案确认对话框（对齐 Flutter _confirmWithdraw）。
    pendingWithdrawId?.let { id ->
        AlertDialog(
            onDismissRequest = { pendingWithdrawId = null },
            title = { Text(stringResource(R.string.feedback_proposal_withdraw_dialog_title)) },
            text = { Text(stringResource(R.string.feedback_proposal_withdraw_dialog_text, id)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingWithdrawId = null
                        viewModel.withdrawProposal(id)
                    },
                ) { Text(stringResource(R.string.feedback_proposal_withdraw_confirm), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { pendingWithdrawId = null }) { Text(stringResource(R.string.feedback_confirm)) }
            },
        )
    }
}

/** 类型筛选 chips 行（全部/反馈/提案，对齐 Flutter _buildFilterChip：选中品牌色填充白字）。 */
@Composable
private fun TimelineFilterRow(
    selected: Int,
    onSelect: (Int) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        listOf(
            FeedbackViewModel.FILTER_ALL to stringResource(R.string.feedback_timeline_all),
            FeedbackViewModel.FILTER_FEEDBACK to stringResource(R.string.feedback_timeline_feedback),
            FeedbackViewModel.FILTER_PROPOSAL to stringResource(R.string.feedback_timeline_proposal),
        ).forEach { (filter, label) ->
            val isSelected = selected == filter
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(if (isSelected) LoyThemeColors.Primary else LoyThemeColors.SurfaceSecondary)
                    .clickable { onSelect(filter) }
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (isSelected) Color.White else LoyThemeColors.TextSecondary,
                )
            }
        }
    }
}

/**
 * 提案卡（#id + 提案标签 + 状态标签 + 时间 + 摘要 + 展开详情 + 撤回，
 * 对齐 Flutter _TimelineProposalCard）。
 */
@Composable
private fun ProposalCard(
    summary: ProposalSummary,
    expanded: Boolean,
    acting: Boolean,
    onToggleExpand: () -> Unit,
    onWithdraw: (() -> Unit)?,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl))
            .clickable(onClick = onToggleExpand),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            // 头部：#ID + 提案标签 + 状态标签 + 时间 + 展开箭头。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "#${summary.id}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                FeedbackTag(
                    text = stringResource(R.string.feedback_proposal_tag),
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                ProposalStatusTag(status = summary.status, label = summary.statusLabel)
                Spacer(Modifier.weight(1f))
                Text(
                    text = formatIsoTime(summary.createdAt),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(20.dp),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 摘要：目标 + 变更字段数（对齐 Flutter _SummaryRow）。
            ProposalSummaryRow(
                label = stringResource(R.string.feedback_proposal_target),
                value = "${summary.targetTypeLabel} · ${summary.targetId}",
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            ProposalSummaryRow(
                label = stringResource(R.string.feedback_proposal_change_label),
                value = stringResource(R.string.feedback_proposal_changes, summary.fieldChangeCount),
            )

            // 展开详情。
            if (expanded) {
                Spacer(Modifier.height(Tokens.Spacing.Md))
                HorizontalDivider2()
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Text(
                    text = stringResource(R.string.feedback_proposal_reason),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = summary.reason.ifBlank { "—" },
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextSecondary,
                )
                // 撤回按钮（仅 pending 显示，对齐 Flutter onWithdraw / MyProposalsScreen 样式）。
                if (onWithdraw != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    OutlinedButton(
                        onClick = onWithdraw,
                        enabled = !acting,
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = LoyThemeColors.Error,
                        ),
                        border = BorderStroke(1.dp, LoyThemeColors.Error),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(if (acting) stringResource(R.string.feedback_acting) else stringResource(R.string.feedback_proposal_withdraw))
                    }
                }
            }
        }
    }
}

/** 提案摘要行（label + value，对齐 Flutter _SummaryRow）。 */
@Composable
private fun ProposalSummaryRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.width(48.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.weight(1f),
        )
    }
}

/** 提案状态标签（对齐 Flutter _ProposalStatusTag 颜色语义）。 */
@Composable
private fun ProposalStatusTag(status: String, label: String) {
    val color = when (status) {
        "pending" -> LoyThemeColors.Warning
        "approved" -> LoyThemeColors.Success
        "rejected" -> LoyThemeColors.Error
        "applied" -> LoyThemeColors.Primary
        else -> LoyThemeColors.TextTertiary
    }
    FeedbackTag(text = label, color = color)
}

/** hairline 分隔线（对齐 Flutter Divider height 1）。 */
@Composable
private fun HorizontalDivider2() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(LoyThemeColors.Divider),
    )
}

/**
 * 反馈卡（#id + 类型标签 + 状态标签 + 时间 + 描述 + 管理员最新回复 + 操作按钮，
 * 对齐 Flutter _FeedbackCard）。
 */
@Composable
private fun FeedbackCard(
    item: FeedbackItem,
    acting: Boolean,
    onConfirm: (() -> Unit)?,
    onReopen: (() -> Unit)?,
    threadExpanded: Boolean,
    threadMessages: List<FeedbackMessage>,
    threadLoading: Boolean,
    threadError: String?,
    replyDraft: String,
    replySending: Boolean,
    onToggleThread: () -> Unit,
    onReplyDraftChange: (String) -> Unit,
    onSendReply: () -> Unit,
) {
    // ADR-523：描述默认 3 行省略；实测溢出时可展开全文（展开对话时直接显示全文）。
    var descExpanded by remember(item.id) { mutableStateOf(false) }
    var descOverflow by remember(item.id) { mutableStateOf(false) }
    val descFull = descExpanded || threadExpanded
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            // 头部：#ID + 类型标签 + 状态标签 + 时间。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "#${item.id}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                FeedbackTag(
                    text = item.feedbackType.label,
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                FeedbackStatusTag(status = item.status)
                Spacer(Modifier.weight(1f))
                Text(
                    text = formatIsoTime(item.createdAt),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 描述（ADR-523：默认最多 3 行省略；溢出时提供「展开 / 收起」；展开对话后直接全量）。
            Text(
                text = item.description,
                maxLines = if (descFull) Int.MAX_VALUE else 3,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                onTextLayout = { result ->
                    if (!descFull) descOverflow = result.hasVisualOverflow
                },
                style = MaterialTheme.typography.bodyMedium,
                color = LoyThemeColors.TextSecondary,
            )
            if (descOverflow && !threadExpanded) {
                TextButton(
                    onClick = { descExpanded = !descExpanded },
                    contentPadding = PaddingValues(horizontal = 0.dp, vertical = Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = stringResource(
                            if (descExpanded) R.string.feedback_collapse else R.string.feedback_expand,
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                        color = LoyThemeColors.Primary,
                    )
                }
            }

            // 管理员最新回复（折叠态预览；与展开后的线程同气泡语义，不再是独立“备注”块）。
            if (!threadExpanded && !item.adminNote.isNullOrEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.Start,
                ) {
                    Text(
                        text = stringResource(R.string.feedback_thread_role_admin),
                        style = MaterialTheme.typography.bodySmall,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(0.86f)
                            .background(
                                LoyThemeColors.SurfaceSecondary,
                                RoundedCornerShape(Tokens.Radius.Md),
                            )
                            .padding(Tokens.Spacing.Md),
                    ) {
                        Text(
                            text = item.adminNote ?: "",
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextPrimary,
                        )
                    }
                }
            }

            // 操作按钮（仅 pending_verification 状态展示，对齐 Flutter）。
            if (onConfirm != null && onReopen != null) {
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    Button(
                        onClick = onConfirm,
                        enabled = !acting,
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(if (acting) stringResource(R.string.feedback_acting) else stringResource(R.string.feedback_confirm_resolved), color = MaterialTheme.colorScheme.onPrimary)
                    }
                    OutlinedButton(
                        onClick = onReopen,
                        enabled = !acting,
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(stringResource(R.string.feedback_unresolved))
                    }
                }
            }

            // 可能重复标记。
            item.possibleDuplicateOf?.let { dupId ->
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.ContentCopy,
                        contentDescription = null,
                        tint = LoyThemeColors.Warning,
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(R.string.feedback_possible_duplicate, dupId),
                        style = MaterialTheme.typography.bodySmall,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.Warning,
                    )
                }
            }

            // ── ADR-461：会话线程（展开时按需加载；同时只展开一条由 ViewModel 保证）──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            HorizontalDivider2()
            TextButton(
                onClick = onToggleThread,
                contentPadding = PaddingValues(horizontal = 0.dp, vertical = Tokens.Spacing.Xs),
            ) {
                Icon(
                    imageVector = if (threadExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(
                        if (threadExpanded) R.string.feedback_thread_collapse else R.string.feedback_thread_expand,
                    ),
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            if (threadExpanded) {
                when {
                    threadLoading -> {
                        Text(
                            text = stringResource(R.string.feedback_thread_loading),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextTertiary,
                            modifier = Modifier.padding(vertical = Tokens.Spacing.Sm),
                        )
                    }
                    threadMessages.isEmpty() -> {
                        Text(
                            text = stringResource(R.string.feedback_thread_empty),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextTertiary,
                            modifier = Modifier.padding(vertical = Tokens.Spacing.Sm),
                        )
                    }
                    else -> {
                        threadMessages.forEach { message ->
                            FeedbackMessageBubble(message)
                        }
                    }
                }

                threadError?.let {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.Error,
                    )
                }

                // 回复会触发状态联动，提前告知用户（closed→待处理 / 待确认→处理中）。
                val reopenHint = when (item.status) {
                    FeedbackStatus.closed -> R.string.feedback_thread_reopen_closed
                    FeedbackStatus.pendingVerification -> R.string.feedback_thread_reopen_pending_verification
                    else -> null
                }
                reopenHint?.let {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(it),
                        style = MaterialTheme.typography.bodySmall,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Sm))
                LoyTextField(
                    value = replyDraft,
                    onValueChange = onReplyDraftChange,
                    placeholder = stringResource(R.string.feedback_thread_placeholder),
                    singleLine = false,
                    minLines = 3,
                    maxLines = 5,
                    enabled = !replySending,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Button(
                    onClick = onSendReply,
                    enabled = !replySending && replyDraft.isNotBlank(),
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                ) {
                    Text(
                        text = stringResource(
                            if (replySending) R.string.feedback_thread_sending else R.string.feedback_thread_send,
                        ),
                        color = MaterialTheme.colorScheme.onPrimary,
                    )
                }
            }
        }
    }
}

/** 会话消息气泡（ADR-461）：管理员靠左、作者本人靠右，与 Web 端同语义。 */
@Composable
private fun FeedbackMessageBubble(message: FeedbackMessage) {
    val mine = !message.isAdmin
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xs),
        horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
    ) {
        Text(
            text = stringResource(
                if (message.isAdmin) R.string.feedback_thread_role_admin else R.string.feedback_thread_role_me,
            ) + " · " + formatIsoTime(message.createdAt),
            style = MaterialTheme.typography.bodySmall,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Box(
            modifier = Modifier
                .fillMaxWidth(0.86f)
                .background(
                    if (mine) {
                        LoyThemeColors.Primary.copy(alpha = 0.10f)
                    } else {
                        LoyThemeColors.SurfaceSecondary
                    },
                    RoundedCornerShape(Tokens.Radius.Md),
                )
                .padding(Tokens.Spacing.Md),
        ) {
            Text(
                text = message.content,
                style = MaterialTheme.typography.bodyMedium,
                color = LoyThemeColors.TextPrimary,
            )
        }
    }
}

/** 类型/状态通用标签（对齐 Flutter _TypeTag：pill + 12% 底色）。 */
@Composable
private fun FeedbackTag(
    text: String,
    color: Color,
) {
    Box(
        modifier = Modifier
            .background(color.copy(alpha = 0.12f), RoundedCornerShape(Tokens.Radius.Pill))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.SemiBold,
            color = color,
        )
    }
}

/** 反馈状态标签（对齐 Flutter _FeedbackStatusTag 颜色语义）。 */
@Composable
private fun FeedbackStatusTag(status: FeedbackStatus) {
    val color = when (status) {
        FeedbackStatus.pending -> LoyThemeColors.Warning
        FeedbackStatus.inProgress -> LoyThemeColors.Primary
        FeedbackStatus.pendingVerification -> LoyThemeColors.Warning
        FeedbackStatus.closed -> LoyThemeColors.TextTertiary
    }
    FeedbackTag(text = status.label, color = color)
}

// ──────────────────────────────────────────
// 通用组件（表单分区 / 分类胶囊 / 环境提示）
// ──────────────────────────────────────────

/**
 * 表单分区卡片（HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation）。
 */
@Composable
private fun FeedbackSection(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            content()
        }
    }
}

/**
 * 分类胶囊（选中 = Primary 10% 底 + Primary 字/1.5dp 边框；未选中 = SurfaceSecondary + TextSecondary）。
 */
@Composable
private fun FeedbackTypePill(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(
                if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f)
                else LoyThemeColors.SurfaceSecondary,
            )
            .border(
                width = 1.5.dp,
                color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            fontWeight = if (selected) FontWeight.W600 else FontWeight.Normal,
        )
    }
}

/**
 * 环境快照提示（灰底 8dp 圆角 + info 图标 18dp + 12sp 弱灰文案，
 * 对齐 Flutter feedback_page._buildEnvInfoHint）。
 */
@Composable
private fun FeedbackEnvInfoHint() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(LoyThemeColors.SurfaceSecondary, RoundedCornerShape(Tokens.Radius.Md))
            .padding(Tokens.Spacing.Md),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            imageVector = Icons.Default.Info,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.feedback_env_info_hint),
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextTertiary,
            lineHeight = 18.sp,
        )
    }
}
