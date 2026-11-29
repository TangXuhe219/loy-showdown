package com.loyshowdown.app.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LocalLoyMotion
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 底部导航「滚动方向驱动自动隐藏」（ADR-051）——状态机 / 嵌套滚动连接器 / 跨端几何。
 *
 * **方向口径（内容 / 滚动语义为准，手指语义仅等价注释）**：
 * - **内容前进**（往下读，滚动位置增加；等价于手指**上**滑）→ **隐藏**
 * - **内容回看**（往上回翻，滚动位置减少；等价于手指**下**滑）→ **显示**
 * 论证见 ADR-051 §二（注意力与导航需求同向 + 拇指与底栏运动学 + 反向方案双重错误 +
 * 业界收敛）。**禁止**在本文件之外另行推断方向语义。
 *
 * 显示侧补充规则（ADR-051 AD-6，仅方向正确不够）：方向迟滞 / 首次隐藏门槛 / 到顶必显 /
 * 不足一屏不隐藏 / 路由切换必显 / **不做**停滚自动复现。
 *
 * ✅ 符合 L1-016（隔离变化点：显隐判定与几何收敛在单点，壳层只消费结果）
 * ✅ 符合 L1-018 反例规避（几何值取自令牌，不硬编码）
 */

/**
 * 底栏显隐状态机。
 *
 * 累计量活在实例内（由 [rememberBottomBarAutoHideState] 记忆），跨重组保持；
 * `reset()` 在路由切换 / 关闭沉浸模式时调用。
 *
 * @param density 用于把 dp 阈值换算成像素（嵌套滚动增量单位为像素）
 */
@Stable
internal class BottomBarAutoHideState(private val density: Density) {

    /** 是否已因滚动方向收起。仅沉浸模式开启时被壳层消费。 */
    var hidden: Boolean by mutableStateOf(false)
        private set

    /** 净前进量（近似「已前进的距离」）；归零即视为回到顶部 → 必显。 */
    private var netForwardPx = 0f

    /** 当前方向累计量；换向即从零重算（方向迟滞）。 */
    private var directionAccumPx = 0f

    private val hysteresisPx = with(density) { HYSTERESIS_DP.dp.toPx() }
    private val firstHidePx = with(density) { FIRST_HIDE_DP.dp.toPx() }

    /**
     * 消费一个纵向滚动增量。
     *
     * @param deltaY **平台无关口径：正值 = 内容前进**（往下读，滚动位置增加，等价手指上滑），
     *   负值 = 内容回看。正负号即 ADR-051 §二 的方向口径，改号等于把方向做反。
     *   ⚠️ Compose 原生增量符号与之**相反**，换算在 [BottomBarScrollConnection] 内完成，
     *   本状态机只认本口径（与 Web 侧 `scrollTop` 增量同构）。
     */
    fun onScrollDelta(deltaY: Float) {
        if (deltaY == 0f) return
        if (deltaY > 0f) {
            // 内容前进 → 隐藏（迟滞 + 首次隐藏门槛）
            directionAccumPx = if (directionAccumPx > 0f) directionAccumPx + deltaY else deltaY
            netForwardPx += deltaY
            if (directionAccumPx >= hysteresisPx && netForwardPx > firstHidePx) hidden = true
        } else {
            // 内容回看 → 显示
            directionAccumPx = if (directionAccumPx < 0f) directionAccumPx + deltaY else deltaY
            netForwardPx = (netForwardPx + deltaY).coerceAtLeast(0f)
            if (directionAccumPx <= -hysteresisPx) hidden = false
            // 到顶必显：净前进量归零说明已回到起点，此处底栏必须在位
            if (netForwardPx == 0f) hidden = false
        }
    }

    /** 复位为显示态（路由切换 / 关闭沉浸模式）。 */
    fun reset() {
        hidden = false
        netForwardPx = 0f
        directionAccumPx = 0f
    }

    private companion object {
        /** 同向累计切换阈值（**行为参数**，非视觉令牌；跨端同值，ADR-051 §3.2）。 */
        const val HYSTERESIS_DP = 24

        /** 首次隐藏所需净前进量（行为参数；跨端同值，ADR-051 §3.2）。 */
        const val FIRST_HIDE_DP = 56
    }
}

