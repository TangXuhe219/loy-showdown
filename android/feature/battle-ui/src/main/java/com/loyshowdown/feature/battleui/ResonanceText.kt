package com.loyshowdown.feature.battleui

/**
 * 共鸣魔法类型 → 中文名（ADR-373 顺手修复）。
 *
 * 引擎 `resonance` 事件发 snake_case（`willpower_enhance` / `evolution_power` /
 * `photosynthesis_heal`）；此前 Android 四处事件文案直接拼原始键，屏上是英文蛇形键。
 * 这里做归一（兼容旧 camelCase / 中文名），中文名与 UI 装备口径一致：「愿力强化」。
 */
fun resonanceTypeLabel(raw: String): String = when (raw.trim()) {
    "willpower_enhance", "willpowerEnhance", "愿力强化" -> "愿力强化"
    "evolution_power", "evolutionPower", "进化之力" -> "进化之力"
    "photosynthesis_heal", "photosynthesisHeal", "光合治愈" -> "光合治愈"
    else -> raw
}
