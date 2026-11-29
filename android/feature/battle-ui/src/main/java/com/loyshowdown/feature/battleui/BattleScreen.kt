package com.loyshowdown.feature.battleui
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.feature.battleui.motion.BANNER_REVEAL_STEP_MS
import com.loyshowdown.feature.battleui.motion.BattleMotionInput
import com.loyshowdown.feature.battleui.motion.BattleMotionPlayer
import com.loyshowdown.feature.battleui.motion.rememberBattleMotionController

import android.util.Log
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Campaign
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lightbulb
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material.icons.outlined.ListAlt
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.battle.BattleEventLog
import com.loyshowdown.core.ui.components.battle.hpBarColor
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val SideBarClipRadius = 1.dp // 战斗侧别色条（2dp 宽）的半圆裁切，刻意微条形态

/**
 * 对战页 —— 对接 Rust battle-core 真实对战全流程（Rust 会话模式）。
 *
 * Phase 2 Battle 页重写（2026-08-14）+ 匹配对战链路对齐（2026-08-23）：
 * - 数据链路：TeamRepository（teams.db 真实队伍）→ BattleViewModel → battleStart
 *   → battleStep（Rust 内 MCTS 决策 AI + execute_turn）→ 回合 JSON → UI。
 * - 三阶段：选队 → 首发 → 对战 → 结果；AI 对战（匹配链路）跳过选队直接首发确认。
 * - 对战交互对齐 Flutter LocalAiBattlePage：两步式回合（先选技能/换人 →「结束回合」提交）、
 *   共鸣魔法背包 armed 机制（3 种魔法选择 + armed 横幅 + 提交 use_resonance）、
 *   AI 对手当前出战卡 + 回合事件横幅 + 玩家当前出战卡布局。
 * - 原 mock 演示（本地 BattlePet/aiTurn/calculateDamage 等）整页删除。
 *
 * ✅ 符合 L1-003（UI 仅渲染，零业务逻辑）、L1-007（令牌化取色）、L2-007（单向数据流）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BattleScreen(
    navController: NavController,
    showBack: Boolean = true,
    teamId: String? = null,
    aiGrade: String? = null,
    aiTeamUids: List<String> = emptyList(),
    /** AI 对局来源（P1-21）：explicit=主动选 AI / fallback=66 匹配超时回退；透传落库 ai_source。 */
    aiSource: String? = null,
    /** ADR-113：选秀局旗标（经 DraftBattleSessionStore 会话载荷开局；lives/draftToken 随载荷）。 */
    isDraft: Boolean = false,
    /** ADR-113：选秀页已定首发（0..2；-1 = 未定，走常规首发确认）。 */
    starter: Int = -1,
) {
    Log.d("LoyShowdown", "[BattleScreen] 页面加载")
    val viewModel: BattleViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val teamSelectScrollState = rememberScrollState()

    // 从 AiBattleReady/匹配页带参进入：直接按队伍开局（跳过 TeamSelect 重复选队）。
    // aiTeamUids = 匹配页生成的 AI 队伍（保证「匹配到的对手 = 实际对手」）。
    // aiSource（P1-21）：fallback/explicit 透传，对齐参考端 ai_source 训练口径。
    // isDraft（ADR-113）：选秀局开局载荷取自会话存储（Web ?starter= 的 Android 镜像：
    // 首发/难度已在选秀页选定，对战页不再重复确认）。
    LaunchedEffect(teamId) {
        if (!teamId.isNullOrEmpty()) {
            viewModel.startWithTeamId(
                teamId,
                aiGrade ?: "Standard",
                aiTeamUids,
                aiSource = aiSource ?: BattleViewModel.AI_SOURCE_EXPLICIT,
                isDraft = isDraft,
            )
        }
    }

    // ADR-113：选秀局带定首发 → 快照就绪后自动确认首发（跳过首发确认页；
    // draftStarterConsumed 保证只触发一次，失败回落常规首发确认交互兜底）。
    var draftStarterConsumed by remember(teamId) { mutableStateOf(false) }
    LaunchedEffect(uiState.phase, uiState.snapshot, uiState.loading) {
        if (isDraft && starter >= 0 && !draftStarterConsumed &&
            uiState.phase == BattleViewModel.Phase.FIRST_PICK && !uiState.loading &&
            (uiState.snapshot?.my?.pets?.size ?: 0) > starter
        ) {
            draftStarterConsumed = true
            Log.d("LoyShowdown", "[BattleScreen] 选秀局自动确认首发: $starter")
            viewModel.confirmStarter(starter)
        }
    }

    Scaffold(
        topBar = {
            // AD-4：首发确认整页自持退出✕（B3b），页级标题栏隐藏。
            if (uiState.phase != BattleViewModel.Phase.FIRST_PICK) {
                HarmonyTopBar(
                    title = {
                        Text(
                            when (uiState.phase) {
                                BattleViewModel.Phase.TEAM_SELECT -> "选择队伍"
                                BattleViewModel.Phase.BATTLING -> "对战"
                                BattleViewModel.Phase.RESULT -> "战斗结果"
                                else -> ""
                            },
                        )
                    },
                    navigationIcon = {
                        if (showBack) {
                            IconButton(onClick = { navController.popBackStack() }) {
                                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                            }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                )
            }
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = {
            when (uiState.phase) {
                BattleViewModel.Phase.TEAM_SELECT -> BackToTopFab(scrollState = teamSelectScrollState)
                else -> Unit
            }
        },
    ) { padding ->
        Box(modifier = Modifier.padding(padding)) {
            when (uiState.phase) {
                BattleViewModel.Phase.TEAM_SELECT -> TeamSelectPhase(
                    savedTeams = uiState.savedTeams,
                    onTeamSelected = { team, grade ->
                        Log.d("LoyShowdown", "[BattleScreen] 选择队伍: ${team.name}")
                        Log.d("LoyShowdown", "[BattleScreen] AI 难度: $grade")
                        viewModel.startBattle(team, grade)
                    },
                    scrollState = teamSelectScrollState,
                )

                BattleViewModel.Phase.FIRST_PICK -> FirstPickPhase(
                    pets = uiState.snapshot?.my?.pets ?: emptyList(),
                    enemyPets = uiState.snapshot?.enemy?.pets ?: emptyList(),
                    enemyTeamName = uiState.enemyTeamName,
                    isAiMatch = uiState.isAiMatch,
                    selectedGrade = uiState.aiGrade,
                    onGradeChange = viewModel::setAiGrade,
                    onConfirm = { index ->
                        Log.d("LoyShowdown", "[BattleScreen] 确认首发: $index")
                        viewModel.confirmStarter(index)
                    },
                    onExit = { navController.popBackStack() },
                )

                BattleViewModel.Phase.BATTLING -> BattlingPhase(
                    snapshot = uiState.snapshot,
                    loading = uiState.loading,
                    error = uiState.error,
                    // 出战队伍的共鸣魔法 itemId（null = 未携带）。对齐 Flutter local_ai_battle_page：
                    // 仅 team.resonanceMagic != null 显示背包按钮、且弹窗只列装备的那一种。
                    equippedMagicItemId = uiState.selectedTeam?.resonanceMagicItemId,
                    // 两步式回合（对齐 Flutter LocalAiBattlePage）：面板内选技能/换人 →「结束回合」提交。
                    onSubmitTurn = viewModel::submitTurn,
                    // 强制换人 / 进化方向暂停提交（Rust 暂停协议 2026-08-23，对齐 Flutter
                    // completePlayerSwitch / completePlayerEvolution）。
                    onCompleteForcedSwitch = viewModel::completeForcedSwitch,
                    onChooseEvolution = viewModel::chooseEvolution,
                    // 明暗分支描述（E8，UniFFI IO 线程查询）。
                    onChoiceDescriptions = viewModel::choiceDescriptions,
                    // 本回合结构化事件（OP1-10/11：横幅渐进揭示/快进 + 侧色条）。
                    turnEvents = uiState.turnEvents,
                    // 共鸣确认后暂停（P1-4/BC-7：置位展示暂停横幅，等待「结束回合」恢复）。
                    resonancePause = uiState.resonancePause,
                    // 动效输入（RM-UI-006：本回合事件 + 判侧单点）。
                    motionInput = uiState.motionInput,
                    // 技能长按详情（OP1-12：按名查种子库，IO 线程）。
                    onSkillDetail = viewModel::skillDetailByName,
                    // 完整战报（2026-10-30 回合动态分阶段呈现：turnStructured → 回合组）。
                    onBuildFullTurnLog = viewModel::buildFullTurnLog,
                )

                BattleViewModel.Phase.RESULT -> ResultPhase(
                    snapshot = uiState.snapshot,
                    myTeamName = uiState.myTeamName,
                    enemyTeamName = uiState.enemyTeamName,
                    onBackToMenu = { navController.popBackStack() },
                )
            }
        }
    }
}

// ── 阶段 1：选择我方队伍 + AI 难度 ──

@Composable
private fun TeamSelectPhase(
    savedTeams: List<Team>,
    onTeamSelected: (Team, String) -> Unit,
    scrollState: ScrollState,
) {
    val grades = listOf(
        Triple("Free", "自由", "MCTS 200ms，AI 反应较慢"),
        Triple("Standard", "标准", "MCTS 800ms，普通对战"),
        Triple("Elite", "精英", "MCTS 2000ms，高手挑战"),
    )
    var selectedGrade by remember { mutableStateOf("Standard") }

    if (savedTeams.isEmpty()) {
        EmptyState(
            icon = Icons.Outlined.ListAlt,
            title = "暂无已保存的队伍",
            subtitle = "请先在「队伍编辑」中创建队伍",
            modifier = Modifier.fillMaxSize(),
        )
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Md)
            .verticalScroll(scrollState),
    ) {
        SectionTitle(title = "选择出战队伍")
        savedTeams.forEach { team ->
            Card(
                onClick = { onTeamSelected(team, selectedGrade) },
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
                elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Sm),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                    Text(
                        text = team.name.ifBlank { "未命名队伍" },
                        fontWeight = FontWeight.Bold,
                        fontSize = Tokens.Text.TitleMediumSize,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        team.slots.forEachIndexed { index, slot ->
                            val color = if (index < 6) {
                                MaterialTheme.colorScheme.onSurface.copy(alpha = 0.15f)
                            } else {
                                Color.Transparent
                            }
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                                    .background(color),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = if (slot.petFormId != null) "${index + 1}" else "-",
                                    fontSize = Tokens.Text.CaptionSize,
                                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                                )
                            }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))
        SectionTitle(title = "选择 AI 难度")
        grades.forEach { (grade, name, desc) ->
            val color = when (grade) {
                "Free" -> Tokens.BattleState.Positive
                "Elite" -> Color(0xFFF44336)
                else -> Color(0xFFFF9800)
            }
            Card(
                onClick = {
                    Log.d("LoyShowdown", "[BattleScreen] AI 难度: $grade")
                    selectedGrade = grade
                },
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                colors = CardDefaults.cardColors(
                    containerColor = if (selectedGrade == grade) {
                        color.copy(alpha = 0.12f)
                    } else {
                        MaterialTheme.colorScheme.surface
                    },
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Xs),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .width(4.dp)
                            .height(36.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(color),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(name, fontWeight = FontWeight.SemiBold, fontSize = Tokens.Text.TitleSmallSize, color = color)
                        Text(desc, fontSize = Tokens.Text.CaptionSize, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f))
                    }
                }
            }
        }
    }
}

