package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material.icons.filled.WaterDrop
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/**
 * 血脉图标（对齐 Flutter lib/widgets/bloodline_icon.dart / Web shared-ui BloodlineIcon）。
 *
 * 资产来源：25 枚六边形血脉徽章 PNG（与参考端/Web 同源，位于本模块 res/drawable，
 * 文件名映射对齐 Flutter `_assetPathFor`：地面系带 `_1` 后缀、首领 `bloodline_leader_shouling`）。
 * 加载为同步 painterResource（小图无闪烁）；未知血脉名降级为 Flutter errorBuilder 同款
 * 兜底图标（系别=水滴、首领=皇冠），不静默空白。
 *
 * 消费位：伤害计算器血脉下拉项（BloodlineDropdown）；后续 PlazaLineupDetail 等可复用后上收 core/ui。
 *
 * ✅ 符合 L1-007（尺寸由调用方令牌传入）、L2-011（组件复用，单一映射真相源）
 */

/** 血脉中文名 → 徽章 drawable 资源 id；null = 首领血脉。未知血脉名返回 null（走兜底图标）。 */
private fun bloodlineDrawableRes(bloodline: String?): Int? = when (bloodline) {
    null, "首领血脉" -> R.drawable.bloodline_leader_shouling
    // 扩展血脉（非 18 属性系；wiki 培养参考 bloods 维度会出现，2026-10-14 图鉴详情迁入时接通）
    "污染系血脉", "污染" -> R.drawable.bloodline_special_wuran
    "奇异系血脉", "奇异" -> R.drawable.bloodline_special_qiyi
    else -> {
        // 反向解析按中文关键字反查（CORR-LINEUP-001：血脉名 = 属性中文名 +「系血脉」），
        // 属性中文名唯一真相源 Tokens.Type.zhNames，禁止另造表。
        val zh = bloodline.removeSuffix("系血脉")
        val en = Tokens.Type.zhNames.entries.firstOrNull { it.value == zh }?.key
        when (en) {
            "normal" -> R.drawable.bloodline_normal
            "grass" -> R.drawable.bloodline_grass
            "fire" -> R.drawable.bloodline_fire
            "water" -> R.drawable.bloodline_water
            "light" -> R.drawable.bloodline_light
            "ground" -> R.drawable.bloodline_ground_1
            "ice" -> R.drawable.bloodline_ice
            "dragon" -> R.drawable.bloodline_dragon
            "electric" -> R.drawable.bloodline_electric
            "poison" -> R.drawable.bloodline_poison
            "bug" -> R.drawable.bloodline_bug
            "fighting" -> R.drawable.bloodline_fighting
            "flying" -> R.drawable.bloodline_flying
            "cute" -> R.drawable.bloodline_cute
            "ghost" -> R.drawable.bloodline_ghost
            "dark" -> R.drawable.bloodline_dark
            "machine" -> R.drawable.bloodline_machine
            "phantom" -> R.drawable.bloodline_phantom
            else -> null
        }
    }
}

/**
 * 血脉徽章图标。
 *
 * @param bloodline 血脉中文名（如「草系血脉」「首领血脉」）；null = 首领血脉。
 * @param size 边长（下拉项内 16dp，对齐 UI 规范「图标+文字并排」档）。
 */
@Composable
fun BloodlineIcon(bloodline: String?, size: Dp, modifier: Modifier = Modifier) {
    val res = bloodlineDrawableRes(bloodline)
    if (res != null) {
        Image(
            painter = painterResource(res),
            contentDescription = null,
            modifier = modifier.size(size),
        )
    } else {
        // 降级兜底（对齐 Flutter errorBuilder：系别=水滴、首领=皇冠），不静默空白。
        Icon(
            imageVector = if (bloodline == null) Icons.Default.WorkspacePremium else Icons.Default.WaterDrop,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = modifier.size(size),
        )
    }
}
