package com.loyshowdown.core.ui.components

// ═════════════════════════════════════════════════════════════════════
//  阵容综合分析展示组件（TeamWeaknessCoverage）— 对齐 Flutter
//  lib/widgets/team_weakness_coverage.dart
//
//  用于队伍编辑页，展示队伍的六维度分析：
//  1. 精灵定位：全队定位标签聚合（主定位/联攻联防/扩展/倾泻）
//  2. 攻向分布：物攻/魔攻/双修的精灵计数分布
//  3. 弱点：队伍被 2x 克制的属性，按精灵数降序
//  4. 易被克制：克制全队 ≥ 阈值的致命属性（从弱点筛选）
//  5. 抵抗面：队伍抵抗（≤0.5x）的属性，按受益精灵数降序
//  6. 打击面：全队攻击技能覆盖范围，1x+2x 均算覆盖，2x 标注"克制面"
//
//  点击轻提示（ADR-312 · 2026-11-07）：
//  - 抵抗面 chip = 攻击属性 → Toast「抵抗该系别的属性」（谁防它是 0.5x）；
//  - 打击面 18 系 chip = 防守属性（含未覆盖项）→ Toast「克制该系别的属性」（谁打它是 2x）；
//  - 反查快照 typeHints 由调用方在克制表解析后预生成
//    （TypeChartAnalyzer.matchupHints），本组件点击时只查表，不重复计算（单属性口径）。
//
//  分层约定（本组件只做渲染）：
//  - 六维分析结果全部由调用方经 PetPositionAnalyzer / teamWeaknessCounts /
//    teamResistanceCounts / teamCoverage 计算后传入，本组件不重复计算；
//  - 板块内的展示排序、致命阈值筛选（队伍人数 < 4 时阈值降为人数）属于
//    展示层逻辑，在此完成（对齐 Flutter widget 内 build 行为）。
//
//  视觉设计（对齐 Flutter HarmonyOS 设计 + Android 3 色约束）：
//  - 弱点/易被克制用警示色（Warning 橙）标记
//  - 抵抗面用成功色（Success 绿）标记
//  - 打击面三态：克制（成功色强调）/ 覆盖（成功色淡）/ 未覆盖（灰显 0.35）
//  - 定位标签用主色淡底（3 色约束下不引入 18 系属性色作 UI 装饰）
//
//  ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L2-011（组件复用）
// ═════════════════════════════════════════════════════════════════════

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.AttackDirection
import com.loyshowdown.core.data.model.TeamCoverage
import com.loyshowdown.core.data.model.TeamPositionSummary
import com.loyshowdown.core.data.model.TypeChartAnalyzer
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 阵容综合分析展示组件（对齐 Flutter lib/widgets/team_weakness_coverage.dart）。
 *
 * 队伍六维分析纯展示组件：精灵定位 / 攻向分布 / 弱点 / 易被克制 / 抵抗面 /
 * 打击面（可通过 [showCoverage] 关闭，广场详情页已有独立打击面板块时传 false）。
 *
 * 计算逻辑全部由调用方完成（PetPositionAnalyzer 纯函数 + 克制矩阵 chart），
 * 本组件仅负责渲染。队伍为空时（[memberCount] == 0）显示"请先选择精灵"空状态。
 *
 * 典型用法：
 * ```kotlin
 * TeamWeaknessCoverage(
 *     memberCount = members.size,
 *     positions = PetPositionAnalyzer.analyzeTeamPositions(chart, inputs),
 *     weaknessCounts = PetPositionAnalyzer.teamWeaknessCounts(chart, inputs),
 *     resistanceCounts = PetPositionAnalyzer.teamResistanceCounts(chart, inputs),
 *     coverage = PetPositionAnalyzer.teamCoverage(chart, inputs),
 * )
 * ```
 *
 * @param memberCount 队伍精灵数（头部"N只精灵"统计 + 易被克制致命阈值；
 *        队伍人数 < 4 时阈值降为人数，即全员被克制才算致命）。
 * @param positions 队伍级定位聚合（板块 1、2 数据源）。
 * @param weaknessCounts 队伍弱点计数：属性英文名 → 被克制精灵数（板块 3）。
 * @param resistanceCounts 队伍抵抗面计数：属性英文名 → 受益精灵数（板块 5）。
 * @param coverage 队伍打击面（板块 6；covered = 1x 覆盖，superEffective = 2x 克制）。
 * @param typeHints 系别反查快照（ADR-312 点击轻提示数据源；空 = 克制表未就绪，chips 不挂点击）。
 * @param showCoverage 是否渲染「打击面」板块（默认 true；广场详情页传 false）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TeamWeaknessCoverage(
    memberCount: Int,
    positions: TeamPositionSummary,
    weaknessCounts: Map<String, Int>,
    resistanceCounts: Map<String, Int>,
    coverage: TeamCoverage,
    typeHints: TypeChartAnalyzer.TypeMatchupHints = TypeChartAnalyzer.TypeMatchupHints(),
    showCoverage: Boolean = true,
    modifier: Modifier = Modifier,
) {
    // 外层带边框容器（对齐 Flutter：无底色，仅边框 + 圆角 Sm）
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = Color.Transparent,
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 空队伍：显示空状态提示
            if (memberCount == 0) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = Tokens.Spacing.Xl),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "请先选择精灵",
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                return@Column
            }

            // ── 头部：阵容分析 + 队伍人数统计 ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "阵容分析",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = "${memberCount}只精灵",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            HorizontalDivider(color = LoyThemeColors.Divider, thickness = 1.dp)
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 1. 精灵定位板块
            PositionSection(positions)
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 2. 攻向分布板块
            AttackDirectionSection(positions)
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 3. 弱点板块（按被克制精灵数降序，同数量按属性顺序）
            val weaknesses = sortByCountThenType(weaknessCounts)
            WeaknessSection(weaknesses)
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 4. 易被克制板块（仅当存在致命弱点时展示）
            val fatalThreshold = if (memberCount < 4) memberCount else 4
            val fatalWeaknesses = weaknesses.filter { it.value >= fatalThreshold }
            if (fatalWeaknesses.isNotEmpty()) {
                FatalWeaknessSection(fatalWeaknesses)
                Spacer(Modifier.height(Tokens.Spacing.Md))
            }

            // 5. 抵抗面板块（按受益精灵数降序，同数量按属性顺序；chip 点击查「谁抵抗该系别」）
            ResistanceSection(sortByCountThenType(resistanceCounts), typeHints.resistedBy)

            // 6. 打击面板块（三态，可选；chip 点击查「谁克制该系别」）
            if (showCoverage) {
                Spacer(Modifier.height(Tokens.Spacing.Md))
                CoverageSection(coverage, typeHints.counteredBy)
            }
        }
    }
}

