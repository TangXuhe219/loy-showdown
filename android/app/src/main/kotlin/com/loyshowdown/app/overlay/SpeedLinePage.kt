package com.loyshowdown.app.overlay

import com.loyshowdown.app.R
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.theme.loyPalette
import kotlin.math.roundToInt

/**
 * 悬浮助手 · 速度线页（ADR-206 D3 · B4 · Android 形态）。
 *
 * 纯视图（L1-003）：行数据来自 [SpeedPageModel]（引擎 E8 区间 + 槽序配对），
 * 本文件只做「排序 / 错位 / 二级窗」三件事，不做任何速度推算（L1-018）。
 *
 * 三条硬规则（2026-10-28 用户定稿）：
 * 1. 严格左=我方、右=敌方，两列紧邻 + 中间虚线引导（不铺到 sheet 两侧）；
 * 2. 同一行两个头像**纵向错位**（快者顶格），霞光梦境反转（文案「技能先手反转」）；
 * 3. `（我方名、敌方名）` 跟在敌方头像后、与敌方同一水平线。
 *
 * 二级窗：点我方 → 左半、点敌方 → 右半；四段（大号速度 → 对位比较 → 性格 → 特性/依据），
 * 可拖动，恒不压住底部 tab 行（由面板内容区裁剪，窗只在内容区内移动）。
 */

/** 速度线排序（D8 可切换；默认「先手不确定优先」）。 */
enum class SpeedSortMode { UNCERTAIN, SPEED }

/** 速度线页交互态（窗口层持有）。 */
data class SpeedUiState(
    val sort: SpeedSortMode = SpeedSortMode.UNCERTAIN,
    /** 选中（side: 0=我方 1=敌方，slot）。 */
    val selectedSide: Int = -1,
    val selectedSlot: Int = -1,
    val popoverDrag: IntOffset? = null,
)

@Composable
fun SpeedLinePage(
    model: SpeedPageModel,
    ui: SpeedUiState,
    onUi: (SpeedUiState) -> Unit,
    myNature: List<String?>,
    enemyNature: List<String?>,
    myTrait: List<String?>,
    enemyTrait: List<String?>,
    myIv: List<String?> = emptyList(),
    enemyIv: List<String?> = emptyList(),
) {
    val palette = loyPalette()
    val ordered = remember(model, ui.sort) { sortRows(model.rows, ui.sort) }
    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            // 页头：标题 + 梦境标记 + 排序开关
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    stringResource(R.string.overlay_speed_title),
                    fontSize = 10.sp,
                    color = palette.textSecondary,
                )
                if (model.dreamland) {
                    Text(
                        stringResource(R.string.overlay_speed_dreamland),
                        fontSize = 9.sp,
                        color = Tokens.Colors.Error,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .background(Tokens.Colors.Error.copy(alpha = 0.12f))
                            .padding(horizontal = 4.dp, vertical = 1.dp),
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = if (ui.sort == SpeedSortMode.UNCERTAIN) {
                        stringResource(R.string.overlay_speed_sort_uncertain)
                    } else {
                        stringResource(R.string.overlay_speed_sort_speed)
                    },
                    fontSize = 9.sp,
                    color = palette.textSecondary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(5.dp))
                        .background(palette.backgroundSecondary)
                        .border(1.dp, palette.divider, RoundedCornerShape(5.dp))
                        .clickable {
                            onUi(
                                ui.copy(
                                    sort = if (ui.sort == SpeedSortMode.UNCERTAIN) {
                                        SpeedSortMode.SPEED
                                    } else {
                                        SpeedSortMode.UNCERTAIN
                                    },
                                ),
                            )
                        }
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
            Spacer(Modifier.height(3.dp))
            // 不在此处再套 verticalScroll：面板内容区已是滚动容器，
            // 嵌套同向滚动会拿到无限高约束 → Compose 直接抛 IllegalStateException
            // （2026-10-28 模拟器实拍崩溃根因）。行数 ≤6，本身不需要独立滚动。
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                if (ordered.isEmpty()) {
                    Text(
                        stringResource(R.string.overlay_speed_empty),
                        fontSize = 11.sp,
                        color = palette.textTertiary,
                        modifier = Modifier.padding(vertical = 12.dp),
                    )
                }
                ordered.forEach { row -> SpeedRowView(row, model.dreamland, ui, onUi) }
            }
        }
        // 二级窗
        if (ui.selectedSide >= 0) {
            val row = model.rows.firstOrNull {
                if (ui.selectedSide == 0) it.myIdx == ui.selectedSlot else it.enemyIdx == ui.selectedSlot
            }
            if (row != null) {
                Box(modifier = Modifier.fillMaxSize()) {
                    SpeedPopover(
                        row = row,
                        side = ui.selectedSide,
                        dreamland = model.dreamland,
                        myNature = myNature.getOrNull(row.myIdx),
                        enemyNature = enemyNature.getOrNull(row.enemyIdx),
                        myTrait = myTrait.getOrNull(row.myIdx),
                        enemyTrait = enemyTrait.getOrNull(row.enemyIdx),
                        myIv = myIv.getOrNull(row.myIdx),
                        enemyIv = enemyIv.getOrNull(row.enemyIdx),
                        offset = ui.popoverDrag ?: IntOffset(0, 0),
                        onDrag = { onUi(ui.copy(popoverDrag = it)) },
                        onClose = { onUi(ui.copy(selectedSide = -1, selectedSlot = -1, popoverDrag = null)) },
                    )
                }
            }
        }
    }
}

