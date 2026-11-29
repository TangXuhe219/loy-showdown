package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import java.util.Locale

private val PathStageIndent = 104.dp // 布局常量：路径视图舞台左缩进

// ══════════════════════════════════════════════════════════════════════════
// 展示数据模型（对齐 Flutter lib/models/evaluation.dart 的 PathStep / TurnDamageRecord）
//
// 说明：Android 端 evaluation_results.json 当前解析仅保留五维评分字段，turns/path
// 过程数据未解析（见 data/model/EvaluationAsset.kt 注释）。本组件仅定义渲染所需字段，
// 由调用方自行构建 [TurnDamageRecord] 列表传入（L1-003：组件只渲染，业务计算由调用方完成）。
// 若后续需要从 JSON 解析，应在 data/model 层扩展与 Flutter 一致的 fromJson。
// ══════════════════════════════════════════════════════════════════════════

/** 操作路径执行者（对齐 Flutter `PathActor`）。 */
enum class PathActor(val label: String) {
    /** 主攻手。 */
    attacker("主攻手"),

    /** 队友1。 */
    teammate1("队友1"),

    /** 队友2。 */
    teammate2("队友2"),

    /** 敌方（基准精灵方）。 */
    enemy("敌方"),
}

/** 操作路径动作类型（对齐 Flutter `PathAction`）。 */
enum class PathAction(val label: String) {
    /** 使用技能。 */
    useSkill("使用技能"),

    /** 换人。 */
    switchOut("换人"),

    /** 待机。 */
    idle("待机"),
}

/**
 * 操作路径单步记录（对齐 Flutter `PathStep`，仅保留展示所需字段）。
 *
 * @param turn 回合数（1..X）
 * @param actor 执行者（主攻手/队友/敌方）
 * @param action 动作类型
 * @param skillName 使用的技能名（仅 useSkill 有值，null 显示 "-"）
 * @param damage 本步造成的伤害（null 显示 "-"）
 * @param killsAfter 本步执行后的累计击杀数（null 显示 "-"）
 * @param stateNote 状态备注（v2 真实对战事件文本，如「敌方 使用技能 X…」）
 */
data class PathStep(
    val turn: Int,
    val actor: PathActor,
    val action: PathAction,
    val skillName: String? = null,
    val damage: Int? = null,
    val killsAfter: Int? = null,
    val stateNote: String? = null,
)

/**
 * 单回合伤害记录（对齐 Flutter `TurnDamageRecord`，仅保留展示所需字段）。
 *
 * @param turn 回合数（1..X）
 * @param maxDamage 该回合末累计最大伤害
 * @param killedCount 该回合末已击杀次数（0..killTarget）
 * @param path 操作路径（从第 1 回合到本回合的动作序列，仅渲染本回合新增步骤）
 */
data class TurnDamageRecord(
    val turn: Int,
    val maxDamage: Int,
    val killedCount: Int,
    val path: List<PathStep> = emptyList(),
)