// ── 阶段 1.5：选择首发精灵（2026-08-22 忠实复刻 Flutter ai_battle_ready_page） ──

@Composable
private fun FirstPickPhase(
    pets: List<BattleViewModel.BattlePetUi>,
    enemyPets: List<BattleViewModel.BattlePetUi>,
    enemyTeamName: String,
    /** 是否展示 AI 难度选择（仅 AI 对战链路；在线首发确认不展示） */
    isAiMatch: Boolean,
    selectedGrade: String,
    onGradeChange: (String) -> Unit,
    onConfirm: (Int) -> Unit,
    onExit: () -> Unit,
) {
    var starterIndex by remember { mutableIntStateOf(0) }

    // B3b（ADR-053 AD-4）：首发确认整页收敛为共用 BattleReadyStage
    //（顶栏药丸 + 双方 6 槽并排/横屏三栏 + 中央详情空态 + 底栏；页级标题下线）。
    // AI 难度（ADR-054）：开局前一次性选定，经 extraTop 插槽挂载，对局中不可更改。
    BattleReadyStage(
        myPets = pets.map {
            ReadySlotPet(key = it.instanceId.toString(), name = it.name, types = it.types, enabled = !it.fainted)
        },
        enemyPets = enemyPets.map {
            ReadySlotPet(key = it.instanceId.toString(), name = it.name, types = it.types)
        },
        selectedIndex = starterIndex,
        onSelectIndex = { idx ->
            if (pets.getOrNull(idx)?.fainted != true) {
                Log.d("LoyShowdown", "[FirstPickPhase] 选中首发: $idx - ${pets.getOrNull(idx)?.name}")
                starterIndex = idx
            }
        },
        myConfirmed = false,
        enemyConfirmed = false,
        myPlayerName = "我",
        enemyPlayerName = enemyTeamName.ifBlank { "AI 对手" },
        isAiOpponent = isAiMatch,
        onExit = onExit,
        onConfirm = {
            Log.d("LoyShowdown", "[FirstPickPhase] 确认首发: $starterIndex")
            onConfirm(starterIndex)
        },
        confirmDisabled = pets.getOrNull(starterIndex)?.fainted == true,
        extraTop = if (isAiMatch) {
            {
                Column {
                    SectionTitle(title = "选择 AI 难度")
                    listOf(
                        Triple("Free", "自由", "MCTS 200ms，AI 反应较慢"),
                        Triple("Standard", "标准", "MCTS 800ms，普通对战"),
                        Triple("Elite", "精英", "MCTS 2000ms，高手挑战"),
                    ).forEach { (grade, name, desc) ->
                        val color = when (grade) {
                            "Free" -> Tokens.BattleState.Positive
                            "Elite" -> Color(0xFFF44336)
                            else -> Color(0xFFFF9800)
                        }
                        Card(
                            onClick = { onGradeChange(grade) },
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            colors = CardDefaults.cardColors(
                                containerColor = if (selectedGrade == grade) color.copy(alpha = 0.12f) else MaterialTheme.colorScheme.surface,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = Tokens.Spacing.Xs),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(Tokens.Spacing.Md),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .width(4.dp)
                                        .height(36.dp)
                                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                        .background(color),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(name, fontWeight = FontWeight.SemiBold, fontSize = Tokens.Text.TitleSmallSize, color = color)
                                    Text(desc, fontSize = Tokens.Text.CaptionSize, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f))
                                }
                            }
                        }
                    }
                    Text(
                        text = "开局前选定，进入对局后不可更改",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                    )
                }
            }
        } else {
            null
        },
    )
}


