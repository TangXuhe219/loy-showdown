package com.loyshowdown.app.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Headphones
import androidx.compose.material.icons.filled.QuestionAnswer
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.CommunityLinksViewModel
import com.loyshowdown.core.data.repository.CommunityChannel
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 社群页（B10 · ADR-192 · C 类新架构原创）。
 *
 * 实际实现效果：
 * - 渠道卡片 = 头部（社群图标 + 标题/描述）+ 有 qr_url 显二维码（服务端归一化的纯净白底码，
 *   长按可识别）+ 有 join_url 显「点击加群」外链（Intent 跳浏览器）；两者都有则同时呈现；
 * - title/description 为 null 时按渠道 id 兜底本地化文案（服务端自定义值优先）；
 * - icon_url 加载失败回退内置渠道图标（视觉降级非数据伪造，与 Web ChannelAvatar 同口径）；
 * - 三态齐全：加载骨架 / 失败+重试 / 空态（enabled 渠道为 0 = 运营未开放）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（数据经 VM + Repository）/ L1-007（令牌消费）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommunityScreen(
    navController: NavController,
    viewModel: CommunityLinksViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text(stringResource(R.string.community_title)) },
                navigationIcon = {
                    androidx.compose.material3.IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
            )
        },
    ) { padding ->
        val context = LocalContext.current
        when {
            uiState.isLoading -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .padding(Tokens.Spacing.Xl),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                // 渠道卡骨架（B1 口径：结构化骨架替代裸转圈；4 条 = 服务端受控词表上限）。
                repeat(4) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(96.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Md))
                            .background(LoyThemeColors.SurfaceSecondary),
                    )
                }
            }

            uiState.error != null -> EmptyState(
                icon = Icons.Outlined.Groups,
                title = stringResource(R.string.community_load_failed),
                subtitle = uiState.error,
                actionLabel = stringResource(R.string.community_retry),
                onAction = viewModel::load,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            uiState.channels.isEmpty() -> EmptyState(
                icon = Icons.Outlined.Groups,
                title = stringResource(R.string.community_empty),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            else -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = Tokens.Spacing.Xl, vertical = Tokens.Spacing.Lg),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                uiState.channels.forEach { channel ->
                    CommunityChannelCard(
                        channel = channel,
                        onJoin = { url ->
                            runCatching {
                                context.startActivity(
                                    Intent(Intent.ACTION_VIEW, Uri.parse(url)),
                                )
                            }
                        },
                    )
                }
            }
        }
    }
}

/** 渠道 id → 内置图标（未知 id 回退通用群组图标，与 Web channelIcon 同口径）。 */
private fun channelIcon(id: String): ImageVector = when (id) {
    "qq" -> Icons.Default.QuestionAnswer
    "wechat" -> Icons.Default.QrCode2
    "telegram" -> Icons.Default.Send
    "discord" -> Icons.Default.Headphones
    else -> Icons.Outlined.Groups
}

/** 渠道 id → 兜底标题/描述资源（服务端 title/description null 时用；未知 id 用原名）。 */
@Composable
private fun channelFallbackTexts(id: String): Pair<String, String> = when (id) {
    "qq" -> stringResource(R.string.community_channel_qq) to
        stringResource(R.string.community_channel_qq_desc)
    "wechat" -> stringResource(R.string.community_channel_wechat) to
        stringResource(R.string.community_channel_wechat_desc)
    "telegram" -> stringResource(R.string.community_channel_telegram) to
        stringResource(R.string.community_channel_telegram_desc)
    "discord" -> stringResource(R.string.community_channel_discord) to
        stringResource(R.string.community_channel_discord_desc)
    else -> id to ""
}

@Composable
private fun CommunityChannelCard(
    channel: CommunityChannel,
    onJoin: (String) -> Unit,
) {
    val (fallbackTitle, fallbackDesc) = channelFallbackTexts(channel.id)
    val title = channel.title?.takeIf { it.isNotBlank() } ?: fallbackTitle
    val description = channel.description?.takeIf { it.isNotBlank() } ?: fallbackDesc
    val joinUrl = channel.joinUrl?.takeIf { it.isNotBlank() }
    val qrUrl = channel.resolvedQrUrl

    LoyCard(modifier = Modifier.fillMaxWidth()) {
        // 头部：图标 + 标题/描述
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(channel = channel)
            Spacer(Modifier.size(Tokens.Spacing.Md))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (description.isNotBlank()) {
                    Text(
                        text = description,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            joinUrl?.let { url ->
                OutlinedButton(onClick = { onJoin(url) }) {
                    Text(
                        text = stringResource(R.string.community_join_link),
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
        }

        // 二维码（服务端归一化后的纯净白底码；长按用系统相册/微信识别，这里只呈现）。
        if (qrUrl != null) {
            Spacer(Modifier.size(Tokens.Spacing.Md))
            HorizontalDivider(color = LoyThemeColors.Divider)
            Spacer(Modifier.size(Tokens.Spacing.Md))
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                SubcomposeAsyncImage(
                    model = qrUrl,
                    contentDescription = stringResource(R.string.community_qr_hint),
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .size(180.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(androidx.compose.ui.graphics.Color.White),
                    loading = {
                        Box(
                            modifier = Modifier.size(180.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            androidx.compose.material3.CircularProgressIndicator(
                                strokeWidth = 2.dp,
                            )
                        }
                    },
                    error = {
                        // 码加载失败 = 图片能力降级，呈现提示不冒充（L1-019）。
                        Text(
                            text = stringResource(R.string.community_qr_unavailable),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                    },
                )
                Spacer(Modifier.size(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.community_qr_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/**
 * 渠道头像：服务端 icon_url 优先（白底容器防透明 PNG 花底），加载失败/未配置回退内置图标。
 */
@Composable
private fun ChannelAvatar(channel: CommunityChannel) {
    val icon = channelIcon(channel.id)
    val iconUrl = channel.resolvedIconUrl
    if (iconUrl != null) {
        SubcomposeAsyncImage(
            model = iconUrl,
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .size(44.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(androidx.compose.ui.graphics.Color.White),
            loading = { BuiltInIcon(icon) },
            error = { BuiltInIcon(icon) },
        )
    } else {
        BuiltInIcon(icon)
    }
}

@Composable
private fun BuiltInIcon(icon: ImageVector) {
    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.PrimarySoft),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = LoyThemeColors.Primary)
    }
}
