package com.loyshowdown.core.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.TweenSpec
import androidx.compose.animation.core.tween

/**
 * Android 动效唯一入口（ADR-286）。
 *
 * 数值**只消费** `packages/design-tokens/tokens.json → animation`，禁止在页面里手写毫秒/曲线：
 * - 100ms 按压微交互 / 150ms 退出 / 220ms 切换主音 / 300ms Push·容器变换 / 500ms 大范围
 * - standard(0.4,0,0.2,1) / decelerate(0,0,0.2,1) / accelerate(0.4,0,1,1) / emphasized(0.33,0,0.25,1)
 *
 * ✅ 符合 L1-007/L1-008（令牌单一真相源）、L2-018（交互动效令牌收敛）
 */
object LoyMotionSpec {

    const val MicroMs: Int = Tokens.Anim.DurationMicroMs
    const val FastMs: Int = Tokens.Anim.DurationFastMs
    const val SwitchMs: Int = Tokens.Anim.DurationSwitchMs
    const val NormalMs: Int = Tokens.Anim.DurationNormalMs
    const val SlowMs: Int = Tokens.Anim.DurationSlowMs

    /** 常规/双向：状态切换、选中、颜色。 */
    val Standard: Easing = CubicBezierEasing(0.4f, 0f, 0.2f, 1f)

    /** 进入：快出慢停。 */
    val Decelerate: Easing = CubicBezierEasing(0f, 0f, 0.2f, 1f)

    /** 退出：慢出加速离开。 */
    val Accelerate: Easing = CubicBezierEasing(0.4f, 0f, 1f, 1f)

    /** 位置/尺寸移动（共享元素、容器变换）。 */
    val Emphasized: Easing = CubicBezierEasing(0.33f, 0f, 0.25f, 1f)

    /** 页面进入（300ms）。 */
    fun <T> enter(): TweenSpec<T> = tween(NormalMs, easing = Decelerate)

    /** 页面/内容退出（220ms）。 */
    fun <T> exit(): TweenSpec<T> = tween(SwitchMs, easing = Accelerate)

    /** Tab / 视图切换（220ms）。 */
    fun <T> switch(): TweenSpec<T> = tween(SwitchMs, easing = Standard)

    /** 共享元素 / 容器变换（300ms）。 */
    fun <T> move(): TweenSpec<T> = tween(NormalMs, easing = Emphasized)

    /** 微交互（按压、hover 反馈，100ms）。 */
    fun <T> micro(): TweenSpec<T> = tween(MicroMs, easing = Standard)
}
