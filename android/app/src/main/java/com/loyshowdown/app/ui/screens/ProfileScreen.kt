package com.loyshowdown.app.ui.screens

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForwardIos
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Campaign
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.CardGiftcard
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Feedback
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.HowToVote
import androidx.compose.material.icons.filled.Percent
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.ui.components.AuthorAvatar
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.viewmodel.ProfileViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.app.web.WebShellActivity

/**
 * 「我的」页 —— Tab 4（2026-09-30 方案C「强收纳」重排，拍板稿 design/profile_ia_decisions_20260930，
 * 与 Web ProfilePage 同构）。
 *
 * 结构：
 * - 用户信息卡：整卡点击 = 个人主页唯一入口（已登录）/ 登录（未登录）
 * - AI 高级助手横幅：保持用户卡正下方（D4 拍板=现状）
 * - 快捷统计 3 卡：对局记录 / 排行榜 / 胜率（D5 拍板=A，Android 补齐胜率对齐 Web 三卡）
 * - 高频直达 3 行（2026-09-30 用户拍板，迭代方案C）：公告 / 邀请有礼（红点随迁）/ 反馈
 *   （二次拍板：从关于页「移动」而来，关于页同名入口已整区移除）
 * - 通用入口 2 行（D1 拍板=C）：设置（外观/账号/战斗/隐私收纳进设置页）、
 *   关于与支持（关于页保留 Bug反馈/功能介绍/检查更新/支持作者/法律条款）
 * - 已删除的重复/收纳入口：个人主页行、邮箱行（→设置页账号安全区）、外观行
 *   （→设置页显示设置）、更多设置行、退出登录行（→设置页账号安全区，D3 拍板）
 *
 * ✅ L1-003 / L1-007 / L2-007
 */
