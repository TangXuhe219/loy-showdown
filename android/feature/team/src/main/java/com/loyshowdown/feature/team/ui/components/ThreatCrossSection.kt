/**
 * 弱点×热门威胁交叉视图（ADR-060 v1.7 M4-Android · AD-10 落地面 1）。
 *
 * 需求契约（B站用户原话）：「易被克制就可以罗列出几只对应热门精灵（按照使用率）的
 * 小头像……侧重点针对那几只热门精灵就足够了」。
 *
 * 渲染：每只威胁精灵一行 = 小头像（PetHeadImage）+ 它打我方的属性倍率 chip（错误色）
 * + 我方全队攻击面可克它的属性 chip（成功色）。数据 = VM 经 threatCrossViewJson
 * （引擎克制表唯一真相源，L1-018）计算的 [ThreatCrossUi]；空列表由调用方整体隐藏。
 *
 * 合规：L1-003（UI 仅渲染）/ L1-007（令牌）/ L2-005（const 优先）/ §3.3（属性展示
 * 一律 TypeIcon + 中文名，禁纯文字）。
 */
package com.loyshowdown.feature.team.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.ThreatCrossUi

/** 单行威胁精灵（供威胁面板与悬浮球复用）。 */
@Composable
fun ThreatCrossRow(row: ThreatCrossUi, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(
                color = LoyThemeColors.Warning.copy(alpha = 0.08f),
                shape = RoundedCornerShape(Tokens.Radius.Lg),
            )
            .border(
                border = BorderStroke(1.dp, LoyThemeColors.Warning.copy(alpha = 0.28f)),
                shape = RoundedCornerShape(Tokens.Radius.Lg),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        PetHeadImage(petName = row.offender, size = 36.dp)
        Text(
            text = row.offender,
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        // 它会用来打我的属性（倍率降序，引擎 label 已中文）
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), verticalAlignment = Alignment.CenterVertically) {
            row.threatens.forEach { threat ->
                Chip(
                    typeKey = threat.typeKey,
                    zhName = threat.zhName,
                    tint = MaterialTheme.colorScheme.error,
                    trailing = "×${trimMultiplier(threat.multiplier)}",
                )
            }
        }
        // 我方攻击面可克它的属性
        if (row.beatenByZh.isNotEmpty()) {
            Row(
                modifier = Modifier.padding(start = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(text = "我方可克", fontSize = Tokens.Text.TinySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
                row.beatenByZh.forEach { label ->
                    Chip(typeKey = label, zhName = label, tint = LoyThemeColors.Success)
                }
            }
        }
    }
}

/** 弱点×热门威胁板块（易被克制区之后渲染；空 rows 时调用方不应挂载）。 */
@Composable
fun ThreatCrossSection(rows: List<ThreatCrossUi>, modifier: Modifier = Modifier) {
    if (rows.isEmpty()) return
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            Text(
                text = "热门威胁",
                fontSize = Tokens.Text.BodySecondarySize,
                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                color = LoyThemeColors.Warning,
            )
            Text(
                text = "匹配到热门的概率更大，针对这几只即可",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        rows.forEach { row -> ThreatCrossRow(row) }
    }
}

/** 属性小 chip：TypeIcon + 中文名（+ 可选倍率尾缀）。 */
@Composable
private fun Chip(typeKey: String, zhName: String, tint: androidx.compose.ui.graphics.Color, trailing: String? = null) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Micro),
        modifier = Modifier
            .background(color = tint.copy(alpha = 0.12f), shape = RoundedCornerShape(Tokens.Radius.Md))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        TypeIcon(type = typeKey, zhName = zhName, size = 14.dp)
        Text(text = zhName, fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurface)
        if (trailing != null) {
            Text(text = trailing, fontSize = Tokens.Text.CaptionSecondarySize, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = tint)
        }
    }
}

/** 倍率展示：整数去小数点（2.0 → 2），其余保留一位（1.5 → 1.5）。 */
private fun trimMultiplier(multiplier: Double): String {
    return if (multiplier % 1.0 == 0.0) multiplier.toInt().toString() else String.format("%.1f", multiplier)
}
