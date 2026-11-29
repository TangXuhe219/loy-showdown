package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

private val StatBadgeScrim = Color(0xDD000000) // 技能名角标压暗底（黑 87%） @theme-fixed: 角标压暗底（固定半透明黑）

private val HairlineRowInset = 0.5.dp // 布局常量：发丝行内边距

/**
 * 技能池卡片（对齐 Flutter 公共组件 SkillPoolCard 的横向紧凑布局）。
 *
 * 布局（与 Flutter 参考端 skill_pool_card.dart 一致）：
 * - 左侧 40dp 图标区：[SkillIcon] 36 + 左下角能耗角标（cost > 0 时显示黑色角标）
 * - 选中态：左上角 star 标记 + 品牌色边框（1.5dp）+ 品牌 8% 底（Flutter 选中用 star，不用对勾）
 * - 右侧：技能名（单行省略）+ 属性图标 + 威力文本（"80"/"80+"/"状态"）
 *
 * 由伤害计算器 / 精灵配置编辑 / 传动模拟器 的技能选择弹窗共享（L2-011 复用不复制）。
 *
 * @param showTransmissionBadge 传动值 > 0 时是否显示「传动N」徽标（传动模拟器专用，对齐 Flutter transmission _buildSkillPoolCard）
 */
@Composable
fun SkillPoolCard(
    skill: Skill,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    showTransmissionBadge: Boolean = false,
) {
    // 威力文本（紧凑格式，对齐 Flutter compactPower=true）
    val powerText = when {
        skill.powerType == "variable" && skill.power > 0 -> "${skill.power}+"
        skill.power > 0 -> "${skill.power}"
        else -> "状态"
    }
    val skillPinyin = SkillAssetMap.getPinyin(skill.name)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .background(
                color = if (selected) LoyThemeColors.Primary.copy(alpha = 0.08f)
                else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f),
                shape = RoundedCornerShape(Tokens.Radius.Md),
            )
            .border(
                width = if (selected) 1.5.dp else 1.dp,
                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Md),
            )
            .clickable(onClick = onClick),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
        ) {
            // 左侧：技能图标 + 左下角能耗角标
            Box(modifier = Modifier.size(40.dp)) {
                SkillIcon(
                    pinyin = skillPinyin,
                    skillName = skill.name,
                    type = skill.type,
                    size = 36.dp,
                    modifier = Modifier.align(Alignment.Center),
                )
                // 左下角能耗数字角标（对齐 Flutter skill_pool_card.dart L88-109）
                if (skill.cost > 0) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .background(
                                color = StatBadgeScrim,
                                shape = RoundedCornerShape(Tokens.Radius.Sm),
                            )
                            .padding(horizontal = Tokens.Spacing.Chip, vertical = HairlineRowInset),
                    ) {
                        Text(
                            text = "${skill.cost}",
                            color = Color.White,
                            fontSize = Tokens.Text.TinySize,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                // 选中态：左上角 star 标记（对齐 Flutter L111-119，不用对勾）
                if (selected) {
                    androidx.compose.material3.Icon(
                        imageVector = Icons.Filled.Star,
                        contentDescription = "已选",
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier
                            .align(Alignment.TopStart)
                            .size(12.dp),
                    )
                }
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 右侧：技能名 + 属性/威力行
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = skill.name,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (selected) LoyThemeColors.Primary else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TypeIcon(type = skill.type, zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type)
                    Spacer(Modifier.width(Tokens.Spacing.Micro))
                    Text(
                        text = powerText,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                    )
                    // 传动徽标（传动模拟器专用，对齐 Flutter transmission_page _buildSkillPoolCard L1010-1032）
                    if (showTransmissionBadge && skill.transmission > 0) {
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Box(
                            modifier = Modifier
                                .background(
                                    color = LoyThemeColors.Primary,
                                    shape = RoundedCornerShape(Tokens.Radius.Sm),
                                )
                                .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
                        ) {
                            Text(
                                text = "传动${skill.transmission}",
                                color = Color.White,
                                fontSize = Tokens.Text.TinySize,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                }
            }
        }
    }
}
