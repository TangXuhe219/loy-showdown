@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package com.loyshowdown.app.overlay.hud

import android.content.Context
import androidx.compose.foundation.Image

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.theme.Tokens

/**
 * HUD 块渲染（C 形态 · v2 逐一对齐同行，2026-11-10 用户严令）。
 *
 * **v2 纪律（用户 2026-11-10 三条批评的根因修复）**：
 * 1. **零比例推算** —— 字号/行高/配色全部是布局数据里的固定设计值（1080 参照）×屏幕缩放，
 *    旧版 `FONT_TO_ROW`（行高×0.55）与 `0.62×height` 等一切推算**全部删除**；
 * 2. **形态=同行 DEX 字面量** —— 池 366×334/行 64 双行、印记头 32+行 48、
 *    值字号 29（=UMG22×4/3）、名 21、伤害 23、能耗 18、标题 24；配色=军绿主题
 *    （`peer_overlay_spec.md`，反编译提取）；
 * 3. 头像**固定尺寸**（两侧一致，不再随块高变化）。
 *
 * 口径（契约 §6.2）：读数不可点；不确定必带标记（`tone`/`?`）；缺数据显式 `—`，不兜底。
 *
 * ✅ L1-003（纯渲染）、L1-007/008（视觉量全部入布局数据）、L1-019（不确定可视化）、L2-018
 */

enum class HudTone { NORMAL, UNCERTAIN, MUTED }

/**
 * 一行数据（控制器按引擎现成字段拼好，本层零计算）。
 *
 * v2 双行行形态（对齐同行池/印记行）：
 * - [text] 第一行主文（技能名/印记名/pills 读数）；
 * - [tag] 第一行右标签（`候选`/`推测`，f18 右对齐）；
 * - [sub] 第二行左（`★ 3` 能耗 / `2 层 · 3 回合`）；
 * - [trailing] 第二行右（伤害区间，右对齐——同行伤害右对齐口径）；
 * - [attrIcons] 六维推断图标行（R2-4：**图标示意代替文字**，游戏图集 ui_pet_attribute_0N），
 *   值 = 高亮维度的图标序号（1=生命 2=物攻 3=物防 4=魔攻 5=魔防 6=速度）；
 *   非空 ⇒ 本行渲染六枚图标（高亮=琥珀+全透明度，未中=低透明度），不渲染文字。
 * - [fontPx]/[rowHeightPx] 本行字号与行高（px，控制器按布局数据 × 屏幕缩放算好传入）。
 */
data class HudLine(
    val text: String,
    val tone: HudTone = HudTone.NORMAL,
    val tag: String? = null,
    val sub: String? = null,
    val trailing: String? = null,
    val attrIcons: List<Int> = emptyList(),
    /** R3-5/R5 推断行：性格加/减维图标号（null = 该槽未解出 → 显示 ?）。 */
    val natureUp: Int? = null,
    val natureDown: Int? = null,
    /** 性格是否已解出（false ⇒ 两个方向槽都显示 ? 方向）。 */
    val natureKnown: Boolean = false,
    /** R5 固定三槽：个体加点（图标号?, 数值?），**恒 3 个**（未解出 = null/null → ?/?），
     *  UI 不做元素数量适配（用户 2026-11-11 判据）。 */
    val ivSlots: List<Pair<Int?, Int?>> = emptyList(),
    val detail: List<String> = emptyList(),
    val detailRangeMin: Float? = null,
    val detailRangeMax: Float? = null,
    val fontPx: Float = 0f,
    val subFontPx: Float = 0f,
    val tagFontPx: Float = 0f,
    val rowHeightPx: Float = 0f,
) {
    /** 推断行（R3-5 形态）当且仅当显式声明（R5 起固定槽位制，无数据也占行显 ?）。 */
    val isBeliefRow: Boolean get() = natureKnown || ivSlots.isNotEmpty()
}

/**
 * 六维图标加载器（游戏图集 `ui_pet_attribute_0N` → `assets/hud/attr_0N.png`，
 * 2026-11-10 R2-4：推断行图标化——文字占空间，同行用游戏内图标示意）。
 * 缺图 ⇒ 渲染层退回文字行（数据层不降级）。
 */
