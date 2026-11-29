package com.loyshowdown.app.ui.screens

import androidx.compose.runtime.Composable
import androidx.navigation.NavController

/**
 * 第二屏（盒子）设置页（ADR-426 D3.5）。
 *
 * 为什么单独一页而不是塞进「设置」：实测部分构建里设置页内容与 [SettingsScreen] 源码不一致
 * （设置路由落到别的组合），为避免入口「看不见」，在「我的」页给一个确定可达的入口；
 * 本页只承载 [BoxPushSection]（地址 / 配对 / 开关），不做任何网络逻辑。
 */
@Composable
internal fun BoxSecondScreen(navController: NavController) {
    SettingsSubPageScaffold(title = "第二屏（盒子）", navController = navController) {
        BoxPushSection()
    }
}