/**
 * 评价操作路径展示组件（可复用，表格形式展示每步回合/动作/技能/伤害/击杀）。
 *
 * 对齐 Flutter lib/widgets/evaluation_path_view.dart。
 *
 * 实际实现效果：
 * - 标题行：区段标题（如「物攻 Solo」或「组队（队友名）」）+ 右侧综合分
 * - 最优性格标签（可选，主色胶囊）
 * - 汇总行：回合 / 总伤害 / 击杀 三个汇总小标签
 * - 回合路径表格：回合头（第 X 回合 · 累计伤害 · 击杀）+ 该回合新增步骤行
 *   （执行者 / 动作 / 技能名 / 伤害 / 击杀），伤害非 0 高亮警示色、击杀非 0 加粗
 * - v2 真实对战事件文本（stateNote）显示在步骤行下方浅色小字
 * - [turns] 为空时显示空状态提示
 *
 * 数据流（L1-003：组件只渲染，业务计算由调用方传入）：[turns] 由调用方组装传入。
 *
 * 使用方式：
 * ```kotlin
 * EvaluationPathView(
 *     turns = solo.turns,
 *     title = "物攻 Solo",
 *     bestNature = attack.bestNature,
 *     finalScore = solo.finalScore,
 * )
 * ```
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@Composable
fun EvaluationPathView(
    turns: List<TurnDamageRecord>,
    title: String,
    bestNature: String? = null,
    finalScore: Double? = null,
    modifier: Modifier = Modifier,
) {
    // 回合路径卡（B54 W3）：M3 Card → LoyCard(Elevated)（同 Card 圆角 + 令牌影）
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Card),
        contentPadding = PaddingValues(0.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        if (turns.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Md),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "暂无操作路径数据",
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            // LoyCard 的 content 是普通 lambda（非 inline），不能 return@Card ⇒ 用 else 分支。
        } else {
        val totalDamage = turns.last().maxDamage
        val totalKills = turns.last().killedCount

        Column(
            modifier = Modifier.padding(Tokens.Spacing.Md),
        ) {
            // ── 标题行（标题 + 得分） ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                if (finalScore != null) {
                    Text(
                        text = "综合分 ${String.format(Locale.ROOT, "%.1f", finalScore)}",
                        style = MaterialTheme.typography.labelMedium,
                        color = LoyThemeColors.Primary,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            // ── 最优性格标签 ──
            if (!bestNature.isNullOrEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Surface(
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    color = LoyThemeColors.PrimarySoft.copy(alpha = 0.5f),
                ) {
                    Text(
                        text = "最优性格：$bestNature",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Primary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
                    )
                }
            }

            // ── 汇总行 ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                SummaryChip(label = "回合", value = "${turns.size}", color = LoyThemeColors.Primary)
                SummaryChip(label = "总伤害", value = "$totalDamage", color = LoyThemeColors.Success)
                SummaryChip(label = "击杀", value = "$totalKills", color = LoyThemeColors.Warning)
            }

            // ── 回合路径表格 ──
            Spacer(Modifier.height(Tokens.Spacing.Md))
            turns.forEach { record ->
                TurnSection(record = record)
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
        }
        }
    }
}

/** 单回合路径段：回合头 + 该回合新增步骤行。 */
@Composable
private fun TurnSection(record: TurnDamageRecord) {
    Column {
        // 回合头
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(LoyThemeColors.Divider.copy(alpha = 0.3f))
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        ) {
            Text(
                text = "第 ${record.turn} 回合 · 累计伤害 ${record.maxDamage} · 击杀 ${record.killedCount}",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextSecondary,
            )
        }
        // 路径步列表（path 为累计序列，仅筛选本回合新增步骤，对齐 Flutter 端过滤逻辑）
        record.path
            .filter { it.turn == record.turn }
            .forEach { step ->
                StepRow(step = step)
            }
    }
}

/** 单步操作行（执行者/动作/技能名/伤害/击杀 + 事件文本）。 */
@Composable
private fun StepRow(step: PathStep) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 执行者
            Text(
                text = step.actor.label,
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
                modifier = Modifier.width(48.dp),
            )
            // 动作类型
            Text(
                text = step.action.label,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.width(56.dp),
            )
            // 技能名（弹性）
            Text(
                text = step.skillName ?: "-",
                style = MaterialTheme.typography.labelSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 伤害（非 0 高亮警示色 + 加粗）
            val damage = step.damage
            Text(
                text = damage?.toString() ?: "-",
                textAlign = TextAlign.End,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = if (damage != null && damage > 0) FontWeight.SemiBold else null,
                color = if (damage != null && damage > 0) LoyThemeColors.Error else Color.Unspecified,
                modifier = Modifier.width(48.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 击杀（非 0 加粗）
            val kills = step.killsAfter
            Text(
                text = kills?.toString() ?: "-",
                textAlign = TextAlign.End,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = if (kills != null && kills > 0) FontWeight.SemiBold else null,
                modifier = Modifier.width(32.dp),
            )
        }
        // v2 真实对战事件文本（主伤害行下方，浅色小字）
        val note = step.stateNote
        if (!note.isNullOrEmpty()) {
            Text(
                text = note,
                style = MaterialTheme.typography.labelSmall.copy(fontSize = Tokens.Text.CaptionSecondarySize),
                color = LoyThemeColors.TextTertiary.copy(alpha = 0.7f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = PathStageIndent),
            )
        }
    }
}

/** 汇总项目小标签（底色 = 语义色 8% 透明度）。 */
@Composable
private fun SummaryChip(label: String, value: String, color: Color) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = color.copy(alpha = 0.08f),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = value,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.Bold,
                color = color,
            )
        }
    }
}
