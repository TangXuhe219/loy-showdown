package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 筛选药丸（对齐 Web 队伍页 `已分享/全部` 切换：999 圆角、`primarySoft` 选中底、
 * `primary` 描边、12sp/600）。
 *
 * 为什么不用 M3 `FilterChip`：默认 32dp 高、8dp 圆角、选中态无描边，与 Web 的
 * 26dp 药丸是两种形态；页面各自传色还会分叉（ADR-201 D1 / ADR-278 D5）。
 *
 * @param text 文案
 * @param selected 选中态（选中 = 主色淡底 + 主色描边 + 主色 600 字）
 * @param onClick 点击回调（单选切换由调用方决定语义）
 * @param leading 前置槽（如主题包色点；有内容时自动补 8dp 间距）
 *
 * ✅ 符合 L1-007（令牌取色/尺寸）、L2-011（单一实现）
 */
@Composable
fun LoyFilterPill(
    text: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Full),
        color = if (selected) LoyThemeColors.PrimarySoft else LoyThemeColors.Surface,
        border = BorderStroke(
            width = Tokens.Spacing.Hairline,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
        modifier = modifier
            .minimumInteractiveComponentSize()
            .clickable(onClick = onClick),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(
                horizontal = LoyControlSpecs.ChipPaddingH,
                vertical = LoyControlSpecs.ChipPaddingV,
            ),
        ) {
            if (leading != null) {
                leading()
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            Text(
                text = text,
                fontSize = LoyControlSpecs.ChipFontSize,
                lineHeight = (LoyControlSpecs.ChipFontSize.value * LoyControlSpecs.ChipLineHeight).sp,
                fontWeight = if (selected) FontWeight(LoyControlSpecs.ChipSelectedWeight) else FontWeight.Normal,
                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
