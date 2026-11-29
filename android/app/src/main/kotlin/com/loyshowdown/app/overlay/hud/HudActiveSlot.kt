package com.loyshowdown.app.overlay.hud

/**
 * HUD 出战槽消费单点（2026-11-14，ADR-345 批）。
 *
 * `OverlayState.protocolActiveMy/Enemy` 的契约是 **1 基槽号**（Rust
 * `PanelSnapshot.<side>.activeSlot`，1..6；A/B 两档消费一直 `minus(1)`——
 * `BattleOverlayWindow.resolveDisplayCurrent` 与 `FloatingBattleEngineManager.buildSidePets`）。
 * C 档 HUD 此前**直接把 1 基槽号当 0 基下标**用（`list.getOrNull(slot)`）⇒ 出战位 1
 * 恒读到 2 号位的数据（HP/速度/技能池/敌方配置推断全错一格）；`HudSelfTest` 又填 0
 * （0 不是合法槽 ⇒ 读 null），自检从未踩中真实分支。
 *
 * 所有 HUD 消费点统一走本函数；越界/空一律 null（不猜，L1-019）。
 */
internal fun <T> activeBySlot(list: List<T>, slot: Int?): T? =
    slot?.let { s -> list.getOrNull(s - 1) }
