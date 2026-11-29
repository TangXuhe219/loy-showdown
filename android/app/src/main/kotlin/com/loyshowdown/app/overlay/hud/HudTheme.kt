package com.loyshowdown.app.overlay.hud

import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import com.loyshowdown.app.R

/**
 * HUD 专用字体族（用户 2026-11-09 口径）。
 *
 * 选型：
 * - **用**「猫啃网糖圆体」(`res/font/hud_tangyuan.ttf`，免费/开源，圆润显示体，形态接近游戏的
 *   「上首钝顿体」) —— 这是用户指定的"和游戏字体很像的开源字体"；
 * - **不用** `assets/fonts/roco-kingdom-sans.ttf`：那是**游戏自带字库**（ADR-248 定级 L3、不可分发），
 *   只能内部跑，不作为我们的默认字体口径；
 * - **不用** HarmonyOS Sans（现行全局主题字体）——HUD 的观感要贴游戏，不贴 App 主题。
 *
 * 作用域：**只在 HUD 层挂**，不动 `Theme.kt` 的全局 FontFamily，避免波及既有页面。
 */
val HudFontFamily: FontFamily = FontFamily(Font(R.font.hud_tangyuan))
