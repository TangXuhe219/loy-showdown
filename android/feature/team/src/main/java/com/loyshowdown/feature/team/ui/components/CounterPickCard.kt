/**
 * AI 反制推荐卡（ADR-060 v2.2 · AD-12 · Android 唯一推荐入口，对齐 Web CounterPickCard）
 *
 * 用户裁定（2026-09-24）：「ai完善应该和智能推荐拦截倾泻的合并，同时只推荐一个精灵，
 * 而且个体性格技能都需要配好，并且需要理由」——本卡 = 合并后的唯一推荐入口：
 * 唯一一只 + 引擎配装技能 + 物魔方向（采纳链按方向配性格/个体/血脉）
 * + 伤害实证明细（对每威胁确1/确2、能接几发；damage_core 60 级保守基准）。
 *
 * 合规：L1-003（UI 仅渲染）/ L1-007（令牌）/ §3.3（属性展示带中文名）。
 */
package com.loyshowdown.feature.team.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.CounterPickV2Ui

/** 反制推荐卡（单只 + 配装 + 方向 + 实证 + 理由 + 采纳/换一个）。 */
@Composable
fun CounterPickCard(
    pick: CounterPickV2Ui?,
    onAdopt: () -> Unit,
    onRotate: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        if (pick == null) {
            Text(
                text = "当前阵容暂无伤害实证达标的对策精灵",
                fontSize = Tokens.Text.BodySecondarySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(Tokens.Spacing.Lg),
            )
            return@Card
        }
        var showEvidence by remember { mutableStateOf(false) }
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 头行：标题 + 方向徽章
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                Text(text = "AI 反制推荐", fontSize = Tokens.Text.TitleTabSize, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
                val magical = pick.direction == "magical"
                Text(
                    text = if (magical) "魔攻向" else "物攻向",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (magical) LoyThemeColors.Primary else LoyThemeColors.Accent,
                    modifier = Modifier
                        .background(
                            (if (magical) LoyThemeColors.Primary else LoyThemeColors.Accent).copy(alpha = 0.12f),
                            RoundedCornerShape(Tokens.Radius.Full),
                        )
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                )
                Spacer(Modifier.weight(1f))
                Text(text = "伤害实证 · 60级保守基准", fontSize = Tokens.Text.TinySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 精灵名 + 实证分
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                Text(text = pick.petName, fontSize = Tokens.Text.TitleMediumSize, fontWeight = FontWeight.Bold, color = LoyThemeColors.Primary)
                Text(text = "实证分 ${"%.1f".format(pick.score)}", fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 配装
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), verticalAlignment = Alignment.CenterVertically) {
                Text(text = "配装:", fontSize = Tokens.Text.CaptionSize, color = MaterialTheme.colorScheme.onSurfaceVariant)
                pick.skills.forEach { name ->
                    Text(
                        text = name,
                        fontSize = Tokens.Text.CaptionSize,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier
                            .background(LoyThemeColors.SurfaceSecondary, RoundedCornerShape(Tokens.Radius.Md))
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 理由（确N / 接N发人话）
            pick.reasons.take(4).forEach { reason ->
                Text(text = "· $reason", fontSize = Tokens.Text.CaptionSize, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 实证明细（可展开）
            Text(
                text = (if (showEvidence) "▾ " else "▸ ") + "伤害实证明细",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.Primary,
                modifier = Modifier.clickable { showEvidence = !showEvidence },
            )
            if (showEvidence) {
                Column(
                    modifier = Modifier
                        .padding(top = Tokens.Spacing.Xs)
                        .height(180.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    pick.evidence.forEach { e ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Micro),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(text = e.threat, fontSize = Tokens.Text.LabelMediumSize, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(width = 76.dp, height = 18.dp))
                            Text(text = e.ourSkill, fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(width = 72.dp, height = 18.dp))
                            Text(
                                text = "${e.ourDamage}/${e.theirHp}HP",
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(width = 76.dp, height = 18.dp),
                            )
                            Text(
                                text = when (e.killsIn) {
                                    1 -> "确1"
                                    2 -> "确2"
                                    else -> "—"
                                },
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                fontWeight = FontWeight.Bold,
                                color = when (e.killsIn) {
                                    1 -> LoyThemeColors.Success
                                    2 -> LoyThemeColors.Primary
                                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                modifier = Modifier.size(width = 44.dp, height = 18.dp),
                            )
                            Text(
                                text = if (e.survivesHits >= 2) "接${e.survivesHits}发" else "接不住",
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = if (e.survivesHits >= 2) LoyThemeColors.Success else LoyThemeColors.Error,
                            )
                        }
                    }
                    // 口径戳（ADR-092 B 批 · Android 诚实戳，ADR-093 扩三档）：Android 威胁
                    // 代表技 = PVP 使用率参考（wiki 培养参考）优先、零命中回退图鉴最高威力
                    // worst-case；live 实战携带率链未同步移植——不冒充实战口径（L1-019）；
                    // 实战/参考/假设逐行徽章待携带率链移植后对齐 Web。
                    Text(
                        text = "对方技 = 对我伤害最高的一发（PVP 使用率参考 / 图鉴 worst-case 假设；实战携带率口径 Web 端先行）",
                        fontSize = Tokens.Text.TinySize,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))
            // 操作行
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                Text(
                    text = "一键采纳",
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = FontWeight.SemiBold,
                    color = androidx.compose.ui.graphics.Color.White,
                    modifier = Modifier
                        .weight(1f)
                        .background(LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Lg))
                        .clickable { onAdopt() }
                        .padding(vertical = Tokens.Spacing.Sm),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
                Text(
                    text = "换一个",
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .background(LoyThemeColors.SurfaceSecondary, RoundedCornerShape(Tokens.Radius.Lg))
                        .clickable { onRotate() }
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                )
            }
        }
    }
}
