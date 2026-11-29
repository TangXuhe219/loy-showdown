package com.loyshowdown.feature.tools.ui.screens.petlist

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.EffectiveStatsCalculator
import com.loyshowdown.core.data.model.EffectiveStatsProfile
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.PetListViewModel.SortMode

/** 名称列定义（必显 + 冻结，复用同一实例避免每帧查找）。 */
private val NameColumn: PetTableColumn = PetTableColumns.first { it.key == "name" }

/** 冻结列（精灵名称）宽度：横滑时始终可见，故取能放下 4 字中文 + 形态副标题的宽度。 */
private val NameColumnWidth: Dp = 104.dp

/** 数值列宽（等宽保证纵向数字对齐，tabular 观感）。 */
private val NumericColumnWidth: Dp = 52.dp

/** 头像列宽。 */
private val AvatarColumnWidth: Dp = 44.dp

/**
 * 精灵表格视图（Android 端，对齐 Web `PetTable`）。
 *
 * 实现要点：
 * - **横向滚动同步**：所有行与表头共享同一个 [rememberScrollState]，滑任一行整表列对齐；
 * - **名称列冻结**：名称列不放进横向滚动区，作为固定宽度的独立 cell 放在每行最左；
 * - **移动端隐藏低价值列**：宽度 < 600dp 时跳过 hideOnMobile 列（编号/头像/特性），把宽度让给数值；
 * - 取值口径与排序同源：单元格数字直接读 [PetForm] 字段 / [EffectiveStatsCalculator] / [PetDimensionScores]，
 *   与 ViewModel 的排序取值保持同一份数据，不会出现「显示 85、按 92 排」。
 */
@Composable
fun PetTableSection(
    pets: List<PetForm>,
    sortMode: SortMode,
    hiddenColumns: Set<String>,
    onSortColumn: (PetTableColumn) -> Unit,
    onVisibleColumnsChange: (Set<String>) -> Unit,
    onRowClick: (PetForm) -> Unit,
    ratingDims: Map<String, PetDimensionScores>,
    traitScores: Map<String, TraitDimScore>,
    modifier: Modifier = Modifier,
) {
    val hScroll = rememberScrollState()

    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        val isNarrow = maxWidth < 600.dp
        val visibleColumns = PetTableColumns.filter { col ->
            col.key !in hiddenColumns && !(isNarrow && col.hideOnMobile)
        }

        Column(modifier = Modifier.fillMaxWidth()) {
            // 顶部：列选择（右对齐）
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.End,
            ) {
                PetColumnPicker(
                    hiddenColumns = hiddenColumns,
                    onVisibleColumnsChange = onVisibleColumnsChange,
                )
            }

            LazyColumn(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = PaddingValues(bottom = Tokens.Spacing.Xl),
            ) {
                // 表头
                item(key = "__header") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(LoyThemeColors.Background),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        // 冻结列头
                        HeaderCell(
                            label = stringResource(R.string.pet_col_name),
                            width = NameColumnWidth,
                            sortState = sortStateOf(NameColumn, sortMode),
                            onClick = { onSortColumn(NameColumn) },
                        )
                        Row(modifier = Modifier.horizontalScroll(hScroll)) {
                            visibleColumns.forEach { col ->
                                if (col.key == "name") return@forEach
                                HeaderCell(
                                    label = stringResource(col.labelRes),
                                    width = columnWidth(col),
                                    numeric = col.numeric,
                                    sortState = sortStateOf(col, sortMode),
                                    onClick = if (col.descSort != null) ({ onSortColumn(col) }) else null,
                                )
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = LoyThemeColors.Divider)
                }

                items(pets, key = { it.id }) { pet ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onRowClick(pet) },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        // 冻结列：名称 + 形态副标题
                        NameCell(pet = pet, width = NameColumnWidth)
                        Row(modifier = Modifier.horizontalScroll(hScroll)) {
                            visibleColumns.forEach { col ->
                                if (col.key == "name") return@forEach
                                DataCell(pet = pet, column = col, width = columnWidth(col), ratingDims = ratingDims, traitScores = traitScores)
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = LoyThemeColors.Divider)
                }
            }
        }
    }
}

