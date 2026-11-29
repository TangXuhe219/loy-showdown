package com.loyshowdown.core.ui.components

// ═════════════════════════════════════════════════════════════════════
//  共鸣魔法 pill 选择器（ResonanceMagicPill）
//
//  2026-10-15 自 TeamEditScreen 私有实现抽取为共享组件（L2-011 禁止复制粘贴）：
//  队伍编辑页（队伍级 resonanceMagicItemId）与选秀反制配置（DraftBattleScreen
//  队伍级共鸣魔法，用户反馈「没有配置共鸣魔法的地方」后补齐）共用同一实现。
//
//  实际实现效果（对齐 Flutter team_edit_page._buildResonanceMagicIconButton）：
//  - 紧凑胶囊锚点：图标 + 名称 + 下拉箭头；未选择显示「共鸣」灰底，
//    选中态品牌色淡底 + 边框；
//  - 弹出菜单：首项「不携带」（value=null）+ 已上线魔法列表（图标 + 名称，
//    选中态品牌色标记）；
//  - 值语义 = 道具 itemId（BAG_ITEM_CONF.id 104001~104007，与 Team.resonanceMagicItemId
//    / 阵容码 magicId 同空间）。
//
//  纯展示组件：选中项由 [selected] 传入，变更经 [onSelect] 回调通知父组件
//  （不持有业务状态）。
//
//  ✅ 符合 L1-007（令牌化）、L2-011（组件复用）、L1-003（纯渲染）
// ═════════════════════════════════════════════════════════════════════

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.RemoveCircleOutline
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
// 注：ExposedDropdownMenu 是 ExposedDropdownMenuBoxScope 的成员（非顶层符号），不得顶层
// import（2026-10-15 修：并行 checkpoint 扫入的该行致 :core:ui 编译失败）。
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.Icon
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 共鸣魔法 pill 按钮（对齐 Flutter team_edit_page._buildResonanceMagicIconButton）。
 *
 * @param selected 当前选中的共鸣魔法（null = 不携带）
 * @param magics 可选魔法列表（已上线子集，调用方过滤——UI 只列 is_released=1）
 * @param onSelect 选择回调（itemId；null = 不携带）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ResonanceMagicPill(
    selected: ResonanceMagic?,
    magics: List<ResonanceMagic>,
    onSelect: (Int?) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }

    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = modifier,
    ) {
        // 胶囊锚点（对齐 Flutter Container：padding h8/v4、radius 16、
        // 选中品牌色淡底 + 边框，未选中灰底 + 分隔线）。
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            color = if (selected != null) LoyThemeColors.Primary.copy(alpha = 0.1f)
            else LoyThemeColors.SurfaceSecondary,
            border = BorderStroke(
                width = 1.dp,
                color = if (selected != null) LoyThemeColors.Primary else LoyThemeColors.Divider,
            ),
            modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable),
        ) {
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ResonanceMagicIcon(magic = selected, size = 24.dp)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = selected?.name ?: "共鸣",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = if (selected != null) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (selected != null) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Chip))
                Icon(
                    Icons.Default.ArrowDropDown,
                    contentDescription = "选择共鸣魔法",
                    tint = if (selected != null) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(14.dp),
                )
            }
        }
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            // 首项「不携带」（null，对齐 Flutter PopupMenuItem value:null）。
            DropdownMenuItem(
                text = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Default.RemoveCircleOutline,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = "不携带",
                            color = if (selected == null) LoyThemeColors.Primary
                            else LoyThemeColors.TextPrimary,
                            fontWeight = if (selected == null) FontWeight.SemiBold else FontWeight.Normal,
                        )
                    }
                },
                onClick = {
                    onSelect(null)
                    expanded = false
                },
            )
            magics.forEach { magic ->
                val isSelected = magic.itemId == selected?.itemId
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            ResonanceMagicIcon(magic = magic, size = 20.dp)
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = magic.name,
                                color = if (isSelected) LoyThemeColors.Primary
                                else LoyThemeColors.TextPrimary,
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        }
                    },
                    onClick = {
                        onSelect(magic.itemId)
                        expanded = false
                    },
                )
            }
        }
    }
}
