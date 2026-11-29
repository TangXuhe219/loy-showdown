package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 实体类型标签（小字号灰底胶囊，对齐 Flutter `_TypeLabel`）。
 *
 * 用途：卡片左上角标注实体种类（如「精灵」「技能」「术语」），
 * 与 [TypeIcon]（属性图标）语义不同——本组件仅承载**实体类别文字**，
 * 不涉及属性色，不参与数据可视化。
 *
 * 实际实现效果（对齐 Flutter `_TypeLabel` @term_glossary_detail_page.dart L1075-1101）：
 * - 背景：LoyThemeColors.TextTertiary 12% 透明度灰底（非分组色）
 * - 圆角：Tokens.Radius.Sm（4dp）
 * - 内边距：水平 6dp / 垂直 1dp
 * - 文本：10sp、字重 W600、字距 -0.1、颜色 TextSecondary
 *
 * 抽取来源（2026-09-14）：原 `ToolsHubScreen.TypeTag` 私有实现与本组件完全一致，
 * 另 Flutter `_RelatedPetCard` / `_RelatedSkillCard` 亦使用同一 `_TypeLabel`；
 * 为避免跨文件重复实现（L2-011），统一收敛到本组件。
 *
 * 使用方式：
 * ```kotlin
 * TypeLabel(label = "精灵")
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-009 / L2-011（公共组件复用，禁止复制粘贴）
 */
@Composable
fun TypeLabel(
    label: String,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.TextTertiary.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.W600,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
            color = LoyThemeColors.TextSecondary,
        )
    }
}
