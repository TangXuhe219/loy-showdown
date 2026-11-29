package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 标签编辑器（受控组件）。
 *
 * 对齐 Flutter lib/widgets/tag_editor.dart。
 *
 * 实际实现效果：
 * - 区域标题 + 「默认标签 chips + 自定义标签 chips + 输入框」三段布局；
 * - 默认标签以点选 chip 展示（对齐 Flutter FilterChip showCheckmark:false 视觉：
 *   选中态品牌色 15% 透明度底 + 品牌色文字 w600，未选态 TextPrimary w400）；
 * - 自定义标签（不在 [defaultTags] 中的已选标签）以 `#标签名` chip 展示，带删除按钮；
 * - 底部为自定义标签输入框（OutlinedTextField + Add 按钮），回车或点击加号均可添加。
 *
 * 数据流（受控模式，单一父 → 子，对齐 Flutter 2026-07 数据流改造）：
 * - [selectedTags] 为当前已选标签集合，由父组件持有并驱动本组件重建；
 * - 任何标签增删都以**新的 [Set]** 通过 [onChanged] 回调父组件，由父组件负责
 *   状态更新（setState / ViewModel），本组件不修改入参集合；
 * - 仅输入框文本为组件内部局部状态（[rememberSaveable]，不涉及标签数据流）。
 *
 * 使用方式：
 * ```kotlin
 * var tags by remember { mutableStateOf(setOf("PVP")) }
 * TagEditor(
 *     selectedTags = tags,
 *     defaultTags = listOf("PVP", "速攻", "原创"),
 *     onChanged = { tags = it },
 * )
 * ```
 *
 * @param selectedTags 当前已选中的标签集合（由父组件持有并驱动重建）
 * @param defaultTags 可选的默认标签列表（点选 chip 展示；选中存在于 [selectedTags]）
 * @param onChanged 标签变更回调（每次增删以新的 [Set] 回调）
 * @param labelText 区域标题文案，默认「标签」
 * @param modifier 布局修饰符
 *
 * ✅ 符合 L1-003（纯渲染，状态由父组件持有）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TagEditor(
    selectedTags: Set<String>,
    defaultTags: List<String>,
    onChanged: (Set<String>) -> Unit,
    labelText: String = "标签",
    modifier: Modifier = Modifier,
) {
    // 自定义标签输入框文本（组件内部局部状态，不涉及标签数据流）
    var inputText by rememberSaveable { mutableStateOf("") }

    // 添加自定义标签（去重 + 非空校验，对齐 Flutter _addCustomTag）：
    // 1. 去除首尾空白；2. 非空且不在 selectedTags 中时以新集合回调父组件；
    // 3. 先清空输入框再回调，避免父组件重建间隙残留旧文本。
    fun addCustomTag(value: String) {
        val tag = value.trim()
        if (tag.isNotEmpty() && tag !in selectedTags) {
            inputText = ""
            onChanged(selectedTags + tag)
        }
    }

    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.Start,
    ) {
        // ── 区域标题 ──
        Text(
            text = labelText,
            style = MaterialTheme.typography.titleSmall,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 默认标签 + 自定义标签统一排列（新增标签紧跟默认标签之后，对齐 Flutter）──
        // 间距：spacing 6 / runSpacing 4，对齐 Flutter Wrap 的 6/4（Tokens 无 6dp 档位，
        // 此处为对齐 Flutter 视觉的既定值）。
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            // 默认标签：点选 chip（对齐 Flutter FilterChip，showCheckmark:false 用颜色区分选中态）
            defaultTags.forEach { tag ->
                val selected = tag in selectedTags
                DefaultTagChip(
                    tag = tag,
                    selected = selected,
                    onClick = {
                        onChanged(if (selected) selectedTags - tag else selectedTags + tag)
                    },
                )
            }
            // 自定义标签：带删除按钮的 #标签 chip
            selectedTags
                .filter { it !in defaultTags }
                .forEach { tag ->
                    CustomTagChip(
                        tag = tag,
                        onDelete = { onChanged(selectedTags - tag) },
                    )
                }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 自定义标签输入框（放在标签排列下方）──
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 自定义标签输入（B54 W3）：基座输入框 + IME Done 添加
            LoyTextField(
                value = inputText,
                onValueChange = { inputText = it },
                placeholder = "输入自定义标签",
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { addCustomTag(inputText) }),
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = { addCustomTag(inputText) }) {
                Icon(
                    imageVector = Icons.Filled.Add,
                    contentDescription = "添加标签",
                    tint = LoyThemeColors.Primary,
                )
            }
        }
    }
}

/**
 * 默认标签点选 chip（对齐 Flutter FilterChip showCheckmark:false 视觉规范）。
 *
 * 选中态：品牌色 15% 透明度底 + 品牌色文字 w600；未选态：SurfaceSecondary 底 + TextPrimary w400。
 */
@Composable
private fun DefaultTagChip(
    tag: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Text(
        text = tag,
        fontSize = Tokens.Text.BodySecondarySize,
        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(
                if (selected) LoyThemeColors.Primary.copy(alpha = 0.15f)
                else LoyThemeColors.SurfaceSecondary,
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
    )
}

/**
 * 自定义标签 chip（`#标签名` + 删除按钮，对齐 Flutter Chip + deleteIcon 视觉）。
 */
@Composable
private fun CustomTagChip(
    tag: String,
    onDelete: () -> Unit,
) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(start = Tokens.Spacing.Sm, end = Tokens.Spacing.Chip, top = Tokens.Spacing.Chip, bottom = Tokens.Spacing.Chip),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = "#$tag",
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextPrimary,
        )
        IconButton(
            onClick = onDelete,
            modifier = Modifier.size(20.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.Close,
                contentDescription = "删除标签 $tag",
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(14.dp),
            )
        }
    }
}