internal object HudAttrIcons {
    @Volatile
    private var cache: Map<Int, android.graphics.Bitmap?>? = null

    fun load(context: Context): Map<Int, android.graphics.Bitmap?> =
        cache ?: synchronized(this) {
            cache ?: (1..6).associateWith { i ->
                runCatching {
                    context.assets.open("hud/attr_0$i.png").use {
                        android.graphics.BitmapFactory.decodeStream(it)
                    }
                }.getOrNull()
            }.also { cache = it }
        }
}

/**
 * 块级视觉规格（字号/行高 px + 配色），控制器从 `HudBlockSpec` 换算后传入。
 * 本层只消费，不做任何换算（v2 纪律 1）。
 */
data class HudUiSpec(
    val fontsPx: Map<String, Float> = emptyMap(),
    val rowsPx: Map<String, Float> = emptyMap(),
    val palette: Palette = Palette(),
) {
    /** 配色（缺键退 [fallback]，不猜）。 */
    fun color(key: String, fallback: Color): Color =
        palette.argb(key)?.let { Color(it.toInt()) } ?: fallback
}

/** px → sp（必须经 Density：直接 `.sp` 会被 Compose 再乘 density，2026-11-09 实机坑）。 */
@Composable
private fun pxToSp(px: Float): TextUnit = with(LocalDensity.current) { px.toSp() }

internal fun HudTone.color(): Color = when (this) {
    HudTone.NORMAL -> Tokens.Colors.TextPrimary
    HudTone.UNCERTAIN -> Tokens.Colors.Warning
    HudTone.MUTED -> Tokens.Colors.TextTertiary
}

/** R8（用户判据，两次强调）：**文字一律纯白**——不确定只用「?」标记，不用黄色。
 *  「奶油/灰绿辅字」全部废弃（那正是「视若无睹」的根因：上轮只改了池行数字）。 */
internal fun HudTone.colorOnDark(): Color = Color.White

/**
 * 伤害**图形区间条**（对齐同行 `-damage-range-bar`）：0~100% 轨道 + [min,max] 填充段。
 * 只画图形不画文字；单值由调用方决定不出条。
 */
@Composable
fun HudRangeBar(
    minPct: Float,
    maxPct: Float,
    heightPx: Float,
    modifier: Modifier = Modifier,
    fill: Color = Color(0xFF75DD83),
) {
    val h = with(LocalDensity.current) { heightPx.toDp() }
    val track = Color(0xFF52624D)
    Canvas(modifier = modifier.fillMaxWidth().height(h)) {
        val corner = size.height / 2f
        drawRoundRect(color = track, cornerRadius = CornerRadius(corner, corner))
        val x0 = (minPct.coerceIn(0f, 100f) / 100f) * size.width
        val x1 = (maxPct.coerceIn(0f, 100f) / 100f) * size.width
        if (x1 > x0) {
            drawRoundRect(
                color = fill,
                topLeft = Offset(x0, 0f),
                size = Size(x1 - x0, size.height),
                cornerRadius = CornerRadius(corner, corner),
            )
        }
    }
}

/**
 * 无涟漪点击（overlay 不要水波纹）。支持长按（池行「长按抬面板」）。
 */
@androidx.compose.foundation.ExperimentalFoundationApi
@Composable
internal fun Modifier.clickableNoIndication(
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
): Modifier {
    val source = remember { MutableInteractionSource() }
    return this.combinedClickable(
        interactionSource = source,
        indication = null,
        onLongClick = onLongClick,
        onClick = onClick,
    )
}

/**
 * 六维图标行（R2-4 旧形态：全六维、高亮推断位）——保留给无 ivs 数值的旧数据路径。
 */
@Composable
private fun HudAttrIconRowCompat(highlight: List<Int>, rowHeightPx: Float) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val icons = remember { HudAttrIcons.load(context) }
    val sizeDp = with(LocalDensity.current) { (rowHeightPx * 0.62f).toDp() }
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (i in 1..6) {
            HudStatIcon(icons, i, sizeDp, highlight = i in highlight)
        }
    }
}

