package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.ListAlt
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.data.model.EvaluationAsset
import com.loyshowdown.core.data.model.EvaluationPathStep
import com.loyshowdown.core.data.model.EvaluationTurnRecord
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.EvaluationPathView
import com.loyshowdown.core.ui.components.PathAction
import com.loyshowdown.core.ui.components.PathActor
import com.loyshowdown.core.ui.components.PathStep
import com.loyshowdown.core.ui.components.RadarChart
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.TurnDamageRecord
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.EvaluationDetailViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 精灵评价详情页（对齐 Flutter evaluation_detail_page.dart）。
 *
 * UI 结构（对齐 Flutter v2，2026-08-23；2026-10-11 ADR-096 Q1 接线补齐操作路径）：
 * - AppBar 标题：精灵名 · 形态名（对齐 Flutter title 拼接逻辑）
 * - 五维能力区块：标题（titleSmall w600）+ 五维雷达图（物攻/魔攻/物防/魔防/速度，归一化 0-100）
 * - 耐久评分区块：标题 + 物防耐久 / 魔防耐久 双卡（分数 titleLarge Bold 品牌色）
 * - 操作路径区块（本次接线）：Solo / 有队友 Tab（有队友数据才显示后者）+ 队友收益
 *   备注提示卡 + 物攻/魔攻两路 [EvaluationPathView]（逐回合头 + 步骤行 + 事件小字）——
 *   与 Web EvaluationDetailPage 同口径（此前组件已移植但从未接入屏幕）
 *
 * 实际实现效果（2026-08-21）：
 * - 数据源：assets/data/evaluation_results.json 按 pokedexNo 查询（EvaluationAsset）
 * - 路由参数 petId 为图鉴编号（Int 字符串）
 * - 原「基本信息卡 + 五维评分条卡 + 速度能力值」区块（非 Flutter v2 基准）已移除，
 *   五维改由 RadarChart 组件呈现（原 [TODO-Radar] 落地）
 * - 耐久原始分（raw）因 EvaluationAsset 未解析该字段，暂不展示
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-014（[TODO] 标注）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EvaluationDetailScreen(
    petId: String,
    onBack: () -> Unit,
    evaluationViewModel: EvaluationDetailViewModel = hiltViewModel(),
    // 形态身份（2026-10-31）：图鉴号不唯一，多形态需靠名称精确定位；空串 = 兼容旧链接
    petName: String = "",
    formName: String = "",
) {
    val pokedexNo = petId.toIntOrNull() ?: 0
    val uiState by evaluationViewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(pokedexNo, petName, formName) {
        evaluationViewModel.loadEvaluation(pokedexNo, petName, formName)
    }

    // AppBar 标题：petName · formName（对齐 Flutter title 逻辑，加载完成前显示占位）。
    val title = uiState.evaluation?.let { eval ->
        if (eval.formName.isNotBlank()) "${eval.petName} · ${eval.formName}" else eval.petName
    } ?: "精灵评价"

    // 详情内容滚动状态（提升到页面层，供内容与回到顶部浮球共用）
    val scrollState = rememberScrollState()

    Scaffold(
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                title = { Text(title) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

            uiState.evaluation == null -> EmptyState(
                icon = Icons.Outlined.ListAlt,
                title = "暂无评价数据",
                subtitle = uiState.error ?: "该精灵未参与综合评价（图鉴编号 $pokedexNo）",
                modifier = Modifier.fillMaxSize().padding(padding),
            )

            else -> EvaluationDetailContent(
                evaluation = uiState.evaluation!!,
                scrollState = scrollState,
                modifier = Modifier.padding(padding),
            )
        }
    }
}

