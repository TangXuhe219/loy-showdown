package com.loyshowdown.core.ui.components

import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 手写卡片阴影配方的**单一收编点**（B · 2026-10-27 · ADR-201 D1）。
 *
 * 此前 46 个文件各自复制 `.shadow(elevation = 4.dp, ambient/spot = SurfaceSecondaryStrong)`
 * 的「4dp + 10% 深色」配方（另有 4 份 `Modifier.harmonyCardShadow()` 逐字 helper），
 * 与 UtilityCard/HarmonyCard 的令牌档（Md：3dp + 黑 6%）不一致——本次全部改为调用本扩展，
 * 由 [Tokens.Shadows] 单点驱动；后续调阴影只改令牌，不再逐文件。
 *
 * 与 [LoyCard] 的关系：LoyCard 是卡壳组件（自带底/边/内容列）；本扩展只负责阴影修饰，
 * 用于「已有 Surface/Card 只想统一阴影」的场景。
 *
 * @param shape 阴影裁剪形状（默认 Xl 16dp，与全部现存调用点一致）
 */
fun Modifier.loyCardShadow(shape: Shape = RectangleShape): Modifier = shadow(
    elevation = Tokens.Shadows.MdOffset,
    shape = shape,
    ambientColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
    spotColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
)
