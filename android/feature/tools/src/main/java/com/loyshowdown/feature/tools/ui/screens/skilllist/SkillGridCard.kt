package com.loyshowdown.feature.tools.ui.screens.skilllist

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.core.data.constants.SkillAssetMap

/**
 * 图标卡（技能图鉴「图标」档，对齐 Web `SkillIconTile`）。
 *
 * 只保留「识别一个技能」所需的最小信息：图标 + 名称 + 能耗/威力。
 * 需要看描述、机制标签、评分明细时切到详细档。
 *
 * 威力缺失用「威力—」占位而不是省略：省略会让同类信息在网格里时有时无，网格更难扫。
 */
@Composable
fun SkillGridCard(skill: Skill, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Sm),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            SkillIcon(
                pinyin = SkillAssetMap.getPinyin(skill.name),
                skillName = skill.name,
                type = skill.type,
                size = 44.dp,
            )
            Text(
                text = skill.name,
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                textAlign = TextAlign.Center,
                // 名称固定两行高度：否则网格行高参差，纵向扫视时错位
                maxLines = 2,
                minLines = 2,
                overflow = TextOverflow.Ellipsis,
                lineHeight = Tokens.Text.CaptionSize * 1.25f,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                Text(
                    text = stringResource(R.string.skill_list_cost, skill.cost),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 1,
                )
                Text(
                    text = if (skill.power > 0) {
                        stringResource(R.string.skill_list_power, skill.power)
                    } else {
                        "${stringResource(R.string.skill_list_power_dash)}—"
                    },
                    fontSize = Tokens.Text.CaptionSize,
                    color = if (skill.power > 0) LoyThemeColors.TextSecondary else LoyThemeColors.TextTertiary,
                    maxLines = 1,
                )
            }
        }
    }
}
