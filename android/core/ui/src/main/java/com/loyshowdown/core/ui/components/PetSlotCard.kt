package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 精灵槽位卡片（填充状态/空状态/选中态共享组件）。
 *
 * 从 PetBuildEdit、TeamEdit、DamageCalc 的内联实现中抽取的共享槽位组件。
 *
 * 实际实现效果：
 * - 空态：圆形虚线边框 + "+" 图标
 * - 填充态：显示精灵小头像（[PetHeadImage]，headicon 回退链，无底色）
 * - 选中态：品牌色背景 + 品牌色边框（粗 2dp）
 * - 移除按钮：填充态时可选显示右上角叉叉
 *
 * @param slotBuild 槽位中的精灵配置（null = 空槽位）
 * @param pinyin 精灵拼音名（由 PetAssetMap 查找后传入，用于加载头像）
 * @param isSelected 是否选中
 * @param slotSize 槽位尺寸（宽高相同）
 * @param onTap 点击回调
 * @param onRemove 移除回调（填充态时显示右上角叉叉）
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun PetSlotCard(
    slotBuild: PetBuild?,
    pinyin: String? = null,
    isSelected: Boolean = false,
    slotSize: Dp = 64.dp,
    onTap: (() -> Unit)? = null,
    onRemove: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val isFilled = slotBuild != null

    // 叉叉尺寸随 slotSize 等比缩放（原 18/64 ≈ 0.28）
    val crossSize = (slotSize.value * 0.28f).coerceIn(14f, 20f).dp

    Box(
        modifier = modifier
            .size(slotSize)
            // 2026-09-21 用户拍板「槽位 / 小头像统一圆角方形」：空槽原为圆形，
            // 与同桌位方形实槽混排出现形态分叉 → 统一为 slotSize×0.12 圆角方形。
            // 2026-11-10 修正：原写法 `slotSize.value * 0.12f` 传 Float ⇒ 命中
            // `RoundedCornerShape(percent: Float)` 百分比重载（语义是"半径占短边百分比"，
            // 且 >100 时 Compose 抛 `The percent should be in the range of [0, 100]` 崩溃）。
            // 注释本意是「slotSize×0.12 的圆角」= Dp，故改为 Dp 重载（Dp * Float = Dp）。
            .clip(RoundedCornerShape(slotSize * 0.12f))
            .then(
                if (isFilled) {
                    if (isSelected) {
                        Modifier
                            .background(LoyThemeColors.Primary.copy(alpha = 0.08f))
                            .border(2.dp, LoyThemeColors.Primary, RoundedCornerShape(slotSize * 0.12f))
                    } else {
                        Modifier
                    }
                } else {
                    Modifier.border(
                        width = 1.dp,
                        color = LoyThemeColors.Divider.copy(alpha = 0.5f),
                        shape = RoundedCornerShape(slotSize * 0.12f),
                    )
                }
            )
            .clickable(enabled = onTap != null) { onTap?.invoke() },
        contentAlignment = Alignment.Center,
    ) {
        if (isFilled) {
            // 精灵小头像（复用 PetHeadImage 回退链，无底色）
            PetHeadImage(
                petName = slotBuild!!.petName,
                formName = slotBuild.formName.ifEmpty { null },
                primaryType = slotBuild.primaryType,
                size = slotSize,
                modifier = Modifier.fillMaxSize(),
            )

            // 右上角移出按钮（不裁剪，允许超出父容器边界）
            if (onRemove != null) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 2.dp, y = (-2).dp)
                        .size(crossSize)
                        .clip(CircleShape)
                        .background(LoyThemeColors.TextTertiary)
                        .clickable { onRemove() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Default.Close,
                        contentDescription = "移除",
                        tint = LoyThemeColors.Surface,
                        modifier = Modifier.size(crossSize * 0.67f),
                    )
                }
            }
        } else {
            Icon(
                Icons.Default.Add,
                contentDescription = "添加精灵",
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(slotSize * 0.3f),
            )
        }
    }
}