package com.loyshowdown.app.overlay

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.loyshowdown.app.R

/**
 * ADR-269 第八批 · 属性键 → 本地化属性名（**单一真值**）。
 *
 * 背景：改造前推断页有两张互相打架的词表——
 * `typeLabel`（ground→「土」/ flying→「翼」/ ghost→「幽」/ steel→「机械」）
 * 与 `ScopeTypes`（ground→「地面」/ flying→「飞行」/ ghost→「幽灵」）。
 * 同一属性在不同控件出现两个中文名，是「同一事实两个口径」的典型（L1-016）；
 * 本文件收敛为一张表，键 = 引擎 `type` key（小写），未知键原样返回、不猜（L1-019）。
 *
 * ✅ 符合 L1-007/008（文案取资源，不硬编码）、L1-016（单一真值）、L1-019（未知不臆造）
 */
@Composable
internal fun typeLabelRes(key: String): String {
    val resId = when (key.lowercase()) {
        "normal" -> R.string.overlay_type_normal
        "fire" -> R.string.overlay_type_fire
        "water" -> R.string.overlay_type_water
        "grass" -> R.string.overlay_type_grass
        "electric" -> R.string.overlay_type_electric
        "ice" -> R.string.overlay_type_ice
        "fighting" -> R.string.overlay_type_fighting
        "poison" -> R.string.overlay_type_poison
        "ground" -> R.string.overlay_type_ground
        "flying" -> R.string.overlay_type_flying
        "psychic" -> R.string.overlay_type_psychic
        "bug" -> R.string.overlay_type_bug
        "rock" -> R.string.overlay_type_rock
        "ghost" -> R.string.overlay_type_ghost
        "dragon" -> R.string.overlay_type_dragon
        "dark" -> R.string.overlay_type_dark
        "steel", "machine" -> R.string.overlay_type_steel
        "fairy", "light" -> R.string.overlay_type_fairy
        else -> 0
    }
    return when {
        resId != 0 -> stringResource(resId)
        key.isBlank() -> "—"
        else -> key
    }
}
