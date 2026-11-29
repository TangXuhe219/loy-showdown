package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 网格加载骨架（页面级加载态统一形态，ADR-072 加载态收敛批 B1）。
 *
 * 实际实现效果：自适应列宽（默认最小 120dp 一列）的占位卡网格，每卡 =
 * 60dp 高立绘区内一个 48dp 圆形占位 + 名称行占位 + 次行占位，shimmer 取自 [Skeleton] 基元。
 * 行解剖对齐精灵网格卡（如 PetCompareSelectCard 的「立绘 60dp + 名称 + 次行」）。
 * 用于替换网格页的页面级 CircularProgressIndicator；行式列表用 [SkeletonListRows]。
 *
 * ```kotlin
 * if (uiState.isLoading) {
 *     SkeletonGridCards(modifier = Modifier.fillMaxSize())
 * } else { LazyVerticalGrid { ... } }
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（统一组件，禁止各屏手写骨架）
 */
@Composable
fun SkeletonGridCards(
    modifier: Modifier = Modifier,
    count: Int = 8,
    minCardSize: Dp = 120.dp,
) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = minCardSize),
        modifier = modifier,
        contentPadding = PaddingValues(Tokens.Spacing.Lg),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        userScrollEnabled = false,
    ) {
        items(count) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Sm),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(60.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    SkeletonCircle(diameter = 48.dp)
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Skeleton(width = 72.dp, height = 12.dp)
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Skeleton(width = 48.dp, height = 10.dp)
            }
        }
    }
}
