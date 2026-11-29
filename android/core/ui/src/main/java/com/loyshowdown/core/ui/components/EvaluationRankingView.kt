package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.HelpOutline
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.EvaluationAsset
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 评价排行排序维度。
 *
 * 对齐 Flutter lib/providers/evaluation_provider.dart 的 `EvaluationSortMode`。
 * 每个维度对应 [EvaluationAsset] 中的一个百分制评分字段。
 *
 * @param label UI 显示名称
 * @param jsonKey JSON 字段键（用于排序持久化/日志，对齐 Flutter 端）
 */
enum class EvaluationSortMode(val label: String, val jsonKey: String) {
    /** 物攻输出百分制分（全形态 min-max 归一化）。 */
    physicalAttack("物攻输出", "physical_attack_score"),

    /** 魔攻输出百分制分（全形态 min-max 归一化）。 */
    magicAttack("魔攻输出", "magic_attack_score"),

    /** 物防耐久百分制分。 */
    physicalDurability("物防耐久", "physical_durability_score"),

    /** 魔防耐久百分制分。 */
    magicDurability("魔防耐久", "magic_durability_score"),

    /** 速度百分制分（越高越快）。 */
    speed("速度", "speed_score"),
}

/**
 * 精灵综合评价排行榜视图（可复用组件）。
 *
 * 对齐 Flutter lib/widgets/evaluation_ranking_view.dart。
 *
 * 实际实现效果：
 * - 排序维度切换（物攻输出/魔攻输出/物防耐久/魔防耐久/速度 ChoiceChip，横向滚动）
 * - 排行榜列表（排名徽章 + 精灵名/形态 + 能力条 + 分数）
 * - 空数据状态降级展示（复用 [EmptyState]）
 * - 右侧「问号」按钮弹出综合评价规则说明弹窗
 *
 * 数据流（L1-003：组件只渲染，业务计算由调用方传入）：
 * - [entries] 为调用方已按 [selectedMode] 降序排序的列表（对齐 Flutter Provider 层
 *   evaluationRankingProvider 完成排序，本组件仅渲染）
 * - [selectedMode] / [onModeChange] 为排序维度受控状态（调用方可自持或交由状态容器）
 * - 能力条归一化（当前维度最大值）与分数读取为渲染所需，在组件内完成
 *
 * 使用方式：
 * ```kotlin
 * EvaluationRankingView(
 *     entries = rankedList,               // 已按 selectedMode 排序
 *     selectedMode = mode,
 *     onModeChange = { mode = it },
 *     onItemClick = { entry -> ... },
 * )
 * ```
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化；排名徽章金/银/铜为数据语义色）
 */
@Composable
fun EvaluationRankingView(
    entries: List<EvaluationAsset>,
    selectedMode: EvaluationSortMode,
    onModeChange: (EvaluationSortMode) -> Unit,
    onItemClick: (EvaluationAsset) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        // ── 排序维度切换 ──
        SortSelector(
            selectedMode = selectedMode,
            onModeChange = onModeChange,
        )

        // ── 排行榜列表 / 空状态 ──
        if (entries.isEmpty()) {
            EmptyState(
                icon = Icons.Outlined.BarChart,
                title = "评价数据尚未生成",
                subtitle = "精灵综合评价数据在大版本更新时由开发机离线计算生成。",
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            RankingList(
                entries = entries,
                selectedMode = selectedMode,
                onItemClick = onItemClick,
            )
        }
    }
}

/** 排序维度选择器（ChoiceChip 横向滚动，左对齐 + 规则说明按钮）。 */
@Composable
private fun SortSelector(
    selectedMode: EvaluationSortMode,
    onModeChange: (EvaluationSortMode) -> Unit,
) {
    var showRuleDialog by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .border(
                width = 0.5.dp,
                color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                shape = RectangleShape,
            )
            .padding(start = Tokens.Spacing.Md, end = Tokens.Spacing.Xs, top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 排序维度 Chip（横向滚动，左对齐）。
        Row(
            modifier = Modifier
                .weight(1f)
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            EvaluationSortMode.entries.forEach { mode ->
                // 排序药丸（B54 W3）：裸 FilterChip → 基座
                LoyFilterPill(
                    text = mode.label,
                    selected = mode == selectedMode,
                    onClick = { onModeChange(mode) },
                )
            }
        }

        // 规则说明按钮（问号圆圈）。
        IconButton(onClick = { showRuleDialog = true }) {
            Icon(
                imageVector = Icons.Filled.HelpOutline,
                contentDescription = "综合评价规则说明",
                tint = LoyThemeColors.TextSecondary,
            )
        }
    }

    if (showRuleDialog) {
        AlertDialog(
            onDismissRequest = { showRuleDialog = false },
            title = { Text("综合评价规则说明") },
            text = {
                Text(
                    text = RULE_DIALOG_TEXT,
                    fontSize = Tokens.Text.BodySecondarySize,
                    lineHeight = 20.sp,
                )
            },
            confirmButton = {
                TextButton(onClick = { showRuleDialog = false }) {
                    Text("知道了")
                }
            },
        )
    }
}

/** 综合评价规则说明文案（对齐 Flutter _showRuleDialog 核心内容）。 */
private const val RULE_DIALOG_TEXT = """【数据来源】
评价结果由开发机离线批处理计算生成，大版本更新时重算，客户端只读展示。

【五个维度】
· 物攻输出 / 魔攻输出：攻击百分制分（全形态归一化，与基准精灵真实对战评估）
· 物防耐久 / 魔防耐久：承受单系输出存活回合数的百分制分
· 速度：满级满个体最优性格下的速度能力值归一化分

【为什么有的精灵会出现多次？】
评价按「形态」粒度计算：多形态精灵的每个最高阶形态种族值、特性、
技能池不同，分别独立评价，因此会以不同形态各上榜一次。"""

