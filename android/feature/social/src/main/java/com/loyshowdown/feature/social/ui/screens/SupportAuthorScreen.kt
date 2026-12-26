package com.loyshowdown.feature.social.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.SectionHeaderTitle
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.R

/**
 * 支持作者页。
 *
 * 提供两种支持方式：
 * 1. 支持方式一 — **网页版捐赠页链接**（2026-12-26 起）：点击在系统浏览器打开
 *    `https://loyshowdown.com/app/support-author`，微信 / 支付宝收款码只维护在该页
 *    （与 Web SupportAuthorPage 桌面壳形态同口径：收款码单点在网页，客户端只放链接）
 * 2. 推荐给好友 — 系统分享
 *
 * 2026-10-26：移除「好评支持」与「赞助开发」两区块（无法接入快捷支付接口），
 * 预设金额 / 自定义金额 / 支付按钮一并下线；对应 SupportAuthorViewModel 已删除。
 * 2026-10-26 起收款码为占位框；2026-12-26 按用户口径改为只放网页捐赠页链接
 * （占位卡与 support_qr_* 文案一并下线）。
 *
 * 视觉对齐（2026-08-22，对齐 Flutter support_author_page.dart / 项目复刻规范）：
 * - 所有卡片改为 HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 + 0 elevation）
 * - 分区标题用 SectionHeaderTitle（icon 18dp 品牌色 + titleMedium Bold letterSpacing(-0.15).sp）
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SupportAuthorScreen(
    navController: NavController,
) {
    val context = LocalContext.current

    // 页面内容滚动源（供回到顶部浮球复用）
    val scrollState = rememberScrollState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_support_author" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_support_author" },
                title = { Text(stringResource(R.string.support_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState),
        ) {
            // ── 应用/作者信息（HarmonyUtilityCard 模式）──
            Spacer(Modifier.height(Tokens.Spacing.Lg))

            HarmonyCard(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Lg),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    // 应用图标占位
                    Surface(
                        shape = RoundedCornerShape(Tokens.Radius.Lg),
                        color = LoyThemeColors.PrimarySoft,
                        modifier = Modifier.size(72.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                Icons.Default.Favorite,
                                contentDescription = null,
                                tint = LoyThemeColors.Primary,
                                modifier = Modifier.size(36.dp),
                            )
                        }
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Md))

                    // 应用名称
                    Text(
                        text = stringResource(R.string.support_app_name),
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center,
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    // 开发者信息
                    Text(
                        text = stringResource(R.string.support_developer_info),
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                        textAlign = TextAlign.Center,
                    )

                    Text(
                        text = stringResource(R.string.support_thanks_subtitle),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 支持方式一：网页版捐赠页链接（2026-12-26 起；收款码单点维护在网页）──
            SectionHeaderTitle(
                icon = Icons.Default.OpenInNew,
                title = stringResource(R.string.support_web_donation_title),
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            WebDonationLinkCard(
                heading = stringResource(R.string.support_web_donation_heading),
                desc = stringResource(R.string.support_web_donation_desc),
                openLabel = stringResource(R.string.support_web_donation_open),
                url = ServerConfig.WEB_DONATION_PAGE,
                onClick = {
                    // 系统浏览器打开网页捐赠页（收款码在该页；http(s) 常量来自 ServerConfig）
                    context.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(ServerConfig.WEB_DONATION_PAGE)),
                    )
                },
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
            )

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 支持方式二：推荐给好友 ──
            SectionHeaderTitle(
                icon = Icons.Default.Share,
                title = stringResource(R.string.support_share_title),
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            HarmonyCard(
                onClick = {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(
                        Intent.EXTRA_TEXT,
                        context.getString(R.string.support_share_intent_text)
                    )
                    }
                    context.startActivity(Intent.createChooser(shareIntent, context.getString(R.string.support_share_chooser)))
                },
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Lg),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.Default.Share,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(28.dp),
                    )

                    Spacer(Modifier.width(Tokens.Spacing.Md))

                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.support_share_heading),
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            text = stringResource(R.string.support_share_desc),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }

                    Icon(
                        Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = stringResource(R.string.support_share_arrow),
                        tint = LoyThemeColors.TextTertiary,
                        modifier = Modifier
                            .size(18.dp)
                            .graphicsLayer { rotationZ = 180f },
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 致谢（强调卡：PrimarySoft 底 + 0 elevation，保持既有语义）──
            Surface(
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                color = LoyThemeColors.PrimarySoft,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Lg),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        Icons.Default.Favorite,
                        contentDescription = null,
                        tint = LoyThemeColors.Error,
                        modifier = Modifier.size(24.dp),
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    Text(
                        text = stringResource(R.string.support_thanks_title),
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                        textAlign = TextAlign.Center,
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Xs))

                    Text(
                        text = stringResource(R.string.support_thanks_desc),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                        textAlign = TextAlign.Center,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }
}

/**
 * 通用卡片（B5 卡壳收敛 · 2026-10-28）：委托 LoyCard（描边 + 令牌卡影 +
 * 可点击时按压缩放 0.96，Web 主力卡形态）；内容自带内边距，卡壳不另加
 * （contentPadding = 0 保持原布局）。
 */
@Composable
private fun HarmonyCard(
    onClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    LoyCard(
        modifier = modifier.fillMaxWidth(),
        onClick = onClick,
        contentPadding = PaddingValues(0.dp),
        content = content,
    )
}

/**
 * 「网页版捐赠页」链接卡（2026-12-26，替代原收款码占位卡）：
 * 标题 + 说明 + URL 原样展示 + 右侧「打开页面 →」；点击整卡经 ACTION_VIEW
 * 在系统浏览器打开网页捐赠页（微信 / 支付宝收款码只在该页维护）。
 */
@Composable
private fun WebDonationLinkCard(
    heading: String,
    desc: String,
    openLabel: String,
    url: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    HarmonyCard(
        onClick = onClick,
        modifier = modifier.semantics { this.testTag = "support_web_donation_link" },
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Default.Favorite,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(28.dp),
            )

            Spacer(Modifier.width(Tokens.Spacing.Md))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = heading,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Medium,
                )
                Text(
                    text = desc,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
                // URL 原样展示：可复制 / 手动打开（外链被拦时的退路）
                Text(
                    text = url,
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                )
            }

            Spacer(Modifier.width(Tokens.Spacing.Sm))

            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = openLabel,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                )
                Icon(
                    Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier
                        .size(18.dp)
                        .graphicsLayer { rotationZ = 180f },
                )
            }
        }
    }
}
