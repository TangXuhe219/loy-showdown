package com.loyshowdown.core.ui.components.battle

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 战斗技能按钮。
 *
 * 展示一个可用的技能，包含：
 * - 属性色背景（18 系莫兰迪色）
 * - 属性图标（TypeIcon，16dp）
 * - 技能名 + 分类中文标签
 * - 威力值 + 能耗（能耗不足时红色高亮）
 *
 * [enabled] 控制按钮可用性（能耗不足/阵亡/禁用时 gray out）。
 * [energyInsufficient] 为 true 时能耗数字红色高亮。
 * [selected] 为 true 时显示选中边框（两步式回合：选中技能待「结束回合」提交，对齐 Flutter selectedSkillId 高亮）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化取色）
 */
@Composable
fun BattleSkillButton(
    label: String,
    power: Int,
    type: String,
    category: String,
    energyCost: Int,
    currentEnergy: Int,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    /**
     * 变形角标展示文本（如「变形·复写」；ADR-294 AD-2）。null = 不渲染。
     * 文案由调用方按模块资源本地化后传入（core/ui 不依赖 battle-ui 资源）。
     */
    morphBadgeText: String? = null,
    /**
     * 能耗不足时的点击回调（ADR-294 AD-4）：传入则「灰显可点」——点击只给提示、
     * 不触发 [onClick]；不传动能耗不足仍按禁用处理（旧行为）。
     */
    onInsufficient: (() -> Unit)? = null,
) {
    val typeColor = LoyThemeColors.Primary
    val typeZh = Tokens.Type.zhNames[type.lowercase()] ?: type
    val categoryZh = when (category.lowercase()) {
        "physical" -> "物理"
        "magical", "magic" -> "魔法"
        "status", "变化" -> "变化"
        else -> category
    }
    val energyInsufficient = currentEnergy < energyCost
    // ADR-294 三态：能耗不足且给了提示回调 ⇒ 仍可点（点了只提示），否则沿用旧禁用
    val insufficientClickable = energyInsufficient && onInsufficient != null
    val visuallyDisabled = !enabled || energyInsufficient
    val shape = RoundedCornerShape(Tokens.Radius.Md)

    Button(
        onClick = {
            if (insufficientClickable) onInsufficient?.invoke() else onClick()
        },
        enabled = if (insufficientClickable) true else enabled,
        shape = shape,
        colors = ButtonDefaults.buttonColors(
            containerColor = if (visuallyDisabled) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)
            else typeColor.copy(alpha = 0.15f),
            contentColor = if (visuallyDisabled) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.25f)
            else typeColor,
            disabledContainerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f),
            disabledContentColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.25f),
        ),
        border = if (selected) {
            androidx.compose.foundation.BorderStroke(2.dp, LoyThemeColors.Accent)
        } else {
            null
        },
        modifier = modifier.height(52.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            // 属性图标
            TypeIcon(
                type = type,
                zhName = typeZh,
                size = 16.dp,
            )

            // 技能名 + 分类
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = label,
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = if (!visuallyDisabled) typeColor
                    else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                )
                Text(
                    text = categoryZh,
                    fontSize = Tokens.Text.TinySize,
                    color = if (!visuallyDisabled) typeColor.copy(alpha = 0.6f)
                    else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f),
                )
                // 变形角标（本格显示的是抽到的技能，不是本体）
                morphBadgeText?.let { badge ->
                    Text(
                        text = badge,
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.Bold,
                        color = Tokens.BattleState.Info,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // 威力 + 能耗
            Column(horizontalAlignment = Alignment.End) {
                if (power > 0) {
                    Text(
                        text = "$power",
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.Medium,
                        color = if (!visuallyDisabled) typeColor.copy(alpha = 0.8f)
                        else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
                    )
                } else {
                    Text(
                        text = "—",
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (!visuallyDisabled) typeColor.copy(alpha = 0.5f)
                        else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f),
                    )
                }
                Text(
                    text = "$energyCost",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Bold,
                    color = when {
                        !enabled -> MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f)
                        energyInsufficient -> Tokens.BattleState.Negative
                        else -> Tokens.BattleState.Info
                    },
                )
            }
        }
    }
}