/**
 * 排行榜列表。
 *
 * [entries] 已由调用方按 [selectedMode] 降序排列，此处仅按顺序渲染并
 * 计算当前维度最大值用于能力条归一化。
 */
@Composable
private fun RankingList(
    entries: List<EvaluationAsset>,
    selectedMode: EvaluationSortMode,
    onItemClick: (EvaluationAsset) -> Unit,
) {
    // 2026-08-31 性能优化：maxScore 为 O(n) 全表遍历，包 remember 缓存（列表滚动/重组时避免重复遍历）。
    val maxScore = remember(entries, selectedMode) {
        entries.maxOfOrNull { sortValue(it, selectedMode) } ?: 0.0
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        // 条目带稳定 key（petName|formName），避免排序/筛选变化时按 index 错位复用。
        // 2026-10-31（闪退同源修复）：原 key 为「图鉴编号_形态名」，但图鉴号在多形态场景
        // 不唯一（同编号多形态 / 同精灵名不同进化），重复 key 会让 LazyColumn 抛
        // 「Key … was already used」；改用与 Repository 去重键、Web 行 key 同源的形态身份。
        itemsIndexed(entries, key = { _, entry -> entry.listKey }) { index, entry ->
            val score = sortValue(entry, selectedMode)
            val ratio = if (maxScore > 0) (score / maxScore).toFloat() else 0f
            RankingItem(
                entry = entry,
                rank = index + 1,
                score = score,
                ratio = ratio.coerceIn(0f, 1f),
                onClick = { onItemClick(entry) },
            )
        }
    }
}

/** 单个排行榜项（排名徽章 + 精灵名/形态 + 能力条 + 分数）。 */
@Composable
private fun RankingItem(
    entry: EvaluationAsset,
    rank: Int,
    score: Double,
    ratio: Float,
    onClick: () -> Unit,
) {
    // 排行卡（B54 W3）：M3 Card → LoyCard(Elevated, onClick)（自带统一按压反馈）
    LoyCard(
        variant = LoyCardVariant.Elevated,
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Card),
        contentPadding = PaddingValues(0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 排名编号
            RankBadge(rank = rank)
            Spacer(Modifier.width(Tokens.Spacing.Md))
            // 行首小头像（2026-10-14 综合评价行头像补齐；对齐 Web 评价排行行布局
            // [排名][头像][名字][分数]）：petName + formName + formType="default" 三维查表，
            // 尺寸对齐行高（ListCard.PrimaryAvatarSize 令牌）+ 圆角令牌（PrimaryAvatarRadius）。
            // 不参与排序/分数/能力条逻辑（L1-003 纯渲染）。
            PetHeadImage(
                petName = entry.petName,
                formName = entry.formName.ifBlank { null },
                formType = "default",
                size = Tokens.ListCard.PrimaryAvatarSize,
                modifier = Modifier.clip(RoundedCornerShape(Tokens.ListCard.PrimaryAvatarRadius)),
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
            // 精灵名 + 形态 + 能力条
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = entry.petName,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                if (entry.formName.isNotBlank()) {
                    Text(
                        text = entry.formName,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                LinearProgressIndicator(
                    progress = { ratio },
                    color = LoyThemeColors.Primary,
                    trackColor = LoyThemeColors.PrimarySoft.copy(alpha = 0.3f),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .height(6.dp),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Md))
            // 分数（百分制整数显示）
            Text(
                text = score.toInt().toString(),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
                textAlign = TextAlign.End,
            )
        }
    }
}

/**
 * 排名徽章（前 3 名金/银/铜，其余灰底）。
 *
 * 对齐 Flutter evaluation_ranking_view.dart 的 _buildRankBadge：
 * 金 #FFD700 / 银 #C0C0C0 / 铜 #CD7F32 为排名数据语义色（组件内定义并注明来源），
 * 其余排名使用主题 surfaceVariant（L1-007 令牌化）。
 */
@Composable
private fun RankBadge(rank: Int) {
    val badgeColor: Color
    val textColor: Color
    when (rank) {
        1 -> {
            badgeColor = Tokens.Ranking.MedalGold // 金
            textColor = Color.White
        }
        2 -> {
            badgeColor = Tokens.Ranking.MedalSilver // 银
            textColor = Color.White
        }
        3 -> {
            badgeColor = Tokens.Ranking.MedalBronze // 铜
            textColor = Color.White
        }
        else -> {
            badgeColor = MaterialTheme.colorScheme.surfaceVariant
            textColor = MaterialTheme.colorScheme.onSurfaceVariant
        }
    }

    Box(
        modifier = Modifier
            .size(32.dp)
            .clip(CircleShape)
            .background(badgeColor),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = "$rank",
            fontSize = Tokens.Text.TitleSmallSize,
            fontWeight = FontWeight.Bold,
            color = textColor,
        )
    }
}

/** 取当前排序维度的数值（对齐 Flutter _sortValue，P3 起五维统一 0-100 标准分）。 */
private fun sortValue(entry: EvaluationAsset, mode: EvaluationSortMode): Double = when (mode) {
    EvaluationSortMode.physicalAttack -> entry.physicalAttackScore
    EvaluationSortMode.magicAttack -> entry.magicAttackScore
    EvaluationSortMode.physicalDurability -> entry.physicalDurabilityScore
    EvaluationSortMode.magicDurability -> entry.magicDurabilityScore
    EvaluationSortMode.speed -> entry.speedScore
}
