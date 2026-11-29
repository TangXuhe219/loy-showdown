package com.loyshowdown.core.ui.components.battle
// @theme-fixed: 战斗域固定视觉语言（事件/状态/天气色随游戏语义，不随应用主题；ADR-274 §9.25）

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlin.math.roundToInt

/**
 * 战斗精灵信息卡。
 *
 * 展示当前出战精灵的完整状态：
 * - 左侧：精灵立绘（PetSpriteImage，48dp）
 * - 中上：精灵名 + 属性标签行
 * - 中下：HP 条（绿→橙→红渐变）+ 能量条（蓝色）
 * - 底部：状态效果 chips + 增益减益标记
 * - 右侧：状态标记（出战/无法战斗）
 *
 * HP 文本模式（OP1-6，2026-09-03）：
 * - [HpTextMode.Fraction]：精确值 "cur/max"（我方/本地对战，对齐参考端 HpTextMode.fraction）
 * - [HpTextMode.Percent]：百分比 "NN%"（敌方，隐藏精确 HP 防信息泄露，对齐参考端
 *   HpTextMode.percent → '${(ratio * 100).round()}%'）
 *
 * ✅ 符合 L1-003（UI 仅渲染，零业务逻辑）
 * ✅ 符合 L1-007（令牌化取色）
 */

/** HP 文本模式：精确值（我方）或百分比（敌方，隐藏精确数值防作弊）。 */
enum class HpTextMode { FRACTION, PERCENT }

@Composable
fun BattlePetInfoCard(
    name: String,
    types: List<String>,
    hp: Int,
    maxHp: Int,
    energy: Int,
    energyCap: Int,
    fainted: Boolean,
    isActive: Boolean,
    statusEffects: List<Pair<String, Int>> = emptyList(),
    statBuffs: List<BattleStatBuffUi> = emptyList(),
    /** 特性增益（特性名 → 层数；Rust trait_buffs，紫色系 chip，2026-09-21 补在线展示）。 */
    traitBuffs: Map<String, String> = emptyMap(),
    modifier: Modifier = Modifier,
    hpTextMode: HpTextMode = HpTextMode.FRACTION,
) {
    val typeColor = LoyThemeColors.Primary

    Card(
            elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(
            containerColor = if (isActive && !fainted) {
                typeColor.copy(alpha = 0.08f)
            } else {
                MaterialTheme.colorScheme.surface
            },
        ),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // 左侧：精灵立绘
                val pinyin = PetAssetMap.getPinyin(name)
                PetSpriteImage(
                    pinyin = pinyin,
                    petName = name,
                    type = types.firstOrNull() ?: "normal",
                    size = 48.dp,
                )

                Spacer(Modifier.width(Tokens.Spacing.Md))

                // 中间：信息区
                Column(modifier = Modifier.weight(1f)) {
                    // 精灵名 + 属性标签
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        Text(
                            text = name,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        types.forEach { type -> TypeIcon(type = type, zhName = Tokens.Type.zhNames[type.lowercase()] ?: type, size = 16.dp) }
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    // HP 条（文本模式：我方 fraction "cur/max" / 敌方 percent "NN%" 隐藏精确值）
                    BattleStatBar(
                        label = "HP",
                        value = hp,
                        max = maxHp,
                        barColor = hpBarColor(hp.toFloat() / maxHp.coerceAtLeast(1)),
                        textMode = hpTextMode,
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Chip))

                    // 能量条
                    BattleStatBar(
                        label = "PP",
                        value = energy,
                        max = energyCap,
                        barColor = Tokens.BattleState.Info,
                    )
                }

                Spacer(Modifier.width(Tokens.Spacing.Sm))

                // 右侧：状态标记
                when {
                    fainted -> StatusBadge("无法战斗", MaterialTheme.colorScheme.error)
                    isActive -> StatusBadge("出战", MaterialTheme.colorScheme.primary)
                }
            }

            // ── 状态效果 chips ──
            if (statusEffects.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    statusEffects.forEach { (type, stacks) ->
                        StatusEffectChip(statusType = type, stacks = stacks)
                    }
                }
            }

            // ── 特性增益标记（对齐本地对战紫色系；在线此前不下发 ⇒ 空不显示）──
            if (traitBuffs.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    traitBuffs.entries.take(3).forEach { (name, label) ->
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Chip))
                                .background(Color(0xFFAB47BC).copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text(
                                text = "$name $label",
                                fontSize = Tokens.Text.TinySize,
                                fontWeight = FontWeight.Medium,
                                color = Color(0xFFAB47BC),
                            )
                        }
                    }
                    if (traitBuffs.size > 3) {
                        Text(
                            text = "+${traitBuffs.size - 3}",
                            fontSize = Tokens.Text.TinySize,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
                            modifier = Modifier.align(Alignment.CenterVertically),
                        )
                    }
                }
            }

            // ── 增益减益标记 ──
            if (statBuffs.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    statBuffs.take(4).forEach { buff ->
                        StatBuffChip(buff)
                    }
                    if (statBuffs.size > 4) {
                        Text(
                            text = "+${statBuffs.size - 4}",
                            fontSize = Tokens.Text.TinySize,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
                            modifier = Modifier.align(Alignment.CenterVertically),
                        )
                    }
                }
            }
        }
    }
}

