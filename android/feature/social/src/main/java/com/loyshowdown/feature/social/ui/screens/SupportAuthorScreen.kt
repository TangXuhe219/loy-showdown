package com.loyshowdown.feature.social.ui.screens

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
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
 * 1. 收款码 — 微信 / 支付宝两张收款码卡（扫码支持，当前为占位形态）
 * 2. 推荐给好友 — 系统分享
 *
 * 2026-10-26：移除「好评支持」与「赞助开发」两区块（无法接入快捷支付接口），
 * 预设金额 / 自定义金额 / 支付按钮一并下线；对应 SupportAuthorViewModel 已删除。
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

            // ── 支持方式一：收款码（对齐 Flutter support_author_page.dart / Web SupportAuthorPage）──
            SectionHeaderTitle(
                icon = Icons.Default.QrCode2,
                title = stringResource(R.string.support_qr_title),
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            QrCodeCard(
                emoji = "💬",
                title = stringResource(R.string.support_qr_wechat),
                placeholder = stringResource(R.string.support_qr_wechat_placeholder),
                testTag = "support_qr_wechat",
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            QrCodeCard(
                emoji = "👛",
                title = stringResource(R.string.support_qr_alipay),
                placeholder = stringResource(R.string.support_qr_alipay_placeholder),
                testTag = "support_qr_alipay",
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
 * 收款码卡（对齐 Flutter _QrCodeCard / Web QrCodeCard：
 * 标题行「emoji + 标题」居中 → 180×180 占位框（二维码图标 + 占位文案）。
 * 收款码图片就绪后，把占位框替换为 Image 即可，卡片结构不变。
 */
@Composable
private fun QrCodeCard(
    emoji: String,
    title: String,
    placeholder: String,
    testTag: String,
    modifier: Modifier = Modifier,
) {
    HarmonyCard(modifier = modifier.semantics { this.testTag = testTag }) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Lg),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                Text(text = emoji, fontSize = 22.sp, lineHeight = 22.sp)
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.SemiBold,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 收款码占位框（180×180，浅底 + 描边；占位文案居中）
            Box(
                modifier = Modifier
                    .size(180.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Lg))
                    .background(LoyThemeColors.SurfaceSecondary)
                    .border(
                        width = 1.dp,
                        color = MaterialTheme.colorScheme.outline.copy(alpha = 0.2f),
                        shape = RoundedCornerShape(Tokens.Radius.Lg),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        Icons.Default.QrCode2,
                        contentDescription = null,
                        tint = LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(48.dp),
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = placeholder,
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}
