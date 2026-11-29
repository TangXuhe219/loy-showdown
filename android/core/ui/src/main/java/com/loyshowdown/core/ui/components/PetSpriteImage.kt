package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 精灵立绘组件。
 *
 * 加载优先级：
 * 1. assets 预置 webp：`images/sprites/pets/JL_{pinyin}.webp`
 * 2. 加载失败 → 淡色爪子图标占位
 *
 * 底色处理（2026-08-28）：**不再渲染任何底色背景**（原内部强制 `color.copy(alpha = 0.15f)`
 * 主色淡底，违反令牌规范且视觉突兀）。立绘直接落在调用方背景上，对齐 Flutter 正常态。
 * 若需区分区隔，应由调用方用 Surface/Card 提供容器，而非组件内硬编码底色。
 *
 * [pinyin] 为精灵拼音名（如 "dimuo"、"shuiling"），由 [PetAssetMap] 从精灵名称查找；
 * 为 null 或加载失败时直接显示爪子占位。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化，不反向硬编码底色）、L2-011（组件复用）
 */
@Composable
fun PetSpriteImage(
    pinyin: String?,
    petName: String,
    type: String = "normal",
    size: Dp = 72.dp,
    modifier: Modifier = Modifier,
) {
    // 路径拼接与 pinyin 绑定，包 remember 缓存。
    val assetPath = remember(pinyin) {
        if (pinyin != null) "images/sprites/pets/JL_${pinyin}.webp" else null
    }

    Box(
        modifier = modifier.size(size),
        contentAlignment = Alignment.Center,
    ) {
        if (assetPath != null) {
            // 性能优化（2026-08-31）：SubcomposeAsyncImage 会为 loading/error 建立子组合，
            // 网格/详情页大量使用时显著拖慢首帧与滚动；改为轻量 AsyncImage（无子组合，纯 Painter 绘制）。
            // 错误回退改为「底层透出」：爪子在底层常驻，AsyncImage 加载中/失败时透明，占位自然透出。
            PawFallback(size = size)
            AsyncImage(
                model = assetPath,
                contentDescription = petName,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .size(size)
                    .semantics { role = Role.Image },
            )
        } else {
            PawFallback(size = size)
        }
    }
}

/** 立绘加载失败占位：淡色爪子图标（无底色，对齐空槽位视觉）。 */
@Composable
private fun PawFallback(size: Dp) {
    Icon(
        imageVector = Icons.Filled.Pets,
        contentDescription = null,
        tint = LoyThemeColors.TextTertiary,
        modifier = Modifier.size(size * 0.5f),
    )
}