/** 排序：不确定优先（默认，D8）→ 差距小 → 确定快；或速度降序。 */
internal fun sortRows(rows: List<SpeedRow>, mode: SpeedSortMode): List<SpeedRow> {
    val list = rows.toList()
    // 2026-12-23 小修批：双侧都已阵亡的行沉底（单侧阵亡仍留在原序——另一侧的对位信息仍有效）。
    val alive = list.filter { !(it.myFainted && it.enemyFainted) }
    val dead = list.filter { it.myFainted && it.enemyFainted }
    if (mode == SpeedSortMode.SPEED) {
        return (alive.sortedByDescending { it.mySpeed ?: it.enemyObsMax ?: it.enemyTheoryMax }) + dead
    }
    fun gap(r: SpeedRow): Int {
        val my = r.mySpeed ?: return Int.MAX_VALUE
        val max = r.enemyObsMax ?: r.enemyTheoryMax
        val min = r.enemyObsMin ?: r.enemyTheoryMin
        if (max <= 0) return Int.MAX_VALUE
        if (my in min..max) return 0
        return if (my > max) my - max else min - my
    }
    return alive.sortedWith(
        compareBy<SpeedRow> { if (it.uncertain) 0 else 1 }
            .thenBy { gap(it) }
            .thenByDescending { it.mySpeed ?: 0 },
    ) + dead
}

/** 敌方最终区间（收窄优先）；max <= 0 = 未揭示。 */
private fun enemyRange(row: SpeedRow): Pair<Int, Int>? {
    val min = row.enemyObsMin ?: row.enemyTheoryMin
    val max = row.enemyObsMax ?: row.enemyTheoryMax
    return if (max <= 0) null else min to max
}

