package com.loyshowdown.feature.social.ui.screens

import androidx.compose.foundation.background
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
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContactPage
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoySearchField
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.social.R
import com.loyshowdown.feature.social.viewmodel.SocialViewModel
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow

private val ContactListTopInset = 120.dp // 布局常量：联系人页顶部大内嵌

/**
 * 联系人/通讯录页（对齐 Flutter contacts_page）。
 *
 * 2026-08-23 接通真实服务端：
 * - 数据源：GET /social/profiles/{我的账号ID}/following（真实数据 + 分页 + 下拉刷新 + footer）
 * - 真实头像：avatar_url 存在时用 AsyncImage 渲染，否则首字占位
 * - 点击私信：POST /social/messages 创建/获取会话 → 跳转 Chat（带 peer 昵称/头像）
 * - 未登录引导：展示「去登录」按钮
 *
 * 视觉保持 2026-08-22 复刻 Flutter ContactsPage 的既有实现（搜索/卡片/空态）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-010（LazyColumn 惰性构建）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactsScreen(
    navController: NavController,
    viewModel: SocialViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 联系人列表滚动源（供回到顶部浮球复用）
    val listState = rememberLazyListState()

    LaunchedEffect(Unit) {
        viewModel.loadContacts()
    }

    // 搜索栏展开状态（对齐 Flutter _ContactsPageState._isSearching）。
    var isSearching by rememberSaveable { mutableStateOf(false) }

    // 按搜索词本地过滤（保留既有搜索功能；统一搜索核心 ADR-121：字段=用户名，空查询返回原列表）。
    val filteredContacts = remember(uiState.contacts, uiState.searchQuery) {
        // 统一搜索核心（ADR-121）：字段=用户名，口径与全应用一致
        SearchCore.filter(uiState.contacts, uiState.searchQuery) { listOf(it.username) }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_contacts" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_contacts" },
                title = { Text(stringResource(R.string.contacts_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "返回",
                        )
                    }
                },
                // 搜索/取消按钮（对齐 Flutter AppBar actions：search ↔ close toggle）。
                actions = {
                    IconButton(
                        onClick = {
                            isSearching = !isSearching
                            if (!isSearching) viewModel.setSearchQuery("")
                        },
                    ) {
                        Icon(
                            if (isSearching) Icons.Outlined.Close else Icons.Outlined.Search,
                            contentDescription = if (isSearching) "取消搜索" else "搜索",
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
            // 可折叠搜索栏（对齐 Flutter _buildSearchBar）。
            if (isSearching) {
                ContactSearchBar(
                    query = uiState.searchQuery,
                    onQueryChange = viewModel::setSearchQuery,
                )
            }

            when {
                // 未登录引导。
                uiState.error == "请先登录" -> ContactsLoginGuide(
                    onLogin = { navController.navigate("login") },
                    modifier = Modifier.fillMaxSize(),
                )

                // 加载中（首屏）。
                uiState.contacts.isEmpty() && uiState.isLoading -> Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) { SkeletonListRows(modifier = Modifier.fillMaxSize()) }

                // 空状态（搜索无结果 / 暂无关注）。
                filteredContacts.isEmpty() -> ContactEmptyState(
                    isSearching = isSearching && uiState.searchQuery.isNotBlank(),
                    modifier = Modifier.fillMaxSize(),
                )

                else -> PullToRefreshBox(
                    isRefreshing = uiState.isRefreshing,
                    onRefresh = { viewModel.loadContacts(refresh = true) },
                    modifier = Modifier.fillMaxSize(),
                ) {
                    LazyColumn(
                        state = listState,
                        contentPadding = PaddingValues(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Xxl),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(filteredContacts, key = { it.id }) { contact ->
                            ContactItem(
                                contact = contact,
                                onMessageClick = {
                                    // POST /social/messages 创建/获取会话 → 跳转 Chat。
                                    // P3-5：startConversation 已下沉 SocialViewModel（委托 MessageRepository）。
                                    viewModel.startConversation(contact.id) { conversationId ->
                                        navController.navigate(
                                            "chat/$conversationId?peerName=${android.net.Uri.encode(contact.username)}" +
                                                "&peerAvatar=${android.net.Uri.encode(contact.avatarUrl.orEmpty())}",
                                        )
                                    }
                                },
                            )
                        }
                        // 分页 footer（通讯录可能超过一页）。
                        if (uiState.hasMoreContacts) {
                            item(key = "contacts_footer") {
                                ContactsListFooter(
                                    isLoading = uiState.isLoadingMore,
                                    onLoadMore = viewModel::loadMoreContacts,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * 搜索栏（对齐 Flutter _buildSearchBar）。
 */
