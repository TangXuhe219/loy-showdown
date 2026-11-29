package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.ui.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 技能机制标签行（蓄力 / 迅捷 / 巧变 / 连击 / 打断）。
 *
 * 2026-09-21 新增（对齐 Web `SkillMechanicTags`；标签集与 Flutter 参考端技能的
 * 「蓄力 / 连击 / 打断」角标同形，并补上数据侧已就绪的**迅捷 / 巧变**两项）：
 * - 五个标签全部由数据字段驱动（`skills` 表判定列），无值则不渲染该标签；
 * - 颜色取自设计令牌语义色（ui.md 3 色约束 + 令牌消费，无硬编码）：
 *   蓄力 = Warning / 连击 = Primary / 打断 = Error / 迅捷 = Success / 巧变 = Accent；
 * - 与 Web 端标签集与颜色语义保持同口径（codereview 10.9 三端同步）。
 *
 * 使用方：技能图鉴列表（`SkillListScreen`）、技能详情弹窗（`SkillDetailOverlay`）。
 *
 * ✅ 符合 L1-003（仅渲染，无业务逻辑）、L1-007 / L2-018（令牌消费）、L3-005（i18n）
 */
@Composable
fun SkillMechanicTags(
    skill: Skill,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 11.sp,
) {
    val tags = buildList {
        if (skill.isChargeSkill) {
            add(stringResource(R.string.skill_mechanic_charge) to LoyThemeColors.Warning)
        }
        if (skill.isSwift) {
            add(stringResource(R.string.skill_mechanic_swift) to LoyThemeColors.Success)
        }
        if (skill.qiaoBianScope.isNotBlank()) {
            add(stringResource(R.string.skill_mechanic_qiaobian) to LoyThemeColors.Accent)
        }
        if (skill.isCombo) {
            add(stringResource(R.string.skill_mechanic_combo) to LoyThemeColors.Primary)
        }
        if (skill.isInterrupt) {
            add(stringResource(R.string.skill_mechanic_interrupt) to LoyThemeColors.Error)
        }
    }
    if (tags.isEmpty()) return

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        tags.forEach { (text, color) ->
            Text(
                text = text,
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = fontSize,
                    fontWeight = FontWeight.SemiBold,
                ),
                color = color,
            )
        }
    }
}