// ── 阶段 2：对战（精细化 UI） ──

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun BattlingPhase(
    snapshot: BattleViewModel.BattleSnapshot?,
    loading: Boolean,
    error: String?,
    // 出战队伍的共鸣魔法 itemId（null = 未携带；对齐 Flutter widget.team.resonanceMagic）。
    equippedMagicItemId: Int?,
    onSubmitTurn: (String) -> Unit,
    // 强制换人 / 进化方向暂停提交（Rust 暂停协议：complete_switch / choose_evolution）。
    onCompleteForcedSwitch: (Int) -> Unit = {},
    onChooseEvolution: (Int) -> Unit = {},
    // 明暗分支描述（E8：UniFFI choice_skill_descriptions，IO 线程）。
    onChoiceDescriptions: suspend (String) -> List<String> = { emptyList() },
    // 本回合结构化事件（OP1-10/11：横幅渐进揭示/快进 + 侧色条）。
    turnEvents: List<BattleViewModel.TurnEventUi> = emptyList(),
    // 共鸣确认后暂停（P1-4/BC-7：置位时展示暂停横幅，等待玩家「结束回合」恢复）。
    resonancePause: Boolean = false,
    // 动效输入（RM-UI-006：本回合事件 + 判侧；计划驱动立绘动作/震屏/闪白/浮字）。
    motionInput: BattleMotionInput? = null,
    // 技能长按详情（OP1-12：按名查种子库 skills 表）。
    onSkillDetail: suspend (String) -> BattleViewModel.SkillDetailUi? = { null },
    // 完整战报数据构建（2026-10-30 回合动态分阶段呈现：VM turnStructured → 回合组；
    // 打开 sheet 时调用一次取快照，随回合推进重开刷新）。
    onBuildFullTurnLog: () -> List<BattleViewModel.TurnGroupUi> = { emptyList() },
) {
    if (snapshot == null) {
        SkeletonDetailPage(modifier = Modifier.fillMaxSize())
        return
    }

    val my = snapshot.my
    val enemy = snapshot.enemy
    val currentMyPet = my?.pets?.getOrNull(my.currentIdx)
    val currentEnemyPet = enemy?.pets?.getOrNull(enemy.currentIdx)

    // ── 两步式操作状态（对齐 Flutter LocalAiBattlePage _isSwitch/_skillIndex/_switchIndex/_armedResonance）──
    var isSwitch by remember { mutableStateOf(false) }
    var skillIndex by remember { mutableStateOf(0) }
    var switchIndex by remember { mutableStateOf(0) }
    // 明暗分支（E8）：已选分支（"light"/"dark"，null = 未选或普通技能）。
    var skillChoice by remember { mutableStateOf<String?>(null) }
    // 明暗分支弹窗：待选分支的技能下标（null = 无弹窗）；分支描述缓存。
    var choiceSkillIndex by remember { mutableStateOf<Int?>(null) }
    var choiceLightDesc by remember { mutableStateOf<String?>(null) }
    var choiceDarkDesc by remember { mutableStateOf<String?>(null) }
    // 已 armed 的共鸣魔法（'evolution' / 'wish' / 'photosynthesisHeal'，null=未选择）。
    var armedResonance by remember { mutableStateOf<String?>(null) }
    // 共鸣背包弹窗显隐（对齐 Flutter _openBackpack 底部弹窗）。
    var showBackpack by remember { mutableStateOf(false) }
    // ── 富界面对齐状态（OP1-7/8/12 · 2026-09-16）──
    // 队伍状态弹层（OP1-7）：0=我方 / 1=敌方，null=关闭。
    var teamStatusSide by remember { mutableStateOf<Int?>(null) }
    // 精灵信息 sheet（OP1-8 中央信息面板等价物）：点精灵卡/队列表行打开（sideIdx, petIndex）。
    var infoPetSide by remember { mutableStateOf<Int?>(null) }
    var infoPetIndex by remember { mutableIntStateOf(0) }
    // 技能长按详情（OP1-12：种子库数据，异步查询）。
    var skillDetail by remember { mutableStateOf<BattleViewModel.SkillDetailUi?>(null) }
    val scope = rememberCoroutineScope()
    // ── RM-UI-006 动效：计划驱动（事件 + 判侧 → buildMotionPlan → 按横幅行号逐拍播放）──
    val motionController = rememberBattleMotionController()
    BattleMotionPlayer(
        controller = motionController,
        events = motionInput?.events,
        sideOfPet = motionInput?.sideOfPet,
    )
    // 共鸣魔法是否可用（剩余次数 > 0 且不在冷却，对齐 Flutter canUse）。
    val canResonance = !loading && currentMyPet?.fainted != true &&
        (my?.resonanceUsesLeft ?: 0) > 0 &&
        (my?.resonanceCooldown ?: 0) <= 0

    // B4（ADR-053 AD-5）：横竖屏双布局（工具行切换）。

    // 存活换人目标（排除当前出战 + 阵亡，对齐 Flutter aliveSwitchIndices）。
    val aliveSwitchIndices = remember(my) {
        my?.pets?.mapIndexedNotNull { i, p -> if (i != my.currentIdx && !p.fainted) i else null }
            ?: emptyList()
    }

    var landscape by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
    // ── 强制换人 / 进化方向暂停弹窗触发（对齐 Flutter _maybeShowPendingDialog：一次只弹一个，换人优先）──
    // Rust state_to_json 顶层 pending_switch / pending_evolution_direction（choice=null 表示暂停等待玩家选择）。
    // 仅玩家侧（side_idx==0）弹窗；AI 侧暂停由引擎自决。
    var showForcedSwitchDialog by remember { mutableStateOf(false) }
    var showEvolutionDialog by remember { mutableStateOf(false) }
    LaunchedEffect(snapshot.pendingSwitch, snapshot.pendingEvolution) {
        val ps = snapshot.pendingSwitch
        val pe = snapshot.pendingEvolution
        when {
            ps != null && ps.sideIdx == 0 -> {
                showForcedSwitchDialog = true
                showEvolutionDialog = false
            }
            pe != null && pe.sideIdx == 0 -> {
                showForcedSwitchDialog = false
                showEvolutionDialog = true
            }
            else -> {
                showForcedSwitchDialog = false
                showEvolutionDialog = false
            }
        }
    }

    // 提交回合（对齐 Flutter _submit：组装 action + use_resonance armed 标记 + 明暗分支，提交后重置选择）。
    fun submit() {
        val useResonance = armedResonance != null
        val choiceSuffix = skillChoice?.let { ",\"skill_choice\":\"$it\"" } ?: ""
        // P1-4/BC-7：armed 时携带共鸣暂停请求 —— 引擎 2.1 共鸣生效后停在 SwitchPhase
        //（愿力冲击替换/首领化先行可见），VM 置位 resonancePause 横幅，玩家点「执行回合」
        // 恢复（恢复动作不带本标志，引擎 is_phase_resuming 跳过已执行的 2.1）。
        val pauseSuffix = if (useResonance) """, "pause_after_resonance": true""" else ""
        val action = if (isSwitch) {
            """{"type":"switch_pet","pet_index":$switchIndex,"use_resonance":$useResonance$pauseSuffix}"""
        } else {
            """{"type":"use_skill","skill_index":$skillIndex,"use_resonance":$useResonance$choiceSuffix$pauseSuffix}"""
        }
        Log.d("LoyShowdown", "[BattleScreen] 结束回合: $action")
        onSubmitTurn(action)
        isSwitch = false
        skillIndex = 0
        switchIndex = 0
        armedResonance = null
        skillChoice = null
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Md)
            // B4：竖屏内容超高可滚动；横屏场地 weight 需非滚动约束，故条件挂载。
            .then(
                if (!landscape) {
                    Modifier.verticalScroll(rememberScrollState())
                } else {
                    Modifier
                },
            ),
    ) {
        // ── B4 沉浸式（ADR-053 AD-5）：横屏顶栏双栏对称；竖屏敌栏在上 → 场地 ──
        if (landscape) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                modifier = Modifier.fillMaxWidth(),
            ) {
                BattleSideBarForBattle(
                    side = my, currentPet = currentMyPet, isEnemy = false,
                    fallbackLabel = "我方",
                    onPick = { infoPetSide = 0; infoPetIndex = my?.currentIdx ?: 0 },
                    onTeamStatus = { teamStatusSide = 0 },
                    modifier = Modifier.weight(1f),
                )
                BattleSideBarForBattle(
                    side = enemy, currentPet = currentEnemyPet, isEnemy = true,
                    fallbackLabel = "AI 对手",
                    onPick = { infoPetSide = 1; infoPetIndex = enemy?.currentIdx ?: 0 },
                    onTeamStatus = { teamStatusSide = 1 },
                    modifier = Modifier.weight(1f),
                )
            }
        } else {
            BattleSideBarForBattle(
                side = enemy, currentPet = currentEnemyPet, isEnemy = true,
                fallbackLabel = "AI 对手",
                onPick = { infoPetSide = 1; infoPetIndex = enemy?.currentIdx ?: 0 },
                onTeamStatus = { teamStatusSide = 1 },
            )
        }
        BattleFieldArena(
            myPet = currentMyPet?.toStagePetUi(),
            enemyPet = currentEnemyPet?.toStagePetUi(),
            turn = snapshot.turn,
            weather = snapshot.weather,
            weatherTurns = snapshot.weatherTurns,
            landscape = landscape,
            onPickMy = {
                infoPetSide = 0
                infoPetIndex = my?.currentIdx ?: 0
            },
            onPickEnemy = {
                infoPetSide = 1
                infoPetIndex = enemy?.currentIdx ?: 0
            },
            modifier = if (landscape) {
                Modifier
                    .padding(top = Tokens.Spacing.Sm)
                    .weight(1f)
            } else {
                Modifier.padding(top = Tokens.Spacing.Sm)
            },
            motion = motionController.frame.value,
        )

        // ── 回合事件横幅（OP1-10/11：渐进揭示 + 快进 + 侧色条，对齐 Flutter TurnEventBanner）──
        // 快进联动动效立即收场（RM-UI-006：横幅跳到全显后不再有「同刻」对象）。
        TurnEventBanner(events = turnEvents, onFastForward = motionController::skipToEnd)

        // 共鸣确认后暂停横幅（P1-4/BC-7，对齐参考端 _buildPauseBanner + Debug 域同款文案：
        // 引擎 2.1 共鸣生效处暂停，确认替换效果后点「结束回合」恢复续跑）。
        if (resonancePause) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Card(
                shape = RoundedCornerShape(Tokens.Radius.Chip),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
            ) {
                Text(
                    text = "共鸣魔法已生效（愿力冲击替换首技能 / 首领化已完成）。" +
                        "确认效果后点击「结束回合」继续。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                )
            }
        }

        // 静态尾部 4 行日志卡保留（横幅自动隐藏后的信息可得性兜底，对齐原 _turnLog 形态）。
        // 2026-10-30：卡内顶部加「完整战报」入口——结构化事件按回合+阶段分组呈现
        // （对齐 Web BattleLogSheet；横幅/4 行文本兜底之外的完整回合动态面）。
        if (snapshot.log.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            var fullLogOpen by remember { mutableStateOf(false) }
            Card(
                shape = RoundedCornerShape(Tokens.Radius.Sm),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    // B4：外层竖屏 verticalScroll 下 Lazy 需有限高度（4 行日志上限）。
                    .heightIn(max = 240.dp),
            ) {
                TextButton(
                    onClick = { fullLogOpen = true },
                    modifier = Modifier.align(Alignment.End),
                ) {
                    Text("完整战报", style = MaterialTheme.typography.labelMedium)
                }
                BattleEventLog(
                    logLines = snapshot.log.takeLast(4),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                )
            }
            if (fullLogOpen) {
                // 打开时取一次快照；回合推进后重开刷新（避免每重组全量重解析）
                val groups = remember(fullLogOpen) { onBuildFullTurnLog() }
                FullTurnLogSheet(groups = groups, onDismiss = { fullLogOpen = false })
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        if (!landscape) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            BattleSideBarForBattle(
                side = my, currentPet = currentMyPet, isEnemy = false,
                fallbackLabel = "我方",
                onPick = { infoPetSide = 0; infoPetIndex = my?.currentIdx ?: 0 },
                onTeamStatus = { teamStatusSide = 0 },
            )
        }

        // 弹性占位：回合横幅/玩家卡固定，操作面板贴底（对齐 Flutter Column：ListView Expanded + 底部面板）。
        Spacer(Modifier.weight(1f))

        // ── 操作面板（对齐 Flutter _buildActionPanel：共鸣 armed 横幅 + 技能/换人 + 背包 + 结束回合）──
        // drawBehind 绘制期非组合上下文，主题色在组合期先取（2026-09-25）
        val panelHairline = LoyThemeColors.Divider
        Surface(
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 0.dp,
            shadowElevation = 0.dp,
            modifier = Modifier
                .fillMaxWidth()
                .drawBehind {
                    drawLine(
                        color = panelHairline,
                        start = Offset(0f, 0f),
                        end = Offset(size.width, 0f),
                        strokeWidth = 0.5.dp.toPx(),
                    )
                },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Md),
            ) {
                // 共鸣魔法 armed 横幅（对齐 Flutter：armed 后显示待发状态 + 可关闭）。
                armedResonance?.let { armed ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Md))
                            .background(Color(0x1F009688))
                            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                    ) {
                        Icon(
                            Icons.Filled.AutoAwesome,
                            contentDescription = null,
                            tint = Color(0xFF009688),
                            modifier = Modifier.size(14.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = "共鸣魔法已待发：${resonanceName(armed)}（提交操作时生效）",
                            fontSize = Tokens.Text.CaptionSize,
                            color = Color(0xFF00796B),
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            onClick = { armedResonance = null },
                            modifier = Modifier.size(24.dp),
                        ) {
                            Icon(
                                Icons.Default.Close,
                                contentDescription = "取消共鸣",
                                tint = Color(0xFF9E9E9E),
                                modifier = Modifier.size(16.dp),
                            )
                        }
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }

                // 操作类型切换：技能 / 换人（对齐 Flutter SegmentedButton<bool> 语义：二选一胶囊）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    FilterChip(
                        selected = !isSwitch,
                        onClick = { isSwitch = false },
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        label = { Text("技能", fontSize = Tokens.Text.BodySecondarySize) },
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    FilterChip(
                        selected = isSwitch,
                        onClick = { isSwitch = true },
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        label = { Text("换人", fontSize = Tokens.Text.BodySecondarySize) },
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Sm))

                // 选择列表：换人（存活精灵，OP2-13 信息密度对齐参考端 switch_pet_sheet：
                // 名字 + 属性 TypeIcon + HP 条与精确值）或技能（OP2-11：8 槽固定网格）。
                if (isSwitch) {
                    if (aliveSwitchIndices.isEmpty()) {
                        Text(
                            text = "无可换精灵",
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    } else {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            aliveSwitchIndices.forEach { idx ->
                                val pet = my?.pets?.getOrNull(idx) ?: return@forEach
                                val hpRatio = if (pet.maxHp > 0) pet.hp.toFloat() / pet.maxHp else 0f
                                val selected = switchIndex == idx
                                Surface(
                                    onClick = { switchIndex = idx },
                                    shape = RoundedCornerShape(Tokens.Radius.Md),
                                    color = if (selected) {
                                        LoyThemeColors.Primary.copy(alpha = 0.08f)
                                    } else {
                                        MaterialTheme.colorScheme.surface
                                    },
                                    border = BorderStroke(
                                        width = if (selected) 1.5.dp else 0.5.dp,
                                        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                                    ),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                                    ) {
                                        // 属性（TypeIcon 14，UI 规范 §3.3：图标+文字场景图标 ≥14）
                                        Row {
                                            pet.types.forEach { t ->
                                                TypeIcon(
                                                    type = t,
                                                    zhName = Tokens.Type.zhNames[t.lowercase()] ?: t,
                                                    size = 14.dp,
                                                )
                                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                            }
                                        }
                                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                                        Column {
                                            Text(
                                                text = pet.name,
                                                fontSize = Tokens.Text.LabelMediumSize,
                                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            // HP 条 + 精确值（对齐参考端 tile HpBar showText）
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Box(
                                                    modifier = Modifier
                                                        .width(56.dp)
                                                        .height(4.dp)
                                                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                                        .background(LoyThemeColors.Divider),
                                                ) {
                                                    Box(
                                                        modifier = Modifier
                                                            .fillMaxHeight()
                                                            .fillMaxWidth(hpRatio.coerceIn(0f, 1f))
                                                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                                            .background(hpBarColor(hpRatio)),
                                                    )
                                                }
                                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                                Text(
                                                    text = "${pet.hp}/${pet.maxHp}",
                                                    fontSize = Tokens.Text.TinySize,
                                                    color = LoyThemeColors.TextTertiary,
                                                )
                                            }
                                        }
                                        if (selected) {
                                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                                            Icon(
                                                Icons.Filled.CheckCircle,
                                                contentDescription = null,
                                                tint = LoyThemeColors.Primary,
                                                modifier = Modifier.size(16.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    val myPet = currentMyPet
                    if (myPet == null) {
                        Text(
                            text = "无在场精灵",
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    } else if (myPet.skills.isEmpty()) {
                        Text(
                            text = "无可用技能",
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    } else {
                        // OP2-11：8 槽固定网格（对齐 Flutter action_panel：首行 4 技能 +
                        // 次行[聚能+3 技能]，缺位占位保持布局稳定；聚能固定次行最左。
                        // 提交口径：skill_index 恒为引擎技能数组原始下标，网格重排不影响动作 JSON）。
                        val juNengIdx = myPet.skills.indexOfFirst { it.label == "聚能" }
                        val normalSlots = myPet.skills
                            .mapIndexed { i, s -> i to s }
                            .filter { it.first != juNengIdx }
                        val juNengSlot = if (juNengIdx >= 0) juNengIdx to myPet.skills[juNengIdx] else null
                        val row1 = normalSlots.take(4)
                        val row2 = (listOfNotNull(juNengSlot) + normalSlots.drop(4)).take(4)
                        Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                            listOf(row1, row2).forEach { row ->
                                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                                    repeat(4) { col ->
                                        val slot = row.getOrNull(col)
                                        Box(modifier = Modifier.weight(1f)) {
                                            if (slot == null) {
                                                // 空占位（对齐 Flutter _SkillSlotPlaceholder，保持网格稳定）
                                                Box(
                                                    modifier = Modifier
                                                        .fillMaxWidth()
                                                        .height(64.dp)
                                                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                                                        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f)),
                                                )
                                            } else {
                                                val (origIdx, skill) = slot
                                                SkillSlotButton(
                                                    skill = skill,
                                                    selected = !isSwitch && skillIndex == origIdx,
                                                    currentEnergy = myPet.energy,
                                                    enabled = !loading && myPet.fainted != true,
                                                    onClick = {
                                                        if (skill.isChoiceSkill) {
                                                            // 明暗分支技能（E8）：先选分支再选中
                                                            choiceSkillIndex = origIdx
                                                            skillChoice = null
                                                        } else {
                                                            skillIndex = origIdx
                                                            skillChoice = null
                                                        }
                                                    },
                                                    onLongClick = {
                                                        // OP1-12：长按弹技能详情（种子库数据，IO 查询）
                                                        scope.launch {
                                                            skillDetail = onSkillDetail(skill.label)
                                                        }
                                                    },
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Sm))

                // 操作按钮行：AI 建议 + 背包（共鸣魔法）+ 结束回合（对齐 Flutter OutlinedButton.icon 序列）。
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    // 背包：共鸣魔法选择（armed 机制，与 66 单打一致）。
                    // 仅队伍携带共鸣魔法时显示（对齐 Flutter local_ai_battle_page：
                    // `if (widget.team.resonanceMagic != null)`），弹窗只列装备的那一种。
                    if (equippedMagicItemId != null) {
                        OutlinedButton(
                            onClick = { showBackpack = true },
                            enabled = !loading,
                            shape = RoundedCornerShape(Tokens.Radius.Md),
                        ) {
                            Icon(
                                Icons.Filled.AutoAwesome,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text("背包", fontSize = Tokens.Text.BodySecondarySize)
                        }
                    }

                    // 聊天占位（AD-5 工具行；功能未开放）。
                    OutlinedButton(
                        onClick = {},
                        enabled = false,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    ) {
                        Icon(
                            Icons.AutoMirrored.Filled.Chat,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text("聊天", fontSize = Tokens.Text.BodySecondarySize)
                    }
                    // 横竖屏切换（AD-5 双布局）。
                    OutlinedButton(
                        onClick = { landscape = !landscape },
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    ) {
                        Icon(
                            Icons.Default.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(if (landscape) "切竖屏" else "切横屏", fontSize = Tokens.Text.BodySecondarySize)
                    }
                    // 结束回合（两步式提交，对齐 Flutter FilledButton「结束回合」）。
                    // 暂停期间（pending_switch / pending_evolution_direction 且 choice=null）禁用：
                    // Rust 收到普通动作不推进（空转），须先经强制换人/进化方向弹窗提交 complete 动作。
                    Button(
                        onClick = { submit() },
                        enabled = !loading && currentMyPet?.fainted != true &&
                            snapshot.pendingSwitch?.sideIdx != 0 &&
                            snapshot.pendingEvolution?.sideIdx != 0,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = LoyThemeColors.Primary,
                            disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.38f),
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .height(44.dp),
                    ) {
                        Text(
                            text = if (loading) "结算中..." else "结束回合",
                            fontSize = Tokens.Text.TitleSmallSize,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        // ── 错误指示 ──
        if (error != null) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = error,
                fontSize = Tokens.Text.CaptionSize,
                color = MaterialTheme.colorScheme.error,
            )
        }

        // ── 共鸣魔法背包弹窗（对齐 Flutter _showResonanceSheet 底部弹窗）──
        // 仅携带共鸣魔法时打开（按钮已按 equippedMagicItemId 显隐，双保险：无装备则整弹窗隐藏）。
        if (showBackpack && equippedMagicItemId != null) {
            ResonanceBackpackSheet(
                usesLeft = my?.resonanceUsesLeft ?: 0,
                cooldown = my?.resonanceCooldown ?: 0,
                canUse = canResonance,
                equippedItemId = equippedMagicItemId,
                onSelect = { kind ->
                    armedResonance = kind
                    showBackpack = false
                },
                onDismiss = { showBackpack = false },
            )
        }

        // ── 强制换人弹窗（Rust 引擎暂停等待玩家选择；barrierDismissible=false 不可取消，
        //    对齐 Flutter _showForcedSwitchDialog：列出存活精灵（N）名 HP:x/y + 点击即选择）──
        if (showForcedSwitchDialog) {
            val ps = snapshot.pendingSwitch
            ForcedSwitchDialog(
                indices = ps?.aliveIndices ?: emptyList(),
                labels = (ps?.aliveIndices ?: emptyList()).map { idx ->
                    val pet = my?.pets?.getOrNull(idx)
                    val name = pet?.name ?: "精灵$idx"
                    val hp = pet?.let { "HP ${it.hp}/${it.maxHp}" } ?: ""
                    "（${idx + 1}）$name $hp"
                },
                enabled = !loading,
                onSelect = onCompleteForcedSwitch,
            )
        }

        // ── 进化方向弹窗（P1-6：方向卡 + 两步确认 + 空方向兜底，详见 EvolutionDirectionDialog 注释）──
        if (showEvolutionDialog) {
            val pe = snapshot.pendingEvolution
            EvolutionDirectionDialog(
                directions = pe?.directions ?: emptyList(),
                enabled = !loading,
                onSelect = onChooseEvolution,
                petName = currentMyPet?.name,
            )
        }

        // ── 明暗分支选择弹窗（E8 · P1-5，对齐 Flutter skill_choice_sheet：isDismissible:false +
        //    enableDrag:false + PopScope canPop:false 强制二选一——点外/返回均不可关闭，无取消路径，
        //    只能点「明」或「暗」提交；分支色对齐参考端 明#D97706 / 暗#7C3AED）──
        val choiceIdx = choiceSkillIndex
        val choiceSkill = choiceIdx?.let { my?.pets?.getOrNull(my.currentIdx)?.skills?.getOrNull(it) }
        if (choiceSkill != null) {
            LaunchedEffect(choiceSkill.label) {
                // ADR-371：描述优先取快照（skills[].light/dark_description，含特性授予
                // 文案）；按名 FFI 查询仅旧产物兜底（查不到授予场景的文案）
                val descs = if (choiceSkill.choiceLightDescription == null && choiceSkill.choiceDarkDescription == null) {
                    onChoiceDescriptions(choiceSkill.label)
                } else {
                    emptyList()
                }
                choiceLightDesc = choiceSkill.choiceLightDescription ?: descs.getOrNull(0)
                choiceDarkDesc = choiceSkill.choiceDarkDescription ?: descs.getOrNull(1)
            }
            AlertDialog(
                // 强制选择态：onDismissRequest 空实现 = 点外/返回不关闭（对齐参考端 canPop:false）。
                onDismissRequest = {},
                title = {
                    Text(
                        "选择技能分支 · ${choiceSkill.label}",
                        fontSize = Tokens.Text.TitleTabSize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                    )
                },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        SkillChoiceOption("明", choiceLightDesc, Color(0xFFD97706)) {
                            skillIndex = choiceIdx
                            skillChoice = "light"
                            choiceSkillIndex = null
                        }
                        SkillChoiceOption("暗", choiceDarkDesc, Color(0xFF7C3AED)) {
                            skillIndex = choiceIdx
                            skillChoice = "dark"
                            choiceSkillIndex = null
                        }
                        // 底部提示（对齐 Flutter skill_choice_sheet：「点击即选择并关闭」）。
                        Text(
                            "点击即选择并关闭（无取消，与参考端强制二选一一致）",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                },
                confirmButton = {},
                dismissButton = {},
            )
        }

        // ── OP1-7 队伍状态弹层（六点指示器行点击打开；点存活行 → 精灵信息面板）──
        val statusSide = teamStatusSide
        if (statusSide != null) {
            val side = if (statusSide == 0) my else enemy
            TeamStatusSheet(
                title = if (statusSide == 0) "我方队伍状态" else "敌方队伍状态",
                pets = side?.pets ?: emptyList(),
                currentIdx = side?.currentIdx ?: -1,
                onViewDetail = { idx ->
                    teamStatusSide = null
                    infoPetSide = statusSide
                    infoPetIndex = idx
                },
                onDismiss = { teamStatusSide = null },
            )
        }

        // ── OP1-8 精灵信息面板（中央信息面板等价物；内容随最新快照实时更新）──
        val infoSide = infoPetSide
        if (infoSide != null) {
            val side = if (infoSide == 0) my else enemy
            side?.pets?.getOrNull(infoPetIndex)?.let { infoPet ->
                PetInfoSheet(
                    pet = infoPet,
                    isPlayer = infoSide == 0,
                    onSkillTap = { name ->
                        scope.launch { skillDetail = onSkillDetail(name) }
                    },
                    onDismiss = { infoPetSide = null },
                )
            }
        }

        // ── OP1-12 技能长按详情 ──
        skillDetail?.let { detail ->
            SkillDetailDialog(detail = detail, onDismiss = { skillDetail = null })
        }
    }
}

/** 双方状态卡（对齐 Flutter _buildPetCard：名字/属性 + HP 条 + 增益减益 chips）。
 *  OP1-7/8 增补（2026-09-16）：[onClick] 点击卡片开精灵信息面板（对齐参考端点立绘开中央面板）；
 *  [pets] + [onTeamStatusTap] 渲染六点队伍状态指示器行（存活在前阵亡在后，点开队伍状态弹层）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BattlePetCard(
    label: String,
    pet: BattleViewModel.BattlePetUi,
    isPlayer: Boolean,
    pets: List<BattleViewModel.BattlePetUi> = emptyList(),
    onClick: (() -> Unit)? = null,
    onTeamStatusTap: (() -> Unit)? = null,
) {
    val hpRatio = if (pet.maxHp > 0) pet.hp.toFloat() / pet.maxHp else 0f
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation。
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl))
            .then(
                if (onClick != null) {
                    Modifier.clickable(onClick = onClick)
                } else {
                    Modifier
                },
            ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Md),
            horizontalAlignment = Alignment.Start,
        ) {
            // 名字 + 能量（对齐 Flutter titleSmall 行 + 能量右侧）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "$label · ${pet.name}${if (pet.fainted) "（阵亡）" else ""}",
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = "能量 ${pet.energy}/${pet.energyCap}",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Chip))

            // 属性/特性（ui.md §3.3：属性展示仅允许 TypeIcon——纯图标默认 20dp，禁止纯文字与英文枚举名；
            // 特性名取自 Rust spec.trait_name，英文枚举名经 zhNames 中文映射）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                pet.types.forEach { type ->
                    TypeIcon(
                        type = type,
                        zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
                        size = 20.dp,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                pet.traitName?.let { trait ->
                    Text(
                        text = "特性 $trait",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // HP 条（三色阈值，对齐 Flutter LinearProgressIndicator 10px）。
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(10.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(LoyThemeColors.Divider),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth(hpRatio.coerceIn(0f, 1f))
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(hpBarColor(hpRatio)),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xs))

            Text(
                text = "HP ${pet.hp}/${pet.maxHp}",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )

            // OP1-7：六点队伍状态指示器行（存活在前阵亡在后；点开队伍状态弹层）。
            if (pets.isNotEmpty() && onTeamStatusTap != null) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                TeamStatusDots(pets = pets, onClick = onTeamStatusTap)
            }

            // 增益减益 chips（对齐 Flutter buffs 绿/红 + 状态效果橙；永久减益恒红；
            // chips 组装逻辑提取为 [petBuffTexts] 供信息面板复用）。
            val buffTexts = petBuffTexts(pet)
            if (buffTexts.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    buffTexts.forEach { (text, color) ->
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(color.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text(
                                text = text,
                                fontSize = Tokens.Text.TinySize,
                                color = color,
                            )
                        }
                    }
                }
            }

            // 六维（对齐 Flutter 观察区 stats：物攻/魔攻/物防/魔防/速度；HP 已在进度条展示）。
            pet.stats?.let { st ->
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = "物攻 ${st.attack} · 魔攻 ${st.magicAttack} · 物防 ${st.defense} · 魔防 ${st.magicDefense} · 速度 ${st.speed}",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            // 萌化 + 先制徽章（对齐 Flutter 观察区 moe/priority 徽章）。
            if (pet.moeStacks > 0 || pet.priorityDelta != 0) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    if (pet.moeStacks > 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text("萌化×${pet.moeStacks}", fontSize = Tokens.Text.TinySize, color = LoyThemeColors.Primary)
                        }
                    }
                    if (pet.priorityDelta != 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(LoyThemeColors.Warning.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text(
                                "先制${if (pet.priorityDelta > 0) "+${pet.priorityDelta}" else pet.priorityDelta}",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.Warning,
                            )
                        }
                    }
                }
            }

            // 命格（对齐 Flutter 命格展示：首领血脉 / 系别血脉；数据源 Rust pet.bloodline_*）。
            pet.bloodlineType?.let { bl ->
                val label = when {
                    bl == "leader" -> "命格·首领"
                    !pet.bloodlineElement.isNullOrBlank() -> "命格·${pet.bloodlineElement}"
                    else -> "命格"
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(label, fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextTertiary)
            }
        }
    }
}

/** 共鸣魔法背包弹窗（对齐 Flutter _showResonanceSheet：只列装备的那一种 + 冷却/剩余次数）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ResonanceBackpackSheet(
    usesLeft: Int,
    cooldown: Int,
    canUse: Boolean,
    /** 装备的共鸣魔法 itemId（调用方已保证非 null 才打开弹窗）。 */
    equippedItemId: Int,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column {
            ListItem(
                headlineContent = { Text("共鸣魔法（背包）", fontWeight = FontWeight.SemiBold) },
                supportingContent = {
                    Text(
                        if (cooldown > 0) "冷却中 $cooldown 回合" else "剩余 $usesLeft 次",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                },
            )
            // 只列装备的那一种（对齐 Flutter equippedMagic 过滤：showPhotosynthesis/showEvolution/showWish 三布尔）。
            resonanceEntryFor(equippedItemId)?.let { entry ->
                ResonanceOption(entry.name, entry.subtitle, entry.color, canUse) {
                    onSelect(entry.kind)
                }
            }
            // 强制换人 / 进化方向：Flutter 共鸣/夺目后会暂停并弹对话框；Android 已实现同链路——
            // Rust FFI battle_step 暂停-恢复协议（2026-08-23：complete_switch / choose_evolution，
            // AI 侧 auto_resolve_ai_pending 自动恢复）+ 弹窗触发见 BattlingPhase L515-537 / L876-906。
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}

/** 背包弹窗共鸣魔法条目（kind 对齐 Rust action use_resonance 的 armed 值，与 [resonanceName] 互逆）。 */
private data class ResonanceEntry(
    val kind: String,
    val name: String,
    val subtitle: String,
    val color: Color,
)

/** 共鸣魔法 itemId → 背包弹窗条目（104001 光合治愈 / 104007 进化之力 / 104002 愿力强化）。 */
private fun resonanceEntryFor(itemId: Int): ResonanceEntry? = when (itemId) {
    104001 -> ResonanceEntry("photosynthesisHeal", "光合治愈", "恢复精灵50%生命", Tokens.BattleState.Positive)
    104007 -> ResonanceEntry("evolution", "进化之力", "首领血脉精灵进化为首领形态", Color(0xFF9C27B0))
    104002 -> ResonanceEntry("wish", "愿力强化", "本回合首技能替换为愿力冲击", Color(0xFF009688))
    else -> null
}

/** 共鸣魔法选项行（背包弹窗用，对齐 Flutter _MagicOptionTile）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ResonanceOption(
    title: String,
    subtitle: String,
    color: Color,
    enabled: Boolean,
    onTap: () -> Unit,
) {
    ListItem(
        leadingContent = {
            Icon(Icons.Filled.AutoAwesome, contentDescription = null, tint = color)
        },
        headlineContent = { Text(title) },
        supportingContent = { Text(subtitle, fontSize = Tokens.Text.CaptionSize) },
        trailingContent = {
            Icon(
                imageVector = if (enabled) Icons.Filled.ChevronRight else Icons.Default.Block,
                contentDescription = null,
                tint = if (enabled) color else Color(0xFF9E9E9E),
                modifier = Modifier.size(16.dp),
            )
        },
        modifier = Modifier.clickable(enabled = enabled) { onTap() },
    )
}

/** 共鸣魔法 armed 值 → 中文名（用于横幅展示，对齐 Flutter _resonanceName）。 */
private fun resonanceName(kind: String): String = when (kind) {
    "evolution" -> "进化之力"
    "wish" -> "愿力强化"
    "photosynthesisHeal" -> "光合治愈"
    else -> kind
}

// ── 阶段 3：结果 ──

@Composable
private fun ResultPhase(
    snapshot: BattleViewModel.BattleSnapshot?,
    myTeamName: String,
    enemyTeamName: String,
    onBackToMenu: () -> Unit,
) {
    val winnerId = snapshot?.winner ?: -1
    val isWin = winnerId == 0
    Log.i("LoyShowdown", "[BattleScreen] 战斗结束: ${if (isWin) "胜利" else "失败"}")
    val myAlive = snapshot?.my?.pets?.count { !it.fainted } ?: 0
    val myTotal = snapshot?.my?.pets?.size ?: 0
    val enemyAlive = snapshot?.enemy?.pets?.count { !it.fainted } ?: 0
    val enemyTotal = snapshot?.enemy?.pets?.size ?: 0

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            imageVector = if (isWin) Icons.Filled.CheckCircle else Icons.Filled.Info,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = if (isWin) Tokens.BattleState.Positive else MaterialTheme.colorScheme.error,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = when {
                isWin -> "战斗胜利！"
                winnerId == 1 -> "战斗失败..."
                else -> "战斗结束"
            },
            fontWeight = FontWeight.Bold,
            fontSize = Tokens.Text.H2Size,
            color = if (isWin) Tokens.BattleState.Positive else MaterialTheme.colorScheme.error,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        Card(
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            colors = CardDefaults.cardColors(
                containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
            ),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(Tokens.Spacing.Md), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("战斗统计", fontWeight = FontWeight.Bold, fontSize = Tokens.Text.TitleMediumSize)
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                StatRow("我方存活", "$myAlive/$myTotal")
                StatRow("敌方存活", "$enemyAlive/$enemyTotal")
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                StatRow("对战", "$myTeamName vs $enemyTeamName")
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Xl))

        // 对齐 Flutter：结果页仅「返回」入口（local 页为结束对话框返回；battle_feature 有「查看战报」[TODO-战报]）。
        OutlinedButton(onClick = onBackToMenu) { Text("返回菜单") }
    }
}

@Composable
private fun StatRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, fontSize = Tokens.Text.BodySmallSize, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f))
        Text(value, fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.Medium)
    }
}

/** 明暗分支选择行（E8 · P1-5：对齐 Flutter skill_choice_sheet 双按钮——大字分支名按
 *  参考端配色（明 #D97706 / 暗 #7C3AED）+ 分支描述，点击即提交（强制二选一无取消）。 */
@Composable
private fun SkillChoiceOption(
    label: String,
    description: String?,
    branchColor: Color,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.SurfaceSecondary)
            .clickable(onClick = onClick)
            .padding(Tokens.Spacing.Md),
    ) {
        Text(label, fontSize = Tokens.Text.H3Size, fontWeight = FontWeight.Bold, color = branchColor)
        if (!description.isNullOrBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                description,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** 强制换人弹窗（对齐 Flutter _showForcedSwitchDialog：列出存活精灵（N）名 HP:x/y + 点击即选择）。
 *  onDismissRequest 空实现 = barrierDismissible:false（引擎暂停等待玩家选择，不可取消/返回）。
 *  [indices] 为 alive_indices（实际精灵索引），[labels] 为同序展示文案，
 *  点击回调传入对应实际精灵索引（complete_switch 的 pet_index）。 */
@Composable
fun ForcedSwitchDialog(
    indices: List<Int>,
    labels: List<String>,
    enabled: Boolean,
    onSelect: (Int) -> Unit,
) {
    AlertDialog(
        onDismissRequest = {},
        title = { Text("强制换人") },
        text = {
            if (indices.isEmpty()) {
                Text("无可换精灵", color = LoyThemeColors.TextTertiary)
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    indices.forEachIndexed { i, petIndex ->
                        TextButton(
                            onClick = { onSelect(petIndex) },
                            enabled = enabled,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = labels.getOrElse(i) { "精灵$petIndex" },
                                color = LoyThemeColors.Primary,
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {},
    )
}

/** 进化方向弹窗（P1-6 · 2026-09-16 对齐参考端 evolution_direction_sheet 两步确认形态：
 *  方向卡 = 48 圆形首字图标（信物图标 Android/Web 均无资源，首字兜底对齐 Web
 *  EvolutionDirectionSheet fallback）+ 方向名 + 选中勾；点选仅高亮，底部「确认」提交，
 *  不可逆选择补确认步。onDismissRequest 空实现 = 强制选择态（不可取消/返回，对齐 canPop:false）。
 *  directions 为空（引擎无退化链形态名数据）→ 兜底「确认进化」走默认方向 0（对齐 Web 防死锁兜底）。
 *  点击回调传入 directions 下标（choose_evolution 的 direction）。 */
@Composable
fun EvolutionDirectionDialog(
    directions: List<String>,
    enabled: Boolean,
    onSelect: (Int) -> Unit,
    /** 触发进化的精灵名（副标题展示，null = 不展示精灵名）。 */
    petName: String? = null,
) {
    // 两步确认：点选仅记录下标，「确认」才提交（对齐 Web EvolutionDirectionSheet selectedIdx）。
    var selectedIndex by remember { mutableStateOf<Int?>(null) }
    AlertDialog(
        onDismissRequest = {},
        title = { Text("选择进化方向") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                if (petName != null) {
                    Text(
                        "$petName 使用了进化之力，请选择进化方向",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                if (directions.isEmpty()) {
                    // 空方向兜底（对齐 Web online_evo_fallback：提示 + 确认走默认方向 0，防强制选择死锁）。
                    Text(
                        "进化方向数据缺失，将按默认方向进化",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Button(
                        onClick = { onSelect(0) },
                        enabled = enabled,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("确认进化") }
                } else {
                    directions.forEachIndexed { i, name ->
                        val selected = selectedIndex == i
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(Tokens.Radius.Md))
                                .background(
                                    if (selected) {
                                        LoyThemeColors.Primary.copy(alpha = 0.08f)
                                    } else {
                                        LoyThemeColors.SurfaceSecondary
                                    },
                                )
                                .border(
                                    width = if (selected) 1.5.dp else 0.dp,
                                    color = LoyThemeColors.Primary,
                                    shape = RoundedCornerShape(Tokens.Radius.Md),
                                )
                                .clickable(enabled = enabled) { selectedIndex = i }
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                        ) {
                            // 48 圆形首字图标（信物图标资源缺失的兜底形态，对齐 Web/参考端 fallback）
                            Box(
                                modifier = Modifier
                                    .size(40.dp)
                                    .clip(CircleShape)
                                    .background(LoyThemeColors.Primary.copy(alpha = 0.12f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = name.firstOrNull()?.toString() ?: "?",
                                    fontSize = Tokens.Text.TitleLargeSize,
                                    fontWeight = FontWeight.Bold,
                                    color = LoyThemeColors.Primary,
                                )
                            }
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = name,
                                fontSize = Tokens.Text.TitleSmallSize,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                                modifier = Modifier.weight(1f),
                            )
                            if (selected) {
                                Icon(
                                    Icons.Filled.CheckCircle,
                                    contentDescription = null,
                                    tint = LoyThemeColors.Primary,
                                    modifier = Modifier.size(22.dp),
                                )
                            }
                        }
                    }
                    // 底部确认（未选中禁用，对齐参考端「确认」FilledButton 未选禁用）。
                    Button(
                        onClick = { selectedIndex?.let(onSelect) },
                        enabled = enabled && selectedIndex != null,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(44.dp),
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = LoyThemeColors.Primary,
                            disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.38f),
                        ),
                    ) { Text("确认", fontWeight = FontWeight.SemiBold) }
                }
            }
        },
        confirmButton = {},
    )
}

// ════════════════════════════════════════════════════════════════════
// 富界面对齐组件（OP1-7/8/10/11/12 · OP2-9/11/13 · 2026-09-16）
// ════════════════════════════════════════════════════════════════════

/** 增益减益 chips 组装（卡片与信息面板共用；绿=buff / 红=debuff / 橙=异常 / 紫=特性增益）。 */
private fun petBuffTexts(pet: BattleViewModel.BattlePetUi): List<Pair<String, Color>> = buildList {
    pet.statBuffs.forEach { buff ->
        val color = when (buff.kind) {
            // debuff / permanent / other 均按减益红表达（对齐 Flutter permanentDebuffs 恒红）。
            "debuff", "permanent", "other" -> Color(0xFFEF5350)
            // v1.9 裁定：增益绿消费 Tokens.BattleState.Positive（治疗=参考端光合治愈 Colors.green #4CAF50）。
            else -> Tokens.BattleState.Positive
        }
        // 展示文本优先（引擎换算「物攻+100%」；旧快照缺 display 时回退 名称+层数）
        add((buff.display ?: "${buff.label}${buff.stacks}") to color)
    }
    pet.statusEffects.forEach { se ->
        add(se.statusType to Color(0xFFFFA726))
    }
    // 特性增益 chips（对齐 Flutter trait_buffs 紫色系；数据源 Rust pet.trait_buffs）。
    // 展示文本优先（如「专注力 物攻+100%」，对齐 Flutter TraitBuffsChip）；
    // 未被引擎覆盖的键回退「名称×层数」原始写法。
    pet.traitBuffs.forEach { (name, stacks) ->
        add("$name ${pet.traitBuffLabels[name] ?: "×$stacks"}" to Color(0xFFAB47BC))
    }
}

/** OP1-7：六点队伍状态指示器行（对齐参考端 team_status_row：10dp 圆点、存活浅底灰边、
 *  阵亡 #8B0000 实心；存活在前阵亡在后；整行可点开队伍状态弹层）。 */
@Composable
private fun TeamStatusDots(
    pets: List<BattleViewModel.BattlePetUi>,
    onClick: () -> Unit,
) {
    val alive = pets.count { !it.fainted }
    // 存活在前阵亡在后（对齐参考端排序语义）
    val sorted = remember(pets) { pets.sortedBy { if (it.fainted) 1 else 0 } }
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .clickable(onClick = onClick)
            .padding(vertical = Tokens.Spacing.Chip),
    ) {
        sorted.forEach { p ->
            Box(
                modifier = Modifier
                    .padding(horizontal = Tokens.Spacing.Hairline)
                    .size(10.dp)
                    .clip(CircleShape)
                    .background(if (p.fainted) Color(0xFF8B0000) else scheme.background)
                    .border(
                        1.dp,
                        if (p.fainted) Color(0xFF8B0000) else Color(0xFFBDBDBD),
                        CircleShape,
                    ),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            "队伍状态（存活 $alive/${pets.size}）",
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/** OP1-7：队伍状态弹层（对齐参考端 team_status_sheet：全部 6 只（含阵亡）、每只=头像 +
 *  名字 + 能量 N/M + HP + 阵亡标签；当前出战 primary 高亮；点存活行 → 精灵信息面板）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TeamStatusSheet(
    title: String,
    pets: List<BattleViewModel.BattlePetUi>,
    currentIdx: Int,
    onViewDetail: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    val alive = pets.count { !it.fainted }
    val scheme = MaterialTheme.colorScheme
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Xl),
        ) {
            // 头部（对齐参考端：列表图标 + 标题 + 右侧「存活 N/6」）
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Outlined.ListAlt,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = title,
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = "存活 $alive/${pets.size}",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            pets.forEachIndexed { idx, p ->
                val isCurrent = idx == currentIdx
                val hpRatio = if (p.maxHp > 0) p.hp.toFloat() / p.maxHp else 0f
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = Tokens.Spacing.Chip)
                        .clip(RoundedCornerShape(Tokens.Radius.Lg))
                        .background(if (isCurrent) LoyThemeColors.Primary.copy(alpha = 0.06f) else Color.Transparent)
                        .border(
                            if (isCurrent) 1.5.dp else 0.dp,
                            if (isCurrent) LoyThemeColors.Primary else Color.Transparent,
                            RoundedCornerShape(Tokens.Radius.Lg),
                        )
                        .clickable(enabled = !p.fainted) { onViewDetail(idx) }
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                ) {
                    // 圆形头像（首字兜底；阵亡置灰）
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(if (p.fainted) scheme.onSurface.copy(alpha = 0.08f) else LoyThemeColors.Primary.copy(alpha = 0.12f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = p.name.firstOrNull()?.toString() ?: "?",
                            fontSize = Tokens.Text.TitleMediumSize,
                            fontWeight = FontWeight.Bold,
                            color = if (p.fainted) LoyThemeColors.TextTertiary else LoyThemeColors.Primary,
                        )
                    }
                    Spacer(Modifier.width(Tokens.Spacing.Md))
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = p.name,
                                fontSize = Tokens.Text.BodySecondarySize,
                                fontWeight = FontWeight.SemiBold,
                                color = if (p.fainted) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            if (p.fainted) {
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                        .background(Color(0xFF8B0000))
                                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
                                ) {
                                    Text("阵亡", fontSize = Tokens.Text.TinySize, color = Color.White)
                                }
                            }
                            if (isCurrent) {
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                Icon(
                                    Icons.Filled.CheckCircle,
                                    contentDescription = "出战中",
                                    tint = LoyThemeColors.Primary,
                                    modifier = Modifier.size(13.dp),
                                )
                            }
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Chip))
                        // 能量（对齐参考端：star 图标 + N/M）
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Filled.AutoAwesome,
                                contentDescription = null,
                                tint = Color(0xFFFDD835),
                                modifier = Modifier.size(10.dp),
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Chip))
                            Text(
                                text = "${p.energy}/${p.energyCap}",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Chip))
                        // HP 条 + 精确值（我方敌方均带精确文本，卡列布局下信息对等）
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(5.dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                    .background(LoyThemeColors.Divider),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxHeight()
                                        .fillMaxWidth(hpRatio.coerceIn(0f, 1f))
                                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                        .background(hpBarColor(hpRatio)),
                                )
                            }
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = "HP ${p.hp}/${p.maxHp}",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                    Icon(
                        Icons.Filled.ChevronRight,
                        contentDescription = null,
                        tint = if (p.fainted) LoyThemeColors.TextTertiary else LoyThemeColors.Primary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

/** OP1-8：精灵信息面板（中央信息面板的卡列布局等价物：点精灵卡/队列表行打开；
 *  内容顺序对齐参考端 battle_info_panel：状态摘要 chips → 六维 → 特性 → 技能列表
 *  （我方=携带技能 / 敌方=已见技能），技能行点按 → 技能详情。无关闭按钮语义由
 *  下拉/点遮罩关闭承担（sheet 形态）。 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun PetInfoSheet(
    pet: BattleViewModel.BattlePetUi,
    isPlayer: Boolean,
    onSkillTap: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Xl),
        ) {
            val hpRatio = if (pet.maxHp > 0) pet.hp.toFloat() / pet.maxHp else 0f
            // 头部：头像 + 名字（阵亡灰）+ 属性 TypeIcon 行 + 特性
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Primary.copy(alpha = 0.12f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = pet.name.firstOrNull()?.toString() ?: "?",
                        fontSize = Tokens.Text.H3Size,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.Primary,
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = pet.name + if (pet.fainted) "（阵亡）" else "",
                            fontSize = Tokens.Text.TitleTabSize,
                            fontWeight = FontWeight.Bold,
                            color = if (pet.fainted) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        pet.types.forEach { t ->
                            TypeIcon(
                                type = t,
                                zhName = Tokens.Type.zhNames[t.lowercase()] ?: t,
                                size = 16.dp,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                        }
                        pet.traitName?.let { trait ->
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                            Text(
                                "特性 $trait",
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                }
                // 能量
                Column(horizontalAlignment = Alignment.End) {
                    Text("能量", fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextTertiary)
                    Text(
                        "${pet.energy}/${pet.energyCap}",
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.TextPrimary,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // HP 条 + 精确值
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(LoyThemeColors.Divider),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth(hpRatio.coerceIn(0f, 1f))
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(hpBarColor(hpRatio)),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                "HP ${pet.hp}/${pet.maxHp}",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextSecondary,
            )
            // 状态摘要 chips（对齐参考端 _buildStatusSummary：status 红 chip + 增减益绿/红 chip）
            val buffTexts = petBuffTexts(pet)
            if (buffTexts.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    buffTexts.forEach { (text, color) ->
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(color.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text(text, fontSize = Tokens.Text.TinySize, color = color)
                        }
                    }
                }
            }
            // 六维（对齐参考端观察区：物攻/魔攻/物防/魔防/速度）
            // ADR-294 AD-8：优先显示实战值（含特性条件加成 + buff），旧引擎回退基础值
            (pet.statsEffective ?: pet.stats)?.let { st ->
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    "物攻 ${st.attack} · 魔攻 ${st.magicAttack} · 物防 ${st.defense} · 魔防 ${st.magicDefense} · 速度 ${st.speed}",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))
            // 技能列表（我方=携带技能 / 敌方=已见技能；行点按 → 技能详情）
            Text(
                text = if (isPlayer) "携带技能" else "已见技能",
                fontSize = Tokens.Text.BodySecondarySize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            if (pet.skills.isEmpty()) {
                Text(
                    text = "暂无技能信息",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                pet.skills.forEach { skill ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable { onSkillTap(skill.label) }
                            .padding(vertical = Tokens.Spacing.Sm, horizontal = Tokens.Spacing.Chip),
                    ) {
                        TypeIcon(
                            type = skill.type,
                            zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                            size = 14.dp,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = skill.label,
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (skill.power > 0) {
                            Text(
                                "威力 ${skill.power}",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.TextTertiary,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                        }
                        Text(
                            "耗能 ${skill.energyCost}",
                            fontSize = Tokens.Text.TinySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Icon(
                            Icons.Filled.ChevronRight,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(14.dp),
                        )
                    }
                }
            }
        }
    }
}

/** OP1-12：技能长按详情弹窗（种子库 skills 表数据：属性/分类/威力/耗能/描述 +
 *  明暗分支描述；对齐参考端 SkillDetailDialog 兜底形态）。 */
@Composable
private fun SkillDetailDialog(
    detail: BattleViewModel.SkillDetailUi,
    onDismiss: () -> Unit,
) {
    val categoryZh = when (detail.category.lowercase()) {
        "physical" -> "物理"
        "magical", "magic" -> "魔法"
        "status", "变化" -> "变化"
        else -> detail.category
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(detail.name, fontSize = Tokens.Text.TitleMediumSize, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    TypeIcon(
                        type = detail.type,
                        zhName = Tokens.Type.zhNames[detail.type.lowercase()] ?: detail.type,
                        size = 16.dp,
                    )
                    Text(
                        Tokens.Type.zhNames[detail.type.lowercase()] ?: detail.type,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Text(categoryZh, fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                    if (detail.power > 0) {
                        Text("威力 ${detail.power}", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                    }
                    Text("耗能 ${detail.cost}", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                }
                Text(
                    text = detail.description.ifBlank { "暂无技能描述" },
                    fontSize = Tokens.Text.CaptionSize,
                    lineHeight = 17.sp,
                    color = LoyThemeColors.TextSecondary,
                )
                if (detail.choiceDescriptions.isNotEmpty()) {
                    Text(
                        text = "明：${detail.choiceDescriptions.getOrNull(0) ?: "—"}",
                        fontSize = Tokens.Text.CaptionSize,
                        color = Color(0xFFD97706),
                    )
                    Text(
                        text = "暗：${detail.choiceDescriptions.getOrNull(1) ?: "—"}",
                        fontSize = Tokens.Text.CaptionSize,
                        color = Color(0xFF7C3AED),
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("关闭") }
        },
    )
}

/** 横幅行动行（ADR-373）：只收「行动」类事件，细节事件留给完整战报。
 *  行号 = 过滤 phase_start 后的事件下标（与 BattleMotionPlan 同一口径）。 */
private data class BannerActionRow(
    val row: Int,
    val atMs: Long,
    val ev: BattleViewModel.TurnEventUi,
)

/** OP1-10/11 + ADR-373 + ADR-388：回合事件横幅（对齐游戏内「战斗动态栏」结构）。
 *
 * - 只展示**行动行**（共鸣/技能/伤害/换人/阵亡/复活/首领化/形态变化）；阶段头、跳伤、
 *   状态附加/特性/印记/天气等细节过滤（2026-11-23 用户拍板：跳伤不保留）；
 * - 行动行白名单 = 共享 [ROUND_ACTION_KINDS]（与 Web 同名同义）；
 * - 默认折叠最新 6 行（一个自然回合通常 4~6 条，整回合可见）；「展开/收缩」切换全部行动；
 * - 行动行按源事件行号 `row×BANNER_REVEAL_STEP_MS` 揭示，与动效调度器同刻；
 * - 全部行动揭示后 2s 自动隐藏；「快进」立即全显并同步动效收场。 */
@Composable
private fun TurnEventBanner(
    events: List<BattleViewModel.TurnEventUi>,
    /** 快进回调（RM-UI-006）：横幅跳全显时动效同步收场。 */
    onFastForward: (() -> Unit)? = null,
) {
    var visible by remember { mutableStateOf(false) }
    var revealed by remember { mutableIntStateOf(0) }
    var expanded by remember { mutableStateOf(false) }
    var fastForward by remember { mutableStateOf(false) }
    val actionRows = remember(events) {
        val rows = ArrayList<BannerActionRow>()
        var row = -1
        for (ev in events) {
            if (ev.isPhaseHeader) continue
            row += 1
            if (ev.kind in ROUND_ACTION_KINDS) {
                rows.add(BannerActionRow(row, row.toLong() * BANNER_REVEAL_STEP_MS, ev))
            }
        }
        rows
    }
    LaunchedEffect(events) {
        if (events.isEmpty()) {
            visible = false
            return@LaunchedEffect
        }
        visible = true
        revealed = 0
        expanded = false
        fastForward = false
        if (actionRows.isEmpty()) {
            // 只有细节事件：显式「无行动」，不伪造行。
            revealed = 1
            delay(2000)
            visible = false
            return@LaunchedEffect
        }
        var lastAt = 0L
        for ((index, action) in actionRows.withIndex()) {
            if (fastForward) {
                revealed = actionRows.size
                break
            }
            val wait = (action.atMs - lastAt).coerceAtLeast(0L)
            if (wait > 0L) delay(wait)
            lastAt = action.atMs
            revealed = index + 1
        }
        delay(2000)
        visible = false
    }
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(animationSpec = tween(250)) + slideInVertically(animationSpec = tween(250)) { -it / 2 },
        exit = fadeOut(animationSpec = tween(250)),
    ) {
        val scheme = MaterialTheme.colorScheme
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(scheme.surfaceContainerHighest.copy(alpha = 0.96f))
                .border(1.dp, LoyThemeColors.Primary.copy(alpha = 0.3f), RoundedCornerShape(Tokens.Radius.Md))
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs)
                .heightIn(max = if (expanded) 420.dp else 220.dp),
        ) {
            // header：本回合战况 + 进度 N/M + 展开/收缩 + 快进 + 关闭
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Filled.Campaign,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    "本回合战况",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                if (actionRows.isNotEmpty()) {
                    Text(
                        "$revealed/${actionRows.size}",
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                Spacer(Modifier.weight(1f))
                if (actionRows.size > 6) {
                    Text(
                        if (expanded) "收缩" else "展开",
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable { expanded = !expanded }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                    )
                }
                if (revealed < actionRows.size) {
                    Text(
                        "快进",
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable {
                                fastForward = true
                                revealed = actionRows.size
                                onFastForward?.invoke()
                            }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                    )
                }
                Icon(
                    Icons.Default.Close,
                    contentDescription = "关闭横幅",
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier
                        .size(14.dp)
                        .clickable { visible = false },
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            if (actionRows.isEmpty()) {
                if (revealed > 0) {
                    Text(
                        "本回合无行动（状态/特性细节见完整战报）",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier.padding(vertical = Tokens.Spacing.Chip),
                    )
                }
            } else {
                val shown = if (expanded) {
                    actionRows.take(revealed)
                } else {
                    actionRows.take(revealed).takeLast(6)
                }
                Column(
                    // B4：外层 BattlingPhase 竖屏带 verticalScroll，展开态必须给有限高度上限
                    //（否则 infinity 约束下嵌套滚动直接 IllegalStateException）。
                    modifier = if (expanded) {
                        Modifier
                            .heightIn(max = 420.dp)
                            .verticalScroll(rememberScrollState())
                    } else {
                        Modifier
                    },
                ) {
                    shown.forEach { action -> EventBannerRow(action.ev) }
                }
            }
        }
    }
}

/** 横幅事件行：左侧 2dp 侧色条（我方蓝/敌方红/中性灰）+ 事件文本。 */
@Composable
private fun EventBannerRow(ev: BattleViewModel.TurnEventUi) {
    // 侧色对齐参考端 battle_event_tile：我方蓝 / 敌方红 / 中性灰（色值取自 Tokens.BattleState）
    val sideColor = when (ev.side) {
        0 -> Tokens.BattleState.Info
        1 -> Tokens.BattleState.Negative
        else -> Color(0xFF9E9E9E)
    }
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .padding(top = Tokens.Spacing.Xs)
                .width(2.dp)
                .height(14.dp)
                .clip(RoundedCornerShape(SideBarClipRadius))
                .background(sideColor),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = ev.text,
            fontSize = Tokens.Text.CaptionSize,
            lineHeight = 16.sp,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.87f),
            modifier = Modifier.weight(1f),
        )
    }
}

/** OP2-11：技能槽按钮（对齐参考端 skill_button 紧凑形态：属性色底图标区 + 左上耗能角标 +
 *  右下威力角标 + 下方名称；选中态 primary 边框；能量不足禁用置灰；
 *  点按选中 / 长按弹详情（OP1-12）。 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SkillSlotButton(
    skill: BattleViewModel.SkillUi,
    selected: Boolean,
    currentEnergy: Int,
    enabled: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    // ADR-294 / CORR-BATTLE-055 三态：enabled = 交互总闸（非我方回合/断线）；
    // 能耗不足仍**可点**，点击只弹轻提示、不选中不提交（用户 2026-11-06 口径）。
    val context = LocalContext.current
    val insufficientHint = stringResource(R.string.battle_energy_insufficient)
    val insufficient = !skill.usable || currentEnergy < skill.effectiveCost
    val selectable = enabled && !insufficient
    // 槽位变形（复写/取念/借用）：技能换了就播一次切牌缩放（系统关闭动画时几乎不可见）
    val swapScale = remember { Animatable(1f) }
    LaunchedEffect(skill.label, skill.morphFrom) {
        if (skill.morphFrom != null) {
            swapScale.snapTo(0.82f)
            swapScale.animateTo(1f, animationSpec = tween(240, easing = FastOutSlowInEasing))
        }
    }
    val typeColor = Tokens.Type.fromName(skill.type)
    val typeZh = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .graphicsLayer {
                    scaleX = swapScale.value
                    scaleY = swapScale.value
                }
                .background(if (selectable) typeColor.copy(alpha = 0.18f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f))
                .border(
                    width = if (selected) 2.dp else 0.dp,
                    color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                )
                .combinedClickable(
                    enabled = enabled,
                    onClick = {
                        if (insufficient) {
                            Toast.makeText(context, insufficientHint, Toast.LENGTH_SHORT).show()
                        } else {
                            onClick()
                        }
                    },
                    onLongClick = onLongClick,
                ),
            contentAlignment = Alignment.Center,
        ) {
            // 属性图标（webp 优先，缺失回退属性色圆底中文字）
            TypeIcon(
                type = skill.type,
                zhName = typeZh,
                size = 22.dp,
                modifier = Modifier.alpha(if (selectable) 1f else 0.4f),
            )
            // 左上耗能角标（star + N；黑 0.6 底）
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(Tokens.Spacing.Chip)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(Color.Black.copy(alpha = 0.6f))
                    .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
            ) {
                Icon(
                    Icons.Filled.AutoAwesome,
                    contentDescription = null,
                    tint = if (insufficient) Color(0xFFEF5350) else Color(0xFFFDD835),
                    modifier = Modifier.size(8.dp),
                )
                Text(
                    text = "${skill.energyCost}",
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                )
            }
            // 右下威力角标（威力 0 = 状态/防御技能不显示，对齐参考端口径）
            if (skill.power > 0) {
                Text(
                    text = "${skill.power}",
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(Tokens.Spacing.Chip)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(Color.Black.copy(alpha = 0.6f))
                        .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
                )
            }
            // 明暗分支标记（对齐原 chip ◆ 语义）
            if (skill.isChoiceSkill) {
                Text(
                    text = "◆",
                    fontSize = Tokens.Text.TinySize,
                    color = Color(0xFF7C3AED),
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(Tokens.Spacing.Micro),
                )
            }
            // 槽位变形角标（ADR-294 AD-2）：本格显示的是抽到的技能，不是本体
            skill.morphFrom?.let { from ->
                Text(
                    text = stringResource(R.string.battle_skill_morphed, from),
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFF04222F),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(Tokens.Spacing.Chip)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(Color(0xFF38BDF8).copy(alpha = 0.88f))
                        .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = skill.label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            color = if (selectable) {
                if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary
            } else {
                LoyThemeColors.TextTertiary
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth(),
            textAlign = TextAlign.Center,
        )
    }
}

/**
 * 战斗域信息栏便捷封装（B4；SideUi/当前出战 → [StageSideBar] 映射，避免页面侧重复）。
 */
@Composable
private fun BattleSideBarForBattle(
    side: BattleViewModel.SideUi?,
    currentPet: BattleViewModel.BattlePetUi?,
    isEnemy: Boolean,
    fallbackLabel: String,
    onPick: () -> Unit,
    onTeamStatus: () -> Unit,
    modifier: Modifier = Modifier,
) {
    StageSideBar(
        pet = currentPet?.toStagePetUi(),
        sidePets = side?.pets?.map { it.toStagePetUi() } ?: emptyList(),
        currentIndex = side?.currentIdx ?: -1,
        isEnemy = isEnemy,
        teamLabel = side?.playerName?.ifBlank { null } ?: fallbackLabel,
        resonanceCooldown = side?.resonanceCooldown ?: 0,
        onPick = onPick,
        onTeamStatus = onTeamStatus,
        modifier = modifier,
    )
}

/** AI 快照精灵 → 信息栏中性数据（B4；ADR-053 AD-5）。 */
private fun BattleViewModel.BattlePetUi.toStagePetUi() = StageSidePetUi(
    key = instanceId.toString(),
    name = name,
    types = types,
    hp = hp,
    maxHp = maxHp,
    energy = energy,
    fainted = fainted,
    statusEffects = statusEffects.map { it.statusType to it.stacks },
    statBuffs = statBuffs.map { StageStatBuffUi(it.label, it.stacks, it.kind) },
)

/**
 * 完整战报 sheet（2026-10-30 回合动态分阶段呈现，对齐 Web BattleLogSheet 形态）：
 * 按回合分块（「回合 N」标题）+ 阶段头（phase_start → 分组小标题）+ 事件行
 * （侧色条 蓝=我方 / 红=敌方 / 灰=中性，文案由 VM 单源生成）。
 * 数据 = VM [BattleViewModel.buildFullTurnLog]（turnStructured 结构化事件归组）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FullTurnLogSheet(groups: List<BattleViewModel.TurnGroupUi>, onDismiss: () -> Unit) {
    // ADR-388（2026-11-23 用户三问拍板）：默认「行动」视图——只保留共鸣/技能/换人/
    // 阵亡复活/首领化与形态变化（共享 ROUND_ACTION_KINDS）；「详细」保留阶段头与
    // 状态/特性/印记/天气/跳伤等全量事件（诊断用）。
    var detailed by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "完整战报",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.weight(1f))
                LogModeTab(label = "行动", selected = !detailed) { detailed = false }
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                LogModeTab(label = "详细", selected = detailed) { detailed = true }
            }
            if (groups.isEmpty()) {
                Text(
                    text = "暂无回合记录",
                    fontSize = 13.sp,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(vertical = Tokens.Spacing.Xl),
                )
            } else {
                androidx.compose.foundation.lazy.LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 560.dp),
                ) {
                    groups.forEach { group ->
                        val rows = if (detailed) {
                            group.rows
                        } else {
                            group.rows.filter { it.kind in ROUND_ACTION_KINDS }
                        }
                        item(key = "turn_${group.turn}") {
                            Column {
                                Text(
                                    text = "回合 ${group.turn}",
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = LoyThemeColors.TextSecondary,
                                    modifier = Modifier.padding(top = Tokens.Spacing.Sm, bottom = 4.dp),
                                )
                                if (!detailed && rows.isEmpty()) {
                                    Text(
                                        text = "本回合无行动（细节见详细模式）",
                                        fontSize = 12.sp,
                                        color = LoyThemeColors.TextTertiary,
                                        modifier = Modifier.padding(bottom = 2.dp),
                                    )
                                }
                            }
                        }
                        items(
                            count = rows.size,
                            key = { i -> "turn_${group.turn}_row_$i" },
                        ) { i ->
                            val row = rows[i]
                            if (row.isPhaseHeader) {
                                // 阶段头：小号加粗分组标题（无侧别色条，与事件行视觉分层）
                                Text(
                                    text = "▸ ${row.text}",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = LoyThemeColors.Primary,
                                    modifier = Modifier.padding(top = 4.dp, bottom = 2.dp),
                                )
                            } else {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(vertical = 1.dp),
                                ) {
                                    androidx.compose.foundation.layout.Box(
                                        Modifier
                                            .width(2.dp)
                                            .height(14.dp)
                                            .background(
                                                when (row.side) {
                                                    0 -> LoyThemeColors.Primary
                                                    1 -> Tokens.BattleState.Negative
                                                    else -> LoyThemeColors.TextTertiary
                                                },
                                            ),
                                    )
                                    Spacer(Modifier.width(Tokens.Spacing.Chip))
                                    Text(
                                        text = row.text,
                                        fontSize = 12.sp,
                                        lineHeight = 18.sp,
                                        color = LoyThemeColors.TextPrimary,
                                    )
                                }
                            }
                        }
                    }
                    item { Spacer(Modifier.height(Tokens.Spacing.Xl)) }
                }
            }
        }
    }
}

/** 完整战报「行动/详细」切换 chip（ADR-388；默认行动视图）。 */
@Composable
private fun LogModeTab(label: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        text = label,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(if (selected) LoyThemeColors.Primary.copy(alpha = 0.12f) else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    )
}