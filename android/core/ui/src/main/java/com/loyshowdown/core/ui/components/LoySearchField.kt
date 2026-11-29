package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 搜索框（40dp / pill / 13sp），对齐 Web 队伍页与图鉴页的搜索形态。
 *
 * 为什么不用 M3 `OutlinedTextField`：其固有最小高度 56dp，且不暴露 `contentPadding`，
 * 即便 `Modifier.height(40.dp)` 也会压缩装饰盒导致文字裁切；页面各自改色还会分叉
 * （ADR-201 D1 / ADR-278 D5）。此处用 `BasicTextField` + 自绘容器，高度/圆角/字号
 * 全部走令牌，跨端同形。
 *
 * @param value 当前文本
 * @param onValueChange 文本变化回调（调用方负责过滤）
 * @param hint 占位文案
 * @param modifier 布局修饰符（默认填满可用宽度）
 *
 * ✅ 符合 L1-007（令牌取尺寸/颜色）、L1-003（纯渲染）、L2-011（单一实现）
 */
@Composable
fun LoySearchField(
    value: String,
    onValueChange: (String) -> Unit,
    hint: String,
    modifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Full),
        color = LoyThemeColors.Surface,
        border = BorderStroke(
            width = Tokens.Spacing.Hairline,
            color = if (focused) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
        modifier = modifier
            .fillMaxWidth()
            .height(Tokens.Dimensions.SearchInputHeight),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
        ) {
            Icon(
                imageVector = Icons.Default.Search,
                contentDescription = null,
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(Tokens.Spacing.S18),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Box(modifier = Modifier.weight(1f)) {
                if (value.isEmpty()) {
                    Text(
                        text = hint,
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                BasicTextField(
                    value = value,
                    onValueChange = onValueChange,
                    singleLine = true,
                    textStyle = TextStyle(
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextPrimary,
                    ),
                    cursorBrush = SolidColor(LoyThemeColors.Primary),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { focused = it.isFocused },
                )
            }
            if (value.isNotEmpty()) {
                Icon(
                    imageVector = Icons.Default.Clear,
                    contentDescription = "清除搜索",
                    tint = LoyThemeColors.TextSecondary,
                    modifier = Modifier
                        .size(Tokens.Spacing.S18)
                        .clickable { onValueChange("") },
                )
            }
        }
    }
}