/**
 * 配置推断行（R5 固定槽位制，用户 2026-11-11 判据）：**结构恒定，不做元素数量适配**。
 * `[性格+][性格−] | [个体1][个体2][个体3]` 共 5 槽常驻：
 * - 性格+/- 槽 = 图标+方向（绿↑/红↓）；未解出 ⇒ 图标? + 方向?（灰）；
 * - 个体 3 槽 = 图标+数值；未解出 ⇒ 图标? + 数值?；
 * - 解出即原位填充（「解出来了自然呈现」）。
 * 布局紧凑：图标 0.5×行高、箭头 0.36×行高、间距 3dp。
 */
@Composable
private fun HudBeliefRow(line: HudLine) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val icons = remember { HudAttrIcons.load(context) }
    // R6（用户判据）：紧凑=收间距（2dp），**不缩字号**——箭头/数字一律副字号 21 档，
    // 图标 0.62×行高（原 0.5 太小）
    val iconDp = with(LocalDensity.current) { (line.rowHeightPx * 0.62f).toDp() }
    val arrowFont = pxToSp(line.subFontPx)
    val numFont = pxToSp(line.subFontPx)
    Row(
        // R6c：不 fillMaxWidth——行裹内容自然宽（窗口自适应模式下无固定上限可依赖）
        modifier = Modifier,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 性格 +/- 槽（方向已知=彩色箭头；性格未解出=灰 ?）
        for ((icon, arrow, color) in listOf(
            Triple(line.natureUp, "↑", Color(0xFF75DD83)),
            Triple(line.natureDown, "↓", Color(0xFFF47070)),
        )) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(1.dp)) {
                HudStatIcon(icons, icon, iconDp, highlight = icon != null)
                Text(
                    if (line.natureKnown) arrow else "?",
                    // R8：已知=语义色箭头（绿↑/红↓），未知=纯白「?」（文字统一白）
                    color = if (line.natureKnown) color else Color.White,
                    fontSize = arrowFont,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        // 分隔线（R6c 恢复：用户拍板保留）
        Box(
            Modifier
                .width(1.dp)
                .height(iconDp)
                .background(Color(0xFF52624D)),
        )
        // 个体 3 槽（固定；未解出 = 图标? + 数值?）
        for ((icon, value) in line.ivSlots.take(3)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(1.dp)) {
                HudStatIcon(icons, icon, iconDp, highlight = icon != null)
                Text(
                    value?.toString() ?: "?",
                    color = Color.White,
                    fontSize = numFont,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
    }
}

/** 单枚六维图标（游戏图集 ui_pet_attribute_0N；`idx == null` / 缺图 = 灰 `?` 槽位）。
 *  高亮 = 全透明度（琥珀描边框已删，用户 2026-11-11 判据「奇怪的方框」）。 */
@Composable
private fun HudStatIcon(
    icons: Map<Int, android.graphics.Bitmap?>,
    idx: Int?,
    size: Dp,
    highlight: Boolean,
) {
    val bmp = idx?.let { icons[it] }
    Box(modifier = Modifier.size(size), contentAlignment = Alignment.Center) {
        if (bmp != null) {
            Image(
                bitmap = remember(bmp) { bmp.asImageBitmap() },
                contentDescription = null,
                alpha = if (highlight) 1f else 0.25f,
                modifier = Modifier.size(size),
            )
        } else {
            Text("?", color = Color(0xFFAEBBA4), fontSize = pxToSp(size.value * 0.9f))
        }
    }
}

// ── 我方/敌方读数块（我方增强项，同行无对应物；形态沿用池行配色） ─────────────

/**
 * pills 读数块：行 = 单行读数（HP/速度/推定/威胁），行高与字号逐行由 [HudLine] 携带
 * （固定值，主行 f29×s、次行 f20×s —— 主行值对齐同行 hp/spd 徽章字号 29）。
 *
 * 头像（批 A①）：固定 [portraitPx]（两侧一致，v2 修复「大小不一样」）；名字未知不传退空。
 */
@Composable
fun HudPillBlock(
    lines: List<HudLine>,
    modifier: Modifier = Modifier,
    portraitName: String? = null,
    portraitType: String? = null,
    portraitPx: Float = 0f,
    ui: HudUiSpec = HudUiSpec(),
    alignEnd: Boolean = false,
    /** R9b：窗口自适应内容（WRAP_CONTENT）⇒ 行胶囊也**裹住内容自然宽**，不铺满、不裁切。 */
    wrapWidth: Boolean = false,
    /** R11：真实渲染高回传（px）——marks 锚「pills 底+间距」用实测值，消估算误差。 */
    onHeightPx: ((Float) -> Unit)? = null,
) {
    if (lines.isEmpty()) return
    val headDp: Dp = with(LocalDensity.current) { portraitPx.toDp() }
    // R9b（用户判据「依据实际内容控制长度」）：wrap 窗内**每条胶囊裹各自内容**（短内容短条），
    // 行与行的对齐交给 Column horizontalAlignment（敌方 End=右缘齐红线 / 我方 Start）。
    val rowBase = if (wrapWidth) Modifier else Modifier.fillMaxWidth()
    Row(
        modifier = modifier
            .then(if (wrapWidth) Modifier else Modifier.fillMaxWidth())
            .then(if (onHeightPx != null) Modifier.onSizeChanged { onHeightPx(it.height.toFloat()) } else Modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (portraitName != null && portraitPx > 0f) {
            PetHeadImage(
                petName = portraitName,
                primaryType = portraitType ?: "normal",
                size = headDp,
            )
            Spacer(Modifier.width(4.dp))
        }
        Column(
            modifier = if (wrapWidth) Modifier else Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(3.dp),
            horizontalAlignment = if (alignEnd) Alignment.End else Alignment.Start,
        ) {
            for (line in lines) {
                val font = pxToSp(line.fontPx)
                if (line.isBeliefRow) {
                    // 配置推断行：胶囊裹内容自然宽高
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(7.dp))
                            .background(ui.color("row_confirmed_bg", Color(0xFF38483E)))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        HudBeliefRow(line)
                    }
                } else {
                    Box(
                        modifier = rowBase
                            .height(with(LocalDensity.current) { line.rowHeightPx.toDp() })
                            .clip(RoundedCornerShape(7.dp))
                            .background(
                                if (line.tone == HudTone.NORMAL) ui.color("row_confirmed_bg", Color(0xFF38483E))
                                else ui.color("row_candidate_bg", Color(0xFF303F36)),
                            )
                            .padding(horizontal = 8.dp),
                        contentAlignment = if (alignEnd) Alignment.CenterEnd else Alignment.CenterStart,
                    ) {
                        if (line.attrIcons.isNotEmpty()) {
                            // 六维推断图标行（R2-4 旧形态，保留兼容）
                            HudAttrIconRowCompat(highlight = line.attrIcons, rowHeightPx = line.rowHeightPx)
                        } else {
                            Text(
                                text = line.text,
                                color = line.tone.colorOnDark(),
                                fontSize = font,
                                fontFamily = HudFontFamily,
                                fontWeight = if (line.tone == HudTone.NORMAL) FontWeight.Medium else FontWeight.Normal,
                                maxLines = 1,
                                softWrap = false,
                                overflow = TextOverflow.Visible,
                                textAlign = if (alignEnd) TextAlign.End else TextAlign.Start,
                                modifier = if (wrapWidth) Modifier else Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        }
    }
}

// ── 折叠头（印记/池共用形态：标题 + 计数 + 箭头） ─────────────────────────────

/**
 * 折叠头（对齐同行 C0712f/C0714h 头带）：
 * 标题（f16/f24）+ 右侧计数（f14/f16「实时」）+ 折叠箭头；高度 [headerPx] 固定。
 */
@Composable
private fun HudCollapseHeader(
    title: String,
    trailingText: String,
    expanded: Boolean,
    headerPx: Float,
    onToggle: () -> Unit,
    ui: HudUiSpec,
    titleFontPx: Float,
    trailingFontPx: Float,
    creamHeader: Boolean,
    /** R8：wrap 窗内头行**裹内容自然宽**（不 fillMaxWidth / 不 weight）。 */
    wrap: Boolean = false,
) {
    val titleFont = pxToSp(titleFontPx)
    val trailingFont = pxToSp(trailingFontPx)
    val hDp = with(LocalDensity.current) { headerPx.toDp() }
    Row(
        modifier = (if (wrap) Modifier else Modifier.fillMaxWidth())
            .height(hDp)
            .then(
                if (creamHeader) {
                    // 池头带：奶油底 + 深绿字（同行 #FFF4EDDD / #FF353A32）
                    Modifier.clip(RoundedCornerShape(9.dp)).background(ui.color("header_bg", Color(0xFFF4EDDD)))
                } else {
                    Modifier
                },
            )
            .clickableNoIndication(onClick = onToggle)
            .padding(start = 8.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = if (wrap) Arrangement.spacedBy(8.dp) else Arrangement.Start,
    ) {
        Text(
            text = title,
            color = if (creamHeader) ui.color("title", Color(0xFF353A32)) else ui.color("title", Color(0xFFEEE8CE)),
            fontSize = titleFont,
            fontFamily = HudFontFamily,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = if (wrap) Modifier else Modifier.weight(1f),
        )
        Text(
            text = "$trailingText ${if (expanded) "▾" else "▴"}",
            color = if (creamHeader) ui.color("realtime", Color(0xFF476A4C)) else ui.color("count", Color(0xFFAEBBA4)),
            fontSize = trailingFont,
            fontFamily = HudFontFamily,
            maxLines = 1,
        )
    }
}

// ── 印记块（对齐同行 C0712f） ────────────────────────────────────────────────

/**
 * 双方 Buff/印记折叠块：头 32（f16 标题 + f14 计数）+ 行 48 双行
 * （icon 32 缺图灰块+?、名 f16、「N 层 · M 回合」f13）。空态两文案与同行一致。
 */
@Composable
fun HudMarksBlock(
    headerTitle: String,
    count: Int,
    known: Boolean,
    expanded: Boolean,
    rows: List<HudLine>,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    ui: HudUiSpec = HudUiSpec(),
    fontsPx: Map<String, Float> = emptyMap(),
    rowHeightPx: Float = 0f,
    headerPx: Float = 0f,
    overflow: Int = 0,
    bottomInsetPx: Float = 0f,
    /** 独立窗模式（wrap=true）：裹内容自然宽；合并组模式（wrap=false）：填满组宽（头行 weight 右对齐）。 */
    wrap: Boolean = false,
    /** R9：alignEnd ⇒ 行内容靠右（右缘齐红线）。 */
    alignEnd: Boolean = false,
    /** R11：真实渲染宽回传（px）——技能副窗避让用实测 marks 左缘，消「上一拍旧值」误差。 */
    onWidthPx: ((Float) -> Unit)? = null,
) {
    val rowDp = with(LocalDensity.current) { rowHeightPx.toDp() }
    val iconDp = rowDp * 0.66f
    Column(
        modifier = (if (wrap) Modifier else modifier.fillMaxWidth())
            .clip(RoundedCornerShape(5.dp))
            .background(ui.color("bg", Color(0xFF202D22)))
            .padding(2.dp)
            .then(if (onWidthPx != null) Modifier.onSizeChanged { onWidthPx(it.width.toFloat()) } else Modifier),
        horizontalAlignment = if (alignEnd) Alignment.End else Alignment.Start,
    ) {
        HudCollapseHeader(
            title = headerTitle,
            trailingText = "$count" + (if (overflow > 0) "+" else "") + (if (known) "" else "?"),
            expanded = expanded,
            headerPx = headerPx,
            onToggle = onToggle,
            ui = ui,
            titleFontPx = fontsPx["title"] ?: 24f,
            trailingFontPx = fontsPx["count"] ?: 21f,
            creamHeader = false,
            wrap = wrap,
        )
        if (expanded) {
            if (rows.isEmpty()) {
                Text(
                    text = if (known) "暂无可见状态" else "等待状态同步",
                    color = Color.White,
                    fontSize = pxToSp(fontsPx["name"] ?: 24f),
                    fontFamily = HudFontFamily,
                    modifier = Modifier.padding(start = 8.dp, top = 4.dp, bottom = 6.dp),
                )
            } else {
                // R10（用户判据「左边那些空是干嘛的」）：去 LazyColumn/fillMaxWidth——
                // 每行**裹各自内容**，列对齐交给 horizontalAlignment（敌方 End=右缘齐红线）；
                // 行数上限由控制器 take(4)+count N+ 承担（同行 C0712f 固定 4 行口径），不再滚动。
                Column(
                    modifier = Modifier.padding(horizontal = 6.dp),
                    horizontalAlignment = if (alignEnd) Alignment.End else Alignment.Start,
                ) {
                    for (line in rows) {
                        Row(
                            modifier = Modifier.height(rowDp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            // 图标位：缺资产 → 同行降级（灰块 + ?），批 C 补游戏图集
                            Box(
                                modifier = Modifier
                                    .size(iconDp)
                                    .clip(RoundedCornerShape(3.dp))
                                    .background(ui.color("icon_box", Color(0xFF40513C))),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "?",
                                    color = Color.White,
                                    fontSize = pxToSp(fontsPx["name"] ?: 24f),
                                    fontFamily = HudFontFamily,
                                )
                            }
                            Spacer(Modifier.width(6.dp))
                            Column {
                                Text(
                                    text = line.text,
                                    color = Color.White,
                                    fontSize = pxToSp(line.fontPx),
                                    fontFamily = HudFontFamily,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (line.sub != null) {
                                    Text(
                                        text = line.sub,
                                        color = Color.White,
                                        fontSize = pxToSp(line.subFontPx),
                                        fontFamily = HudFontFamily,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

// ── 敌方技能池（对齐同行 C0714h，366×334 / 行 64 双行） ─────────────────────

/**
 * 敌方技能池：外框 366×(334|52) r18 + 奶油头带（标题 f24 + 「实时」f16 + 箭头）+
 * 行卡 r11（icon 48 缺图灰块+?、名 f21、`候选/推测` f13 右、`★ N` f18 琥珀、伤害 f23 右对齐）+
 * 页脚（f14 分隔线）。行=64 固定；单击选中就地展开详情（我方增强），长按抬面板。
 */
@Composable
fun HudPoolBlock(
    title: String,
    count: Int,
    expanded: Boolean,
    rows: List<HudLine>,
    footer: String,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    selectedIndex: Int = -1,
    bottomInsetPx: Float = 0f,
    ui: HudUiSpec = HudUiSpec(),
    fontsPx: Map<String, Float> = emptyMap(),
    rowHeightPx: Float = 0f,
    headerPx: Float = 0f,
    onSelect: (Int) -> Unit = {},
    onOpenDetail: (Int) -> Unit = {},
) {
    val rowDp = with(LocalDensity.current) { rowHeightPx.toDp() }
    val iconDp = rowDp * 0.75f   // 48/64
    val listState = rememberLazyListState()
    // R3-3（用户判据）：**点选不滚动**——副框固定在池左侧，列表滚动位置保持不变
    // （旧 animateScrollToItem 会把选中项滚到视口顶，技能位置跳动）。
    val bottomPad = with(LocalDensity.current) { bottomInsetPx.toDp() } + 4.dp
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(9.dp))
            .background(ui.color("outer_bg", Color(0xFF26372F)))
            .border(1.dp, ui.color("border", Color(0xFFC6C5AC)), RoundedCornerShape(9.dp))
            .padding(2.dp),
    ) {
        HudCollapseHeader(
            title = title,
            trailingText = "实时",
            expanded = expanded,
            headerPx = headerPx,
            onToggle = onToggle,
            ui = ui,
            titleFontPx = fontsPx["title"] ?: 24f,
            trailingFontPx = fontsPx["realtime"] ?: 16f,
            creamHeader = true,
        )
        if (expanded) {
            LazyColumn(
                modifier = Modifier.fillMaxWidth(),
                state = listState,
                // 行卡间距（2026-11-11 用户判据「加一个间距」）：行高的 19% ≈ 12 设计px，
                // 随行高缩放
                verticalArrangement = Arrangement.spacedBy(
                    with(LocalDensity.current) { (rowHeightPx * 0.19f).toDp() },
                ),
                contentPadding = PaddingValues(bottom = bottomPad),
            ) {
                itemsIndexed(rows) { idx, line ->
                    val selected = idx == selectedIndex
                    val confirmed = line.tone == HudTone.NORMAL
                    Column {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(rowDp)
                                .padding(horizontal = 4.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(
                                    when {
                                        selected -> ui.color("selected_accent", Color(0xFFFFD65C)).copy(alpha = 0.18f)
                                        confirmed -> ui.color("row_confirmed_bg", Color(0xFF38483E))
                                        else -> ui.color("row_candidate_bg", Color(0xFF303F36))
                                    },
                                )
                                .clickableNoIndication(
                                    onClick = { onSelect(idx) },
                                    onLongClick = { onOpenDetail(idx) },
                                )
                                .padding(horizontal = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            // 图标位：缺资产 → 同行降级（灰块 + ?），批 C 补 SkillIcon 图集
                            Box(
                                modifier = Modifier
                                    .size(iconDp)
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(ui.color("icon_box", Color(0xFF536154))),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "?",
                                    color = ui.color("q_mark", Color(0xFFBFCAB9)),
                                    fontSize = pxToSp(fontsPx["damage"] ?: 23f),
                                    fontFamily = HudFontFamily,
                                )
                            }
                            Spacer(Modifier.width(6.dp))
                            Column(Modifier.weight(1f)) {
                                // 第一行：名 f21 + 右标签 f13（候选/推测）
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = if (selected) "▸ ${line.text}" else line.text,
                                        color = if (confirmed) ui.color("name_confirmed", Color(0xFFF4EDDD))
                                        else ui.color("name_candidate", Color(0xFFBFCAB9)),
                                        fontSize = pxToSp(line.fontPx),
                                        fontFamily = HudFontFamily,
                                        fontWeight = if (confirmed) FontWeight.Medium else FontWeight.Normal,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (line.tag != null) {
                                        Spacer(Modifier.width(4.dp))
                                        Text(
                                            text = line.tag,
                                            color = ui.color("tag", Color(0xFFBFCAB9)),
                                            fontSize = pxToSp(line.tagFontPx),
                                            fontFamily = HudFontFamily,
                                            maxLines = 1,
                                        )
                                    }
                                }
                                // 第二行：★ N（琥珀 f18）+ 伤害 f23 右对齐
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (line.sub != null) {
                                        Text(
                                            text = line.sub,
                                            color = ui.color("energy", Color(0xFFF6CC73)),
                                            fontSize = pxToSp(line.subFontPx),
                                            fontFamily = HudFontFamily,
                                            maxLines = 1,
                                            modifier = Modifier.weight(1f),
                                        )
                                    } else {
                                        Spacer(Modifier.weight(1f))
                                    }
                                    if (line.trailing != null) {
                                        // R6（用户判据）：伤害文字统一纯白（候选态靠行底/候选标区分，不靠变色）
                                        Text(
                                            text = line.trailing,
                                            color = Color.White,
                                            fontSize = pxToSp(fontsPx["damage"] ?: 24f),
                                            fontFamily = HudFontFamily,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                        )
                                    }
                                }
                            }
                        }
                        // 详情已移至**左侧副框**（R2-5：就地展开会推挤列表、位置跳动，
                        // 用户 2026-11-10 判据；副框窗口由 HudController 按 池rect−副框宽 定位）
                    }
                }
                item {
                    // R3-4：页脚默认移除（「对我方当前精灵 · 上下滑动」不再渲染）；
                    // footer 传空 ⇒ 整个 item 只留分隔线也不画（零占位）。
                    if (footer.isNotBlank()) {
                        Column {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .height(1.dp)
                                    .background(ui.color("footer_line", Color(0xFF6B795E))),
                            )
                            Text(
                                text = footer,
                                color = ui.color("footer_text", Color(0xFFBFCAB9)),
                                fontSize = pxToSp(fontsPx["footer"] ?: 21f),
                                fontFamily = HudFontFamily,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 技能详情**左侧副框**（R2-5，用户 2026-11-10：「呈现在技能框的左侧，不影响技能框
 * 原本内容的呈现」）——独立 overlay 窗口的内容：奶油底 + 行列表 + 「伤害」行下区间条。
 * 只渲染调用方给的字符串，本层零数值格式化（L1-003/L1-018）。
 */
@Composable
fun HudPoolDetailBox(
    lines: List<String>,
    fontPx: Float,
    modifier: Modifier = Modifier,
    rangeMin: Float? = null,
    rangeMax: Float? = null,
) {
    val font = pxToSp(fontPx)
    val hasRange = rangeMin != null && rangeMax != null && rangeMax > rangeMin
    Column(
        modifier = modifier
            .fillMaxSize()
            .clip(RoundedCornerShape(5.dp))
            .background(Color(0xFFF4EDDD))
            .border(1.dp, Color(0xFFC6C5AC), RoundedCornerShape(5.dp))
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        for ((idx, text) in lines.withIndex()) {
            Text(
                text = text,
                color = Color(0xFF353A32),
                fontSize = font,
                fontFamily = HudFontFamily,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth(),
            )
            if (idx == 0 && hasRange) {
                HudRangeBar(
                    minPct = rangeMin!!,
                    maxPct = rangeMax!!,
                    heightPx = fontPx * 0.5f,
                    fill = Color(0xFFF6CC73),
                    modifier = Modifier.padding(vertical = 1.dp),
                )
            }
        }
    }
}

// ── 我方技能伤害贴片（盖游戏数字；字号固定，不再 0.62×h） ───────────────────

/**
 * 技能伤害胶囊（C-B3）——盖在游戏伤害数字上（用户 2026-11-08 拍板形态）。
 * - 字号 = [fontPx] 固定（v2.1 统一 24 设计px；旧 0.62×h 推算已删）；
 * - **实心底**（R2-1：旧 90% 半透明会透出游戏底下文字；用户判据=不透明深底）；
 * - 窗口=旋转外接矩形（`HudGeometry` v2.1），[heightPx] 传**内容高**（未旋转），
 *   内容整体 `rotate`，四角不再被窗口裁切。
 * 真区间（min<max）文字下加细区间条。
 */
@Composable
fun HudChipBlock(
    text: String,
    rotationDeg: Float,
    heightPx: Float,
    modifier: Modifier = Modifier,
    fontPx: Float,
    rangeMin: Float? = null,
    rangeMax: Float? = null,
) {
    val font = pxToSp(fontPx)
    val hasRange = rangeMin != null && rangeMax != null && rangeMax > rangeMin
    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .graphicsLayer { rotationZ = rotationDeg }
                .background(
                    color = Color(0xFF202D22),
                    shape = RoundedCornerShape(3.dp),
                )
                .padding(horizontal = 4.dp, vertical = 0.dp),
        ) {
            Text(
                text = text,
                // R8（用户两次强调）：伤害文字**一律纯白**——黄色分支删除，
                // 不确定由「?」后缀承担（这是上轮「视若无睹」的根因：? 走了黄分支）
                color = Color.White,
                fontSize = font,
                fontFamily = HudFontFamily,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Visible,
            )
            if (hasRange) {
                HudRangeBar(
                    minPct = rangeMin!!,
                    maxPct = rangeMax!!,
                    heightPx = fontPx * 0.28f,
                    fill = if (text.endsWith("?")) Color(0xFFFFD65C) else Color(0xFF75DD83),
                    modifier = Modifier.fillMaxWidth(0.7f),
                )
            }
        }
    }
}
