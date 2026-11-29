package com.loyshowdown.feature.battleui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.TruthReplayFold
import com.loyshowdown.core.data.repository.BattleHistoryMerge
import com.loyshowdown.core.data.repository.CloudBattleRecord
import com.loyshowdown.core.data.repository.TruthReplayFacts
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * ADR-333 P3/B8a：真值回放区（云端对局详情页）。
 *
 * 数据 = 服务端 `replay_facts/v1`（协议观测的逐回合增量）；折叠走
 * [TruthReplayFold]（与 Web `core/truthReplay.ts` 同向量）。本组件只渲染，不推导。
 *
 * 三态如实呈现：
 * - 加载中 ⇒ 「回放数据加载中…」；
 * - 无事实（旧局 / 非协议局）⇒ 「该局无回放数据」；
 * - 有事实 ⇒ 逐回合局面 + 步进。
 *
 * ✅ 符合 L1-003（仅渲染）、L2-018（令牌）、L1-019（未知不补 0）
 */
@Composable
internal fun TruthReplaySection(
    record: CloudBattleRecord,
    facts: TruthReplayFacts?,
    loading: Boolean,
    modifier: Modifier = Modifier,
) {
    val myNames = remember(record.recordId) {
        BattleHistoryMerge.slotsFromCloudPets(record.pets, "my").map { it?.name }
    }
    val oppNames = remember(record.recordId) {
        BattleHistoryMerge.slotsFromCloudPets(record.pets, "enemy").map { it?.name }
    }
    val frames = remember(facts, myNames, oppNames) {
        TruthReplayFold.fold(facts?.turns, myNames, oppNames)
    }
    var step by rememberSaveable(record.recordId) { mutableIntStateOf(0) }

    Column(modifier = modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "真值回放",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
                modifier = Modifier.weight(1f),
            )
            if (frames.isNotEmpty()) {
                Text(
                    text = "回合 ${frames.getOrNull(step)?.turn ?: 0} · 共 ${frames.size} 帧" +
                        if ((facts?.dropped ?: 0) > 0) " · 丢弃 ${facts?.dropped}" else "",
                    fontSize = 12.sp,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        when {
            loading -> Text(
                text = "回放数据加载中…",
                fontSize = 12.sp,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(top = Tokens.Spacing.Sm),
            )

            frames.isEmpty() -> Text(
                text = "该局无回放数据（早于回放功能上线，或非协议局）",
                fontSize = 12.sp,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(top = Tokens.Spacing.Sm),
            )

            else -> {
                val frame = frames[step.coerceIn(0, frames.lastIndex)]
                Row(
                    modifier = Modifier.padding(top = Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                ) {
                    SlotColumn(
                        title = "我方",
                        slots = frame.my,
                        onField = frame.myOnField,
                        newDeaths = frame.newDeathsMy,
                        modifier = Modifier.weight(1f),
                    )
                    SlotColumn(
                        title = "敌方",
                        slots = frame.enemy,
                        onField = frame.enemyOnField,
                        newDeaths = frame.newDeathsEnemy,
                        modifier = Modifier.weight(1f),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(
                        onClick = { step = (step - 1).coerceAtLeast(0) },
                        enabled = step > 0,
                    ) { Text("上一回合") }
                    Text(
                        text = "${step + 1}/${frames.size}",
                        fontSize = 12.sp,
                        color = LoyThemeColors.TextSecondary,
                    )
                    TextButton(
                        onClick = { step = (step + 1).coerceAtMost(frames.lastIndex) },
                        enabled = step < frames.lastIndex,
                    ) { Text("下一回合") }
                }
            }
        }
    }
}

@Composable
private fun SlotColumn(
    title: String,
    slots: List<TruthReplayFold.SlotState>,
    onField: Int?,
    newDeaths: List<Int>,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        Text(
            text = title,
            fontSize = 13.sp,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        slots.forEachIndexed { index, slot ->
            val active = onField == index
            val justDied = newDeaths.contains(index)
            val rowColor = when {
                justDied -> LoyThemeColors.Error.copy(alpha = 0.12f)
                active -> LoyThemeColors.Primary.copy(alpha = 0.12f)
                else -> androidx.compose.ui.graphics.Color.Transparent
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 2.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(rowColor)
                    .padding(horizontal = 6.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = slot.name ?: "未采集",
                    fontSize = 12.sp,
                    color = if (slot.name == null) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                    modifier = Modifier.weight(1f),
                )
                if (active) {
                    Text("在场 ", fontSize = 11.sp, color = LoyThemeColors.Primary)
                }
                Text(
                    text = when {
                        slot.dead -> "阵亡"
                        slot.hp == null -> "未知"
                        else -> "HP ${slot.hp}"
                    },
                    fontSize = 11.sp,
                    color = when {
                        slot.dead -> LoyThemeColors.Error
                        slot.hp == null -> LoyThemeColors.TextTertiary
                        else -> LoyThemeColors.TextSecondary
                    },
                )
            }
        }
    }
}
