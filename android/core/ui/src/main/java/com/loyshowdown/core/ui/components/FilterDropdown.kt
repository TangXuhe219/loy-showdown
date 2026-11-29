package com.loyshowdown.core.ui.components

// ═════════════════════════════════════════════════════════════════════
//  筛选下拉（FilterDropdown）— Android 端统一筛选交互
//
//  背景（2026-08-20）：USS 对比发现 Flutter 列表页（pet_list/skill_list）
//  用 FilterDropdown（下拉）筛选，Android 端此前用 FilterChip 行——
//  交互形式不对称导致 P0 结构差异（dropdown vs chip）。统一为下拉。
//
//  实现：
//  - Material3 ExposedDropdownMenuBox + readOnly OutlinedTextField
//  - 语义显式设置 Role.DropdownList → 采集器映射为 USS role=dropdown，
//    与 Flutter DropdownButtonFormField 的 dropdown 角色对齐
//  - 泛型 [T]：选项值类型；options 为 (值, 显示文本) 列表
//  - 展开态由调用方持有（remember { mutableStateOf(false) }），
//    与列表页筛选状态管理一致（不引入额外状态容器）
//
//  用法：
//  ```kotlin
//  var typeExpanded by remember { mutableStateOf(false) }
//  FilterDropdown(
//      label = "属性",
//      selectedLabel = currentTypeLabel,
//      expanded = typeExpanded,
//      onExpandedChange = { typeExpanded = it },
//      options = listOf(null to "全部") + types.map { it to it.zh },
//      onSelect = { viewModel.onTypeSelected(it) },
//      // 属性下拉（ui.md §3.3）：选项与选中态都必须「TypeIcon + 中文名」
//      leadingIcon = { t -> if (t != null) TypeIcon(t, Tokens.Type.zhNames[t] ?: t, size = 16.dp) },
//      selectedValue = selectedType, // 收起态图标随选中值渲染；null（全部）时不显示图标
//  )
//  ```
//
//  ✅ 符合 L1-006（数据驱动）、L1-007（令牌化）、L2-011（组件复用）、ui.md §3.3（属性展示）
// ═════════════════════════════════════════════════════════════════════

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 筛选下拉（对齐 Flutter FilterDropdown / SortDropdown）。
 *
 * @param label 外层标签（如「属性」「类型」「排序」）
 * @param selectedLabel 当前选中项显示文本（排序项可带方向箭头，如「图鉴↑」）
 * @param expanded 是否展开（由调用方持有状态）
 * @param onExpandedChange 展开态回调
 * @param options (值, 显示文本) 列表
 * @param onSelect 选中回调（含当前项重复点击，二态切换由调用方处理）
 * @param leadingIcon 选项图标渲染器（可选）。属性类下拉必须传入，满足 ui.md §3.3
 *   「筛选器下拉每个选项必须含 TypeIcon + 中文名」；非属性下拉（排序/分类/特征）保持默认 null。
 * @param selectedValue 当前选中项的值（可选，仅用于渲染收起态图标）。与 [leadingIcon] 配套：
 *   ui.md §3.3 将「筛选器选中态」列为必须「图标 + 文字」的场景；为 null（如「全部」）时不渲染图标。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> FilterDropdown(
    label: String,
    selectedLabel: String,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    options: List<Pair<T, String>>,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    leadingIcon: (@Composable (T) -> Unit)? = null,
    selectedValue: T? = null,
) {
    // 收起态图标：仅在「有选中值」且「提供了图标渲染器」时渲染（「全部」等空值不显示）。
    val iconRenderer = leadingIcon
    val selected = selectedValue
    val selectedLeadingIcon: (@Composable () -> Unit)? = if (iconRenderer != null && selected != null) {
        { iconRenderer(selected) }
    } else {
        null
    }
    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = onExpandedChange,
        modifier = modifier.semantics { role = Role.DropdownList },
    ) {
        // 触发框（2026-11-03 B4-8 像素级对齐批）：由 M3 OutlinedTextField（高 56dp、
        // 浮动标签、1dp 边框）改为 Web `Dropdown compact` 形态——标签在上方 12sp 文字、
        // 触发框紧凑内边距 7/9/26、圆角 12、13sp、1.5dp 描边（展开时主色）、最小宽 78。
        // 规格全部来自 tokens.json `controlDropdown`（两端同源）。
        Column {
            if (label.isNotEmpty()) {
                Text(
                    text = label,
                    fontSize = Tokens.ControlDropdown.LabelFontSize,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.ControlDropdown.LabelGap))
            }
            Row(
                modifier = Modifier
                    .menuAnchor(MenuAnchorType.PrimaryNotEditable)
                    .defaultMinSize(minWidth = Tokens.ControlDropdown.CompactMinWidth)
                    .clip(RoundedCornerShape(Tokens.ControlDropdown.CompactRadius))
                    .border(
                        width = Tokens.ControlDropdown.BorderWidth,
                        color = if (expanded) LoyThemeColors.Primary else LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.ControlDropdown.CompactRadius),
                    )
                    .background(MaterialTheme.colorScheme.surface)
                    .padding(
                        start = Tokens.ControlDropdown.CompactPaddingStart,
                        // Web 的 compactPaddingEnd(26) 是给绝对定位箭头预留的区域；
                        // Compose 这里箭头是行内 Icon（16dp），若再叠 26 会把文字挤成省略号
                        // （实机验证：排序值「图鉴↑」被截断为「图…」）。故用 8dp 收尾，
                        // 总右侧留白 ≈ 8 + 160dp 图标区，与 Web 视觉占位等价。
                        end = Tokens.Spacing.Sm,
                        top = Tokens.ControlDropdown.CompactPaddingTop,
                        bottom = Tokens.ControlDropdown.CompactPaddingBottom,
                    ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (selectedLeadingIcon != null) {
                    selectedLeadingIcon()
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                }
                Text(
                    text = selectedLabel,
                    fontSize = Tokens.ControlDropdown.CompactFontSize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (selected != null) LoyThemeColors.TextPrimary else LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Icon(
                    imageVector = Icons.Default.ArrowDropDown,
                    contentDescription = null,
                    tint = LoyThemeColors.TextSecondary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { onExpandedChange(false) },
        ) {
            options.forEach { (value, text) ->
                val itemLeading: (@Composable () -> Unit)? = if (leadingIcon != null) {
                    { leadingIcon(value) }
                } else {
                    null
                }
                DropdownMenuItem(
                    text = { Text(text) },
                    leadingIcon = itemLeading,
                    onClick = {
                        onSelect(value)
                        onExpandedChange(false)
                    },
                )
            }
        }
    }
}
