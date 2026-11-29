package com.loyshowdown.core.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridLayoutInfo
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import com.loyshowdown.core.ui.theme.LoyThemeColors
import kotlinx.coroutines.launch

/**
 * 回到顶部浮球（右下角）。对齐 Flutter 参考端「滚动超过一屏高度才显示、点击回顶」的行为，
 * 与 Web / 桌面端 `BackToTopFab.tsx`（阈值 `scrollTop > window.innerHeight`）同口径。
 *
 * 实际实现效果：
 * - **显示条件**：当前滚动容器的**累计滚动像素 > 一屏高度（视口高度）**；内容不足一屏时永不出现。
 * - **点击行为**：平滑滚动回顶部（列表 / 网格回到第 0 项，普通滚动回到 0 像素）。
 * - **隐藏即不占位**：不可见时不发射任何可测量内容，可安全放入 `Scaffold(floatingActionButton)`
 *   插槽（Scaffold 不会为它预留空位）或 `Box` 中用 `Modifier.align(Alignment.BottomEnd)` 定位于右下角。
 *
 * 为什么需要三种滚动源：Android 各页滚动容器形态不一 —— `LazyColumn`（[LazyListState]）、
 * `LazyVerticalGrid`（[LazyGridState]）、`Column + verticalScroll`（[ScrollState]），
 * 三者都不暴露「累计滚动像素」，需分别换算（见各重载注释）。
 *
 * 使用方式：
 * ```kotlin
 * val listState = rememberLazyListState()
 * Scaffold(floatingActionButton = { BackToTopFab(listState = listState) }) { ... }
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）、L2-014（行为注释）
 */
@Composable
fun BackToTopFab(
    listState: LazyListState,
    modifier: Modifier = Modifier,
    contentDescription: String = "回到顶部",
) {
    val scope = rememberCoroutineScope()
    val show by rememberBeyondOneScreen(listState)
    BackToTopFabButton(
        show = show,
        contentDescription = contentDescription,
        onClick = { scope.launch { listState.animateScrollToItem(0) } },
        modifier = modifier,
    )
}

/**
 * 回到顶部浮球（`LazyVerticalGrid` 页专用重载）。
 *
 * 网格的「累计滚动像素」= 首个可见行**上方各行的行高之和** − 首行在视口内的偏移；
 * 行高取该行各 item 高度的最大值（Compose 网格每行等高，以最高 item 为准）。
 */
@Composable
fun BackToTopFab(
    gridState: LazyGridState,
    modifier: Modifier = Modifier,
    contentDescription: String = "回到顶部",
) {
    val scope = rememberCoroutineScope()
    val show by rememberBeyondOneScreen(gridState)
    BackToTopFabButton(
        show = show,
        contentDescription = contentDescription,
        onClick = { scope.launch { gridState.animateScrollToItem(0) } },
        modifier = modifier,
    )
}

/** 回到顶部浮球（`Column + verticalScroll` 页专用重载，[ScrollState] 直接暴露像素值）。 */
@Composable
fun BackToTopFab(
    scrollState: ScrollState,
    modifier: Modifier = Modifier,
    contentDescription: String = "回到顶部",
) {
    val scope = rememberCoroutineScope()
    val show by remember(scrollState) {
        derivedStateOf { scrollState.value > scrollState.viewportSize && scrollState.viewportSize > 0 }
    }
    BackToTopFabButton(
        show = show,
        contentDescription = contentDescription,
        onClick = { scope.launch { scrollState.animateScrollTo(0) } },
        modifier = modifier,
    )
}

/**
 * 浮球本体（三种滚动源共用，保证视觉一致）。
 * 选用 [SmallFloatingActionButton] 紧凑尺寸（40dp），对齐 Flutter 参考端
 * （`plaza_lineup_list_page.dart` / `team_list_page.dart` 均为 `FloatingActionButton.small`），
 * 与 Web / 桌面端 `BackToTopFab.tsx`（40×40）同口径。
 *
 * 底色取主题 `surface`（由令牌派生的浅/暗两套方案，自动适配暗色），前景取令牌文本主色，
 * 与替换前的各页内联实现完全一致（避免视觉回归）。
 */
