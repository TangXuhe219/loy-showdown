package com.loyshowdown.core.ui.components

// ═════════════════════════════════════════════════════════════════════
//  咕噜球选择器（BallSelector）— 对齐 Flutter lib/widgets/ball_selector.dart
//
//  用途：仅"契约的形状"特性持有者使用（星尘虫/落星虫/陨星虫），供玩家选择
//  捕捉所用咕噜球，入场获得不同增益效果。
//
//  实际实现效果：
//  - 标题「咕噜球」+ 说明文案（对齐 Flutter 标题/副标题结构）；
//  - Material3 ExposedDropdownMenuBox + readOnly OutlinedTextField（对齐
//    FilterDropdown 的统一下拉交互），label「选择咕噜球」；
//  - 选项覆盖全部 15 种 BallType（None 未指定放最前，其余按枚举声明顺序），
//    每项格式为"$label：$effectDescription"（如"普通球：攻防速 +5%"），
//    效果描述取自 BallType.effectDescription（与战斗日志共用单一数据源）；
//  - 纯展示组件：当前选中项由 [value] 传入，变更经 [onSelect] 回调通知父组件，
//    父组件负责持久化与传递给 PetBuild（不持有业务状态）。
//
//  复用场景（对齐 Flutter）：
//  - PetBuildEditScreen：精灵配置编辑页，"契约的形状"特性持有者时插入到血脉之后。
//  - TeamEditScreen：阵容编辑精灵界面，同上。
//
//  ✅ 符合 L1-007（令牌化）、L2-011（组件复用）、L1-003（纯渲染）
// ═════════════════════════════════════════════════════════════════════

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 咕噜球选择器（对齐 Flutter lib/widgets/ball_selector.dart）。
 *
 * 典型用法：
 * ```kotlin
 * BallSelector(
 *     value = currentBallType,
 *     onSelect = { viewModel.onBallTypeSelected(it) },
 * )
 * ```
 *
 * @param value 当前选中的咕噜球类型（null 视为未指定）。
 * @param onSelect 选择变更回调（选中非空项时触发；父组件在此更新状态并持久化）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BallSelector(
    value: BallType?,
    onSelect: (BallType) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }
    val selected = value ?: BallType.None

    Column(modifier = modifier) {
        Text(
            text = "咕噜球",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "契约的形状：根据捕捉所用咕噜球，入场获得不同效果",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))

        ExposedDropdownMenuBox(
            expanded = expanded,
            onExpandedChange = { expanded = it },
            modifier = Modifier
                .fillMaxWidth()
                .semantics { role = Role.DropdownList },
        ) {
            // 只读下拉锚点（B54 W3）：基座输入框 + readOnly，仍由 ExposedDropdownMenuBox 管展开
            LoyTextField(
                value = "${selected.label}：${selected.effectDescription}",
                onValueChange = {},
                readOnly = true,
                singleLine = true,
                label = "选择咕噜球",
                trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
                modifier = Modifier
                    .menuAnchor(MenuAnchorType.PrimaryNotEditable)
                    .fillMaxWidth(),
            )
            ExposedDropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
            ) {
                // 选项顺序：None（未指定）放在最前，其余按 BallType 声明顺序。
                BallType.entries.forEach { ball ->
                    DropdownMenuItem(
                        text = { Text("${ball.label}：${ball.effectDescription}") },
                        onClick = {
                            onSelect(ball)
                            expanded = false
                        },
                    )
                }
            }
        }
    }
}
