package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Surface
import androidx.compose.material3.TopAppBarColors
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 紧凑版 TopBar —— 全局替换 Material3 TopAppBar（2026-08-22）。
 *
 * 为什么替换：Material3 TopAppBar 固定高 64dp，顶部白色留白过大（用户反馈「比字高一点」）。
 * 对齐 Flutter AppBar 视觉：白底无阴影 + 标题左对齐 + 高度仅比文字高一截。
 *
 * 实际实现效果：
 * - 高度 48dp（不含状态栏下沉），16sp 标题≈22dp 高，上下各留 13dp，消除大面积白色留白
 * - 签名与 Material3 TopAppBar 兼容（title/navigationIcon/actions/colors/windowInsets），
 *   现有各 Screen 调用处可机械替换 `TopAppBar(` → `HarmonyTopBar(`，无需逐个调整参数
 * - 状态栏下沉由 windowInsetsPadding(statusBars) 处理，颜色沿用原传入的 TopAppBarColors
 *
 * ✅ L1-007（高度收敛为本组件常量，不逐页硬编码）；L1-008（配置集中）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HarmonyTopBar(
    modifier: Modifier = Modifier,
    title: @Composable () -> Unit,
    navigationIcon: @Composable () -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {},
    windowInsets: WindowInsets = WindowInsets.statusBars,
    colors: TopAppBarColors = TopAppBarDefaults.topAppBarColors(),
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = colors.containerColor,
    ) {
        Row(
            modifier = Modifier
                .windowInsetsPadding(windowInsets)
                .height(HarmonyTopBarHeight)
                .padding(horizontal = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 导航区（返回键等）：固定 56dp 宽（对齐 Flutter AppBar leadingWidth）。
            Box(
                modifier = Modifier
                    .width(56.dp)
                    .wrapContentSize(Alignment.Center),
            ) {
                navigationIcon()
            }
            // 标题区：左对齐、占满剩余宽度。
            Box(
                modifier = Modifier
                    .weight(1f)
                    .wrapContentHeight(),
                contentAlignment = Alignment.CenterStart,
            ) {
                title()
            }
            // 操作区（右侧按钮/搜索框等）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                actions()
            }
        }
    }
}

/** HarmonyTopBar 固定高度：48dp（仅比 16sp 标题高一截，替代 Material3 TopAppBar 默认 64dp 的留白）。 */
val HarmonyTopBarHeight = 48.dp
