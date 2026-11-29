package com.loyshowdown.feature.social.ui.screens

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Stadium
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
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
import com.loyshowdown.feature.social.R
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.AuthorAvatar
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.SharedLineupCard
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.viewmodel.UserProfileViewModel
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.HarmonyTabRow
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.components.LoyCard

/**
 * 用户个人主页（对齐 Flutter user_profile_page）。
 *
 * 展示用户基本信息 + 3 Tab 内容（精灵/阵容/文章）。
 * 数据经 UserProfileViewModel → SocialRepository 加载。
 *
 * 视觉对齐（2026-08-22）：
 * - 用户信息卡：HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影，0 elevation）
 * - 头像 80dp 圆形 + 用户名 titleLarge Bold + 等级/捐赠徽章 + 签名块 + 统计分割线
 * - Tab 栏：HarmonyTabBar 药丸样式（品牌色填充白字选中 / 透明黑字未选中）
 * - 文章卡片：HarmonyUtilityCard 模式；空态：icon 48 + 弱灰文案居中
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UserProfileScreen(
    userId: String? = null,
    navController: NavController,
    viewModel: UserProfileViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "UserProfileScreen 页面加载")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    var selectedTab by remember { mutableIntStateOf(0) }
    val tabs = listOf(stringResource(R.string.user_profile_tab_pets), stringResource(R.string.user_profile_tab_lineups), stringResource(R.string.user_profile_tab_articles))
    // 关注/取关失败提示（未登录 / 网络错误）。
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    /** 拉黑/取消拉黑二次确认弹窗显隐（B4-1）。 */
    var blockConfirmVisible by remember { mutableStateOf(false) }
    /** 私信发起中（按钮 loading + 防连点；会话 ID 就绪后导航 chat/{id}）。 */
    var startingMessage by remember { mutableStateOf(false) }
    // ADR-010 S2：SnackBar 文案在 @Composable 作用域预取（scope.launch 内不可调 stringResource）。
    val operationFailedMsg = stringResource(R.string.user_profile_operation_failed)

    LaunchedEffect(userId) {
        viewModel.loadProfile(userId)
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_profile" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                // USS 统一标识（§4.7）：与 Flutter ProfilePage AppBar key 同名。
                modifier = Modifier.semantics { testTag = "appbar_profile" },
                title = { Text(if (userId == null) stringResource(R.string.user_profile_title_own) else stringResource(R.string.user_profile_title_others)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.user_profile_back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

            uiState.error != null -> Box(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = uiState.error.orEmpty(),
                    actionLabel = stringResource(R.string.user_profile_retry),
                    onAction = { viewModel.loadProfile(userId) },
                )
            }

            else -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                // ── 用户信息卡（HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation）──
                ProfileHeaderCard(
                    profile = uiState.profile,
                    isOwnProfile = uiState.isOwnProfile,
                    isFollowing = uiState.isFollowing,
                    isTogglingFollow = uiState.isTogglingFollow,
                    isBlocked = uiState.isBlocked,
                    isTogglingBlock = uiState.isTogglingBlock,
                    onToggleFollow = {
                        // 未登录直接提示（对齐 Flutter：关注需登录）。
                        if (uiState.isTogglingFollow) return@ProfileHeaderCard
                        viewModel.toggleFollow { ok ->
                            if (!ok) {
                                scope.launch {
                                    snackbarHostState.showSnackbar(operationFailedMsg)
                                }
                            }
                        }
                    },
                    onToggleBlock = {
                        // 拉黑是屏蔽性操作：先弹二次确认（对齐 Web handleToggleBlock confirmReq）。
                        if (!uiState.isTogglingBlock) blockConfirmVisible = true
                    },
                    onMessage = {
                        // 私信入口（2026-10-29）：直接建/取会话后跳 Chat，免手输对方账号 ID。
                        if (startingMessage) return@ProfileHeaderCard
                        startingMessage = true
                        viewModel.startConversation(
                            onSuccess = { conversationId ->
                                startingMessage = false
                                val name = uiState.profile?.getOrEmpty("username").orEmpty()
                                val avatar = uiState.profile?.getOrNull("avatar_url").orEmpty()
                                navController.navigate(
                                    "chat/$conversationId?peerName=${android.net.Uri.encode(name)}" +
                                        "&peerAvatar=${android.net.Uri.encode(avatar)}",
                                )
                            },
                            onError = {
                                startingMessage = false
                                scope.launch { snackbarHostState.showSnackbar(operationFailedMsg) }
                            },
                        )
                    },
                    isStartingMessage = startingMessage,
                    navController = navController,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                )

                // ── 拉黑/取消拉黑二次确认（B4-1 对齐 Web handleToggleBlock confirmReq）──
                if (blockConfirmVisible) {
                    val unblocking = uiState.isBlocked
                    AlertDialog(
                        onDismissRequest = { blockConfirmVisible = false },
                        title = {
                            Text(
                                stringResource(
                                    if (unblocking) R.string.user_profile_unblock else R.string.user_profile_block,
                                ),
                            )
                        },
                        text = {
                            Text(
                                stringResource(
                                    if (unblocking) {
                                        R.string.user_profile_unblock_confirm
                                    } else {
                                        R.string.user_profile_block_confirm
                                    },
                                ),
                            )
                        },
                        confirmButton = {
                            TextButton(onClick = {
                                blockConfirmVisible = false
                                viewModel.toggleBlock { ok ->
                                    if (!ok) {
                                        scope.launch {
                                            snackbarHostState.showSnackbar(operationFailedMsg)
                                        }
                                    }
                                }
                            }) {
                                Text(
                                    stringResource(
                                        if (unblocking) R.string.user_profile_unblock else R.string.user_profile_block,
                                    ),
                                )
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = { blockConfirmVisible = false }) {
                                Text(stringResource(R.string.cancel))
                            }
                        },
                    )
                }

                // ── Tab 栏（对齐 Flutter HarmonyTabBar labels：品牌色药丸选中态，替代 M3 TabRow 下划线式）──
                HarmonyTabRow(
                    tabs = tabs,
                    selectedIndex = selectedTab,
                    onSelect = { selectedTab = it },
                )

                // ── Tab 内容（占满剩余高度，对齐 Flutter SliverFillRemaining）──
                Box(modifier = Modifier.weight(1f)) {
                    when (selectedTab) {
                        0 -> PetsTab(
                            petBuilds = uiState.petBuilds,
                            navController = navController,
                        )
                        1 -> LineupsTab(
                            lineups = uiState.lineups,
                            isOwnProfile = uiState.isOwnProfile,
                            navController = navController,
                        )
                        else -> ArticlesTab(
                            articles = uiState.articles,
                            navController = navController,
                        )
                    }
                }
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════
//  用户信息卡
// ═══════════════════════════════════════════════════════════════

/**
 * 用户信息卡（对齐 Flutter user_profile_page._buildHeaderCard）。
 *
 * - 头像 80dp 圆形（Flutter CircleAvatar radius 40）+ 用户名 titleLarge Bold（letterSpacing -0.3）
 * - 等级徽章（Lv1-7 品牌色渐进，对齐 Flutter _kLevelColors）+ 捐赠徽章（LS 金色渐变）
 * - 签名块（SurfaceSecondary 底 8dp 圆角，对齐 Flutter compBackgroundTertiary + smBR）
 * - 统计行：粉丝 | 关注 | 获赞（1dp 分割线，对齐 Flutter _buildStatDivider）
 * - 操作按钮：自己主页「编辑资料」OutlinedButton；他人主页「关注」FilledButton /
 *   「已关注」OutlinedButton（2026-08-24 接入关注 API，对齐 Flutter _buildActionButton）
 */
@Composable
private fun ProfileHeaderCard(
    profile: com.google.gson.JsonObject?,
    isOwnProfile: Boolean,
    isFollowing: Boolean,
    isTogglingFollow: Boolean,
    isBlocked: Boolean,
    isTogglingBlock: Boolean,
    onToggleFollow: () -> Unit,
    onToggleBlock: () -> Unit,
    onMessage: () -> Unit,
    isStartingMessage: Boolean,
    navController: NavController,
    modifier: Modifier = Modifier,
) {
    LoyCard(modifier = modifier) {
        // 对齐 Flutter _buildHeaderCard：Row [头像 + 用户名/徽章 + 操作按钮]
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 头像（网络图 + 首字兜底，对齐 Flutter CircleAvatar radius 40 = 80dp）。
            AuthorAvatar(
                avatarUrl = profile?.getOrNull("avatar_url"),
                name = (profile?.getOrEmpty("username") ?: "").ifBlank { stringResource(R.string.user_profile_unknown_user) },
                size = 80.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Lg))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = (profile?.getOrEmpty("username") ?: "").ifBlank { stringResource(R.string.user_profile_unknown_user) },
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 等级 + 捐赠标签行（对齐 Flutter Wrap spacing 6）。
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    LevelBadge(level = profile?.intOr("level", fallback = 1) ?: 1)
                    if (profile?.boolOr("is_donor") == true) {
                        DonorBadge(donorLevel = profile?.intOr("donor_level") ?: 0)
                    }
                }
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 操作按钮（对齐 Flutter _buildActionButton）：
            // - 自己主页 → 「编辑资料」OutlinedButton
            // - 他人主页 → 未关注「关注」FilledButton / 已关注「已关注」OutlinedButton，
            //   请求中 loading + 禁用（防连点）。
            if (isOwnProfile) {
                OutlinedButton(onClick = { navController.navigate("edit_profile") }) {
                    Text(stringResource(R.string.user_profile_edit_profile))
                }
            } else if (isFollowing) {
                OutlinedButton(
                    onClick = onToggleFollow,
                    enabled = !isTogglingFollow,
                ) {
                    if (isTogglingFollow) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                        )
                    } else {
                        Text(stringResource(R.string.user_profile_following))
                    }
                }
            } else {
                Button(
                    onClick = onToggleFollow,
                    enabled = !isTogglingFollow,
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                ) {
                    if (isTogglingFollow) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary,
                        )
                    } else {
                        Text(stringResource(R.string.user_profile_follow))
                    }
                }
            }
        }

        // ── 私信入口（2026-10-29）：他人主页直点「私信」进入会话，免去手输对方账号 ID
        //    （账号 ID 是内部 UUID，界面不展示）。我拉黑对方时隐藏——发不出去（服务端 403）。
        if (!isOwnProfile && !isBlocked) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                OutlinedButton(
                    onClick = onMessage,
                    enabled = !isStartingMessage,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    contentPadding = PaddingValues(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Xs,
                    ),
                ) {
                    if (isStartingMessage) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    } else {
                        Text(stringResource(R.string.user_profile_message))
                    }
                }
            }
        }

        // ── 拉黑/取消拉黑（B4-1 对齐 Web handleToggleBlock）：他人主页右下弱化文字钮，
        //    点击后由调用方弹二次确认（拉黑是屏蔽性操作，禁直触）。
        if (!isOwnProfile) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                Text(
                    text = stringResource(
                        if (isBlocked) R.string.user_profile_unblock else R.string.user_profile_block,
                    ),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (isBlocked) LoyThemeColors.TextSecondary else LoyThemeColors.Error,
                    modifier = Modifier
                        .clickable(enabled = !isTogglingBlock, onClick = onToggleBlock)
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                )
            }
        }

        // 签名块（有签名时显示，对齐 Flutter _buildHeaderCard 签名区：灰底 + smBR + 弱灰文案）。
        val signature = profile?.getOrNull("signature")
        if (!signature.isNullOrBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Md))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(LoyThemeColors.SurfaceSecondary, RoundedCornerShape(Tokens.Radius.Md))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            ) {
                Text(
                    text = signature,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = 17.sp,
                )
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 统计行：粉丝 | 关注 | 获赞（对齐 Flutter _buildStatItem / _buildStatDivider）。
        // 粉丝/关注可点击跳转 FollowListScreen（2026-08-24 接通，对齐 Flutter 可点击统计项）；
        // 获赞不可点击。
        val statAccountId = profile?.getOrNull("account_id") ?: profile?.getOrNull("id")
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatItem(
                label = stringResource(R.string.user_profile_stat_fans),
                value = "${profile?.intOr("fans_count", "follower_count") ?: 0}",
                // B4-8：统计行带 ?tab= 直达对应列表（对齐 Web initialTab 深链）。
                onClick = {
                    statAccountId?.let {
                        navController.navigate("follow_list?userId=$it&tab=followers")
                    }
                },
                modifier = Modifier.weight(1f),
            )
            StatDivider()
            StatItem(
                label = stringResource(R.string.user_profile_stat_following),
                value = "${profile?.intOr("following_count") ?: 0}",
                onClick = {
                    statAccountId?.let {
                        navController.navigate("follow_list?userId=$it&tab=following")
                    }
                },
                modifier = Modifier.weight(1f),
            )
            StatDivider()
            StatItem(
                label = stringResource(R.string.user_profile_stat_likes),
                value = "${profile?.intOr("total_likes", "like_count") ?: 0}",
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/** 等级徽章颜色（1-7 级，对齐 Flutter user_profile_page._kLevelColors 品牌色渐进）。 */
private val LevelColors = listOf(
    Color(0xFF90CAF9), // Lv1 浅蓝
    Color(0xFF64B5F6), // Lv2
    Color(0xFF5E7EA2), // Lv3 雾蓝（品牌色，莫兰迪）
    Color(0xFF1565C0), // Lv4 深蓝
    Color(0xFF6A1B9A), // Lv5 紫色
    Color(0xFF4527A0), // Lv6 深紫
    Color(0xFFFF8F00), // Lv7 金色
)

/** 等级徽章（对齐 Flutter _buildLevelBadge：彩色底 + 白字 11sp Bold）。 */
@Composable
private fun LevelBadge(level: Int) {
    val color = LevelColors[(level - 1).coerceIn(0, LevelColors.lastIndex)]
    Box(
        modifier = Modifier
            .background(color, RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = "Lv.$level",
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Bold,
            color = Color.White,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
        )
    }
}

/** 捐赠者徽章（对齐 Flutter _buildDonorBadge：LS 金色渐变标签，donorLevel>=5 显示 LS·金）。 */
@Composable
private fun DonorBadge(donorLevel: Int) {
    Box(
        modifier = Modifier
            .background(
                Brush.linearGradient(listOf(Tokens.Ranking.MedalGold, Color(0xFFFFA500))),
                RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = if (donorLevel >= 5) stringResource(R.string.user_profile_donor_gold) else stringResource(R.string.user_profile_donor),
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Bold,
            color = Color(0xFF4E342E),
            letterSpacing = Tokens.Text.LetterSpacing.Label,
        )
    }
}

/** 统计数据项（对齐 Flutter _buildStatItem：数字 titleMedium Bold + 标签 bodySmall 弱灰）。 */
@Composable
private fun StatItem(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    Column(
        modifier = modifier
            .let { if (onClick != null) it.clickable(onClick = onClick) else it }
            .padding(vertical = Tokens.Spacing.Xs),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            letterSpacing = Tokens.Text.LetterSpacing.Title,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/** 统计项分割线（对齐 Flutter _buildStatDivider：1dp 宽 28dp 高，compDivider 色）。 */
@Composable
private fun StatDivider() {
    Box(
        modifier = Modifier
            .width(1.dp)
            .height(28.dp)
            .background(LoyThemeColors.DividerStrong),
    )
}

// ═══════════════════════════════════════════════════════════════
//  Tab 内容
// ═══════════════════════════════════════════════════════════════

/**
 * 用户主页「精灵」Tab（对齐 Flutter user_profile_page._buildPetsTab）。
 *
 * 2026-09-01 接线（原占位）：展示该作者的精灵培养投稿（自己主页=mine / 他人主页=作者过滤），
 * 卡片点击跳转投稿详情页（plaza_pet_build/{id}）；空态文案对齐 Flutter「还没有投稿精灵培养」。
 */
@Composable
private fun PetsTab(
    petBuilds: List<com.loyshowdown.core.data.model.SharedPetBuild>,
    navController: NavController,
) {
    // 精灵列表滚动源（供回到顶部浮球复用，按 Tab 各自持有）
    val listState = rememberLazyListState()
    if (petBuilds.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(
                    imageVector = Icons.Default.Pets,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(48.dp),
                )
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Text(
                    text = stringResource(R.string.user_profile_pets_empty),
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        return
    }
    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
                start = Tokens.Spacing.Md,
                end = Tokens.Spacing.Md,
                top = Tokens.Spacing.Xs,
                bottom = Tokens.Spacing.Lg,
            ),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            items(petBuilds, key = { it.id }) { build ->
                PetBuildShareCard(
                    build = build,
                    onClick = { navController.navigate("plaza_pet_build/${build.id}") },
                )
            }
        }
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        BackToTopFab(
            listState = listState,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(Tokens.Spacing.Md),
        )
    }
}

/**
 * 精灵培养投稿卡片（对齐 Flutter PetBuildShareCard：标题/作者/点赞/描述/标签；
 * 与 PetDetailScreen.SharedBuildCard 同款式，本地私有实现避免跨 feature 依赖）。
 */
@Composable
private fun PetBuildShareCard(
    build: com.loyshowdown.core.data.model.SharedPetBuild,
    onClick: () -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = build.title.ifBlank { "未命名配置" },
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "${build.petName} · ${build.authorName}",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                if (build.likeCount > 0) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            imageVector = Icons.Default.Pets,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        Text(
                            text = "${build.likeCount}",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
            val description = build.description
            if (!description.isNullOrEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = description,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (build.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    build.tags.take(4).forEach { tag ->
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
}

/**
 * 用户主页「阵容」Tab（对齐 Flutter user_profile_page._buildLineupsTab）。
 * 复用 [SharedLineupCard]，点击跳转阵容详情；空态文案区分自己/他人主页。
 */
@Composable
private fun LineupsTab(
    lineups: List<com.loyshowdown.core.data.model.SharedLineup>,
    isOwnProfile: Boolean,
    navController: NavController,
) {
    // 阵容列表滚动源（供回到顶部浮球复用，按 Tab 各自持有）
    val listState = rememberLazyListState()
    if (lineups.isEmpty()) {
        EmptyState(
            icon = Icons.Outlined.Stadium,
            title = if (isOwnProfile) stringResource(R.string.user_profile_lineups_empty_own) else stringResource(R.string.user_profile_lineups_empty_others),
            modifier = Modifier.fillMaxWidth(),
        )
        return
    }
    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
                start = Tokens.Spacing.Md,
                end = Tokens.Spacing.Md,
                top = Tokens.Spacing.Xs,
                bottom = Tokens.Spacing.Lg,
            ),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            items(lineups, key = { it.id }) { lineup ->
                SharedLineupCard(
                    lineup = lineup,
                    onClick = { navController.navigate("plaza_lineup/${lineup.id}") },
                )
            }
        }
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        BackToTopFab(
            listState = listState,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(Tokens.Spacing.Md),
        )
    }
}

/**
 * 用户主页「文章」Tab（对齐 Flutter user_profile_page._buildArticlesTab）。
 * 卡片为 HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 + 0 elevation），
 * 替代原 M3 Card 大圆角/高 elevation。
 */
@Composable
private fun ArticlesTab(
    articles: List<com.google.gson.JsonObject>,
    navController: NavController,
) {
    // 文章列表滚动源（供回到顶部浮球复用，按 Tab 各自持有）
    val listState = rememberLazyListState()
    if (articles.isEmpty()) {
        EmptyState(
            icon = Icons.Outlined.Edit,
            title = stringResource(R.string.user_profile_articles_empty),
            subtitle = stringResource(R.string.user_profile_articles_empty_desc),
            modifier = Modifier.fillMaxWidth(),
        )
        return
    }
    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
                start = Tokens.Spacing.Md,
                end = Tokens.Spacing.Md,
                top = Tokens.Spacing.Xs,
                bottom = Tokens.Spacing.Lg,
            ),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            items(articles, key = { it.getOrEmpty("id") }) { article ->
                val id = article.getOrEmpty("id")
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    onClick = { navController.navigate("article_detail/$id") },
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    color = MaterialTheme.colorScheme.surface,
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        Text(
                            text = article.getOrEmpty("title").ifBlank { stringResource(R.string.user_profile_article_no_title) },
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        val category = article.getOrNull("category")
                        val time = article.getOrEmpty("created_at").take(10)
                        Text(
                            text = listOfNotNull(category, time).joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
            }
        }
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        BackToTopFab(
            listState = listState,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(Tokens.Spacing.Md),
        )
    }
}

// ═══════════════════════════════════════════════════════════════
//  共享组件（对齐 Flutter harmony_cards / harmony_tab_bar）
// ═══════════════════════════════════════════════════════════════

/**
 * 2026-10-28（B5 尾批）：私有壳删除，调用点改共享 LoyCard（描边+令牌影+可点击按压）。
 */

// ═══════════════════════════════════════════════════════════════
//  JsonObject 安全读取辅助
// ═══════════════════════════════════════════════════════════════

/** JsonObject 安全读取辅助（与 SharedLineup 模型一致的兜底风格）。 */
private fun com.google.gson.JsonObject.getOrEmpty(key: String): String =
    if (has(key) && !get(key).isJsonNull) get(key).asString else ""

private fun com.google.gson.JsonObject.getOrNull(key: String): String? =
    if (has(key) && !get(key).isJsonNull) get(key).asString else null

/**
 * 整型字段安全读取（对齐 Flutter UserProfile.fromJson 字段名 fans_count / total_likes；
 * 依次尝试多个 key，兼容服务端旧字段名 follower_count / like_count）。
 */
private fun com.google.gson.JsonObject.intOr(vararg keys: String, fallback: Int = 0): Int {
    for (key in keys) {
        val v = get(key)
        if (v != null && !v.isJsonNull && v.isJsonPrimitive) {
            runCatching { v.asInt }.getOrNull()?.let { return it }
        }
    }
    return fallback
}

/** 布尔字段安全读取（对齐 Flutter UserProfile.fromJson 的 is_donor 等）。 */
private fun com.google.gson.JsonObject.boolOr(vararg keys: String, fallback: Boolean = false): Boolean {
    for (key in keys) {
        val v = get(key)
        if (v != null && !v.isJsonNull && v.isJsonPrimitive) {
            runCatching { v.asBoolean }.getOrNull()?.let { return it }
        }
    }
    return fallback
}
