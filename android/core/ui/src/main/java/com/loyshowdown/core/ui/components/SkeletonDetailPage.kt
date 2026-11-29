package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 详情页加载骨架（页面级加载态统一形态，ADR-072 加载态收敛批延续 · 2026-10-30）。
 *
 * 行解剖对齐详情页通用结构：页头（头像/立绘圆位 + 标题行 + 副题行）+ 若干正文行，
 * shimmer 取自 [Skeleton] 基元。用于替换详情页的居中大方块占位（200×200dp 单块
 * Skeleton 与页面真实布局形状无关，加载期观感为「屏幕中间一大块深色方块」）；
 * 行式列表用 [SkeletonListRows]，网格用 [SkeletonGridCards]。
 *
 * ```kotlin
 * uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize())
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（统一组件，禁止各屏手写骨架）
 */
@Composable
fun SkeletonDetailPage(
    modifier: Modifier = Modifier,
    rows: Int = 6,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Lg),
    ) {
        // ── 页头：圆位（头像/立绘）+ 标题行 + 副题行 ──
        Row(verticalAlignment = Alignment.CenterVertically) {
            SkeletonCircle(diameter = 48.dp)
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(modifier = Modifier.weight(1f)) {
                Skeleton(modifier = Modifier.fillMaxWidth(), height = 16.dp)
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Skeleton(width = 120.dp, height = 12.dp)
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Md))
        // ── 正文行 ──
        repeat(rows) {
            Skeleton(modifier = Modifier.fillMaxWidth(), height = 12.dp)
            if (it < rows - 1) Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}