@Composable
private fun BackToTopFabButton(
    show: Boolean,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (!show) return
    SmallFloatingActionButton(
        onClick = onClick,
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = LoyThemeColors.TextPrimary,
        modifier = modifier,
    ) {
        Icon(Icons.Default.ArrowUpward, contentDescription = contentDescription)
    }
}

/**
 * 列表：累计滚动像素 = 首个可见项**上方各项高度之和** − 首项在视口内的偏移。
 * `LazyListState` 只暴露「首项 index + 其内部偏移」，上方各项高度由其逐个滚入视口时测量并缓存
 * （[sizes]），故正常滚动下为精确值；仅当用户以编程方式跳转、使某项从未进入视口时该项高度缺失，
 * 此时保守少算（宁可晚出现，不误报），对「超过一屏」判定无实质影响。
 */
@Composable
private fun rememberBeyondOneScreen(listState: LazyListState): State<Boolean> {
    val sizes = remember(listState) { HashMap<Int, Int>() }
    var scrolledPx by remember(listState) { mutableIntStateOf(0) }
    LaunchedEffect(listState) {
        snapshotFlow { listState.layoutInfo }.collect { info ->
            info.visibleItemsInfo.forEach { sizes[it.index] = it.size }
            scrolledPx = info.scrolledPx(sizes)
        }
    }
    return remember(listState) {
        derivedStateOf {
            val info = listState.layoutInfo
            val viewport = info.viewportEndOffset - info.viewportStartOffset
            viewport > 0 && scrolledPx > viewport
        }
    }
}

/** 网格：见 [BackToTopFab]（网格重载）注释。 */
@Composable
private fun rememberBeyondOneScreen(gridState: LazyGridState): State<Boolean> {
    val sizes = remember(gridState) { HashMap<Int, Int>() }
    var scrolledPx by remember(gridState) { mutableIntStateOf(0) }
    LaunchedEffect(gridState) {
        snapshotFlow { gridState.layoutInfo }.collect { info ->
            info.visibleItemsInfo.forEach { sizes[it.index] = it.size.height }
            scrolledPx = info.scrolledPx(sizes)
        }
    }
    return remember(gridState) {
        derivedStateOf {
            val info = gridState.layoutInfo
            val viewport = info.viewportEndOffset - info.viewportStartOffset
            viewport > 0 && scrolledPx > viewport
        }
    }
}

private fun LazyListLayoutInfo.scrolledPx(sizes: Map<Int, Int>): Int {
    val first = visibleItemsInfo.firstOrNull() ?: return 0
    var sum = 0
    var i = 0
    while (i < first.index) {
        val h = sizes[i] ?: break
        sum += h
        i++
    }
    return (sum - first.offset).coerceAtLeast(0)
}

private fun LazyGridLayoutInfo.scrolledPx(sizes: Map<Int, Int>): Int {
    val first = visibleItemsInfo.firstOrNull() ?: return 0
    val columns = visibleColumns()
    val rows = first.index / columns
    var sum = 0
    for (r in 0 until rows) {
        var rowHeight = 0
        for (c in 0 until columns) {
            val h = sizes[r * columns + c] ?: return (sum - first.offset.y).coerceAtLeast(0)
            if (h > rowHeight) rowHeight = h
        }
        sum += rowHeight
    }
    return (sum - first.offset.y).coerceAtLeast(0)
}

/** 首可见行包含的列数 = 与首个可见项同处最小 y 偏移的可见项个数。 */
private fun LazyGridLayoutInfo.visibleColumns(): Int {
    val minY = visibleItemsInfo.minOfOrNull { it.offset.y } ?: return 1
    return visibleItemsInfo.count { it.offset.y == minY }.coerceAtLeast(1)
}
