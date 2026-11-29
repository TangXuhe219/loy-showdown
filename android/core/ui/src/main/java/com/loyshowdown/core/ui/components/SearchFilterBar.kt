package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 统一的搜索+筛选栏组件。
 *
 * 所有列表页复用此组件，消除各页面内联实现的不一致。
 *
 * 实际实现效果：
 * - 搜索框：胶囊形（Pill 圆角），白色底，左侧搜索图标，右侧清除按钮
 * - 筛选行：水平排列的筛选组件（Dropdown / FilterChip 等）
 * - 计数行：结果数量 + 清除筛选按钮
 *
 * @param hintText 搜索框提示文字
 * @param onSearchChanged 搜索文本变化回调
 * @param searchValue 当前搜索值（外部控制）
 * @param filters 筛选组件列表（为 null 时不显示筛选行）
 * @param resultCount 当前筛选结果数量（可选）
 * @param totalCount 总数据量（可选）
 * @param hasFilter 是否有活跃的筛选条件
 * @param onClearAll 清除所有筛选的回调
 * @param showSearchField 是否渲染搜索输入框（默认 true）
 * @param trailing 搜索框右侧的尾部按钮（可选）
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun SearchFilterBar(
    hintText: String,
    onSearchChanged: (String) -> Unit,
    searchValue: String = "",
    filters: @Composable ColumnScope.() -> Unit = {},
    resultCount: Int? = null,
    totalCount: Int? = null,
    hasFilter: Boolean = false,
    onClearAll: (() -> Unit)? = null,
    showSearchField: Boolean = true,
    trailing: @Composable RowScope.() -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val showCount = resultCount != null

    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(LoyThemeColors.Background)
            .padding(
                start = Tokens.Spacing.Lg,
                end = Tokens.Spacing.Lg,
                top = Tokens.Spacing.Sm,
                bottom = Tokens.Spacing.Sm,
            ),
    ) {
        // 搜索框（+ 可选尾部按钮）
        if (showSearchField) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                SearchTextField(
                    value = searchValue,
                    hint = hintText,
                    onValueChange = onSearchChanged,
                    modifier = Modifier.weight(1f),
                )
                trailing()
            }
        }

        // 筛选行（如有）
        filters()

        // 计数 + 清除按钮
        if (showCount || (hasFilter && onClearAll != null)) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (showCount) {
                    Text(
                        text = if (hasFilter && totalCount != null) {
                            "共 $resultCount 个（共 $totalCount 个）"
                        } else {
                            "共 $resultCount 个"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                Spacer(Modifier.weight(1f))
                if (hasFilter && onClearAll != null) {
                    TextButton(
                        onClick = onClearAll,
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    ) {
                        Text(
                            text = "清除筛选",
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                }
            }
        }
    }
}

/**
 * 搜索输入框（胶囊形）。
 */
@Composable
private fun SearchTextField(
    value: String,
    hint: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    // 搜索框收编基座（B54 W3）：40dp / pill / 令牌描边 / 内置清除，改一处惠及全部调用屏
    LoySearchField(
        value = value,
        onValueChange = onValueChange,
        hint = hint,
        modifier = modifier
            .semantics { testTag = "search_field_global" }
            .heightIn(min = 40.dp),
    )
}