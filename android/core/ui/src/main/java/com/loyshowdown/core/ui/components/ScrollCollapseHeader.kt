package com.loyshowdown.core.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp

/**
 * 顶部设置区「滚动方向驱动收起」——**只收不放**（2026-11-05 用户需求）。
 *
 * 需求口径（用户原话归纳）：
 * - 用户在页面上滑（往下读内容）→ 顶部设置区（搜索 / 筛选 / 开关 / 导入等）自动收起；
 * - **下滑不自动展开**——只收不放，避免「滚一下设置就弹回来」的抖动；
 * - 收起要有动效（由页面既有的 `AnimatedVisibility` 承担，本组件只管判定）；
 * - 点击页内跳转（如速度线的档位 Tab）同样收起 —— 页面在跳转时直接置位即可；
 * - 恢复靠用户显式操作（页面既有的摘要条 / 设置入口）。
 *
 * **本组件不持有 UI 状态**：收/展真相由页面持有（`filtersExpanded` 之类），
 * 这里只把滚动增量翻译成一次 [onCollapse] 回调——各页 UI 形态不同（摘要条 / 手风琴 / 折叠条），
 * 共用的是判定口径，不是外观（L1-016：隔离变化点，收敛不变量）。
 *
 * 与 ADR-051 底栏自动隐藏的关系：**方向口径与迟滞阈值同源**，策略相反——
 * 底栏双向显隐（回看即显示，导航需求跟手），设置区单向收起（设置不是导航，回看不该抢空间）。
 * 方向符号换算以 `BottomBarAutoHide.BottomBarScrollConnection` 的注释为准，本文件不另立口径。
 *
 * ✅ 符合 L1-003（纯交互判定，无业务）、L1-016（判定单点收敛）、L1-011（仅在跨阈值时回调一次，
 *    非每帧改状态）
 */
@Composable
fun rememberCollapseOnScrollUp(
    /** 当前是否已收起。已收起时不再判定（只收不放，也省掉无谓累计）。 */
    collapsed: Boolean,
    /** 上滑累计超过阈值时回调一次（幂等：页面置位即可）。 */
    onCollapse: () -> Unit,
): NestedScrollConnection {
    val density = LocalDensity.current
    val latestCollapsed by rememberUpdatedState(collapsed)
    val latestOnCollapse by rememberUpdatedState(onCollapse)
    val accumPx = remember { mutableFloatStateOf(0f) }
    return remember(density) {
        object : NestedScrollConnection {
            override fun onPostScroll(
                consumed: Offset,
                available: Offset,
                source: NestedScrollSource,
            ): Offset {
                // 符号换算沿用 ADR-051 的**唯一约定**（Compose 嵌套滚动保留原始指针增量：
                // 手指上移＝内容前进＝负值）。取负得到「前进量为正」。
                val forward = -consumed.y
                if (latestCollapsed || forward <= 0f) {
                    // 已收起 / 回看方向 → 清零累计（避免回看后一点点上滑就触发）
                    accumPx.floatValue = 0f
                    return Offset.Zero
                }
                accumPx.floatValue += forward
                if (accumPx.floatValue >= with(density) { COLLAPSE_THRESHOLD_DP.dp.toPx() }) {
                    accumPx.floatValue = 0f
                    latestOnCollapse()
                }
                return Offset.Zero
            }
        }
    }
}

/**
 * 收起触发阈值（**行为参数**，非视觉令牌——与 ADR-051 的 `HYSTERESIS_DP` 同值同源）。
 *
 * 24dp ≈ 一根手指的可辨位移：低于此值视为「手抖 / 轻微回弹」，不收起。
 */
private const val COLLAPSE_THRESHOLD_DP = 24
