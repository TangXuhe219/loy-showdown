package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 标签/状态药丸（B54 W0 · ADR-342）—— 对齐 Web `shared-ui/TagEditor` 的 chip。
 *
 * 为什么不用 M3 `AssistChip`/`SuggestionChip`：M3 chip 高度 32dp、字号 14sp、内距不可改，
 * 与 Web 的 24dp/12sp 药丸是两种形态；且页面各自传色已分叉（见审查意见 §三 行 18：
 * Android 标签曾是「灰底 + # 前缀 + 4dp 圆角」）。
 *
 * 两种用法：
 * - 标签展示（默认 [selected] = true）：`PrimarySoft` 底 + 主色 600 字，替代旧「灰底」标签；
 * - 中性角标（`selected = false`）：`SurfaceSecondary` 底 + 次要字，用于「未选中/弱信息」；
 * - 可点（[onClick] 非空）：命中区扩到 ≥48dp（[minimumInteractiveComponentSize]），视觉尺寸不变。
 *
 * @param text 文案（单行，超长省略）
 * @param modifier 布局修饰符
 * @param selected true = 主色淡底药丸（标签主形态）；false = 中性药丸
 * @param onClick 点击回调（非空 = 可点药丸）
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007/008（取 Tokens / LoyThemeColors）、L1-016（规格单点）
 */
@Composable
fun LoyChip(
    text: String,
    modifier: Modifier = Modifier,
    selected: Boolean = true,
    onClick: (() -> Unit)? = null,
) {
    val shape = RoundedCornerShape(Tokens.Radius.Full)
    val container = if (selected) LoyThemeColors.PrimarySoft else LoyThemeColors.SurfaceSecondary
    val content = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary
    val clickModifier = if (onClick != null) {
        modifier
            .minimumInteractiveComponentSize()
            .clickable(onClick = onClick)
    } else {
        modifier
    }

    Surface(
        shape = shape,
        color = container,
        // 中性药丸补一条 hairline 描边，避免与同色卡片底融为一体（主色药丸本身有色差，不加）
        border = if (selected) null else BorderStroke(Tokens.Spacing.Hairline, LoyThemeColors.Divider),
        modifier = clickModifier,
    ) {
        Text(
            text = text,
            fontSize = LoyControlSpecs.ChipFontSize,
            lineHeight = (LoyControlSpecs.ChipFontSize.value * LoyControlSpecs.ChipLineHeight).sp,
            fontWeight = FontWeight(
                if (selected) LoyControlSpecs.ChipSelectedWeight else LoyControlSpecs.ChipDefaultWeight,
            ),
            color = content,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(
                horizontal = LoyControlSpecs.ChipPaddingH,
                vertical = LoyControlSpecs.ChipPaddingV,
            ),
        )
    }
}
