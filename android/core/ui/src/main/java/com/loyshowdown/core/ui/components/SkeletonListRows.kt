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
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 列表加载骨架（页面级加载态统一形态，ADR-072 加载态收敛批）。
 *
 * 行解剖对齐消息/社交列表行：头像圆 + 标题行 + 副标题行，shimmer 取自 [Skeleton] 基元。
 * 用于替换列表页的页面级 CircularProgressIndicator（按钮/页脚"加载更多"等内联小 spinner 保留不换）。
 *
 * ```kotlin
 * if (uiState.isLoading && uiState.items.isEmpty()) {
 *     SkeletonListRows(modifier = Modifier.fillMaxSize())
 * } else { LazyColumn { ... } }
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（统一组件，禁止各屏手写骨架）
 */
@Composable
fun SkeletonListRows(
    modifier: Modifier = Modifier,
    rows: Int = 6,
    avatarDiameter: Dp = 44.dp,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        repeat(rows) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Sm,
                    ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SkeletonCircle(diameter = avatarDiameter)
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Column(modifier = Modifier.weight(1f)) {
                    Skeleton(modifier = Modifier.fillMaxWidth(), height = 14.dp)
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Skeleton(width = 120.dp, height = 12.dp)
                }
            }
        }
    }
}
