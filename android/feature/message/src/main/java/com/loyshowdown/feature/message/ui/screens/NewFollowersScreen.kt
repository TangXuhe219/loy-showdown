package com.loyshowdown.feature.message.ui.screens

import androidx.compose.foundation.background
import com.loyshowdown.core.common.utils.formatEpochMillisTime
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Person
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.message.viewmodel.MessageViewModel
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import com.loyshowdown.feature.message.ui.components.ListFooter
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 新增粉丝列表页（对齐 Flutter new_followers_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 数据源：GET /social/notifications/followers（真实数据 + 分页 + 下拉刷新 + 未读蓝点）
 * - 进入页面：POST /social/notifications/read-by-type?type=follow 批量已读
 * - 真实头像：followerAvatarUrl 用 AsyncImage 渲染
 * - 「回关」：POST /social/profiles/{id}/follow（MessageViewModel，P3-5 由 SocialViewModel 迁入），已互粉显示「已互粉」
 *
 * 视觉保持 2026-08-23 复刻 Flutter new_followers_page 的既有实现（64dp 头像卡）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewFollowersScreen(
    navController: NavController,
    viewModel: MessageViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.loadNewFollowers()
        // 进入页面按类型批量已读（follow）。
        viewModel.markNotificationsReadByType("follow")
    }

    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_new_followers" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_new_followers" },
                title = { Text(stringResource(R.string.new_followers_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "返回",
                        )
                    }
                },
                // 右上角设置入口（对齐 Flutter AppBar actions：跳转消息设置页）。
                actions = {
                    IconButton(onClick = { navController.navigate("message_settings") }) {
                        Icon(Icons.Filled.Settings, contentDescription = "消息提醒设置")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
    ) { padding ->
        when {
            // 初始加载：全屏 loading。
            uiState.isLoading && uiState.newFollowers.isEmpty() -> Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            }

            // 首次加载失败：错误兜底 + 重试。
            uiState.error != null && uiState.newFollowers.isEmpty() -> EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = stringResource(R.string.loading_failed),
                subtitle = uiState.error,
                actionLabel = stringResource(R.string.retry),
                onAction = viewModel::loadNewFollowers,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 空状态：暂无新粉丝（对齐 Flutter _EmptyState，无副标题）。
            uiState.newFollowers.isEmpty() -> EmptyState(
                icon = Icons.Outlined.Person,
                title = stringResource(R.string.new_followers_empty),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 列表：下拉刷新 + 分页 footer。
            else -> PullToRefreshBox(
                isRefreshing = uiState.isRefreshing,
                onRefresh = { viewModel.loadNewFollowers(refresh = true) },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(
                        start = Tokens.Spacing.Lg,
                        end = Tokens.Spacing.Lg,
                        top = Tokens.Spacing.Sm,
                        bottom = Tokens.Spacing.Xxl,
                    ),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(uiState.newFollowers, key = { it.id }) { follower ->
                        FollowerCard(
                            follower = follower,
                            onFollowBack = {
                                // 回关：POST /social/profiles/{id}/follow（P3-5 已并入 MessageViewModel）。
                                viewModel.followUser(follower.followerId)
                                // 本地即时把按钮切换为「已互粉」。
                                viewModel.markFollowerMutual(follower.id)
                            },
                        )
                    }
                    // 分页 footer：滚到可见时加载下一页。
                    if (uiState.hasMoreFollowers) {
                        item(key = "follower_footer") {
                            FollowerListFooter(
                                isLoading = uiState.isLoadingMore,
                                onLoadMore = viewModel::loadMoreNewFollowers,
                            )
                        }
                    } else {
                        item {
                            ListFooter(count = uiState.newFollowers.size, suffix = "条")
                        }
                    }
                }
            }
        }
    }
}

/**
 * 单条新增粉丝卡片（对齐 Flutter _FollowerCard）：
 * 左侧 64dp 圆形头像（真实头像/首字占位，未读蓝点）→ 中间昵称 + 关注时间 → 右侧「回关/已互粉」按钮。
 */
@Composable
private fun FollowerCard(
    follower: MessageViewModel.FollowerUi,
    onFollowBack: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 左侧：粉丝头像（64dp 真实头像/首字占位）+ 未读蓝点。
            Box {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Primary.copy(alpha = 0.15f)),
                    contentAlignment = Alignment.Center,
                ) {
                    // ADR-049：`sender_avatar_url` 为真实头像，经共享解析器兼容 data URL。
                    val avatarModel = rememberAvatarImageModel(follower.avatarUrl)
                    if (avatarModel == null) {
                        Text(
                            text = follower.username.take(1).ifEmpty { "?" },
                            fontSize = Tokens.Text.H3Size,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.Primary,
                        )
                    } else {
                        AsyncImage(
                            model = avatarModel,
                            contentDescription = null,
                            modifier = Modifier.size(64.dp).clip(CircleShape),
                        )
                    }
                }
                // 未读蓝点（对齐 Flutter FollowerItem.isRead → 未读圆点）。
                if (!follower.isRead) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(LoyThemeColors.Primary)
                            .border(1.5.dp, MaterialTheme.colorScheme.surface, CircleShape),
                    )
                }
            }

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 中间：昵称（加粗）+ 关注时间。
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = follower.username,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (follower.timestamp > 0L) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = formatFullTime(follower.timestamp),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 右侧：「回关」主按钮 / 已互粉弱按钮（对齐 Flutter is_mutual 双态）。
            if (follower.isMutual) {
                Text(
                    text = stringResource(R.string.new_followers_mutual),
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                Button(
                    onClick = onFollowBack,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                    contentPadding = PaddingValues(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Sm,
                    ),
                ) {
                    Text(
                        text = stringResource(R.string.new_followers_follow_back),
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }
    }
}

/**
 * 分页 footer（可见时加载下一页）。
 */
@Composable
private fun FollowerListFooter(
    isLoading: Boolean,
    onLoadMore: () -> Unit,
) {
    LaunchedEffect(Unit) {
        if (!isLoading) onLoadMore()
    }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Md),
        contentAlignment = Alignment.Center,
    ) {
        if (isLoading) {
            CircularProgressIndicator(
                color = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
        } else {
            Text(
                text = stringResource(R.string.load_more),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 格式化时间（epoch millis → 统一 `yyyy年MM月dd日 HH:mm`）。 */
private fun formatFullTime(timestamp: Long): String = formatEpochMillisTime(timestamp)