/**
 * 把后代滚动容器的纵向增量转成底栏显隐判定的嵌套滚动连接器（ADR-051 AD-5）。
 *
 * 挂在壳层 `NavHost` 的 modifier 上——`NavHost` 是全部屏幕内容的公共祖先，各页自己的
 * `LazyColumn` / `verticalScroll` 消费滚动时会把增量向上冒泡至此，故**无需**逐页改造滚动状态
 * （4 个 tab 根页的滚动状态均为页面私有，壳层不可见；见 ADR-051 AD-5 理由 1）。
 *
 * 只读不消费：本连接器不改变滚动行为，仅旁路观测（`source` 含 `Fling`，惯性同样参与方向判定，
 * 符合「甩动继续隐藏」的预期）。无纵向滚动源的页面（如 ShowdownHub 首页为固定 Column +
 * 横向 Pager）不会产生增量 → 自然退化为「恒显示」，即期望行为。
 */
internal class BottomBarScrollConnection(
    private val state: BottomBarAutoHideState,
) : NestedScrollConnection {

    override fun onPostScroll(
        consumed: Offset,
        available: Offset,
        source: NestedScrollSource,
    ): Offset {
        // ── 符号换算（**全工程唯一一处**依赖 Compose 增量符号约定的地方；改动前必读）──
        // Compose 的嵌套滚动 / 过度滚动通道**不做**「自然滚动」符号转换，直接保留原始指针
        // 增量方向：指针**下移**（手指下滑＝内容回看）为**正**，指针**上移**（手指上滑＝内容
        // 前进）为**负**（仅 Scroll 阶段才翻号；依据 androidx 滚动阶段文档，见 ADR-051 §3.2）。
        //
        // 故此处**取负**，换算成状态机的「前进量为正」口径——该口径与 Web 侧一致
        // （Web 用 `scrollTop` 增量，增加即为前进），使两端状态机语义同构、可逐条对读。
        // ⚠️ 若误按「正值＝前进」直传，显隐方向会**整体做反**（回看时隐藏、前进时显示）。
        state.onScrollDelta(-consumed.y)
        return Offset.Zero
    }
}

/**
 * 记忆底栏显隐状态机（密度变化时重建——配置变更伴随重组，重建代价可忽略）。
 */
@Composable
internal fun rememberBottomBarAutoHideState(): BottomBarAutoHideState {
    val density = LocalDensity.current
    return remember(density) { BottomBarAutoHideState(density) }
}

/**
 * ADR-051 §3.1 跨端几何契约：底栏总高 = `max(令牌总高, 令牌内容区下限 + 系统底部安全区)`。
 *
 * 由调用方作为 `NavigationBar` 的总高约束传入，系统安全区仍由 M3 `NavigationBar` 自带的
 * `windowInsetsPadding(navigationBars)` 在内部避让，故实际内容区 = 总高 − 安全区。
 * 下限项保证三键导航（安全区约 48dp）等大安全区场景下触摸目标不被压垮。
 *
 * 注：安全区在**组合期**读取。安全区变化（旋转 / 手势导航模式切换）均伴随配置变更与重组，
 * 故不会长期停留在旧值。
 */
@Composable
internal fun bottomBarTotalHeight(): Dp {
    val inset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    return maxOf(
        Tokens.Dimensions.BottomNavHeight,
        Tokens.Dimensions.BottomNavMinContentHeight + inset,
    )
}

/**
 * 底栏滑出 / 收起过渡的时长与缓动取自 design-tokens `animation`（ADR-051 §3.3：
 * 时长禁止硬编码，L1-007）。
 *
 * 显隐需**位移 + 尺寸**双动画：仅滑出会保留测量高度、不归还纵向空间；仅收起则无位移感。
 * 位移侧与尺寸侧各需一个规格（`slideInVertically` 要 `IntOffset`，`expandVertically` 要
 * `IntSize`，两者与 `AnimSpecs` 的 `tween<Int>` 均不兼容），二者同源同时长。
 */
@Composable
internal fun bottomBarSlideSpec(): FiniteAnimationSpec<IntOffset> = tween(
    durationMillis = LocalLoyMotion.current.normal,
    easing = FastOutSlowInEasing,
)

/** 尺寸侧规格（供 `expandVertically` / `shrinkVertically`）。 */
@Composable
internal fun bottomBarSizeSpec(): FiniteAnimationSpec<IntSize> = tween(
    durationMillis = LocalLoyMotion.current.normal,
    easing = FastOutSlowInEasing,
)
