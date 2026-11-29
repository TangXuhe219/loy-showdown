package com.loyshowdown.core.ui.components
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale

import androidx.compose.animation.*
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import com.loyshowdown.core.ui.theme.LocalLoyMotion

/**
 * 动画工具 — 统一微交互动画规格。
 *
 * 所有动画时长/缓动取自 tokens.json -> animation，禁止在组件中硬编码。
 *
 * ✅ 符合 L1-007（禁止硬编码配置）、L1-008（配置集中管理）
 */
object AnimSpecs {

    /** 淡入动画（时长随动效档，ADR-274 A9）。 */
    @Composable
    fun fadeIn(): FiniteAnimationSpec<Float> =
        tween(durationMillis = LocalLoyMotion.current.normal, easing = FastOutSlowInEasing)

    /** 滑动进入。 */
    @Composable
    fun slideIn(): FiniteAnimationSpec<Int> =
        tween(durationMillis = LocalLoyMotion.current.normal, easing = FastOutSlowInEasing)

    /** 展开/折叠动画。 */
    @Composable
    fun expand(): FiniteAnimationSpec<Int> =
        tween(durationMillis = LocalLoyMotion.current.normal, easing = FastOutSlowInEasing)
}

/**
 * 按压缩放动画 — 返回根据目标缩放比例计算得到的动画值。
 *
 * @param targetScale 目标缩放比例（如按下时 0.96f，恢复时 1f）
 * @return 当前帧的缩放值
 */
@Composable
fun scaleAnim(targetScale: Float): Float {
    val anim by animateFloatAsState(
        targetValue = targetScale,
        animationSpec = tween(
            durationMillis = LocalLoyMotion.current.fast,
            easing = FastOutSlowInEasing,
        ),
        label = "scaleAnim",
    )
    return anim
}

/**
 * 按压缩放修饰符 — 卡片/按钮点击时微缩放反馈。
 *
 * **必须传入与 `clickable` 相同的 [interactionSource]**：
 * 旧版无参实现自建 `MutableInteractionSource` 却从未接入点击源，`isPressed` 恒 false
 * ⇒ 按压动效全程静默空转（LocalTeamCard 即此形态，ADR-342 修正）。删除无参重载防再犯。
 *
 * 用法：
 * ```
 * val src = remember { MutableInteractionSource() }
 * Modifier
 *     .clickable(interactionSource = src, indication = LocalIndication.current, onClick = ...)
 *     .pressScale(src)
 * ```
 *
 * @param interactionSource 与点击修饰符共用的交互源（决定「何时算按下」）
 * @param targetScale 按下时的目标缩放（默认 `Tokens.Anim.PressScale` 0.96）
 */
@Composable
fun Modifier.pressScale(
    interactionSource: MutableInteractionSource,
    targetScale: Float = com.loyshowdown.core.ui.theme.Tokens.Anim.PressScale,
): Modifier {
    val isPressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (isPressed) targetScale else 1f,
        animationSpec = tween(
            // 按压反馈取 micro 档（基准 100ms，与 Web Button 同值），不是 fast(150)
            durationMillis = LocalLoyMotion.current.micro,
            easing = FastOutSlowInEasing,
        ),
        label = "pressScale",
    )
    return this.scale(scale)
}

/**
 * 内容淡入 — 列表项/卡片出现时的淡入动画。
 */
@Composable
fun FadeInContent(
    visible: Boolean = true,
    content: @Composable () -> Unit,
) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(
            animationSpec = tween(
                durationMillis = LocalLoyMotion.current.normal,
                easing = FastOutSlowInEasing,
            ),
        ),
        exit = fadeOut(
            animationSpec = tween(
                durationMillis = LocalLoyMotion.current.fast,
                easing = FastOutSlowInEasing,
            ),
        ),
    ) {
        content()
    }
}

/**
 * 滑动进入 + 淡入 — 页面切换/列表项入场。
 */
@Composable
fun SlideInContent(
    visible: Boolean = true,
    direction: EnterTransition = slideInVertically(
        initialOffsetY = { it / 4 },
        animationSpec = tween(
            durationMillis = LocalLoyMotion.current.normal,
            easing = FastOutSlowInEasing,
        ),
    ) + fadeIn(
        animationSpec = tween(
            durationMillis = LocalLoyMotion.current.normal,
            easing = FastOutSlowInEasing,
        ),
    ),
    content: @Composable () -> Unit,
) {
    AnimatedVisibility(
        visible = visible,
        enter = direction,
        exit = slideOutVertically(
            targetOffsetY = { it / 4 },
            animationSpec = tween(
                durationMillis = LocalLoyMotion.current.fast,
                easing = FastOutSlowInEasing,
            ),
        ) + fadeOut(
            animationSpec = tween(
                durationMillis = LocalLoyMotion.current.fast,
                easing = FastOutSlowInEasing,
            ),
        ),
    ) {
        content()
    }
}