@Composable
internal fun ProfileScreen(navController: NavController) {
    val viewModel: ProfileViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // ADR-296：进入「我的」页时刷新对局计数——打完一局返回后数字不滞后
    //（ViewModel 在底部导航保留，sessionFlow 不变化时不会自动重算）。
    LaunchedEffect(Unit) { viewModel.refreshBattleCount() }
    // 邀请码红点（P1-11，2026-09-16）：hasRedeemed==false 且未查看过邀请有礼页时亮；
    // 2026-09-30 起挂「邀请有礼」直达行（原「关于与支持」中转引导随直达入口取消）。
    // 页面主滚动状态（供右下角「回到顶部」浮球判定显隐）。
    val scrollState = rememberScrollState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_profile" },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(horizontal = Tokens.Spacing.Xl),
        ) {
            // ── 顶部标题行（无背景框，2026-08-22 用户要求 tab 根页不显示顶栏） ──
            Text(
                text = stringResource(R.string.profile_title),
                // B5（ADR-201 D1）：标题升 masthead 档。
                fontSize = Tokens.Text.H2Size,
                fontWeight = FontWeight.Bold,
                letterSpacing = Tokens.Text.LetterSpacing.Display,
                color = LoyThemeColors.TextPrimary,
                modifier = Modifier.padding(top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Sm),
            )

            // ── 1. 用户信息卡（对齐 Flutter _UserProfileHeader） ──
            ProfileHeaderCard(
                session = uiState.session,
                isRestoring = uiState.isRestoringSession,
                avatarUrl = uiState.avatarUrl,
                coins = uiState.coins,
                onLogin = { navController.navigate("login") },
                // 已登录点击头像卡跳个人主页（对齐 Flutter：登录态 _UserProfileHeader
                // onTap → UserProfilePage；原 Android 仅未登录可点，已登录点击无反应）。
                onProfileClick = { navController.navigate("user_profile") },
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 2. AI 高级助手横幅（对齐 Flutter _SubscriptionBanner） ──
            SubscriptionBanner()

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 3. 快捷统计（对齐 Flutter _StatCard：对局记录 / 排行榜 / 胜率） ──
            // 数值来源：
            // - 对局记录：ADR-293 统一口径（登录 = 云端 PVP 总数 + 本机非助手记录；未登录/失败 = 本机数）；
            // - 排行榜：我的排名 #N（GET /leaderboard/me，未上榜/未登录显示 --）；
            // - 胜率：同响应 LeaderboardEntry.winRate（2026-09-30 D5 拍板=A 补齐，对齐 Web 三卡）。
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                StatCard(
                    icon = Icons.Default.History,
                    value = "${uiState.battleCount}",
                    label = stringResource(R.string.profile_battle_history),
                    onClick = { navController.navigate("battle_list") },
                    modifier = Modifier.weight(1f),
                )
                StatCard(
                    icon = Icons.Default.EmojiEvents,
                    value = uiState.myRank?.let { "#$it" } ?: "--",
                    label = stringResource(R.string.profile_leaderboard),
                    onClick = { navController.navigate("leaderboard") },
                    modifier = Modifier.weight(1f),
                )
                StatCard(
                    icon = Icons.Default.Percent,
                    value = uiState.winRate ?: "--",
                    label = stringResource(R.string.profile_win_rate),
                    onClick = { navController.navigate("leaderboard") },
                    modifier = Modifier.weight(1f),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 4. 高频直达 3 行（对齐 Web ProfilePage：白卡 + 1px 分隔线分组）──
            com.loyshowdown.core.ui.components.LoyCard(
                modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Xl),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
            ) {
                ProfileSettingsEntry(
                    icon = Icons.Default.Campaign,
                    title = stringResource(R.string.about_announcements),
                    onClick = { navController.navigate("announcements") },
                )
                HorizontalDivider(color = LoyThemeColors.Divider, modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                ProfileSettingsEntry(
                    icon = Icons.Default.Feedback,
                    title = stringResource(R.string.about_feedback),
                    onClick = { navController.navigate("feedback") },
                )
                HorizontalDivider(color = LoyThemeColors.Divider, modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                // 社区提案唯一入口（B5 2026-10-28 自设置页移入，审计 §2.14「功能页不得塞设置」：
                // 该页此前全仓只有设置页一个入口，移除时同步移入「我的」保持可达）。
                ProfileSettingsEntry(
                    icon = Icons.Default.HowToVote,
                    title = stringResource(R.string.settings_community_proposals),
                    subtitle = stringResource(R.string.settings_proposal_desc),
                    onClick = { navController.navigate("community_proposals") },
                )
                HorizontalDivider(color = LoyThemeColors.Divider, modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                // 我提交的提案（B39 · 2026-11-04）：`MyProposalsScreen` 路由早已注册，但全仓
                // 没有任何 `navigate("my_proposals")` ⇒ 提案管理页用户不可达（B4-8 走查缺陷 D3）。
                // 与「社区提案」同组：提案域的两个直达行（去投票 / 看我的）。
                ProfileSettingsEntry(
                    icon = Icons.AutoMirrored.Filled.List,
                    title = stringResource(R.string.settings_my_proposals),
                    onClick = { navController.navigate("my_proposals") },
                )
                HorizontalDivider(color = LoyThemeColors.Divider, modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                // 加入社群（B10 · ADR-192：公告/提案/反馈同组直达行；页 = 服务端配置驱动的渠道卡）。
                ProfileSettingsEntry(
                    icon = Icons.Outlined.Groups,
                    title = stringResource(R.string.community_title),
                    onClick = { navController.navigate("community") },
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 5. 通用入口（分组卡片，同 Web ProfilePage）──
            com.loyshowdown.core.ui.components.LoyCard(
                modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Xl),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
            ) {
                ProfileSettingsEntry(
                    icon = Icons.Default.Settings,
                    title = stringResource(R.string.settings),
                    subtitle = stringResource(R.string.profile_settings_entry_desc),
                    onClick = { navController.navigate("settings") },
                )
                HorizontalDivider(color = LoyThemeColors.Divider, modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                // 第二屏（盒子，ADR-426）：设置页路由在部分构建里不可达（实测设置页内容与
                // SettingsScreen 不一致），这里在「我的」页给一个**确定可达**的入口。
                ProfileSettingsEntry(
                    icon = Icons.Default.Cast,
                    title = "第二屏（盒子）",
                    subtitle = "对战时把面板推到盒子，用浏览器查看",
                    onClick = { navController.navigate("box_second_screen") },
                )
                HorizontalDivider(color = LoyThemeColors.Divider, modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg))
                ProfileSettingsEntry(
                    icon = Icons.Default.Info,
                    title = stringResource(R.string.profile_about_support),
                    subtitle = stringResource(R.string.profile_about_support_desc),
                    onClick = { navController.navigate("about") },
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }
}

/** 用户信息卡（对齐 Flutter _UserProfileHeader：64dp 圆形头像 + 标题 + 副标题 + chevron）。 */
@Composable
private fun ProfileHeaderCard(
    session: AuthRepository.Session?,
    isRestoring: Boolean,
    avatarUrl: String,
    coins: Int?,
    onLogin: () -> Unit,
    onProfileClick: () -> Unit,
) {
    val title = if (session != null) {
        session.account.username
    } else {
        if (isRestoring) stringResource(R.string.profile_validating) else stringResource(R.string.profile_click_login)
    }
    // 2026-11-22 用户口径（对齐 Web ProfilePage）：用户名下方只呈现洛奕币余额，
    // 不再显示 ID / 评分；未登录时保留登录引导文案。
    val subtitle = if (session != null) {
        ""
    } else {
        if (isRestoring) "" else stringResource(R.string.profile_login_desc)
    }
    Surface(
        // 点击行为分流（对齐 Flutter _UserProfileHeader onTap）：
        // - 已登录 → 跳个人主页（user_profile）
        // - 未登录 → 跳登录页
        onClick = {
            when {
                session != null && !isRestoring -> onProfileClick()
                session == null && !isRestoring -> onLogin()
            }
        },
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            // 2026-11-03 B4-8 像素级对齐：头像卡内边距对齐 Web ProfilePage `padding: spacing.lg`(16)
            // （原为 Spacing.Xl 20，卡片显得更空）。
            modifier = Modifier.padding(Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 头像：64dp 圆形。已登录优先展示网络头像（Coil），缺失时
            // AuthorAvatar 兜底主色淡底 + 首字母（对齐 Flutter CircleAvatar
            // avatarUrl → 首字母降级）；未登录显示 Person 图标占位。
            if (session != null) {
                AuthorAvatar(
                    avatarUrl = avatarUrl,
                    name = session.account.username,
                    size = 64.dp,
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Primary.copy(alpha = 0.15f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Default.Person,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(32.dp),
                    )
                }
            }
            Spacer(Modifier.width(Tokens.Spacing.Lg))
            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.Start,
            ) {
                Text(
                    text = title,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                )
                if (subtitle.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = subtitle,
                        fontSize = Tokens.Text.CaptionSize,
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                // 洛奕币余额（对齐 Flutter _UserProfileHeader coins 行：
                // profile 未加载成功时为 null 不显示）。
                // ADR-422：余额由服务端 /social/profiles/me 下发；点击进 /coins 明细页（薄壳 web 页，
                // 内容页单源——Android 不另写一份明细 UI，ADR-385 §6.8）。
                if (session != null && coins != null) {
                    val context = LocalContext.current
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Row(
                        modifier = Modifier.clickable {
                            context.startActivity(
                                WebShellActivity.createBundledIntent(context, "/coins"),
                            )
                        },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.profile_coins, coins),
                            fontSize = Tokens.Text.CaptionSize,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowForwardIos,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(12.dp),
                        )
                    }
                }
            }
            if (session == null) {
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Button(
                    onClick = onLogin,
                    shape = RoundedCornerShape(Tokens.Radius.Full),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                ) {
                    Text(stringResource(R.string.profile_login))
                }
            } else {
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Icon(
                    Icons.AutoMirrored.Filled.ArrowForwardIos,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

/** AI 高级助手横幅（对齐 Flutter _SubscriptionBanner：品牌色纯色横幅）。 */
@Composable
private fun SubscriptionBanner() {
    val context = LocalContext.current
    Surface(
        onClick = {
            Toast.makeText(context, context.getString(R.string.profile_ai_banner_toast), Toast.LENGTH_SHORT).show()
        },
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = LoyThemeColors.Primary,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Filled.AutoAwesome,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier.size(22.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.profile_ai_banner_title),
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = Color.White,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = stringResource(R.string.profile_analytics_desc),
                    fontSize = Tokens.Text.CaptionSize,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                    color = Color.White.copy(alpha = 0.8f),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // "敬请期待"胶囊：半透明白底。
            Text(
                text = stringResource(R.string.coming_soon),
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.W600,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                color = Color.White,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(Color.White.copy(alpha = 0.2f))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
            )
        }
    }
}

/** 快捷统计卡（对齐 Flutter _StatCard：icon + value + label）。 */
@Composable
private fun StatCard(
    icon: ImageVector,
    value: String,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        onClick = onClick,
        modifier = modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        // 2026-10-27（ADR-201 D1）：统计卡改描边优先（Web ProfilePage radius 18 + 1px border）。
        border = androidx.compose.foundation.BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Lg),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = value,
                fontSize = Tokens.Text.H3Size,
                fontWeight = FontWeight.Bold,
                letterSpacing = Tokens.Text.LetterSpacing.Display,
                color = LoyThemeColors.Primary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = label,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

/** 设置项条目（对齐 Flutter _SettingsEntry：ListTile 平铺，无卡片边框；subtitle 可省——高频直达行单行紧凑）。 */
@Composable
private fun ProfileSettingsEntry(
    icon: ImageVector,
    title: String,
    subtitle: String = "",
    onClick: () -> Unit,
    showDot: Boolean = false,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(modifier = Modifier.size(24.dp), contentAlignment = Alignment.Center) {
            Icon(
                icon,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(18.dp),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Md))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                fontSize = Tokens.Text.BodySize,
                fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotEmpty()) {
                Text(
                    text = subtitle,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // trailing 箭头 + 可选红点叠加（对齐 Flutter Badge(isLabelVisible: showDot)
        // 包裹 chevron_right 的形态：红点位于箭头上方）。
        Box {
            Icon(
                Icons.AutoMirrored.Filled.ArrowForwardIos,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(14.dp),
            )
            if (showDot) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Error),
                )
            }
        }
    }
}

