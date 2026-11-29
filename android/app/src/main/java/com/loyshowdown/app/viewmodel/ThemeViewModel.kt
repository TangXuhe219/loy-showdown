package com.loyshowdown.app.viewmodel

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SettingsDataStore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn

/**
 * 应用主题 ViewModel —— 应用根（LoyShowdownApp → LoyShowdownTheme）消费主题模式。
 *
 * 实际实现效果（2026-09-16 P1-10 修复「主题切换未生效」）：
 * - 此前 ThemeModePickerSheet 仅经 SettingsDataStore.setThemeMode 持久化，
 *   LoyShowdownTheme 未消费 → 切日间/夜间后界面不变。本 VM 读同一 DataStore 键
 *   （theme_mode，与 SettingsViewModel 同源），映射为 darkTheme 三态：
 *   null = 跟随系统 / true = 夜间（DARK）/ false = 日间（LIGHT）；
 * - 应用根据此覆写 LoyShowdownTheme(darkTheme=)，浅/暗双主题分别落到
 *   core/ui Tokens 的 LightPalette/LightColorScheme 与 DarkPalette/DarkColorScheme。
 *
 * ✅ 符合 L1-005（UI 经状态容器取数）、L1-014（状态提升全局容器）、L2-007（StateFlow）
 */
@HiltViewModel
class ThemeViewModel @Inject constructor(
    private val application: Application,
) : ViewModel() {

    /** darkTheme 覆写三态：null=跟随系统 / true=夜间 / false=日间。 */
    val darkThemeOverride: StateFlow<Boolean?> = SettingsDataStore
        .themeModeFlow(application)
        .map { mode ->
            when (mode) {
                "DARK" -> true
                "LIGHT" -> false
                else -> null // SYSTEM 及未知值兜底：跟随系统
            }
        }
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)
}