@Composable
private fun EvaluationDetailContent(
    evaluation: EvaluationAsset,
    scrollState: ScrollState,
    modifier: Modifier = Modifier,
) {
    // Solo / 有队友 Tab（对齐 Flutter _tabController；任一攻击维度有队友结果才有队友页）
    val hasTeammate = evaluation.physicalAttack.withTeammate != null ||
        evaluation.magicAttack.withTeammate != null
    var activeTab by remember { mutableStateOf(0) } // 0=Solo, 1=有队友

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(Tokens.Spacing.Md),
    ) {
        // ── 五维能力区块（对齐 Flutter _buildRadarSection）──
        Text(
            text = "五维能力",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Box(
            modifier = Modifier.fillMaxWidth(),
            contentAlignment = Alignment.CenterStart,
        ) {
            RadarChart(
                values = listOf(
                    (evaluation.physicalAttackScore / 100.0).toFloat(),
                    (evaluation.magicAttackScore / 100.0).toFloat(),
                    (evaluation.physicalDurabilityScore / 100.0).toFloat(),
                    (evaluation.magicDurabilityScore / 100.0).toFloat(),
                    (evaluation.speedScore / 100.0).toFloat(),
                ),
                labels = listOf("物攻", "魔攻", "物防", "魔防", "速度"),
                // 280dp 正方形（对齐 Flutter SizedBox(width: 280)）。
                modifier = Modifier.size(280.dp),
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Md))

        // ── 耐久评分区块（对齐 Flutter _buildDurabilitySection）──
        Text(
            text = "耐久评分",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Row(verticalAlignment = Alignment.CenterVertically) {
            DurabilityCard(
                label = "物防耐久",
                score = evaluation.physicalDurabilityScore,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            DurabilityCard(
                label = "魔防耐久",
                score = evaluation.magicDurabilityScore,
                modifier = Modifier.weight(1f),
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Md))

        // ── 操作路径区块（2026-10-11 ADR-096 Q1 接线，对齐 Flutter _buildTabs + Web 同口径）──
        if (hasTeammate) {
            TabRow(selectedTabIndex = activeTab) {
                Tab(selected = activeTab == 0, onClick = { activeTab = 0 }, text = { Text("Solo") })
                Tab(selected = activeTab == 1, onClick = { activeTab = 1 }, text = { Text("有队友") })
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        // 队友收益提示（如「组队收益不高于 Solo，未展示队友数据」；对齐 Web 提示卡）
        val notes = listOfNotNull(evaluation.physicalTeammateNote, evaluation.magicTeammateNote)
        if (notes.isNotEmpty()) {
            Surface(
                shape = RoundedCornerShape(Tokens.Radius.Md),
                color = LoyThemeColors.SurfaceSecondary,
            ) {
                Text(
                    text = notes.joinToString("\n"),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(Tokens.Spacing.Md),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        if (activeTab == 0) {
            EvaluationPathView(
                turns = evaluation.physicalAttack.soloTurns.map { it.toUiTurn() },
                title = "物攻输出",
                bestNature = evaluation.physicalAttack.bestNature,
                finalScore = evaluation.physicalAttack.soloFinalScore,
            )
            Spacer(Modifier.height(Tokens.Spacing.Md))
            EvaluationPathView(
                turns = evaluation.magicAttack.soloTurns.map { it.toUiTurn() },
                title = "魔攻输出",
                bestNature = evaluation.magicAttack.bestNature,
                finalScore = evaluation.magicAttack.soloFinalScore,
            )
        } else {
            evaluation.physicalAttack.withTeammate?.let { wt ->
                EvaluationPathView(
                    turns = wt.turns.map { it.toUiTurn() },
                    title = "物攻输出 · 队友（${wt.teammatePetName}）",
                    finalScore = wt.finalScore,
                )
                Spacer(Modifier.height(Tokens.Spacing.Md))
            }
            evaluation.magicAttack.withTeammate?.let { wt ->
                EvaluationPathView(
                    turns = wt.turns.map { it.toUiTurn() },
                    title = "魔攻输出 · 队友（${wt.teammatePetName}）",
                    finalScore = wt.finalScore,
                )
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Xl))
    }
}

// ── data → ui 模型映射（EvaluationAsset 的 snake_case 键 → 展示枚举）──

/** 单步映射：actor/action 字符串键 → [PathActor]/[PathAction]（未知键回退敌方/待机，文本由 stateNote 承载）。 */
private fun EvaluationPathStep.toUiStep(): PathStep = PathStep(
    turn = turn,
    actor = when (actor) {
        "attacker" -> PathActor.attacker
        "teammate1" -> PathActor.teammate1
        "teammate2" -> PathActor.teammate2
        "enemy" -> PathActor.enemy
        else -> PathActor.enemy
    },
    action = when (action) {
        "useSkill" -> PathAction.useSkill
        "switchOut" -> PathAction.switchOut
        "idle" -> PathAction.idle
        else -> PathAction.idle
    },
    skillName = skillName,
    damage = damage,
    killsAfter = killsAfter,
    stateNote = stateNote,
)

/** 回合记录映射。 */
private fun EvaluationTurnRecord.toUiTurn(): TurnDamageRecord = TurnDamageRecord(
    turn = turn,
    maxDamage = maxDamage,
    killedCount = killedCount,
    path = path.map { it.toUiStep() },
)

/**
 * 耐久评分卡（HarmonyUtilityCard 模式，对齐 Flutter 耐久卡：
 * 标签 labelMedium 次文字 + 分数 titleLarge Bold 品牌色）。
 */
@Composable
private fun DurabilityCard(
    label: String,
    score: Double,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = "${score.toInt()} 分",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
            )
        }
    }
}