/** 表头排序状态：降序中 / 升序中 / 未选中。 */
private enum class SortState { Desc, Asc, None }

private fun sortStateOf(col: PetTableColumn, sortMode: SortMode): SortState = when {
    col.descSort == sortMode -> SortState.Desc
    col.ascSort == sortMode -> SortState.Asc
    else -> SortState.None
}

/** 列宽：数值列等宽，其余按内容类型给固定档。 */
private fun columnWidth(col: PetTableColumn): Dp = when {
    col.key == "avatar" -> AvatarColumnWidth
    col.key == "types" -> 56.dp
    col.key == "trait" -> 88.dp
    col.key == "pokedex" -> 44.dp
    col.numeric -> NumericColumnWidth
    else -> 64.dp
}

@Composable
private fun HeaderCell(
    label: String,
    width: Dp,
    numeric: Boolean = false,
    sortState: SortState = SortState.None,
    onClick: (() -> Unit)? = null,
) {
    val active = sortState != SortState.None
    Row(
        modifier = Modifier
            .width(width)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 6.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = if (numeric) Arrangement.End else Arrangement.Start,
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSize,
            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
            color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (onClick != null) {
            Text(
                text = when (sortState) {
                    SortState.Desc -> "▼"
                    SortState.Asc -> "▲"
                    SortState.None -> "▲"
                },
                fontSize = 8.sp,
                color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            )
        }
    }
}

