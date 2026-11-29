package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 聊天消息加载骨架（页面级加载态统一形态，ADR-072 加载态收敛批 B1）。
 *
 * 实际实现效果：左右交错的消息气泡占位——偶数行左侧「32dp 圆头像 + 窄气泡」（对方形态），
 * 奇数行右侧宽气泡（自己形态）；气泡宽按行交错 120/140/100dp 模拟长短消息，
 * 圆角统一 Tokens.Radius.Xl，shimmer 取自 [Skeleton] 基元。
 * 行解剖对齐 ChatBubble 的「对方=左头像+左气泡 / 自己=右气泡」布局。
 * 用于替换聊天页的页面级 CircularProgressIndicator（发送中行内 spinner 保留）。
 *
 * ```kotlin
 * if (uiState.isLoading) {
 *     SkeletonMessageBubbles(modifier = Modifier.fillMaxSize().padding(padding))
 * } else { LazyColumn { ... } }
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（统一组件，禁止各屏手写骨架）
 */
@Composable
fun SkeletonMessageBubbles(
    modifier: Modifier = Modifier,
    count: Int = 6,
) {
    Column(modifier = modifier.fillMaxWidth().padding(Tokens.Spacing.Lg)) {
        repeat(count) { index ->
            val isSelf = index % 2 == 1
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Xs),
                horizontalArrangement = if (isSelf) Arrangement.End else Arrangement.Start,
                verticalAlignment = Alignment.Top,
            ) {
                if (!isSelf) {
                    SkeletonCircle(diameter = 32.dp)
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                Skeleton(
                    width = when (index % 3) {
                        0 -> 120.dp
                        1 -> 140.dp
                        else -> 100.dp
                    },
                    height = 44.dp,
                    borderRadius = Tokens.Radius.Xl,
                )
            }
        }
    }
}
