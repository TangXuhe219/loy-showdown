package com.loyshowdown.core.ui.components.battle
// @theme-fixed: 战斗域固定视觉语言（事件/状态/天气色随游戏语义，不随应用主题；ADR-274 §9.25）

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 战斗状态栏 — 天气/场地 + 双方存活概览。
 *
 * 顶部行：天气图标+名称+持续回合（左）| 回合数（中）| 双方存活圆点（右）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化）
 */
@Composable
fun BattleStatusBar(
    turn: Int,
    weather: String?,
    weatherTurns: Int = 0,
    myAlive: Int,
    myTotal: Int,
    enemyAlive: Int,
    enemyTotal: Int,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        // 左侧：天气
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (weather != null) {
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(weatherColor(weather).copy(alpha = 0.2f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = weather.take(1),
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.Bold,
                        color = weatherColor(weather),
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = weatherZh(weather),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                )
                if (weatherTurns > 0) {
                    Text(
                        text = "(${weatherTurns}t)",
                        fontSize = Tokens.Text.TinySize,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
                    )
                }
            } else {
                Text(
                    text = "无天气",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f),
                )
            }
        }

        // 中间：回合数
        Text(
            text = "回合 $turn",
            fontSize = Tokens.Text.LabelMediumSize,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
        )

        // 右侧：双方存活
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            // 我方存活
            Row(verticalAlignment = Alignment.CenterVertically) {
                repeat(myTotal) { i ->
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(
                                if (i < myAlive) Tokens.BattleState.Positive
                                else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.15f)
                            ),
                    )
                }
            }
            Text(
                text = "VS",
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f),
            )
            // 敌方存活
            Row(verticalAlignment = Alignment.CenterVertically) {
                repeat(enemyTotal) { i ->
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(
                                if (i < enemyAlive) Tokens.BattleState.Negative
                                else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.15f)
                            ),
                    )
                }
            }
        }
    }
}

/** 天气英文 → 中文（值域 = 引擎 weather_str：none/snow/sandstorm/rain/thunder/dreamland）。 */
private fun weatherZh(w: String): String = when (w.lowercase()) {
    "snow" -> "雪天"
    "sandstorm" -> "沙暴"
    "rain" -> "雨天"
    "thunder" -> "雷鸣"
    "dreamland" -> "霞光梦境"
    else -> w
}

/** 天气对应色（晴/雨/雪取自 Tokens.BattleState；沙尘/阴/梦/兜底保留字面量）。 */
private fun weatherColor(weather: String): Color = when {
    weather.contains("晴") || weather.contains("日照") -> Tokens.BattleState.Stun
    weather.contains("雨") -> Tokens.BattleState.Info
    weather.contains("沙") || weather.contains("尘") -> Color(0xFFA1887F)
    weather.contains("雪") || weather.contains("冰") -> Tokens.BattleState.Freeze
    weather.contains("阴") || weather.contains("暗") -> Color(0xFF607D8B)
    weather.contains("梦") || weather.contains("霞") -> Color(0xFFF06292) // @theme-fixed: 霞光梦境天气语义色（战斗域固定视觉语言，ADR-274 §9.25）
    else -> Color(0xFF9E9E9E)
}