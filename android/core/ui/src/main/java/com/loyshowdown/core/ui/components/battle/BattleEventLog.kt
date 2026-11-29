package com.loyshowdown.core.ui.components.battle
// @theme-fixed: 战斗域固定视觉语言（事件/状态/天气色随游戏语义，不随应用主题；ADR-274 §9.25）

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 战斗事件日志 — 结构化渲染替代纯文本日志。
 *
 * 将 Rust battle-core 返回的日志行解析为结构化事件块：
 * - 伤害事件：属性色左侧条 + 技能名 + 伤害值 + 效果说明
 * - 换人事件：蓝色左侧条 + 换人说明
 * - 阵亡事件：红色左侧条 + 阵亡说明
 * - 状态事件：紫色左侧条 + 状态变化说明
 * - 天气/场地事件：青色左侧条 + 环境变化说明
 * - 普通事件：灰色左侧条 + 普通日志
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-006（LazyColumn 惰性构建）
 */
@Composable
fun BattleEventLog(
    logLines: List<String>,
    modifier: Modifier = Modifier,
) {
    val listState = rememberLazyListState()

    // 新事件时自动滚到底部
    LaunchedEffect(logLines.size) {
        if (logLines.isNotEmpty()) {
            listState.animateScrollToItem(logLines.size - 1)
        }
    }

    LazyColumn(
        state = listState,
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
    ) {
        items(logLines) { line ->
            EventTile(line = line)
        }
    }
}

/** 单条事件块。 */
@Composable
private fun EventTile(line: String) {
    val (leftColor, styledText) = parseEventLine(line)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        // 左侧色条
        Box(
            modifier = Modifier
                .width(3.dp)
                .height(32.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(leftColor),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 事件文本
        Text(
            text = styledText,
            fontSize = Tokens.Text.CaptionSize,
            lineHeight = 16.sp,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.85f),
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * 解析日志行 → (左侧色条颜色, 展示文本)。
 *
 * 匹配规则（按优先级）：
 * 1. 「X 使用了 Y」→ 伤害/技能事件（属性色或橙色）
 * 2. 「X 换上了 Y」/「X 换下了 Y」→ 换人事件（蓝色）
 * 3. 「X 无法战斗了」→ 阵亡事件（红色）
 * 4. 「X 获得了」/「X 失去了」→ 状态事件（紫色）
 * 5. 「天气」/「场地」→ 环境事件（青色）
 * 6. 其他 → 普通事件（灰色）
 *
 * 战斗语义色取自 Tokens.BattleState（属性 map 经 v1.9 裁定消费 Tokens.Type 莫兰迪属性色；默认橙仍为字面量）。
 */
private fun parseEventLine(line: String): Pair<Color, String> {
    val trimmed = line.trim()

    return when {
        trimmed.contains("使用了") -> {
            // 尝试提取属性关键词
            val typeColor = extractTypeColor(trimmed)
            typeColor to trimmed
        }
        trimmed.contains("换上了") || trimmed.contains("换下了") -> {
            Tokens.BattleState.Info to trimmed
        }
        trimmed.contains("无法战斗") -> {
            Tokens.BattleState.Negative to trimmed
        }
        trimmed.contains("获得了") || trimmed.contains("失去了") ||
            trimmed.contains("中毒") || trimmed.contains("灼烧") ||
            trimmed.contains("冻结") || trimmed.contains("麻痹") ||
            trimmed.contains("寄生") || trimmed.contains("萌化") ||
            trimmed.contains("星陨") -> {
            Tokens.BattleState.Poison to trimmed
        }
        trimmed.contains("天气") || trimmed.contains("场地") ||
            trimmed.contains("日照") || trimmed.contains("雨天") ||
            trimmed.contains("沙暴") -> {
            Tokens.BattleState.Freeze to trimmed
        }
        trimmed.startsWith("=== ") || trimmed.endsWith(" ===") -> {
            Color(0xFF607D8B) to trimmed
        }
        else -> {
            Color(0xFF9E9E9E) to trimmed
        }
    }
}

/** 从日志文本中尝试提取属性色（匹配「X 使用了 Y」模式中的属性关键词）。 */
private fun extractTypeColor(text: String): Color {
    // v1.9 裁定：属性色统一消费 Tokens.Type（莫兰迪），此前 Material 饱和色双份漂移已收敛。
    val typeKeywords = mapOf(
        "火" to Tokens.Type.Fire,
        "水" to Tokens.Type.Water,
        "草" to Tokens.Type.Grass,
        "电" to Tokens.Type.Electric,
        "冰" to Tokens.Type.Ice,
        "翼" to Tokens.Type.Flying,
        "虫" to Tokens.Type.Bug,
        "毒" to Tokens.Type.Poison,
        "土" to Tokens.Type.Ground,
        "石" to Tokens.Type.Ground,
        "机" to Tokens.Type.Machine,
        "萌" to Tokens.Type.Cute,
        "幻" to Tokens.Type.Phantom,
        "武" to Tokens.Type.Fighting,
        "幽" to Tokens.Type.Ghost,
        "恶" to Tokens.Type.Dark,
        "光" to Tokens.Type.Light,
        "普" to Tokens.Type.Normal,
    )
    for ((keyword, color) in typeKeywords) {
        if (text.contains(keyword)) return color
    }
    return Color(0xFFFF9800) // 默认橙色
}