@Composable
private fun SpeedRowView(
    row: SpeedRow,
    dreamland: Boolean,
    ui: SpeedUiState,
    onUi: (SpeedUiState) -> Unit,
) {
    val palette = loyPalette()
    val range = enemyRange(row)
    // 错位方向：+1 = 我方更快（我方上、敌方下）；-1 = 敌方更快；0 = 不确定（两者靠近）。
    val cmp = when {
        row.uncertain || range == null || row.mySpeed == null -> 0
        row.mySpeed > range.second -> 1
        row.mySpeed < range.first -> -1
        else -> 0
    }
    val dir = if (dreamland) -cmp else cmp
    // 定稿图口径：确定快慢错开 ±5dp（行高 32 = 头像 22 + 2×5 刚好容下），不确定只差 ±2dp。
    // 6 行 ×(32+2) = 204dp —— 横屏 sheet 内容区一屏放下（不滚，扫一眼就能比完 6 对）。
    val myDy = when {
        cmp == 0 -> (-2).dp
        dir > 0 -> (-5).dp
        else -> 5.dp
    }
    val enDy = when {
        cmp == 0 -> 2.dp
        dir > 0 -> 5.dp
        else -> (-5).dp
    }
    // 动效（ADR-206 D3「Android 用 animateItemPlacement 等价实现」）：错位幅度走动画，
    // 天气切换（梦境反转）/ 观测收窄导致行序变化时，头像平滑滑到新位置而不是跳变。
    val myOffset by animateDpAsState(targetValue = myDy, animationSpec = tween(220), label = "sp-my")
    val enOffset by animateDpAsState(targetValue = enDy, animationSpec = tween(220), label = "sp-en")
    val mySel = ui.selectedSide == 0 && ui.selectedSlot == row.myIdx
    val enSel = ui.selectedSide == 1 && ui.selectedSlot == row.enemyIdx
    // 整对居中（不铺到 sheet 两侧——铺开就读不出谁对位谁）。
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(SpeedRowHeightDp.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SpeedAvatar(
                label = row.myName.take(2).ifBlank { "?" },
                enemy = false,
                selected = mySel,
                offsetY = myOffset,
                onClick = {
                    onUi(
                        if (mySel) ui.copy(selectedSide = -1, selectedSlot = -1)
                        else ui.copy(selectedSide = 0, selectedSlot = row.myIdx, popoverDrag = null),
                    )
                },
                fainted = row.myFainted,
            )
            Spacer(Modifier.width(5.dp))
            Box(
                modifier = Modifier
                    .width(1.dp)
                    .height(SpeedRowHeightDp.dp)
                    .background(palette.divider),
            )
            Spacer(Modifier.width(5.dp))
            SpeedAvatar(
                label = row.enemyName.take(2).ifBlank { "?" },
                enemy = true,
                selected = enSel,
                offsetY = enOffset,
                onClick = {
                    onUi(
                        if (enSel) ui.copy(selectedSide = -1, selectedSlot = -1)
                        else ui.copy(selectedSide = 1, selectedSlot = row.enemyIdx, popoverDrag = null),
                    )
                },
                fainted = row.enemyFainted,
            )
            Spacer(Modifier.width(10.dp))
            // 名字标签：与敌方同一水平线（随敌方一起错位）
            Text(
                text = "（${row.myName.ifBlank { "?" }}${if (row.myFainted) "†" else ""}、" +
                    "${row.enemyName.ifBlank { "?" }}${if (row.enemyFainted) "†" else ""}）" +
                    if (row.uncertain) " ?" else "",
                fontSize = 9.5.sp,
                color = if (row.uncertain) palette.textPrimary else palette.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .width(150.dp)
                    .offset(y = enOffset),
            )
        }
    }
}

/** 行高（= 头像 22 + 2×错位 5；6 行合计 204dp，横屏 sheet 内容区一屏放下）。 */
private val SpeedRowHeightDp = 32

@Composable
private fun SpeedAvatar(
    label: String,
    enemy: Boolean,
    selected: Boolean,
    offsetY: androidx.compose.ui.unit.Dp,
    onClick: () -> Unit,
    fainted: Boolean = false,
) {
    val palette = loyPalette()
    val accent = if (enemy) Tokens.Colors.Error else palette.primary
    Box(
        modifier = Modifier
            .offset(y = offsetY)
            .size(22.dp)
            // 2026-12-23 小修批：阵亡头像置灰（与面板行 0.35f 同档）。
            .alpha(if (fainted) 0.35f else 1f)
            .clip(CircleShape)
            .background(accent.copy(alpha = 0.12f))
            .border(
                width = if (selected) 2.dp else 1.dp,
                color = if (selected) palette.textPrimary else accent.copy(alpha = 0.55f),
                shape = CircleShape,
            )
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            fontSize = 9.sp,
            color = palette.textPrimary,
            maxLines = 1,
        )
    }
}

