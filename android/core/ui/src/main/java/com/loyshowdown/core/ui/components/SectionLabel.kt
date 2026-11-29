package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 章节标题（对齐 Web `HomePage.PanelLabel`，tokens.json `sectionLabel` 单一真相源）。
 *
 * 视觉规范（两端同源，2026-11-03 B4-8 像素级对齐批收为令牌）：
 * - 顶部分隔粗线 `sectionLabel.topBorderWidth`（1.5dp）× `colors.dividerStrong`（黑/白 20%）
 * - 线到标题的上内距 `sectionLabel.paddingTop`（16dp）
 * - 标题 `sectionLabel.fontSize`（22sp）/ `fontWeight`（600）/ `letterSpacing`（-0.3sp）
 *
 * 此前 Web 在页面内写死这五个数值、Android 各页自己拼 `Tokens.Text.H2Size`+`Bold`，
 * 导致同一「章节标题」两端字号/字重/分隔线全不一致（L1-007 / L1-016 反面案例）。
 *
 * @param text 章节标题
 * @param trailing 标题行右侧附加内容（如「查看全部」入口），可选
 */
@Composable
fun SectionLabel(
    text: String,
    modifier: Modifier = Modifier,
    trailing: @Composable (RowScope.() -> Unit)? = null,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        // 顶部分隔粗线（Web borderTop 1.5px solid borderStrong）
        Spacer(
            modifier = Modifier
                .fillMaxWidth()
                .height(Tokens.SectionLabel.TopBorderWidth)
                .background(LoyThemeColors.DividerStrong),
        )
        Spacer(Modifier.height(Tokens.SectionLabel.PaddingTop))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Start,
        ) {
            Text(
                text = text,
                fontSize = Tokens.SectionLabel.FontSize,
                fontWeight = FontWeight(Tokens.SectionLabel.FontWeight),
                letterSpacing = Tokens.SectionLabel.LetterSpacing,
                color = LoyThemeColors.TextPrimary,
            )
            if (trailing != null) {
                Spacer(Modifier.weight(1f))
                trailing()
            }
        }
    }
}