/** 状态效果 chip（中毒/灼烧/冻结/寄生/眩晕/麻痹）；色值取自 Tokens.BattleState（寄生/麻痹经 v1.9 裁定落令牌值：Parasite 同值收敛，Paralysis 由 #FFEB3B 收敛为 #FFB300）。 */
@Composable
private fun StatusEffectChip(statusType: String, stacks: Int) {
    val (label, color) = when (statusType) {
        "poison" -> "中毒" to Tokens.BattleState.Poison
        "burn" -> "灼烧" to Tokens.BattleState.Negative
        "freeze" -> "冻结" to Tokens.BattleState.Freeze
        "parasite" -> "寄生" to Tokens.BattleState.Parasite
        "stun" -> "眩晕" to Tokens.BattleState.Stun
        "paralysis" -> "麻痹" to Tokens.BattleState.Paralysis
        else -> statusType to Color(0xFF9E9E9E)
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(color.copy(alpha = 0.15f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = if (stacks > 1) "$label×$stacks" else label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Medium,
            color = color,
        )
    }
}

/** 增益减益 chip（色值取自 Tokens.BattleState）。 */
@Composable
private fun StatBuffChip(buff: BattleStatBuffUi) {
    val color = when (buff.kind) {
        "buff" -> Tokens.BattleState.Positive
        "debuff" -> Tokens.BattleState.Negative
        "permanent" -> Tokens.BattleState.Info
        else -> Color(0xFF9E9E9E)
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(color.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            // 展示文本优先（引擎换算「物攻+100%」「速度+50」）；
            // 旧快照缺 display → 回退「名称+层数」（单层仅显示名称）
            text = buff.display
                ?: if (buff.stacks > 1) "${buff.label}+${buff.stacks}" else buff.label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Medium,
            color = color,
        )
    }
}

/** 状态标记小标签。 */
@Composable
private fun StatusBadge(
    text: String,
    color: Color,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(color.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = text,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Medium,
            color = color,
        )
    }
}

/**
 * 战斗状态条（HP/能量共用）。
 *
 * [textMode]：仅 HP 条需要（我方 fraction / 敌方 percent）；能量条默认 fraction
 * （参考端 OP2-15 记录：敌方能量精确显示，故不隐藏）。
 */
@Composable
fun BattleStatBar(
    label: String,
    value: Int,
    max: Int,
    barColor: Color,
    modifier: Modifier = Modifier,
    textMode: HpTextMode = HpTextMode.FRACTION,
) {
    val fraction = if (max > 0) value.toFloat() / max else 0f
    // 文本：percent = "NN%"（参考端 HpTextMode.percent：round(ratio*100)）；fraction = "cur/max"
    val valueText = if (textMode == HpTextMode.PERCENT) {
        "${(fraction * 100).roundToInt()}%"
    } else {
        "$value/$max"
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier.fillMaxWidth(),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
            modifier = Modifier.width(24.dp),
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .height(8.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(fraction)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(barColor),
            )
        }
        Text(
            text = valueText,
            fontSize = Tokens.Text.TinySize,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
            modifier = Modifier.padding(start = Tokens.Spacing.Sm),
        )
    }
}

/** HP 条颜色：>50% 绿，>20% 橙，<=20% 红（阈值对齐参考端 hp_bar 0.5/0.2 与 Web hpColor 同口径；
 *  2026-09-16 由 0.25 修正为 0.2，P2-12）；色值取自 Tokens.BattleState。 */
fun hpBarColor(fraction: Float): Color = when {
    fraction > 0.5f -> Tokens.BattleState.Positive
    fraction > 0.2f -> Tokens.BattleState.Stun
    else -> Tokens.BattleState.Negative
}