/**
 * 区间条（ADR-206 D3 遗留项）：灰 = 理论区间，橙 = 已收窄区间，竖线 = 我方速度。
 *
 * 纯展示（数值全来自引擎 E8），把「越打越窄」画出来——文字依据之外再给一眼可读的对比。
 */
@Composable
private fun SpeedRangeBar(
    theoryMin: Int,
    theoryMax: Int,
    obsMin: Int?,
    obsMax: Int?,
    mySpeed: Int?,
) {
    if (theoryMax <= 0) return
    val palette = loyPalette()
    val lo = minOf(theoryMin, obsMin ?: theoryMin, mySpeed ?: theoryMin)
    val hi = maxOf(theoryMax, obsMax ?: theoryMax, mySpeed ?: theoryMax)
    val pad = maxOf(1f, (hi - lo) * 0.06f)
    val from = lo - pad
    val span = maxOf(1f, hi - lo + pad * 2f)
    fun frac(v: Int): Float = ((v - from) / span).coerceIn(0f, 1f)
    Column(modifier = Modifier.fillMaxWidth()) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .height(8.dp)
                .clip(RoundedCornerShape(4.dp))
                .background(palette.divider.copy(alpha = 0.45f)),
        ) {
            val w = maxWidth
            val theoryW = (w * (frac(theoryMax) - frac(theoryMin))).coerceAtLeast(1.dp)
            Box(
                modifier = Modifier
                    .offset(x = w * frac(theoryMin))
                    .width(theoryW)
                    .fillMaxHeight()
                    .background(Tokens.Colors.Error.copy(alpha = 0.32f)),
            )
            if (obsMin != null && obsMax != null) {
                val obsW = (w * (frac(obsMax) - frac(obsMin))).coerceAtLeast(1.dp)
                Box(
                    modifier = Modifier
                        .offset(x = w * frac(obsMin))
                        .width(obsW)
                        .fillMaxHeight()
                        .background(Tokens.Colors.Accent.copy(alpha = 0.62f)),
                )
            }
        }
        // ADR-269：三段拼接改为资源格式化（语序随语言，禁止字符串拼接）。
        var rangeText = stringResource(R.string.overlay_speed_theory, theoryMin, theoryMax)
        if (obsMin != null && obsMax != null) {
            rangeText += stringResource(R.string.overlay_speed_narrow, obsMin, obsMax)
        }
        mySpeed?.let { rangeText += stringResource(R.string.overlay_speed_you, it) }
        Text(
            text = rangeText,
            fontSize = 7.5.sp,
            color = palette.textTertiary,
            maxLines = 1,
        )
    }
}

