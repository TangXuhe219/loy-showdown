package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalDensity
import com.loyshowdown.core.data.model.SpeedTier
import com.loyshowdown.core.data.model.SpeedTierLevel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 速度区间颜色条（右侧固定垂直 5 段色条 + 常驻滑块 + 点击跳转 + 拖动定位）。
 *
 * 对齐 Flutter lib/widgets/speed_tier_color_bar.dart。
 *
 * 视觉结构（从上到下 = [tiers] 传入顺序）：常态 高速（红）→ 中高速（橙）→ 中速（黄）→ 中低速（绿）→ 低速（蓝）；
 * 颠倒速度视图下整体镜像为 低速 → 高速（色段与区间仍一一对应，点击跳转按传入顺序解析）。
 * - 5 个色段等高分布（即使某些区间无形态也保留占位，空区间显示淡色且无文字）
 * - 常驻滑块：白色圆角矩形 + 阴影，跨出颜色条左右各 4dp，随滚动比例上下移动
 *
 * 交互：
 * - **点击跳转**：点击某色段 → [onTierTap] 回调对应区间等级（调用方负责滚动列表）
 * - **拖动定位**：按住色条任意位置上下拖动 → [onDragFraction] 回调手指位置比例（0.0~1.0），
 *   滑块在拖动期间直接跟随手指；拖动结束滑块回落到调用方传入的 [scrollFraction]
 *
 * 数据流（L1-003：组件只渲染，业务计算由调用方传入）：
 * - [tiers] 须为 5 个区间，**按页面展示顺序**传入（常规 = high → low；颠倒速度视图 = low → high，
 *   由调用方用 `SpeedCompareAnalyzer.invertTiers` 镜像后传入）——色段颜色 / 文案 / 点击跳转全部按此序
 * - [scrollFraction] 由调用方监听列表滚动位置计算（0.0 = 顶部/首个展示档，1.0 = 底部/末个展示档）
 * - 点击跳转与拖动定位均通过回调交由调用方执行列表滚动
 *
 * 使用方式：
 * ```kotlin
 * SpeedTierColorBar(
 *     tiers = tiers,
 *     scrollFraction = scrollFraction,
 *     onTierTap = { level -> listState.animateScrollToItem(...) },
 *     onDragFraction = { fraction -> listState.scrollToItem((fraction * total).toInt()) },
 * )
 * ```
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化，速度 5 档为数据语义色见 [SpeedTierColors]）
 */
@Composable
fun SpeedTierColorBar(
    tiers: List<SpeedTier>,
    scrollFraction: Float,
    onTierTap: (SpeedTierLevel) -> Unit,
    onDragFraction: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    // 拖动期间滑块跟随手指，列表滚动监听让位，避免互相拉扯导致抖动（对齐 Flutter 端 _isDragging）。
    var isDragging by remember { mutableStateOf(false) }
    var dragFraction by remember { mutableFloatStateOf(0f) }
    val thumbFraction = if (isDragging) dragFraction else scrollFraction.coerceIn(0f, 1f)

    // 色段兜底：调用方未传入 5 个区间时按等级生成占位（防止空列表导致色条空白）。
    // 置于 BoxWithConstraints 之外，供点击命中映射（segments[index].level）复用——
    // 颠倒速度视图下 tiers 顺序是低速→高速，禁止再按 SpeedTierLevel.entries 下标回查（会跳错档）。
    val segments = if (tiers.isEmpty()) {
        SpeedTierLevel.entries.map { SpeedTier(level = it) }
    } else {
        tiers
    }

    BoxWithConstraints(
        modifier = modifier
            .width(BAR_WIDTH)
            .pointerInput(segments) {
                // 点击色段 → 计算对应区间并回调（detectTapGestures 仅在无拖动时触发，
                // 等价于 Flutter 端用 onTapUp 而非 onTapDown 避免拖动误触发点击）。
                detectTapGestures { offset ->
                    val totalHeight = size.height.toFloat()
                    if (totalHeight <= 0f) return@detectTapGestures
                    val segmentHeight = totalHeight / SpeedTierLevel.COUNT
                    val index = (offset.y / segmentHeight)
                        .toInt()
                        .coerceIn(0, SpeedTierLevel.COUNT - 1)
                    onTierTap(segments[index.coerceIn(segments.indices)].level)
                }
            }
            .pointerInput(Unit) {
                // 拖动任意位置 → 按手指纵向比例滚动列表，滑块跟随手指。
                fun updateDrag(posY: Float) {
                    val totalHeight = size.height.toFloat()
                    if (totalHeight <= 0f) return
                    val fraction = (posY / totalHeight).coerceIn(0f, 1f)
                    dragFraction = fraction
                    onDragFraction(fraction)
                }

                detectVerticalDragGestures(
                    onDragStart = { offset ->
                        isDragging = true
                        updateDrag(offset.y)
                    },
                    onVerticalDrag = { change, _ -> updateDrag(change.position.y) },
                    onDragEnd = {
                        // 退出拖动态，滑块回落到列表实际位置（调用方在 onDragFraction 中
                        // 已同步滚动，scrollFraction 通常与拖拽终点一致）。
                        isDragging = false
                    },
                    onDragCancel = { isDragging = false },
                )
            },
    ) {
        // 记录色条尺寸供滑块定位（px → dp 换算；BoxWithConstraints 的 constraints 仅在其
        // 直接作用域可用，嵌套 Box 无法访问，故此处捕获为局部值）。
        val density = LocalDensity.current.density
        val barHeight = Dp(constraints.maxHeight / density)
        val barWidth = Dp(constraints.maxWidth / density)
        // 滑块高度：占颜色条的 1/5（与一个区间等高），但不小于 24dp、不大于 60dp。
        val thumbHeight = (barHeight / SpeedTierLevel.COUNT).coerceIn(24.dp, 60.dp)
        // 滑块顶部位置：0.0 = 顶部（首个展示档），1.0 = 底部（末个展示档）。
        // 注意运算顺序：Dp * Float（Float 在前会被解析为 Float*Dp 导致无匹配重载）。
        val thumbTop = ((barHeight - thumbHeight) * thumbFraction)
            .coerceIn(0.dp, barHeight - thumbHeight)

        // 色段数据见上方 segments（已按展示顺序解析，此处只消费）。
        Box(modifier = Modifier.fillMaxSize()) {
            // ── 颜色条主体（5 段等高） ──
            Column(modifier = Modifier.fillMaxSize()) {
                segments.forEach { tier ->
                    val isEmpty = tier.groups.isEmpty()
                    val baseColor = SpeedTierColors.getValue(tier.level)
                    val actualColor = if (isEmpty) baseColor.copy(alpha = EMPTY_ALPHA) else baseColor
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .background(actualColor)
                            .border(
                                border = BorderStroke(
                                    width = SEGMENT_DIVIDER_WIDTH,
                                    color = Color.White.copy(alpha = SEGMENT_DIVIDER_ALPHA),
                                ),
                                shape = RectangleShape,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        // 空区间不显示文字；非空区间竖排显示「区间名 形态数」。
                        if (!isEmpty) {
                            Text(
                                text = "${tier.level.label} ${tier.formCount}",
                                color = Color.White,
                                fontSize = Tokens.Text.TinySize,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.rotate(90f),
                            )
                        }
                    }
                }
            }
            // ── 常驻滑块（标记当前滚动位置） ──
            Box(
                modifier = Modifier
                    .offset(x = THUMB_OVERHANG, y = thumbTop)
                    .width(barWidth + 8.dp)
                    .height(thumbHeight)
                    .shadow(
                        elevation = THUMB_SHADOW_ELEVATION,
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                        spotColor = THUMB_SHADOW_COLOR,
                        ambientColor = THUMB_SHADOW_COLOR,
                    )
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(Color.White)
                    .border(
                        width = THUMB_BORDER_WIDTH,
                        color = LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    ),
            )
        }
    }
}

