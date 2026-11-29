package com.loyshowdown.core.ui.components

import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.BoundsTransform
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import com.loyshowdown.core.ui.theme.LoyMotionSpec

/**
 * 图鉴立绘共享元素修饰符（ADR-286 D2）。
 *
 * - 只在列表页/详情页都拿到 [SharedTransitionScope] 时生效，深链直达/独立预览自动降级为普通布局；
 * - key 由调用方按 `pet-art-{petId}` 生成，禁止用名称（变体形态同名会错配）；
 * - 300ms emphasized 曲线，只对 bounds 做动画，图片内容由 sharedElement 自身缩放。
 */
@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
fun Modifier.sharedPetArt(
    sharedTransitionScope: SharedTransitionScope?,
    animatedVisibilityScope: AnimatedVisibilityScope?,
    key: String,
): Modifier {
    if (sharedTransitionScope == null || animatedVisibilityScope == null) return this
    return with(sharedTransitionScope) {
        this@sharedPetArt.sharedElement(
            state = rememberSharedContentState(key),
            animatedVisibilityScope = animatedVisibilityScope,
            boundsTransform = object : BoundsTransform {
                override fun transform(initialBounds: Rect, targetBounds: Rect) =
                    LoyMotionSpec.move<Rect>()
            },
        )
    }
}
