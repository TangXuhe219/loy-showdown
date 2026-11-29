package com.loyshowdown.feature.tools.ui.screens.petlist

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.typeBackgroundColor
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 紧凑视图的单个精灵卡（横向卡，对齐 Web `PetRow`）。
 *
 * 与卡片视图的关系：同一套卡片语言，只把「竖向堆叠」改成「横向排布」——
 * 立绘缩成头像、名称信息挪到头像右侧，单屏放下的卡数翻倍到三倍。
 *
 * 图像用**头像**（[PetForm.iconUrl]）而不是立绘：42~52dp 下立绘细节全糊，
 * 头像图是专为小尺寸裁的头脸特写（对齐 Web PetAvatar 口径）。
 *
 * 信息取舍：编号 / 名称 / 形态 / 属性 / 排序值。形态名必须有——
 * 同一只精灵不同形态同名不同形（棋契陛下 · 白棋骑士分支 / 黑棋骑士分支），只有名字分不开。
 */
@Composable
fun PetCompactCard(
    pet: PetForm,
    sortValue: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // 形态名与名称相同时不重复展示（default 形态 formName 常为空串）
    val showFormName = pet.formName.isNotBlank() && pet.formName != pet.petName

    LoyCard(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(0.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            // 小头像：属性浅色底 + 头像图（无图时回退首字）
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(typeBackgroundColor(pet.primaryType)),
                contentAlignment = Alignment.Center,
            ) {
                PetHeadImage(pet = pet, sizeDp = 52)
            }

            Column(modifier = Modifier.weight(1f)) {
                // 顶行：编号 + 排序值（数值排序时才有）
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "#${pet.pokedexNo.toString().padStart(3, '0')}",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                    )
                    if (sortValue != null) {
                        Text(
                            text = sortValue,
                            modifier = Modifier.weight(1f),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.Primary,
                            fontWeight = FontWeight.SemiBold,
                            textAlign = androidx.compose.ui.text.style.TextAlign.End,
                            maxLines = 1,
                        )
                    }
                }
                Text(
                    text = pet.petName,
                    fontSize = Tokens.Text.BodySize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (showFormName) {
                    Text(
                        text = pet.formName,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Row(
                    modifier = Modifier.padding(top = Tokens.Spacing.Hairline),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TypeIcon(
                        type = pet.primaryType,
                        zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType,
                        size = Tokens.CardGrid.TypeIconSize,
                    )
                    val secondary = pet.secondaryType
                    if (!secondary.isNullOrBlank()) {
                        TypeIcon(
                            type = secondary,
                            zhName = Tokens.Type.zhNames[secondary.lowercase()] ?: secondary,
                            size = Tokens.CardGrid.TypeIconSize,
                        )
                    }
                }
            }
        }
    }
}

/**
 * 精灵头像图（[PetForm.iconUrl]），无图/加载失败时回退为首字占位。
 *
 * 用纯 [AsyncImage] 而非 SubcomposeAsyncImage：网格里大量实例，
 * 子组合会显著拖慢滚动（与 PetSpriteImage 同一套性能取舍，2026-08-31 结论）。
 */
@Composable
internal fun PetHeadImage(pet: PetForm, sizeDp: Int) {
    val url = pet.iconUrl
    if (url.isNullOrBlank()) {
        Text(
            text = pet.petName.take(1),
            fontSize = Tokens.Text.BodySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextSecondary,
        )
        return
    }
    AsyncImage(
        model = url,
        contentDescription = pet.petName,
        modifier = Modifier.size(sizeDp.dp),
        contentScale = androidx.compose.ui.layout.ContentScale.Fit,
    )
}
