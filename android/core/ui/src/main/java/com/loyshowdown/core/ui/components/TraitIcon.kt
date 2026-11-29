package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.constants.TraitAssetMap
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 特性图标组件（对齐 Flutter lib/widgets/trait_icon.dart，2026-08-24 新增）。
 *
 * 加载优先级：
 * 1. `iconUrl`（爆料特性运营填写的 `spoiler_icon_url`，版本未上线无本地资源）；
 * 2. assets 预置 webp：`images/icons/traits/trait_{pinyin}.webp`
 *    （pinyin 由 [TraitAssetMap] 从特性名称查找，243 条；权威源为 seed_rust.db 的
 *     `traits.icon_id`，2026-09-13 起不再派生自冻结端 Dart 映射表；assets 经 srcDir 直接引用根目录）
 * 3. 加载失败 / 无拼音映射 → 中性色圆角块 + 特性名首字
 *
 * 与 SkillIcon 差异：特性无属性类型，兜底用中性色（非属性色）。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun TraitIcon(
    traitName: String,
    size: Dp = 32.dp,
    modifier: Modifier = Modifier,
    /** 远程图标 URL（爆料特性）；非空优先于本地 assets，加载失败仍回落首字块。 */
    iconUrl: String? = null,
) {
    val color = LoyThemeColors.Primary
    // 拼音查找 + 路径拼接与 traitName 绑定，包 remember 缓存。
    val assetPath = remember(traitName) {
        TraitAssetMap.getPinyin(traitName)?.let { "images/icons/traits/trait_$it.webp" }
    }
    val model: Any? = iconUrl ?: assetPath

    Box(
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center,
    ) {
        if (model != null) {
            SubcomposeAsyncImage(
                model = model,
                contentDescription = traitName,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(size),
                error = {
                    TraitIconFallback(traitName = traitName, color = color, size = size)
                },
                loading = {
                    Box(modifier = Modifier.size(size))
                },
            )
        } else {
            TraitIconFallback(traitName = traitName, color = color, size = size)
        }
    }
}

/** 特性图标回退：中性色圆角块 + 特性名首字。 */
@Composable
private fun TraitIconFallback(
    traitName: String,
    color: Color,
    size: Dp,
) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.2f)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = traitName.take(1),
            color = color,
            fontSize = (size.value * 0.5f).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}