/** 颜色条宽度（对齐 Flutter 56px）。 */
private val BAR_WIDTH: Dp = 56.dp

/** 滑块跨出颜色条左右各 4dp（对齐 Flutter left/right: -4）。 */
private val THUMB_OVERHANG: Dp = (-4).dp

/** 滑块阴影抬升（对齐 Flutter BoxShadow blur 4，offset(0,2)）。 */
private val THUMB_SHADOW_ELEVATION: Dp = 4.dp

/** 滑块阴影颜色（对齐 Flutter Color(0x33000000) /* @theme-fixed: 滑轨投影（固定半透明黑） */）。 */
private val THUMB_SHADOW_COLOR = Color(0x33000000) // @theme-fixed: 滑轨投影（固定半透明黑）

/** 滑块边框宽度（对齐 Flutter border width 0.5）。 */
private val THUMB_BORDER_WIDTH: Dp = 0.5.dp

/** 空区间色段透明度（对齐 Flutter withValues(alpha: 0.15)）。 */
private const val EMPTY_ALPHA = 0.15f

/** 色段间分隔线透明度（对齐 Flutter Colors.white alpha 0.3）。 */
private const val SEGMENT_DIVIDER_ALPHA = 0.3f

/** 色段间分隔线宽度。 */
private val SEGMENT_DIVIDER_WIDTH: Dp = 1.dp

/**
 * 速度 5 档数据语义色（高速→低速：红/橙/黄/绿/蓝）。
 *
 * 来源说明（对齐 Flutter lib/widgets/speed_tier_color_bar.dart 的 _tierColor，
 * 其色值取自 lib/theme/app_colors.dart）：
 * - high（高速）：红 #E84026 = Flutter AppColors.error
 * - midHigh（中高速）：橙 #ED6F21 = Flutter AppColors.warning（与 LoyThemeColors.Warning 同值）
 * - mid（中速）：黄 #FF9800 = Flutter AppColors.radarNormal
 * - midLow（中低速）：绿 #64BB5C = Flutter AppColors.success（与 LoyThemeColors.Success 同值）
 * - low（低速）：蓝 #0A59F7 = Flutter AppColors.primary
 *
 * ⚠️ 本组颜色为「速度区间」数据可视化语义色（与 Tokens.Type 属性色定位一致），
 * 不消费 UI 装饰令牌（L1-007 例外：数据语义色在组件内定义并注明来源）。
 * 暗色模式颜色不变（语义色板固定，对齐 Flutter）。
 */
private val SpeedTierColors: Map<SpeedTierLevel, Color> = mapOf(
    SpeedTierLevel.high to Tokens.SpeedTier.High,
    SpeedTierLevel.midHigh to Tokens.SpeedTier.MidHigh,
    SpeedTierLevel.mid to Tokens.SpeedTier.Mid,
    SpeedTierLevel.midLow to Tokens.SpeedTier.MidLow,
    // 静态数据语义色板（非组合上下文）：low 档取浅色主色常量（v1.7 收敛跟随主色；
    // 本板刻意固定不随暗色切换，见上「暗色模式颜色不变」）
    // @theme-fixed: 速度区间数据语义色板固定（五档红/橙/黄/绿/蓝随游戏语义，暗色不变，对齐 Flutter/Web speedTier）
    SpeedTierLevel.low to Tokens.Colors.Primary,
)