// ──────────────────────────────────────────────
// 1. 精灵定位板块
// ──────────────────────────────────────────────

/**
 * 精灵定位板块：主定位 / 联攻联防 / 倾泻 / 扩展标签四类聚合展示。
 * 扩展标签为次要展示（灰底小字），其余用主色淡底 chip。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PositionSection(positions: TeamPositionSummary) {
    val mainPositions = positions.positionCounts.entries.sortedByDescending { it.value }
    val roles = positions.teamRoleCounts.entries.sortedByDescending { it.value }
    val extensions = positions.extensionCounts.entries.sortedByDescending { it.value }

    AnalysisSection(title = "精灵定位") {
        val hasAny = mainPositions.isNotEmpty() || roles.isNotEmpty() ||
            positions.markClearCount > 0 || extensions.isNotEmpty()
        if (!hasAny) {
            HintText("暂无定位")
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                if (mainPositions.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        mainPositions.forEach { (position, count) ->
                            PositionChip(label = position.label, count = count)
                        }
                    }
                }
                if (roles.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        roles.forEach { (role, count) ->
                            PositionChip(label = role.label, count = count)
                        }
                    }
                }
                // 倾泻独立标签
                if (positions.markClearCount > 0) {
                    PositionChip(label = "倾泻", count = positions.markClearCount)
                }
                // 扩展标签：次要展示（灰底小字）
                if (extensions.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        extensions.forEach { (tag, count) ->
                            ExtensionChip(label = tag.label, count = count)
                        }
                    }
                }
            }
        }
    }
}

/**
 * 定位标签 chip（主定位/联攻联防/倾泻）：主色淡底 + 主色文字。
 * 3 色约束：不引入 18 系属性色作 UI 装饰，统一主色表达（对齐 TypeChip）。
 */
@Composable
private fun PositionChip(label: String, count: Int) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = LoyThemeColors.PrimarySoft,
    ) {
        Text(
            text = if (count > 1) "$label ×$count" else label,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.Primary,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Chip,
            ),
        )
    }
}

/**
 * 扩展标签 chip（次要展示）：灰底小字，与主定位 chip 区分层级。
 */
@Composable
private fun ExtensionChip(label: String, count: Int) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = LoyThemeColors.SurfaceSecondary,
    ) {
        Text(
            text = if (count > 1) "$label ×$count" else label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Chip,
            ),
        )
    }
}

// ──────────────────────────────────────────────
// 2. 攻向分布板块
// ──────────────────────────────────────────────

/**
 * 攻向分布板块：物攻 N · 魔攻 N · 双修 N（None 无攻向不展示）。
 */
