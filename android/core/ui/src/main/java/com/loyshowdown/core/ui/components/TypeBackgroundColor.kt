package com.loyshowdown.core.ui.components

import androidx.compose.ui.graphics.Color
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 属性英文枚举 → 浅色背景色（tokens.json `typeBackground`，单一实现）。
 *
 * 用途（对齐 Web `getTypeColor(type).background`）：精灵卡片立绘区衬底、属性卡底色等
 * 「18 系属性浅色」场景。**禁止**在调用点自拼 `属性色 * alpha` 近似值（L1-019：近似会
 * 沿数据链路传播；Web 端这里是独立实色而非合成值）。
 *
 * 未知属性回落普通系底色（与 TypeIcon 兜底同义）。
 */
fun typeBackgroundColor(type: String?): Color = when (type?.lowercase()) {
    "grass" -> Tokens.TypeBackground.Grass
    "fire" -> Tokens.TypeBackground.Fire
    "water" -> Tokens.TypeBackground.Water
    "light" -> Tokens.TypeBackground.Light
    "ground" -> Tokens.TypeBackground.Ground
    "ice" -> Tokens.TypeBackground.Ice
    "dragon" -> Tokens.TypeBackground.Dragon
    "electric" -> Tokens.TypeBackground.Electric
    "poison" -> Tokens.TypeBackground.Poison
    "bug" -> Tokens.TypeBackground.Bug
    "fighting" -> Tokens.TypeBackground.Fighting
    "flying" -> Tokens.TypeBackground.Flying
    "cute" -> Tokens.TypeBackground.Cute
    "ghost" -> Tokens.TypeBackground.Ghost
    "dark" -> Tokens.TypeBackground.Dark
    "machine" -> Tokens.TypeBackground.Machine
    "phantom" -> Tokens.TypeBackground.Phantom
    else -> Tokens.TypeBackground.Normal
}

/**
 * 卡片流式字号（对齐 Web `cardGrid.*FontSize` 的 `clamp(min, Ncqi, max)` 语义）。
 *
 * Web 用 CSS 容器查询单位 cqi（1cqi = 卡片内联宽度的 1%），随卡宽缩放；
 * Compose 无 cqi，按同一公式在卡宽（dp）上复算，保证同一断点下两端字号一致。
 *
 * @param cardWidthDp 卡片内联宽（dp，由调用方 BoxWithConstraints 提供）
 * @param cqiPercent  cqi 系数（Web: 名称 5 / 编号 2.6 / 角标 4）
 * @param minSp       下限（Web: 名称 9 / 编号 8 / 角标 9）
 * @param maxSp       上限（Web: 名称 14 / 编号 9 / 角标 11）
 */
fun fluidCardFontSize(
    cardWidthDp: Float,
    cqiPercent: Float,
    minSp: Float,
    maxSp: Float,
): Float = (cardWidthDp * cqiPercent / 100f).coerceIn(minSp, maxSp)