@Composable
private fun SpeedPopover(
    row: SpeedRow,
    side: Int,
    dreamland: Boolean,
    myNature: String?,
    enemyNature: String?,
    myTrait: String?,
    enemyTrait: String?,
    myIv: String?,
    enemyIv: String?,
    offset: IntOffset,
    onDrag: (IntOffset) -> Unit,
    onClose: () -> Unit,
) {
    val palette = loyPalette()
    val range = enemyRange(row)
    val my = row.mySpeed
    val compare = when {
        my == null || range == null -> stringResource(R.string.overlay_speed_cmp_insufficient)
        row.uncertain -> stringResource(
            R.string.overlay_speed_cmp_uncertain,
            my,
            range.first,
            range.second,
        )
        my > range.second -> stringResource(R.string.overlay_speed_cmp_first, my - range.second)
        else -> stringResource(R.string.overlay_speed_cmp_second, range.first - my)
    }
    val main = if (side == 0) (my?.toString() ?: "?") else range?.let { "${it.first}~${it.second}" } ?: "?"
    var measured by remember { mutableStateOf(0) }
    Column(
        modifier = Modifier
            .width(240.dp)
            .heightIn(min = 120.dp, max = 220.dp)
            .offset { offset }
            .onGloballyPositioned { measured = it.size.height }
            .clip(RoundedCornerShape(10.dp))
            .background(palette.surface.copy(alpha = 0.98f))
            .border(1.dp, palette.divider, RoundedCornerShape(10.dp))
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .pointerInput(row.myIdx, row.enemyIdx) {
                    detectDragGestures { change, delta ->
                        change.consume()
                        onDrag(
                            IntOffset(
                                (offset.x + delta.x.roundToInt()).coerceIn(-40, 220),
                                (offset.y + delta.y.roundToInt()).coerceIn(0, 260),
                            ),
                        )
                    }
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text("⠿", fontSize = 10.sp, color = palette.textTertiary)
            Text(
                text = if (side == 0) row.myName else row.enemyName,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                color = palette.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = if (side == 0) stringResource(R.string.overlay_side_my)
                else stringResource(R.string.overlay_side_enemy),
                fontSize = 8.sp,
                color = palette.textTertiary,
            )
            Text(
                "✕",
                fontSize = 13.sp,
                color = palette.textTertiary,
                modifier = Modifier.clip(RoundedCornerShape(4.dp)).clickable(onClick = onClose)
                    .padding(horizontal = 3.dp),
            )
        }
        Text(
            text = main,
            fontSize = 20.sp,
            fontWeight = FontWeight.Medium,
            color = palette.textPrimary,
            maxLines = 1,
        )
        // 2026-12-23 小修批：选中侧已阵亡的显式提示（灰头像之外再给文字，避免误读）。
        if ((side == 0 && row.myFainted) || (side == 1 && row.enemyFainted)) {
            Text(
                text = stringResource(R.string.overlay_speed_fainted),
                fontSize = 9.sp,
                color = Tokens.Colors.Error,
            )
        }
        Text(
            text = if (side == 0) stringResource(R.string.overlay_speed_exact)
            else stringResource(R.string.overlay_speed_enemy_range),
            fontSize = 8.sp,
            color = palette.textTertiary,
        )
        if (side == 1) {
            SpeedRangeBar(
                theoryMin = row.enemyTheoryMin,
                theoryMax = row.enemyTheoryMax,
                obsMin = row.enemyObsMin,
                obsMax = row.enemyObsMax,
                mySpeed = row.mySpeed,
            )
        }
        Text(
            stringResource(R.string.overlay_speed_matchup, compare),
            fontSize = 9.sp,
            color = palette.textSecondary,
        )
        val natureValue = if (side == 0) {
            myNature?.ifBlank { null } ?: stringResource(R.string.overlay_speed_nature_my_unknown)
        } else {
            val raw = enemyNature?.ifBlank { null }
                ?: stringResource(R.string.overlay_speed_nature_enemy_unknown)
            stringResource(R.string.overlay_speed_nature_inferred, raw)
        }
        Text(
            text = stringResource(R.string.overlay_speed_nature, natureValue),
            fontSize = 9.sp,
            color = palette.textSecondary,
        )
        val ivValue = if (side == 0) {
            myIv?.ifBlank { null } ?: stringResource(R.string.overlay_speed_iv_my_unknown)
        } else {
            enemyIv?.ifBlank { null } ?: stringResource(R.string.overlay_speed_iv_enemy_unknown)
        }
        Text(
            text = stringResource(R.string.overlay_speed_iv, ivValue),
            fontSize = 9.sp,
            color = palette.textSecondary,
        )
        val traitValue = if (side == 0) {
            myTrait?.ifBlank { null } ?: "—"
        } else {
            enemyTrait?.ifBlank { null } ?: stringResource(R.string.overlay_speed_trait_by_form)
        }
        Text(
            text = stringResource(R.string.overlay_speed_trait, traitValue),
            fontSize = 9.sp,
            color = palette.textSecondary,
        )
        row.obsBasis?.let {
            Text(
                stringResource(R.string.overlay_speed_basis, it),
                fontSize = 8.sp,
                color = palette.textTertiary,
                maxLines = 2,
            )
        }
        Text(
            text = if (dreamland) {
                stringResource(R.string.overlay_speed_note_dreamland)
            } else {
                stringResource(R.string.overlay_speed_note_default)
            },
            fontSize = 8.sp,
            color = palette.textTertiary,
            maxLines = 2,
        )
    }
}