@Composable
private fun ContactSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
) {
    // 搜索框收编（B54 W1）：裸 OutlinedTextField（56dp + 自拼图标/清除 + Ctrl 圆角）
    // → 基座 LoySearchField（40dp / pill / 令牌描边 / 内置清除）。
    LoySearchField(
        value = query,
        onValueChange = onQueryChange,
        hint = stringResource(R.string.contacts_search_placeholder),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    )
}

/**
 * 联系人卡片（对齐 Flutter _ContactCard）。
 *
 * HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影，无 M3 elevation。
 * 头像：avatar_url 真实头像（AsyncImage）/ 首字占位；右侧私信图标。
 */
@Composable
private fun ContactItem(
    contact: SocialViewModel.ContactUi,
    onMessageClick: () -> Unit,
) {
    Surface(
        onClick = onMessageClick,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 圆形头像（40dp：avatar_url 真实头像 / 首字占位）。
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(LoyThemeColors.PrimarySoft),
                contentAlignment = Alignment.Center,
            ) {
                // ADR-049：通讯录头像为关注列表真实回填值，经共享解析器兼容 data URL。
                val avatarModel = rememberAvatarImageModel(contact.avatarUrl)
                if (avatarModel != null) {
                    AsyncImage(
                        model = avatarModel,
                        contentDescription = null,
                        modifier = Modifier.size(40.dp).clip(CircleShape),
                    )
                } else {
                    Text(
                        text = contact.username.take(1).ifEmpty { "?" },
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.Primary,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            Spacer(Modifier.width(Tokens.Spacing.Md))

            // 用户名 + 关注时间。
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = contact.username,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (contact.followedAt.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = "关注于 ${formatFollowedAt(contact.followedAt)}",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            Spacer(Modifier.width(Tokens.Spacing.Sm))

            // 私信图标（对齐 Flutter chat_bubble_outline_rounded 20dp 弱灰）。
            Icon(
                Icons.Outlined.ChatBubbleOutline,
                contentDescription = "发起私信",
                modifier = Modifier.size(20.dp),
                tint = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/**
 * 未登录引导。
 */
@Composable
private fun ContactsLoginGuide(
    onLogin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(top = ContactListTopInset),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            Icons.Outlined.ContactPage,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = LoyThemeColors.TextTertiary.copy(alpha = 0.6f),
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Text(
            text = stringResource(R.string.contacts_login_title),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xl))
        Button(
            onClick = onLogin,
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
        ) {
            Text(stringResource(R.string.feedback_go_login))
        }
    }
}

/**
 * 空状态（对齐 Flutter _EmptyState / _SearchEmptyState）。
 */
@Composable
private fun ContactEmptyState(
    isSearching: Boolean,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(top = ContactListTopInset),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            if (isSearching) Icons.Outlined.SearchOff else Icons.Outlined.ContactPage,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = LoyThemeColors.TextTertiary.copy(alpha = 0.6f),
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Text(
            text = stringResource(if (isSearching) R.string.contacts_search_empty else R.string.contacts_no_following),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextSecondary,
        )
    }
}

/**
 * 通讯录分页 footer（可见时加载下一页）。
 */
@Composable
private fun ContactsListFooter(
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

// ── 时间格式化（对齐 Flutter contacts_page _formatTime）──────────────────────────────

/**
 * 格式化关注时间（ISO 8601 → 「YYYY-MM-DD」，对齐 Flutter _formatTime）。
 * 解析失败时原样返回，避免崩溃。
 */
private fun formatFollowedAt(iso: String): String {
    return try {
        val date = java.time.OffsetDateTime.parse(iso).toLocalDate()
        val m = date.monthValue.toString().padStart(2, '0')
        val d = date.dayOfMonth.toString().padStart(2, '0')
        "${date.year}-$m-$d"
    } catch (_: Exception) {
        iso
    }
}
