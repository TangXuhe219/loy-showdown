package com.loyshowdown.feature.tools.ui.screens.petlist

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.GridView
import androidx.compose.material.icons.filled.TableRows
import androidx.compose.material.icons.automirrored.filled.ViewList
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.PetViewMode
import com.loyshowdown.feature.tools.viewmodel.SkillViewMode

/** 呈现方式切换项（枚举值 + 文案 + 图标）。 */
data class ViewModeItem<T>(
    val mode: T,
    @StringRes val labelRes: Int,
    val icon: ImageVector,
)

/**
 * 呈现方式切换器（通用）。
 *
 * 纯图标方形按钮组：三档以上用文字胶囊会占满工具行（对齐 Web 的 `iconOnly` 口径）。
 * 选中态用主色实底 + 白图标，未选中走次要文字色。
 * 精灵图鉴与技能图鉴共用此实现（只有枚举与图标不同），不各自复制一套（L2-011）。
 */
@Composable
fun <T> ViewModeSwitcher(
    items: List<ViewModeItem<T>>,
    current: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(Tokens.Toolbar.SortBtnRadius))
            .border(
                width = 1.dp,
                color = LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Toolbar.SortBtnRadius),
            )
            .padding(Tokens.Spacing.Micro),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items.forEach { item ->
            val active = item.mode == current
            Box(
                modifier = Modifier
                    .size(Tokens.Toolbar.SortBtnSize)
                    .clip(RoundedCornerShape(Tokens.Toolbar.SortBtnRadius))
                    .background(if (active) LoyThemeColors.Primary else Color.Transparent)
                    .clickable(enabled = !active, role = Role.RadioButton) { onSelect(item.mode) },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = item.icon,
                    contentDescription = stringResource(item.labelRes),
                    tint = if (active) Color.White else LoyThemeColors.TextSecondary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

/** 精灵图鉴三档切换（卡片 / 紧凑 / 表格）。 */
@Composable
fun PetViewModeSwitcher(current: PetViewMode, onSelect: (PetViewMode) -> Unit) {
    ViewModeSwitcher(
        items = listOf(
            ViewModeItem(PetViewMode.Card, PetViewMode.Card.labelRes, Icons.Default.GridView),
            ViewModeItem(PetViewMode.Compact, PetViewMode.Compact.labelRes, Icons.AutoMirrored.Filled.ViewList),
            ViewModeItem(PetViewMode.Table, PetViewMode.Table.labelRes, Icons.Default.TableRows),
        ),
        current = current,
        onSelect = onSelect,
    )
}

/** 技能图鉴两档切换（图标卡 / 详细）。 */
@Composable
fun SkillViewModeSwitcher(current: SkillViewMode, onSelect: (SkillViewMode) -> Unit) {
    ViewModeSwitcher(
        items = listOf(
            ViewModeItem(SkillViewMode.IconLabel, SkillViewMode.IconLabel.labelRes, Icons.Default.GridView),
            ViewModeItem(SkillViewMode.Detail, SkillViewMode.Detail.labelRes, Icons.AutoMirrored.Filled.ViewList),
        ),
        current = current,
        onSelect = onSelect,
    )
}