@Composable
private fun NameCell(pet: PetForm, width: Dp) {
    Column(
        modifier = Modifier
            .width(width)
            .background(LoyThemeColors.Background)
            .padding(horizontal = 8.dp, vertical = 5.dp),
    ) {
        Text(
            text = pet.petName,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (pet.formName.isNotBlank() && pet.formName != pet.petName) {
            Text(
                text = pet.formName,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun DataCell(
    pet: PetForm,
    column: PetTableColumn,
    width: Dp,
    ratingDims: Map<String, PetDimensionScores>,
    traitScores: Map<String, TraitDimScore>,
) {
    Box(
        modifier = Modifier
            .width(width)
            .padding(horizontal = 6.dp, vertical = 6.dp),
        contentAlignment = if (column.numeric) Alignment.CenterEnd else Alignment.CenterStart,
    ) {
        when (column.key) {
            "avatar" -> Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(com.loyshowdown.core.ui.components.typeBackgroundColor(pet.primaryType)),
                contentAlignment = Alignment.Center,
            ) { PetHeadImage(pet = pet, sizeDp = 32) }

            "types" -> Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                TypeIcon(
                    type = pet.primaryType,
                    zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType,
                    size = 18.dp,
                )
                val secondary = pet.secondaryType
                if (!secondary.isNullOrBlank()) {
                    TypeIcon(
                        type = secondary,
                        zhName = Tokens.Type.zhNames[secondary.lowercase()] ?: secondary,
                        size = 18.dp,
                    )
                }
            }

            "trait" -> Text(
                text = pet.traitName ?: "—",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )

            else -> Text(
                text = cellText(pet, column, ratingDims, traitScores),
                fontSize = Tokens.Text.BodySmallSize,
                fontWeight = if (column.key == "statTotal") FontWeight.Bold else FontWeight.Normal,
                color = if (column.key == "statTotal") LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                textAlign = if (column.numeric) TextAlign.End else TextAlign.Start,
                maxLines = 1,
            )
        }
    }
}

/** 单元格数值文本（空值统一「—」占位，避免同列数字基线参差）。 */
private fun cellText(
    pet: PetForm,
    column: PetTableColumn,
    ratingDims: Map<String, PetDimensionScores>,
    traitScores: Map<String, TraitDimScore>,
): String {
    fun stat(v: Int): String = if (v <= 0) "—" else v.toString()
    fun eff(profile: EffectiveStatsProfile): String = stat(
        EffectiveStatsCalculator.compute(
            hp = pet.hp,
            attack = pet.attack,
            magicAttack = pet.magicAttack,
            defense = pet.defense,
            magicDefense = pet.magicDefense,
            speed = pet.speed,
            profile = profile,
        ).total,
    )

    return when (column.key) {
        "pokedex" -> "#${pet.pokedexNo.toString().padStart(3, '0')}"
        "hp" -> stat(pet.hp)
        "speed" -> stat(pet.speed)
        "attack" -> stat(pet.attack)
        "magicAttack" -> stat(pet.magicAttack)
        "defense" -> stat(pet.defense)
        "magicDefense" -> stat(pet.magicDefense)
        "statTotal" -> stat(pet.statTotal)
        "effectiveAttack" -> eff(EffectiveStatsProfile.PhysicalAttack)
        "effectiveMagicAttack" -> eff(EffectiveStatsProfile.MagicAttack)
        "effectiveDefense" -> eff(EffectiveStatsProfile.PhysicalDefense)
        "effectiveMagicDefense" -> eff(EffectiveStatsProfile.MagicDefense)
        "effectiveBalance" -> eff(EffectiveStatsProfile.Default)
        "ratingOutput" -> ratingOf(ratingDims, pet)?.output?.let(::stat) ?: "—"
        "ratingDurability" -> ratingOf(ratingDims, pet)?.durability?.let(::stat) ?: "—"
        "ratingSpeed" -> ratingOf(ratingDims, pet)?.speed?.let(::stat) ?: "—"
        "ratingType" -> ratingOf(ratingDims, pet)?.typeScore?.let(::stat) ?: "—"
        "ratingSkill" -> ratingOf(ratingDims, pet)?.skill?.let(::stat) ?: "—"
        "ratingTrait" -> traitScores[pet.traitName]?.consensusScore?.let(::stat) ?: "—"
        "ratingComposite" -> ratingOf(ratingDims, pet)?.composite?.let { if (it <= 0) "—" else "%.1f".format(it) } ?: "—"
        else -> "—"
    }
}

private fun ratingOf(map: Map<String, PetDimensionScores>, pet: PetForm): PetDimensionScores? =
    map[pet.id]

/**
 * 列选择器（分组 + 整组开关）。
 *
 * 用 DropdownMenu 而不是底部弹层：列设置是「顺手调一下」的轻操作，
 * 弹层会遮住表格，改完还得关一次才能看到效果。
 */
@Composable
private fun PetColumnPicker(
    hiddenColumns: Set<String>,
    onVisibleColumnsChange: (Set<String>) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val total = PetTableColumns.size
    val shown = PetTableColumns.count { it.key !in hiddenColumns }

    Box {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Toolbar.SortBtnRadius))
                .clickable { expanded = true }
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            Icon(
                imageVector = Icons.AutoMirrored.Filled.List,
                contentDescription = stringResource(R.string.pet_col_picker),
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(16.dp),
            )
            Text(
                text = "$shown/$total",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )
        }

        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            PetColumnGroup.entries.forEach { group ->
                val cols = PetTableColumns.filter { it.group == group }
                val switchable = cols.filter { !it.required }
                val allShown = switchable.isNotEmpty() && switchable.all { it.key !in hiddenColumns }

                // 组标题即整组开关
                DropdownMenuItem(
                    text = {
                        Text(
                            text = stringResource(group.labelRes),
                            fontSize = Tokens.Text.CaptionSize,
                            fontWeight = FontWeight.Bold,
                            color = if (allShown) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                        )
                    },
                    onClick = {
                        val keys = switchable.map { it.key }.toSet()
                        onVisibleColumnsChange(
                            if (allShown) hiddenColumns + keys else hiddenColumns - keys,
                        )
                    },
                )
                cols.forEach { col ->
                    val isShown = col.key !in hiddenColumns
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = (if (isShown) "✓ " else "   ") + stringResource(col.labelRes),
                                fontSize = Tokens.Text.BodySmallSize,
                                color = if (col.required) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                            )
                        },
                        enabled = !col.required,
                        onClick = {
                            onVisibleColumnsChange(
                                if (isShown) hiddenColumns + col.key else hiddenColumns - col.key,
                            )
                        },
                    )
                }
                HorizontalDivider(thickness = 0.5.dp, color = LoyThemeColors.Divider)
            }
        }
    }
}