@Composable
private fun AttackDirectionSection(positions: TeamPositionSummary) {
    val parts = buildList {
        for (direction in listOf(AttackDirection.Physical, AttackDirection.Magical, AttackDirection.Mixed)) {
            val count = positions.attackDirectionCounts[direction] ?: 0
            if (count > 0) add("${direction.label} $count")
        }
    }
    AnalysisSection(title = "攻向分布") {
        if (parts.isEmpty()) {
            HintText("暂无攻击技能")
        } else {
            Text(
                text = parts.joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextPrimary,
            )
        }
    }
}

// ──────────────────────────────────────────────
// 3-5. 弱点 / 易被克制 / 抵抗面板块
// ──────────────────────────────────────────────

/**
 * 弱点板块：≥2x 克制属性，按被克制精灵数降序，警示色标记。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WeaknessSection(weaknesses: List<Map.Entry<String, Int>>) {
    AnalysisSection(title = "弱点", titleColor = LoyThemeColors.Warning) {
        if (weaknesses.isEmpty()) {
            HintText("无弱点")
        } else {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                weaknesses.forEach { (type, count) ->
                    TypeCountChip(type = type, count = count, color = LoyThemeColors.Warning, alpha = 0.1f)
                }
            }
        }
    }
}

/**
 * 易被克制板块：克制全队 ≥ 致命阈值的属性，警示色强调（alpha 0.2）。
 * 仅当存在致命弱点时展示（由调用方过滤后传入）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FatalWeaknessSection(fatal: List<Map.Entry<String, Int>>) {
    AnalysisSection(title = "易被克制", titleColor = LoyThemeColors.Warning) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            fatal.forEach { (type, count) ->
                TypeCountChip(type = type, count = count, color = LoyThemeColors.Warning, alpha = 0.2f)
            }
        }
    }
}

/**
 * 抵抗面板块：≤0.5x 抵抗属性，按受益精灵数降序，成功色标记。
 *
 * @param resistedBy 系别反查快照（攻击属性 → 抵抗它的防守属性；ADR-312）。
 *        命中键的 chip 可点击 → Toast「抵抗该系别的属性」；快照为空则不挂点击。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ResistanceSection(
    resistances: List<Map.Entry<String, Int>>,
    resistedBy: Map<String, List<String>>,
) {
    val context = LocalContext.current
    AnalysisSection(title = "抵抗面", titleColor = LoyThemeColors.Success) {
        if (resistances.isEmpty()) {
            HintText("无抵抗")
        } else {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                resistances.forEach { (type, count) ->
                    TypeCountChip(
                        type = type,
                        count = count,
                        color = LoyThemeColors.Success,
                        alpha = 0.1f,
                        // ADR-312 D2：chip = 攻击属性 → 提示「抵抗该系别的属性」（谁防它是 0.5x）
                        onClick = resistedBy[type]?.let { list ->
                            { showTypeHint(context, "抵抗", type, list) }
                        },
                    )
                }
            }
        }
    }
}

/**
 * 属性条目 chip（属性图标 + 属性中文名 + 可选 ×计数）。
 * [color] 决定背景与计数颜色，[alpha] 决定背景强度（对齐 Flutter _buildTypeChip）。
 * [onClick] 非空时整块可点（ripple 裁在 Surface 圆角内；ADR-312 抵抗面点击轻提示）。
 */
@Composable
private fun TypeCountChip(
    type: String,
    count: Int,
    color: Color,
    alpha: Float,
    onClick: (() -> Unit)? = null,
) {
    val zhName = Tokens.Type.zhNames[type.lowercase()] ?: type
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = color.copy(alpha = alpha),
    ) {
        Row(
            modifier = Modifier
                .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
                .padding(
                    horizontal = Tokens.Spacing.Sm,
                    vertical = Tokens.Spacing.Chip,
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TypeIcon(type = type, zhName = zhName, size = 16.dp)
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = zhName,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextPrimary,
            )
            if (count > 1) {
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = "×$count",
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Medium,
                    color = color,
                )
            }
        }
    }
}

// ──────────────────────────────────────────────
// 6. 打击面板块（三态）
// ──────────────────────────────────────────────

/**
 * 打击面板块：18 属性三态展示（克制/覆盖/未覆盖）。
 * - 克制（2x）：成功色强调背景（alpha 0.18）+ 边框
 * - 覆盖（1x）：成功色淡背景（alpha 0.08）
 * - 未覆盖（0.5x/0x）：灰显（透明度 0.35）
 *
 * @param counteredBy 系别反查快照（防守属性 → 克制它的攻击属性；ADR-312）。
 *        命中键的 chip 可点击（含未覆盖项）→ Toast「克制该系别的属性」。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CoverageSection(
    coverage: TeamCoverage,
    counteredBy: Map<String, List<String>>,
) {
    val context = LocalContext.current
    AnalysisSection(
        title = "打击面",
        trailing = "覆盖 ${coverage.covered.size}/18 · 克制 ${coverage.superEffective.size}/18",
    ) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            Tokens.Type.allNames.forEach { type ->
                CoverageChip(
                    type = type,
                    coverage = coverage,
                    // ADR-312 D1/D2：18 系全部可点（含未覆盖项）→ 提示「克制该系别的属性」
                    onClick = counteredBy[type]?.let { list ->
                        { showTypeHint(context, "克制", type, list) }
                    },
                )
            }
        }
    }
}

/**
 * 单个打击面条目（三态）。
 * [onClick] 非空时整块可点（ripple 裁在 Surface 圆角内；ADR-312 打击面点击轻提示）。
 */
