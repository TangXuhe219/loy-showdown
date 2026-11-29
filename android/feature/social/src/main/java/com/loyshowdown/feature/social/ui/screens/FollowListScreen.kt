package com.loyshowdown.feature.social.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.social.R
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.AuthorAvatar
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.FollowButton
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.viewmodel.SocialViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.HarmonyTabRow
import com.loyshowdown.core.ui.components.SkeletonListRows

/**
 * 关注/粉丝列表页（对齐 Flutter lib/pages/follow_list_page.dart）。
 *
 * 2026-08-23 忠实复刻 Flutter FollowListPage 视觉：
 * - 顶栏：标题「关注列表」+ HarmonyTabRow 药丸式 Tab（「粉丝」「关注」，对齐
 *   Flutter HarmonyTabBar：品牌色药丸填充白字选中 / 透明黑字未选中）
 * - 列表项平铺（无 M3 Card）：44dp 圆形头像（主色淡底 + 首字主色）+ 用户名
 *   （titleSmall w500）+ 关注按钮（复用 FollowButton，compact 模式）
 * - 点击行跳转用户主页（user_profile?userId=）
 * - 空态：EmptyState（粉丝「暂无粉丝」/ 关注「暂未关注任何人」，无副标题）
 *
 * 移除 Android 独有元素：简介副标题（Flutter 无）、互关/已关注描边按钮
 * （统一为 FollowButton 双态，对齐 Flutter follow_button）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn）
 * ✅ 符合 L2-011（复用 EmptyState / FollowButton）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FollowListScreen(
    userId: String? = null,
    navController: NavController,
    /**
     * B4-8 `?tab=` 深链（对齐 Web FollowListPage initialTab）：followers/following，
     * 其余值/缺省回粉丝 Tab（Web initialTab 同构）。
     */
    initialTab: String? = null,
    viewModel: SocialViewModel = hiltViewModel(),
) {
    // 初始 Tab：?tab=following → 关注（1），其余（followers/缺省）→ 粉丝（0）。
    var selectedTab by remember { mutableIntStateOf(if (initialTab == "following") 1 else 0) }
    // Tab 顺序对齐 Flutter labels：['粉丝', '关注']（0=粉丝，1=关注）。
    val tabs = listOf(stringResource(R.string.follow_list_tab_followers), stringResource(R.string.follow_list_tab_following))
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(userId) {
        viewModel.loadFollowing(userId ?: "")
        viewModel.loadFollowers(userId ?: "")
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = {
                    Text(stringResource(R.string.follow_list_title))
                },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── Tab 栏（药丸式，对齐 Flutter HarmonyTabBar，替代 M3 TabRow） ──
            HarmonyTabRow(
                tabs = tabs,
                selectedIndex = selectedTab,
                onSelect = { selectedTab = it },
            )

            // ── Tab 内容 ──
            if (uiState.isLoading) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            } else {
                when (selectedTab) {
                    0 -> FollowListContent(
                        users = uiState.followers,
                        emptyIcon = Icons.Outlined.Person,
                        emptyTitle = stringResource(R.string.follow_list_empty_followers),
                        onToggleFollow = { viewModel.toggleFollow(it) },
                        onUserClick = { navController.navigate("user_profile?userId=$it") },
                    )
                    else -> FollowListContent(
                        users = uiState.following,
                        emptyIcon = Icons.Outlined.Person,
                        emptyTitle = stringResource(R.string.follow_list_empty_following),
                        onToggleFollow = { viewModel.toggleFollow(it) },
                        onUserClick = { navController.navigate("user_profile?userId=$it") },
                    )
                }
            }
        }
    }
}

/**
 * 单个 Tab 的关注/粉丝列表内容（对齐 Flutter _FollowListTab 列表区块）。
 *
 * 列表为空时展示 EmptyState 占位，否则以 LazyColumn 平铺用户行（无卡片）。
 *
 * @param users 用户列表（来自 SocialViewModel）
 * @param emptyIcon 空状态图标（emoji）
 * @param emptyTitle 空状态标题
 * @param onToggleFollow 关注/取消关注回调
 * @param onUserClick 点击行跳转用户主页回调
 */
@Composable
private fun FollowListContent(
    users: List<SocialViewModel.FollowUserUi>,
    emptyIcon: ImageVector,
    emptyTitle: String,
    onToggleFollow: (String) -> Unit,
    onUserClick: (String) -> Unit,
) {
    // 列表滚动源（供回到顶部浮球复用，按 Tab 各自持有）
    val listState = rememberLazyListState()
    if (users.isEmpty()) {
        EmptyState(
            icon = emptyIcon,
            title = emptyTitle,
            modifier = Modifier.fillMaxSize(),
        )
    } else {
        Box(modifier = Modifier.fillMaxSize()) {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(vertical = Tokens.Spacing.Xs),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(users, key = { it.id }) { user ->
                    FollowUserItem(
                        user = user,
                        onToggleFollow = onToggleFollow,
                        onClick = { onUserClick(user.id) },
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
}

/**
 * 关注/粉丝用户行（对齐 Flutter _buildUserList 列表项）。
 *
 * 平铺样式（Material 透明 + InkWell 语义 → Compose clickable），无卡片无间距：
 * 44dp 圆形头像（真实头像 → 首字兜底）→ 用户名（titleSmall w500）→ 关注按钮。
 *
 * ADR-049（2026-09-20）：`user.avatarUrl` 为服务端真实头像（关注/粉丝列表已回填），
 * 复用公共 [AuthorAvatar]（网络图 + data URL 兼容 + 首字兜底，L2-011 不重复实现）；
 * null = 未设置头像 / 账号已删除 → 保持首字占位，禁止伪造。
 */
@Composable
private fun FollowUserItem(
    user: SocialViewModel.FollowUserUi,
    onToggleFollow: (String) -> Unit,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // ── 头像（44dp 圆，真实头像；缺失时主色淡底 + 首字，对齐 Flutter CircleAvatar radius 22） ──
        AuthorAvatar(
            avatarUrl = user.avatarUrl,
            name = user.username,
            size = 44.dp,
        )

        Spacer(Modifier.width(Tokens.Spacing.Md))

        // ── 用户名 ──
        Text(
            text = user.username,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )

        Spacer(Modifier.width(Tokens.Spacing.Sm))

        // ── 关注按钮（复用 FollowButton，compact；互关视为已关注，对齐 Flutter follow_button） ──
        val isFollowing = user.relation == "following" || user.relation == "mutual"
        FollowButton(
            isFollowing = isFollowing,
            // SocialViewModel.toggleFollow 内部自行发起网络并乐观更新，此处返回成功即可。
            onToggle = {
                onToggleFollow(user.id)
                true
            },
            compact = true,
        )
    }
}
