package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 一级页面壳（B4 UI 基座 · 2026-10-27 · ADR-201 D1）。
 *
 * 补齐 Web 有而 Android 缺的「页面层」：暖白页面底（Background，与卡片 Surface 分层）
 * + 品牌标题区（大标题 + 可选副标题 + 右侧动作）+ 1dp 分区线 + 内容区。
 * 四个一级 Tab（Showdown/工具/队伍/我的）接此壳后不再是「一行 20sp 标题 + 列表堆叠」。
 *
 * 注意：背景水印/内容列宽（Web 1120 列）为桌面形态，移动端暂不引入（B5 按页评估）。
 *
 * @param title 页面大标题（headlineSmall 档加粗，对齐 Web masthead 层级）
 * @param subtitle 副标题（bodySmall 档弱灰；null = 不显示）
 * @param subtitleMaxLines 副标题最大行数（默认 1；长说明文案传 2，避免窄屏被省略号截断）
 * @param actions 标题行右侧动作槽（图标按钮等）
 * @param content 页面内容（自带纵向滚动由调用方决定）
 */
@Composable
fun LoyPageScaffold(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    subtitleMaxLines: Int = 1,
    actions: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .background(LoyThemeColors.Background),
    ) {
        // ── 品牌标题区（对齐 Web HomePage masthead：大标题 + 副标题 + 右侧动作）──
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(
                    start = Tokens.Spacing.Xl,
                    end = Tokens.Spacing.Lg,
                    top = Tokens.Spacing.Xl,
                    bottom = Tokens.Spacing.Lg,
                ),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = subtitleMaxLines,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            actions()
        }
        // ── 分区线（对齐 Web 标题下 1.5px borderStrong 分区线）──
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Xl)
                .height(1.dp)
                .background(LoyThemeColors.DividerStrong),
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // ── 内容区 ──
        content()
    }
}