@Composable
private fun CoverageChip(
    type: String,
    coverage: TeamCoverage,
    onClick: (() -> Unit)? = null,
) {
    val zhName = Tokens.Type.zhNames[type.lowercase()] ?: type
    val isSuper = coverage.superEffective.contains(type)
    val isCovered = coverage.covered.contains(type)
    val shown = isSuper || isCovered

    Surface(
        // 未覆盖属性降低整体透明度，视觉上灰显（对齐 Flutter opacity 0.35）
        modifier = if (shown) Modifier else Modifier.alpha(0.35f),
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = when {
            isSuper -> LoyThemeColors.Success.copy(alpha = 0.18f)
            isCovered -> LoyThemeColors.Success.copy(alpha = 0.08f)
            else -> Color.Transparent
        },
        // 克制属性加边框强调
        border = if (isSuper) {
            BorderStroke(1.dp, LoyThemeColors.Success.copy(alpha = 0.5f))
        } else {
            null
        },
    ) {
        Row(
            modifier = Modifier
                .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
                .padding(
                    horizontal = Tokens.Spacing.Sm,
                    vertical = Tokens.Spacing.Chip,
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TypeIcon(type = type, zhName = zhName, size = 16.dp)
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = zhName,
                style = MaterialTheme.typography.bodySmall,
                // 克制/覆盖用主文字色，未覆盖用弱文字色（弱化）
                color = if (shown) LoyThemeColors.TextPrimary else LoyThemeColors.TextTertiary,
                fontWeight = if (isSuper) FontWeight.SemiBold else FontWeight.Normal,
            )
        }
    }
}

// ──────────────────────────────────────────────
// 通用构建辅助
// ──────────────────────────────────────────────

/**
 * 带标题的小节容器。
 *
 * @param title 板块标题，[titleColor] 可选标题色（默认一级文本色），
 *        [trailing] 可选标题右侧统计文案（如"覆盖 12/18 · 克制 5/18"）。
 */
@Composable
private fun AnalysisSection(
    title: String,
    titleColor: Color = LoyThemeColors.TextPrimary,
    trailing: String? = null,
    content: @Composable () -> Unit,
) {
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = titleColor,
            )
            if (trailing != null) {
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = trailing,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        content()
    }
}

/** 空状态提示文案样式（三级文本色）。 */
@Composable
private fun HintText(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = LoyThemeColors.TextTertiary,
    )
}

/**
 * 按精灵数降序排序，同数量按 18 系属性声明顺序（稳定，对齐 Flutter
 * type.index 排序语义）。
 */
private fun sortByCountThenType(counts: Map<String, Int>): List<Map.Entry<String, Int>> =
    counts.entries.sortedWith(
        compareByDescending<Map.Entry<String, Int>> { it.value }
            .thenBy { Tokens.Type.allNames.indexOf(it.key) },
    )

// ──────────────────────────────────────────────
// 系别反查轻提示（ADR-312 · 2026-11-07）
// ──────────────────────────────────────────────

/**
 * 系别反查提示文案：`克制火的属性：水、地面` / `抵抗火的属性：水、地面、龙`。
 *
 * 属性名取 [Tokens.Type.zhNames]（L1-007 单一真相源，禁止英文枚举）；列表为空回退
 * 「无」（当前克制表 18 系两向均非空，仅防御未来数据 / 表缺行）。
 */
private fun typeHintText(relation: String, type: String, types: List<String>): String {
    val selfName = Tokens.Type.zhNames[type.lowercase()] ?: type
    val names = if (types.isEmpty()) {
        "无"
    } else {
        types.joinToString("、") { Tokens.Type.zhNames[it.lowercase()] ?: it }
    }
    return "$relation${selfName}的属性：$names"
}

/** 弹系统轻提示（Toast.LENGTH_SHORT；与 PetBuildEditScreen / LineupShareScreen 同形态）。 */
private fun showTypeHint(context: Context, relation: String, type: String, types: List<String>) {
    Toast.makeText(context, typeHintText(relation, type, types), Toast.LENGTH_SHORT).show()
}
