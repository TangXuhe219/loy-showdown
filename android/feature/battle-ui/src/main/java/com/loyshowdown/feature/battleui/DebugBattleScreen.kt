package com.loyshowdown.feature.battleui

import com.loyshowdown.feature.battleui.DebugBattleViewModel.Phase
import android.widget.Toast
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BugReport
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.ui.components.PetAvatarKey
import com.loyshowdown.core.ui.components.PetAvatarRow
import com.loyshowdown.core.ui.components.ResonanceMagicIcon
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.battle.hpBarColor
import kotlinx.coroutines.delay

private val SuccessCheckGlyphSize = 40.sp // 展示字形：成功对勾符号

/**
 * 左右互搏页 —— 对齐 Flutter DebugBattlePage（本地互搏调试）。
 *
 * 实际实现效果（2026-08-22 重写）：从「选精灵 + AI 自动对战」改为
 * Flutter 同款阶段化流程：
 * - SETUP：队伍1/队伍2 从本地队伍列表载入 6 槽
 * - SELECT_STARTER：双方各从 6 只中选 1 只首发
 * - BATTLE：双栏手动操作面板（每栏选技能/换人），点「执行回合」结算一次
 * - FINISHED：胜负横幅 + 再来一局
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化取色）、L1-013（Rust Core）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DebugBattleScreen(
    navController: NavController,
    viewModel: DebugBattleViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current

    // Bug 上报弹窗状态（对齐 Flutter bugReportProvider：Idle→Submitting→Success/Error）。
    val bugReportUi by viewModel.bugReportUi.collectAsStateWithLifecycle()
    var bugDialogOpen by remember { mutableStateOf(false) }
    // P2-3：对局中点击「汇报 Bug」第一段提示（对齐 Flutter AlertDialog「已记录标记」，原为 Toast）。
    var showBugMarkedDialog by remember { mutableStateOf(false) }

    // 页面主内容滚动 state（供 BackToTopFab 判定显隐；仅新增 state，不改动既有重组结构）
    val scrollState = rememberScrollState()

    /**
     * Bug 上报两段式入口（对齐 Flutter _onBugReportClick）：
     * - 对局中点击 → 记录标记时间戳 + AlertDialog「已记录标记」（结束对局后才弹表单提交）；
     * - 对局结束（finished）点击 → reset 后重记一次（P2-9 只保留本次标记）并强制弹 BugReportDialog 提交。
     */
    fun onBugReportClick() {
        viewModel.recordBugClick()
        if (uiState.battleFinished) {
            viewModel.resetBugMarkers()
            viewModel.recordBugClick()
            bugDialogOpen = true
        } else {
            showBugMarkedDialog = true
        }
    }

    LaunchedEffect(Unit) {
        viewModel.initialize()
        // 战斗助手「本地推演」跳转：直接消费快照开局（Android 本地推演链路，非 Flutter DebugBattle 元素）
        viewModel.consumeAssistantLaunchIfPresent()
    }

    // 回放自动播放定时器（对齐 Flutter replay_controls 自动播放：按 replaySpeed 周期步进，到末尾自动停止）
    LaunchedEffect(uiState.isAutoReplaying, uiState.replaySpeed, uiState.replayIndex, uiState.replayMode) {
        if (uiState.isAutoReplaying && uiState.replayMode) {
            delay((1000.0 / uiState.replaySpeed).toLong())
            val s = viewModel.uiState.value
            if (s.isAutoReplaying && s.replayMode && s.replayIndex < s.snapshots.lastIndex) {
                viewModel.stepReplay(1)
            } else if (s.isAutoReplaying && s.replayMode) {
                viewModel.toggleAutoReplay()
            }
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_debug_battle" },
        topBar = {
            HarmonyTopBar(
                title = { Text("左右互搏", fontSize = Tokens.Text.TitleLargeSize, fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                // AppBar 动作区（对齐 Flutter debug_battle_page actions：导出调试信息 + 重置对局）。
                // 非 SETUP 阶段显示「导出」：复制调试信息到剪贴板（对齐 Flutter _exportToClipboard）。
                actions = {
                    if (uiState.phase != Phase.SETUP) {
                        IconButton(onClick = {
                            // P1-1：选择性导出——有选中结算行时仅导出选中内容，导出成功清空选中（对齐 Flutter _exportToClipboard）。
                            val export = viewModel.buildDebugExport()
                            clipboard.setText(AnnotatedString(export.text))
                            Toast.makeText(
                                context,
                                if (export.hadSelection) "已导出选中内容到剪贴板" else "已导出调试信息到剪贴板",
                                Toast.LENGTH_SHORT,
                            ).show()
                            if (export.hadSelection) viewModel.clearSettlementSelection()
                        }) {
                            // Badge 选中行数徽标（对齐 Flutter Badge isLabelVisible = 有选中行）。
                            BadgedBox(badge = {
                                if (uiState.selectedLineKeys.isNotEmpty()) {
                                    Badge(
                                        containerColor = LoyThemeColors.Error,
                                        contentColor = Color.White,
                                    ) {
                                        Text("${uiState.selectedLineKeys.size}", fontSize = Tokens.Text.TinySize)
                                    }
                                }
                            }) {
                                Icon(
                                    Icons.Default.ContentCopy,
                                    contentDescription = "导出调试信息",
                                    tint = LoyThemeColors.TextPrimary,
                                )
                            }
                        }
                        IconButton(onClick = { viewModel.resetBattle() }) {
                            Icon(
                                Icons.Default.Refresh,
                                contentDescription = "重置对局",
                                tint = LoyThemeColors.TextPrimary,
                            )
                        }
                        // Bug 上报入口（对齐 Flutter AppBar bug_report 图标 + 两段式点击：finished 才弹表单）。
                        IconButton(onClick = { onBugReportClick() }) {
                            Icon(
                                Icons.Default.BugReport,
                                contentDescription = "汇报 Bug",
                                tint = LoyThemeColors.TextPrimary,
                            )
                        }
                    }
                },
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(horizontal = Tokens.Spacing.Md),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            // 错误横幅（对齐 Flutter _buildErrorBanner：errorMessage 非空时顶部红色淡底展示）
            val screenError = uiState.error
            if (screenError != null) {
                ErrorBanner(message = screenError, onDismiss = { viewModel.clearError() })
            }
            when (uiState.phase) {
                Phase.SETUP -> SetupPhase(uiState, viewModel)
                Phase.SELECT_STARTER -> StarterPhase(uiState, viewModel)
                Phase.BATTLE -> BattlePhase(uiState, viewModel)
                Phase.FINISHED -> BattlePhase(uiState, viewModel)
            }
        }
    }
    // Bug 上报弹窗（根级渲染：BATTLE 中 finished 或 FINISHED 阶段点击 AppBar 汇报 Bug 后弹出）。
    // 关闭时复位状态机（Success/Error 后重开可再次提交）；提交回调由 ViewModel 发起真实 POST。
    if (bugDialogOpen) {
        BugReportDialog(
            ui = bugReportUi,
            onClose = {
                bugDialogOpen = false
                viewModel.resetBugReport()
            },
            onSubmit = { category, desc -> viewModel.submitBugReport(category, desc) },
        )
    }
    // P2-3：对局中第一段「已记录标记」提示（对齐 Flutter AlertDialog + 知道了）。
    if (showBugMarkedDialog) {
        AlertDialog(
            onDismissRequest = { showBugMarkedDialog = false },
            title = { Text("已记录标记") },
            text = { Text("请在结束对局后填写反馈信息，核实后本局分数不会变化") },
            confirmButton = {
                TextButton(onClick = { showBugMarkedDialog = false }) { Text("知道了") }
            },
        )
    }
}

/** 错误横幅（红色淡底 + 文案，对齐 Flutter _buildErrorBanner；error 为空时整体隐藏）。 */
@Composable
private fun ErrorBanner(message: String, onDismiss: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.ErrorBg)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Outlined.ErrorOutline,
            contentDescription = null,
            tint = LoyThemeColors.Error,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = message,
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.Error,
            modifier = Modifier.weight(1f),
        )
        // 关闭按钮：清除 error（对齐 Flutter 操作成功后 errorMessage 自动清空的语义）
        IconButton(onClick = onDismiss, modifier = Modifier.size(28.dp)) {
            Icon(
                Icons.Default.Close,
                contentDescription = "关闭",
                tint = LoyThemeColors.Error,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

// ── SETUP：选择两支队伍 ───────────────────────────────────────────────

@Composable
private fun SetupPhase(
    uiState: DebugBattleViewModel.UiState,
    viewModel: DebugBattleViewModel,
) {
    var pickSide by remember { mutableStateOf<Int?>(null) }
    // 阵容码输入（对齐 Flutter DebugBattleSetupPhase 阵容码输入区：双方文本框 + 导入按钮）
    var code0 by remember { mutableStateOf("") }
    var code1 by remember { mutableStateOf("") }
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current

    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        // 顶部不再放说明文案（对齐参考端 setup_phase.dart:63：页面直接进入队伍概览卡，
        // 原「选择对战双方队伍（本地已保存队伍）」属 Android 特有提示，2026-09-03 批次①删除）。
        TeamSetupCard(
            title = "队伍1",
            teamName = uiState.team1.teamName,
            pets = uiState.team1.pets,
            resonanceMagicItemId = uiState.team1.resonanceMagicItemId,
            onPick = { pickSide = 0 },
            onExport = {
                viewModel.exportLineupCode(0)?.let { code ->
                    clipboard.setText(AnnotatedString(code))
                    Toast.makeText(context, "队伍1阵容码已复制", Toast.LENGTH_SHORT).show()
                } ?: Toast.makeText(context, "队伍1为空，无法导出", Toast.LENGTH_SHORT).show()
            },
        )
        TeamSetupCard(
            title = "队伍2",
            teamName = uiState.team2.teamName,
            pets = uiState.team2.pets,
            resonanceMagicItemId = uiState.team2.resonanceMagicItemId,
            onPick = { pickSide = 1 },
            onExport = {
                viewModel.exportLineupCode(1)?.let { code ->
                    clipboard.setText(AnnotatedString(code))
                    Toast.makeText(context, "队伍2阵容码已复制", Toast.LENGTH_SHORT).show()
                } ?: Toast.makeText(context, "队伍2为空，无法导出", Toast.LENGTH_SHORT).show()
            },
        )

        // 阵容码导入（对齐 Flutter DebugBattleSetupPhase 阵容码输入区：双方文本框 + 导入按钮）
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(Tokens.Radius.Card),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(
                modifier = Modifier.padding(Tokens.Spacing.Md),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                Text("阵容码导入", fontWeight = FontWeight.Bold, fontSize = Tokens.Text.BodySecondarySize)
                OutlinedTextField(
                    value = code0,
                    onValueChange = { code0 = it },
                    placeholder = { Text("粘贴队伍1阵容码…", fontSize = Tokens.Text.CaptionSize) },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 2,
                    maxLines = 3,
                    textStyle = androidx.compose.ui.text.TextStyle(fontSize = Tokens.Text.CaptionSecondarySize),
                )
                OutlinedTextField(
                    value = code1,
                    onValueChange = { code1 = it },
                    placeholder = { Text("粘贴队伍2阵容码…", fontSize = Tokens.Text.CaptionSize) },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 2,
                    maxLines = 3,
                    textStyle = androidx.compose.ui.text.TextStyle(fontSize = Tokens.Text.CaptionSecondarySize),
                )
                OutlinedButton(
                    onClick = {
                        val ok0 = if (code0.isNotBlank()) viewModel.importLineupCode(0, code0) else true
                        val ok1 = if (code1.isNotBlank()) viewModel.importLineupCode(1, code1) else true
                        if (ok0 && ok1) Toast.makeText(context, "阵容码导入完成", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                ) {
                    Text("导入双方阵容码", fontSize = Tokens.Text.BodySecondarySize)
                }
            }
        }

        // 快速填充（上局阵容，对齐 Flutter DebugBattleSetupPhase 快速填充按钮）
        if (uiState.hasLastBattle) {
            OutlinedButton(
                onClick = {
                    // P1-3：未命中本地队伍时按参考端分支提示（Toast），不再静默跳过
                    viewModel.quickFill()?.let { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
                },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            ) {
                Text(
                    "快速填充（上局双方阵容${uiState.lastBattleTurns?.let { " · $it 回合" }.orEmpty()}）",
                    fontSize = Tokens.Text.BodySecondarySize,
                )
            }
        }

        // 主场方选择（对齐 Flutter home_side_idx 选择：回合末先结算特性与状态效果）
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(Tokens.Radius.Card),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                Text("主场方", fontWeight = FontWeight.Bold, fontSize = Tokens.Text.TitleSmallSize)
                Text(
                    "主场方在回合末先结算特性与状态效果",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    listOf(0 to "队伍1", 1 to "队伍2").forEach { (idx, label) ->
                        val selected = uiState.homeSideIdx == idx
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(Tokens.Radius.Md))
                                .background(
                                    if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f)
                                    else LoyThemeColors.SurfaceSecondary,
                                )
                                .then(
                                    if (selected) {
                                        Modifier.drawBorder(LoyThemeColors.Primary, Tokens.Radius.Md)
                                    } else {
                                        Modifier.drawBorder0_5(LoyThemeColors.Divider, Tokens.Radius.Md)
                                    },
                                )
                                .clickable { viewModel.setHomeSide(idx) }
                                .padding(vertical = Tokens.Spacing.Md),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                label,
                                fontSize = Tokens.Text.BodySecondarySize,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                            )
                        }
                    }
                }
            }
        }

        // 重演上局（对齐 Flutter onReplayLastBattle：直接进入首发选择；有历史快照则进只读回放）
        if (uiState.hasLastBattle) {
            OutlinedButton(
                onClick = { viewModel.replayLast() },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            ) {
                Text(
                    "重演上局${uiState.lastBattleTurns?.let { "（$it 回合）" }.orEmpty()}",
                    fontSize = Tokens.Text.BodySecondarySize,
                )
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Button(
            onClick = { viewModel.goToStarter() },
            enabled = uiState.team1.pets.isNotEmpty() && uiState.team2.pets.isNotEmpty(),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
        ) {
            Text("选择首发", fontSize = Tokens.Text.TitleMediumSize, fontWeight = FontWeight.SemiBold)
        }
    }

    pickSide?.let { side ->
        TeamPickDialog(
            teams = uiState.savedTeams,
            onPick = { team ->
                viewModel.loadTeam(side, team)
                pickSide = null
            },
            onDismiss = { pickSide = null },
        )
    }
}

@Composable
private fun TeamSetupCard(
    title: String,
    teamName: String,
    pets: List<DebugBattleViewModel.SidePet>,
    resonanceMagicItemId: Int?,
    onPick: () -> Unit,
    onExport: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            // P1-23：顶部行 = 阵容标签 + 队伍名（左侧）+ 共鸣魔法图标 48（右侧，
            // 对齐参考端 setup_phase.dart:185-216 概览侧结构）。
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(title, fontWeight = FontWeight.Bold, fontSize = Tokens.Text.BodySecondarySize)
                    if (teamName.isNotBlank()) {
                        Text(
                            text = teamName,
                            color = LoyThemeColors.TextSecondary,
                            fontSize = Tokens.Text.CaptionSize,
                            maxLines = 1,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                        )
                    }
                }
                ResonanceMagicIcon(
                    magic = ResonanceMagics.byItemId(resonanceMagicItemId),
                    size = 48.dp,
                )
            }
            // P1-23：6 槽精灵头像行（slotSize 32 / spacing 2，对齐参考端 PetAvatarRow
            // slotSize:32 spacing:2 wrap:true；组件内部自动补空槽到 6 格，空槽爪子占位）。
            if (pets.isEmpty()) {
                Text("未选择", color = LoyThemeColors.TextTertiary, fontSize = Tokens.Text.BodySecondarySize)
            } else {
                PetAvatarRow(
                    members = pets.mapNotNull { sp -> PetAvatarKey.fromPetForm(sp.pet) },
                    slotSize = 32.dp,
                    spacing = 2.dp,
                    wrap = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // 导出阵容码（对齐 Flutter exportLineupCode：复制到剪贴板）
                OutlinedButton(
                    onClick = onExport,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                ) {
                    Text("导出", fontSize = Tokens.Text.CaptionSize)
                }
                // 仅「选队伍」（对齐 Flutter：无图鉴示例入口）
                OutlinedButton(
                    onClick = onPick,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                ) {
                    Text("选队伍", fontSize = Tokens.Text.CaptionSize)
                }
            }
        }
    }
}

@Composable
private fun TeamPickDialog(
    teams: List<Team>,
    onPick: (Team) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择队伍") },
        text = {
            if (teams.isEmpty()) {
                Text("暂无已保存队伍", color = LoyThemeColors.TextSecondary)
            } else {
                // B3-2：队伍多时弹窗内容可滚动（原普通 Column，底部队伍不可达）。
                Column(
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier
                        .heightIn(max = 360.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    teams.forEach { team ->
                        val filled = team.slots.count { it.petFormId != null }
                        TextButton(
                            onClick = { onPick(team) },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("${team.name}（${filled}/6）", color = LoyThemeColors.Primary)
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

// ── SELECT_STARTER：双方选首发 ─────────────────────────────────────────

@Composable
private fun StarterPhase(
    uiState: DebugBattleViewModel.UiState,
    viewModel: DebugBattleViewModel,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        // 两侧标题对齐参考端 starter_phase.dart:45/54（「队伍1首发精灵/队伍2首发精灵」）；
        // 原顶部「为双方各选 1 只首发精灵」说明属 Android 特有提示，2026-09-03 批次①删除。
        StarterSideCard(
            title = "队伍1首发精灵",
            pets = uiState.team1.pets,
            selectedIndex = uiState.team1.currentIndex,
            onSelect = { viewModel.setStarter(0, it) },
        )
        StarterSideCard(
            title = "队伍2首发精灵",
            pets = uiState.team2.pets,
            selectedIndex = uiState.team2.currentIndex,
            onSelect = { viewModel.setStarter(1, it) },
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Button(
            onClick = { viewModel.startBattle() },
            enabled = viewModel.canStart(),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
        ) {
            Text("确认首发，开始对战", fontSize = Tokens.Text.TitleMediumSize, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun StarterSideCard(
    title: String,
    pets: List<DebugBattleViewModel.SidePet>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            Text(title, fontWeight = FontWeight.Bold)
            // P2-14：移除 Android 附加的队伍名小字副标题（参考端 StarterSideCard 无此元素）。
            if (pets.isEmpty()) {
                Text("无精灵", color = LoyThemeColors.TextTertiary, fontSize = Tokens.Text.BodySecondarySize)
            }
            pets.forEachIndexed { index, sp ->
                val selected = index == selectedIndex
                Surface(
                    onClick = { onSelect(index) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(Tokens.Radius.Sm),
                    color = if (selected) LoyThemeColors.PrimarySoft else Color.Transparent,
                    border = if (selected) {
                        androidx.compose.foundation.BorderStroke(2.dp, LoyThemeColors.Primary)
                    } else {
                        androidx.compose.foundation.BorderStroke(1.dp, LoyThemeColors.Divider)
                    },
                ) {
                    // P1-24：首发卡信息对齐参考端 starter_phase.dart:96-166
                    // （宠物名 + TypeIcon 属性 + HP/速度 + 特性名 三行结构）。
                    Column(
                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = if (selected) "● ${sp.pet.petName}（首发）" else sp.pet.petName,
                                fontSize = Tokens.Text.BodySecondarySize,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                                maxLines = 1,
                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                // B3-2：名字占满剩余宽度（原无 weight，长名把属性图标挤到不可见）。
                                modifier = Modifier.weight(1f),
                            )
                            sp.pet.primaryType.takeIf { it.isNotBlank() }?.let { type ->
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                TypeIcon(
                                    type = type.lowercase(),
                                    zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
                                    size = 14.dp,
                                )
                            }
                        }
                        // HP/速度（种族值，与参考端 PetSpec.maxHp/speed 展示口径一致；P1-14 展开在开局后）。
                        Text(
                            text = "HP:${sp.pet.hp} 速:${sp.pet.speed}",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                        val trait = sp.pet.traitName
                        if (!trait.isNullOrBlank()) {
                            Text(
                                text = trait,
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = LoyThemeColors.TextSecondary,
                                maxLines = 1,
                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
    }
}

// ── BATTLE：双栏手动操作（对齐 Flutter debug_battle_action_panel：技能/换人/共鸣 三态） ──

@Composable
private fun BattlePhase(
    uiState: DebugBattleViewModel.UiState,
    viewModel: DebugBattleViewModel,
) {
    // P2-6：六维折叠状态收敛 ViewModel（默认展开 + SharedPreferences 持久化，对齐 Flutter prefs）。
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        // 回放模式横幅（对齐 Flutter debug_battle_replay_controls：退出回放后继续对战）
        if (uiState.replayMode) {
            ReplayBanner(onExit = { viewModel.exitReplay() })
        }
        // 回放控制条（对齐 Flutter replay_controls：上一步/播放暂停/下一步 + 速度 + 进度条）
        if (uiState.replayMode) {
            ReplayBar(
                currentStep = uiState.replayIndex,
                totalSteps = maxOf(0, uiState.snapshots.lastIndex),
                canBackward = uiState.replayIndex > 0,
                canForward = uiState.replayIndex < uiState.snapshots.lastIndex,
                isAutoReplaying = uiState.isAutoReplaying,
                speed = uiState.replaySpeed,
                onStepBackward = { viewModel.stepReplay(-1) },
                onStepForward = { viewModel.stepReplay(1) },
                onToggleAuto = { viewModel.toggleAutoReplay() },
                onJumpToStep = { viewModel.jumpReplay(it) },
                onSetSpeed = { viewModel.setReplaySpeed(it) },
            )
        }
        // 共鸣魔法后暂停横幅（对齐 Flutter _buildPauseBanner 第二文案：共鸣确认后
        // 引擎 2.1 共鸣效果生效处暂停，提示玩家在技能区重选技能后点「执行回合」恢复）。
        if (!uiState.replayMode && uiState.resonancePause) {
            // B3：横幅按真值分叉——此前无条件写「首领化已完成」，进化失败也谎报成功。
            PauseHintBanner(
                text = if (uiState.leaderTransformed) {
                    "首领化已完成。请在下方技能选择区选择本回合要使用的技能，然后点击「执行回合」继续。"
                } else {
                    "共鸣魔法已生效（愿力冲击替换首技能）。请在下方技能选择区选择本回合要使用的技能，然后点击「执行回合」继续。"
                },
            )
        }
        // 夺目技能重选暂停横幅（P2-5 · 对齐 Flutter isAwaitingSkillReselection 文案：
        // 首领化授予额外技能后，在下方技能选择区重选本回合技能并点「执行回合」继续；
        // 原「重新选择技能」模态弹窗已移除）。
        val reselect0 = uiState.team1.pendingSkillReselect != null
        val reselect1 = uiState.team2.pendingSkillReselect != null
        if (!uiState.replayMode && (reselect0 || reselect1)) {
            PauseHintBanner(
                text = "首领化触发「夺目」，已获得额外技能。请在下方技能选择区选择本回合要使用的技能" +
                    "（含新获得的额外技能），然后点击「执行回合」继续。",
            )
        }
        // 对局结束横幅（P2-4 · 对齐 Flutter _buildFinishedBanner：finished 复用本对战 UI，
        // 绿底「对局结束！胜者: 方N」，不再单独成屏）。
        if (!uiState.replayMode && uiState.battleFinished) {
            FinishedBanner(winner = uiState.winner)
        }
        // 回合信息行（对齐 Flutter _buildTurnInfo：回合数 + 天气(持续回合) + 主场徽章 + 双方命格）。
        TurnInfoRow(
            turnCount = uiState.turnCount,
            lives0 = uiState.team1.lives,
            lives1 = uiState.team2.lives,
            weather = uiState.weather,
            weatherTurns = uiState.weatherTurns,
            homeSideIdx = uiState.homeSideIdx,
            replayMode = uiState.replayMode,
        )
        // 六维数值对比（可折叠；P2-6：默认展开 + 跨会话持久化，状态收敛 ViewModel）
        StatsCompareCard(
            team1 = uiState.team1,
            team2 = uiState.team2,
            collapsed = uiState.statsCollapsed,
            onToggle = { viewModel.toggleStatsCollapsed() },
        )
        // 效果总览（P0-2 · 对齐 Flutter DebugBattleEffectsSummary：双方印记 + 当前精灵
        // Buff/Debuff/技能覆写/先手/一次性修正/萌化/状态效果 标签聚合，空态「无效果」）。
        EffectsSummaryCard(team1 = uiState.team1, team2 = uiState.team2)
        // P2-4：对局结束（finished）/ 回放模式时不渲染操作面板与「执行回合」按钮
        //（对齐 Flutter：ActionPanel 仅非 finished 且非回放时展示）。
        if (!uiState.battleFinished && !uiState.replayMode) {
            // B3-2：窄屏（<600dp）纵向堆叠双方操作面板——360dp 手机下 50/50 双栏每栏仅
            // ~148dp，技能名/状态 chip/操作 chip 全部被挤压截断。
            val panel1: @Composable (Modifier) -> Unit = { mod ->
                BattleSidePanel(
                    modifier = mod,
                    title = "队伍1",
                    sideState = uiState.team1,
                    canUseResonance = viewModel.canUseResonance(uiState.team1),
                    loading = uiState.loading,
                    replayMode = uiState.replayMode,
                    onSelectSkill = { viewModel.selectSkill(0, it) },
                    onSelectSwitch = { viewModel.selectSwitch(0, it) },
                    onToggleResonance = { viewModel.toggleResonance(0, it) },
                    onSelectSkillChoice = { viewModel.selectSkillChoice(0, it) },
                    onCompleteForcedSwitch = { viewModel.completeForcedSwitch(0, it) },
                    onChooseEvolution = { viewModel.chooseEvolution(0, it) },
                )
            }
            val panel2: @Composable (Modifier) -> Unit = { mod ->
                BattleSidePanel(
                    modifier = mod,
                    title = "队伍2",
                    sideState = uiState.team2,
                    canUseResonance = viewModel.canUseResonance(uiState.team2),
                    loading = uiState.loading,
                    replayMode = uiState.replayMode,
                    onSelectSkill = { viewModel.selectSkill(1, it) },
                    onSelectSwitch = { viewModel.selectSwitch(1, it) },
                    onToggleResonance = { viewModel.toggleResonance(1, it) },
                    onSelectSkillChoice = { viewModel.selectSkillChoice(1, it) },
                    onCompleteForcedSwitch = { viewModel.completeForcedSwitch(1, it) },
                    onChooseEvolution = { viewModel.chooseEvolution(1, it) },
                )
            }
            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val stacked = maxWidth < 600.dp
                if (stacked) {
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        panel1(Modifier.fillMaxWidth())
                        panel2(Modifier.fillMaxWidth())
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        panel1(Modifier.weight(1f))
                        panel2(Modifier.weight(1f))
                    }
                }
            }
            // 强制换人 / 进化方向暂停（choice=null）时禁用「执行回合」：Rust 收到普通动作
            // 不推进（空转），须先经各自弹窗提交恢复指令；夺目技能重选（P2-5）改走
            // 「技能区续选 + 执行回合」提交 rechoose_skill，故不在此禁用列表。
            val anyPending = uiState.team1.pendingSwitch != null || uiState.team1.pendingEvolution != null ||
                uiState.team2.pendingSwitch != null || uiState.team2.pendingEvolution != null
            Button(
                onClick = { viewModel.executeTurn() },
                enabled = !uiState.loading && !anyPending,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            ) {
                Text(
                    when {
                        uiState.loading -> "回合结算中…"
                        else -> "执行回合"
                    },
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
        // 底部操作：进入回放（Bug 上报入口已提升至 AppBar，对齐 Flutter page actions）。
        // 2026-09-03 收敛：参考端 DebugBattle（左右互搏）为纯手动双方、无任何 AI；
        // 原「AI 军师（队伍1）」（移植自 Web）已下线对齐 Flutter（用户裁断 10.6「不多不少」）。
        OutlinedButton(
            onClick = { viewModel.enterReplay() },
            enabled = uiState.snapshots.size > 1,
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
        ) {
            Text("回放", fontSize = Tokens.Text.BodySecondarySize)
        }
        // ── 回合报告（P0-1 结构化渲染，对齐 Flutter debug_battle_turn_report_panel：
        //    标题「回合 N」+ 副标题「事件 X 条 | 日志 Y 条」分开计数，默认展开第一组）──
        TurnReportCard(
            reports = uiState.turnReports,
            fallbackLogs = uiState.logLines,
            // P1-1 结算行多选：非回放才可长按选择；选中态/选择模式收敛 ViewModel（导出/重置联动）。
            selectable = !uiState.replayMode,
            selectMode = uiState.lineSelectMode,
            selectedKeys = uiState.selectedLineKeys,
            onLineLongPress = viewModel::onSettlementLineLongPress,
            onLineTap = viewModel::onSettlementLineTap,
        )
    }
}

/** 暂停提示横幅（对齐 Flutter _buildPauseBanner：警告底色 + auto_awesome 图标 + 文案）。 */
@Composable
private fun PauseHintBanner(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.Warning.copy(alpha = 0.12f))
            .then(Modifier.drawBorder0_5(LoyThemeColors.Warning.copy(alpha = 0.4f), Tokens.Radius.Md))
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("✦", fontSize = Tokens.Text.TitleLargeSize, color = LoyThemeColors.Warning)
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = text,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.Warning.copy(alpha = 0.9f),
            modifier = Modifier.weight(1f),
        )
    }
}

/** 对局结束横幅（P2-4 · 对齐 Flutter _buildFinishedBanner：绿底文案「对局结束！胜者: 方N」）。 */
@Composable
private fun FinishedBanner(winner: Int?) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.Success.copy(alpha = 0.1f))
            .padding(vertical = Tokens.Spacing.Md),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = if (winner != null) "对局结束！胜者: 方$winner" else "对局结束！未判定",
            fontSize = Tokens.Text.TitleMediumSize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Success,
        )
    }
}

/** 回放模式横幅（对齐 Flutter debug_battle_replay_controls）。 */
@Composable
private fun ReplayBanner(onExit: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.Primary.copy(alpha = 0.08f))
            .then(Modifier.drawBorder0_5(LoyThemeColors.Primary.copy(alpha = 0.5f), Tokens.Radius.Md))
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("●", fontSize = Tokens.Text.BodySize)
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = "回放模式 · 当前查看本局已进行的操作，退出后可继续对战",
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.Primary,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = onExit) {
            Text("退出回放", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Primary)
        }
    }
}

/** 回放控制条（对齐 Flutter replay_controls：上一步/播放暂停/下一步 + 速度 0.5x/1x/2x + 进度条）。 */
@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun ReplayBar(
    currentStep: Int,
    totalSteps: Int,
    canBackward: Boolean,
    canForward: Boolean,
    isAutoReplaying: Boolean,
    speed: Double,
    onStepBackward: () -> Unit,
    onStepForward: () -> Unit,
    onToggleAuto: () -> Unit,
    onJumpToStep: (Int) -> Unit,
    onSetSpeed: (Double) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        // B3-2：换行流式布局（窄屏下三按钮 + 三速度档挤压溢出）。
        FlowRow(
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            ReplayBtn(label = "⏮ 上一步", enabled = canBackward, onClick = onStepBackward)
            ReplayBtn(label = if (isAutoReplaying) "⏸ 暂停" else "▶ 完整回放", enabled = isAutoReplaying || canForward, primary = true, onClick = onToggleAuto)
            ReplayBtn(label = "⏭ 下一步", enabled = canForward, onClick = onStepForward)
            Spacer(Modifier.weight(1f))
            listOf(0.5, 1.0, 2.0).forEach { s ->
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(if (kotlin.math.abs(s - speed) < 0.01) LoyThemeColors.Primary else Color.Transparent)
                        .clickable { onSetSpeed(s) }
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = "${s}x",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = if (kotlin.math.abs(s - speed) < 0.01) Color.White else LoyThemeColors.TextSecondary,
                        fontWeight = if (kotlin.math.abs(s - speed) < 0.01) FontWeight.SemiBold else FontWeight.Normal,
                    )
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Slider(
                value = currentStep.toFloat(),
                onValueChange = { onJumpToStep(it.toInt()) },
                valueRange = 0f..maxOf(1f, totalSteps.toFloat()),
                enabled = totalSteps > 0,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = "$currentStep/$totalSteps",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

@Composable
private fun ReplayBtn(label: String, enabled: Boolean, primary: Boolean = false, onClick: () -> Unit) {
    Text(
        text = label,
        fontSize = Tokens.Text.LabelMediumSize,
        fontWeight = if (primary && enabled) FontWeight.SemiBold else FontWeight.Normal,
        color = when {
            !enabled -> LoyThemeColors.TextTertiary
            primary -> LoyThemeColors.Primary
            else -> LoyThemeColors.TextPrimary
        },
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(
                if (primary && enabled) LoyThemeColors.Primary.copy(alpha = 0.1f)
                else Color.Transparent,
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
    )
}

/** 六维数值对比（可折叠，对齐 Flutter debug_battle_page _buildStatsComparison：6 行数值对比）。 */
@Composable
private fun StatsCompareCard(
    team1: DebugBattleViewModel.SideState,
    team2: DebugBattleViewModel.SideState,
    collapsed: Boolean,
    onToggle: () -> Unit,
) {
    val stats1 = team1.pets.getOrNull(team1.currentIndex)?.stats
    val stats2 = team2.pets.getOrNull(team2.currentIndex)?.stats
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onToggle),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("六维数值", fontWeight = FontWeight.Bold, fontSize = Tokens.Text.BodySecondarySize, modifier = Modifier.weight(1f))
                Text(if (collapsed) "展开 ▾" else "收起 ▴", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
            }
            if (!collapsed && stats1 != null && stats2 != null) {
                val pet1 = team1.pets.getOrNull(team1.currentIndex)
                val pet2 = team2.pets.getOrNull(team2.currentIndex)
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 表头（对齐 Flutter：队伍1 品牌蓝 / 属性中列 / 队伍2 错误红）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        Text("队伍1", fontSize = Tokens.Text.CaptionSecondarySize, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.Primary)
                    }
                    Box(Modifier.width(36.dp), contentAlignment = Alignment.Center) {
                        Text("属性", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
                    }
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        Text("队伍2", fontSize = Tokens.Text.CaptionSecondarySize, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.Error)
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Box(Modifier.fillMaxWidth().height(1.dp).background(LoyThemeColors.Divider))
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                // P1-3：6 行对齐 Flutter statDefs——HP 行显示 current/max，其余显示面板数值；
                // 高值一方加粗着色（队伍1 Primary / 队伍2 Error），平手常规色。
                StatCompareRow(
                    label = "HP",
                    v0Text = "${pet1?.currentHp ?: stats1.hp}/${stats1.hp}",
                    v1Text = "${pet2?.currentHp ?: stats2.hp}/${stats2.hp}",
                    v0 = stats1.hp, v1 = stats2.hp,
                )
                StatCompareRow("物攻", "${stats1.attack}", "${stats2.attack}", stats1.attack, stats2.attack)
                StatCompareRow("魔攻", "${stats1.magicAttack}", "${stats2.magicAttack}", stats1.magicAttack, stats2.magicAttack)
                StatCompareRow("物防", "${stats1.defense}", "${stats2.defense}", stats1.defense, stats2.defense)
                StatCompareRow("魔防", "${stats1.magicDefense}", "${stats2.magicDefense}", stats1.magicDefense, stats2.magicDefense)
                StatCompareRow("速度", "${stats1.speed}", "${stats2.speed}", stats1.speed, stats2.speed)
            }
        }
    }
}

/** 六维单行（对齐 Flutter _buildStatRow：左队伍1值 / 中 label / 右队伍2值；高值方 w700+着色）。 */
@Composable
private fun StatCompareRow(
    label: String,
    v0Text: String,
    v1Text: String,
    v0: Int,
    v1: Int,
) {
    val higher0 = v0 > v1
    val higher1 = v1 > v0
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Text(
                text = v0Text,
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = if (higher0) FontWeight.Bold else FontWeight.Normal,
                color = if (higher0) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                maxLines = 1,
            )
        }
        Box(Modifier.width(36.dp), contentAlignment = Alignment.Center) {
            Text(
                text = label,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Text(
                text = v1Text,
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = if (higher1) FontWeight.Bold else FontWeight.Normal,
                color = if (higher1) LoyThemeColors.Error else LoyThemeColors.TextSecondary,
                maxLines = 1,
            )
        }
    }
}

/**
 * Bug 上报弹窗（对齐 Flutter BugReportDialog：7 类分类 + 描述必填 + 真实网络提交）。
 *
 * 状态驱动：Idle → 表单可提交；Submitting → 禁用 + 进度；Success → 成功内容；
 * Error → 表单 + 错误文案（可重试）。提交中禁止关闭（对齐 PopScope canPop=false）。
 */
@Composable
private fun BugReportDialog(
    ui: DebugBattleViewModel.BugReportUi,
    onClose: () -> Unit,
    onSubmit: (category: String, description: String) -> Unit,
) {
    val submitting = ui is DebugBattleViewModel.BugReportUi.Submitting
    // P1-1：7 类分类对齐参考端 BugReportCategory（key = 服务端 apiValue，
    // label = 参考端中文显示名；提交传 key，勿用中文）。默认 skillEffect。
    val categories = listOf(
        "skill_effect" to "技能效果异常",
        "damage_calculation" to "伤害计算错误",
        "status_effect" to "状态效果异常",
        "trait_trigger" to "特性触发异常",
        "combo_transmission" to "连击/传动异常",
        "defense_response" to "防御/应对异常",
        "other" to "其他",
    )
    var category by remember { mutableStateOf(categories.first().first) }
    var desc by remember { mutableStateOf("") }
    val canSubmit = !submitting && desc.trim().isNotEmpty()

    AlertDialog(
        onDismissRequest = { if (!submitting) onClose() },
        title = { Text("汇报 Bug") },
        text = {
            when (ui) {
                is DebugBattleViewModel.BugReportUi.Success -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    Text("✓", fontSize = SuccessCheckGlyphSize, color = LoyThemeColors.Success)
                    Text(
                        ui.message,
                        fontSize = Tokens.Text.BodySmallSize,
                        color = LoyThemeColors.TextPrimary,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    )
                }
                is DebugBattleViewModel.BugReportUi.Error -> Column(
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    // 错误横幅（提交失败可重试）。
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Md))
                            .background(LoyThemeColors.ErrorBg)
                            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Outlined.ErrorOutline,
                            contentDescription = null,
                            tint = LoyThemeColors.Error,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = ui.message,
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.Error,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    BugForm(categories, category, onCategoryChange = { category = it }, desc, onDescChange = { desc = it }, enabled = true)
                }
                else -> BugForm(categories, category, onCategoryChange = { category = it }, desc, onDescChange = { desc = it }, enabled = !submitting)
            }
        },
        confirmButton = {
            when (ui) {
                is DebugBattleViewModel.BugReportUi.Success -> TextButton(onClick = onClose) { Text("关闭") }
                is DebugBattleViewModel.BugReportUi.Error -> TextButton(
                    onClick = { onSubmit(category, desc.trim()) },
                    enabled = canSubmit,
                ) { Text("重试") }
                else -> if (submitting) {
                    Text("提交中…", fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextTertiary)
                } else {
                    TextButton(
                        onClick = { onSubmit(category, desc.trim()) },
                        enabled = canSubmit,
                    ) { Text("提交") }
                }
            }
        },
        dismissButton = {
            if (!submitting && ui !is DebugBattleViewModel.BugReportUi.Success) {
                TextButton(onClick = onClose) { Text("取消") }
            }
        },
    )
}

/** Bug 表单内容（分类 chips + 描述输入）。 */
@Composable
private fun BugForm(
    categories: List<Pair<String, String>>,
    category: String,
    onCategoryChange: (String) -> Unit,
    desc: String,
    onDescChange: (String) -> Unit,
    enabled: Boolean,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        Text("场景分类", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
        // 分类 chips（横滑；P1-1：显示参考端中文 label，选中/提交用服务端 apiValue key）
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            categories.forEach { (key, label) ->
                val selected = category == key
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Pill))
                        .background(if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f) else LoyThemeColors.SurfaceSecondary)
                        .then(if (selected) Modifier.drawBorder(LoyThemeColors.Primary, Tokens.Radius.Pill) else Modifier.drawBorder0_5(LoyThemeColors.Divider, Tokens.Radius.Pill))
                        .clickable(enabled = enabled) { onCategoryChange(key) }
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                ) {
                    Text(
                        label,
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    )
                }
            }
        }
        Text("问题描述", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
        OutlinedTextField(
            value = desc,
            onValueChange = onDescChange,
            enabled = enabled,
            placeholder = { Text("请描述遇到的问题…", fontSize = Tokens.Text.BodySecondarySize) },
            modifier = Modifier.fillMaxWidth(),
            minLines = 3,
            maxLines = 5,
            textStyle = androidx.compose.ui.text.TextStyle(fontSize = Tokens.Text.BodySecondarySize),
        )
    }
}

/**
 * 回合信息行（对齐 Flutter _buildTurnInfo：回合数 + 天气 + 主场徽章 + 双方命格）。
 *
 * 天气（含持续回合）与主场徽章已由 Rust FFI state_to_json 输出（2026-08-24 补全）；
 * 命格 lives 由 syncSideState 同步，展示「队伍1命格:N | 队伍2命格:N」。
 */
@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun TurnInfoRow(
    turnCount: Int,
    lives0: Int,
    lives1: Int,
    weather: String?,
    weatherTurns: Int,
    homeSideIdx: Int?,
    replayMode: Boolean = false,
) {
    // B3-2：换行流式布局（回合号 + 双方命格 + 天气 + 主场徽章窄屏溢出）。
    FlowRow(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        horizontalArrangement = Arrangement.Center,
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = if (replayMode) "回放 · 第 $turnCount 回合" else "第 $turnCount 回合",
            fontWeight = FontWeight.SemiBold,
            fontSize = Tokens.Text.TitleSmallSize,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Lg))
        Text(
            text = "队伍1命格:$lives0 | 队伍2命格:$lives1",
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        // 天气徽章（数据源 Rust weather/weather_turns；none = 无天气不展示）。
        weather?.takeIf { it != "none" }?.let { w ->
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
            ) {
                Text(
                    text = "$w${if (weatherTurns > 0) "·$weatherTurns" else ""}",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.Primary,
                )
            }
        }
        // 主场徽章（数据源 Rust home_side_idx）。
        homeSideIdx?.let { home ->
            if (home in 0..1) {
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Pill))
                        .background(LoyThemeColors.Warning.copy(alpha = 0.12f))
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                ) {
                    Text(
                        text = if (home == 0) "主场·队伍1" else "主场·队伍2",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.Warning,
                    )
                }
            }
        }
    }
}

/**
 * 回合报告卡（P0-1 · 对齐 Flutter debug_battle_turn_report_panel）：
 * 每回合一个折叠项，标题「回合 N」+ 副标题「事件 X 条 | 日志 Y 条」分开计数；
 * 展开渲染结构化事件行（按 kind 着色、异常标红、缩进），末尾折叠原文日志。
 * [fallbackLogs]：引擎 events 缺失（旧 .so）时按日志文本兜底切组展示，保证可用性。
 *
 * P1-1 结算行多选：非回放（[selectable]）时每行可长按进入选择模式，选择模式下点击多选/取消；
 * 行 key = 回合{turn}:{rowIndex}（rowIndex 覆盖 事件行 → 引擎日志行 → 状态变化行 的平铺序号，
 * 与 ViewModel 导出解析同源，保证「复制内容 = 选中行展示内容」）。
 */
@Composable
private fun TurnReportCard(
    reports: List<DebugBattleViewModel.TurnReportUi>,
    fallbackLogs: List<String>,
    selectable: Boolean,
    selectMode: Boolean,
    selectedKeys: Set<String>,
    onLineLongPress: (String) -> Unit,
    onLineTap: (String) -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = LoyThemeColors.SurfaceSecondary),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            // P2-14：参考端回合报告面板无卡片标题，移除 Android 特有「对局日志」头。
            // 兜底：无结构化报告（旧版引擎无 events）时退回文本分组展示。
            if (reports.isEmpty()) {
                val fallbackGroups = groupLogByTurn(fallbackLogs)
                if (fallbackGroups.isEmpty()) {
                    Text("暂无日志", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
                } else {
                    FallbackTurnList(groups = fallbackGroups)
                }
                return@Column
            }
            var expandedTurns by remember { mutableStateOf(setOf(0)) }
            reports.forEachIndexed { groupIdx, report ->
                val expanded = groupIdx in expandedTurns
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            expandedTurns = if (expanded) expandedTurns - groupIdx else expandedTurns + groupIdx
                        }
                        .padding(vertical = Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "回合 ${report.turn}",
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        // 事件/日志分开计数（对齐 Flutter「事件 X 条 | 日志 Y 条」）。
                        text = "事件 ${report.eventLines.size} 条 | 日志 ${report.logLines.size} 条",
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(if (expanded) "▾" else "▸", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
                }
                if (expanded) {
                    // 平铺行序号（与 ViewModel turnDisplayRowTexts 展开顺序一致：
                    // 事件行 → 引擎日志行 → 状态变化行），用于生成/回解析行 key。
                    var rowIdx = 0
                    // 结构化事件行：阶段头/事件/警告按 kind 着色，事件缩进 1 级。
                    report.eventLines.forEach { line ->
                        val key = settlementLineKey(report.turn, rowIdx++)
                        SettlementEventRow(
                            line = line,
                            lineKey = key,
                            selectable = selectable,
                            selectMode = selectMode,
                            isSelected = key in selectedKeys,
                            onLineLongPress = onLineLongPress,
                            onLineTap = onLineTap,
                        )
                    }
                    // 原文日志（折叠于事件行后，调试参考；对齐 Flutter 报告尾部引擎日志）。
                    if (report.logLines.isNotEmpty()) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = "── 引擎日志 ──",
                            fontSize = Tokens.Text.TinySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                        report.logLines.forEach { log ->
                            val key = settlementLineKey(report.turn, rowIdx++)
                            SettlementSelectableRow(
                                lineKey = key,
                                selectable = selectable,
                                selectMode = selectMode,
                                isSelected = key in selectedKeys,
                                text = log,
                                indentDp = 8.dp,
                                fontSize = Tokens.Text.TinySize,
                                color = logLineColor(log),
                                fontFamily = FontFamily.Monospace,
                                onLineLongPress = onLineLongPress,
                                onLineTap = onLineTap,
                            )
                        }
                    }
                    // 回合前后快照 diff（── 状态变化 ──，对齐 Flutter 报告尾部 snapshot diff 段）。
                    if (report.snapshotLines.isNotEmpty()) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        report.snapshotLines.forEach { line ->
                            val key = settlementLineKey(report.turn, rowIdx++)
                            SettlementEventRow(
                                line = line,
                                lineKey = key,
                                selectable = selectable,
                                selectMode = selectMode,
                                isSelected = key in selectedKeys,
                                onLineLongPress = onLineLongPress,
                                onLineTap = onLineTap,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** P1-1：结算行 key（"回合{turn}:{rowIndex}"，与 Flutter debug_battle_page 行 key 格式一致）。 */
private fun settlementLineKey(turn: Int, rowIndex: Int): String = "回合$turn:$rowIndex"

/** 事件行渲染（kind → 颜色；警告行标红 + ⚠️）；P1-1 起支持长按进入选择模式。 */
@Composable
private fun SettlementEventRow(
    line: DebugBattleViewModel.ReportEventLineUi,
    lineKey: String,
    selectable: Boolean,
    selectMode: Boolean,
    isSelected: Boolean,
    onLineLongPress: (String) -> Unit,
    onLineTap: (String) -> Unit,
) {
    val color = when (line.kind) {
        "phase" -> LoyThemeColors.Primary
        "damage" -> if (line.isWarning) LoyThemeColors.Error else Color(0xFFE65100)
        "faint" -> LoyThemeColors.Error
        "revive" -> Color(0xFF2E7D32)
        "resonance" -> Color(0xFF9C27B0)
        "transform" -> Color(0xFF7B1FA2)
        "trait" -> Color(0xFF1565C0)
        "weather" -> Color(0xFF00838F)
        "skill" -> Color(0xFF2E7D32)
        "snapshot" -> LoyThemeColors.TextSecondary
        else -> LoyThemeColors.TextSecondary
    }
    SettlementSelectableRow(
        lineKey = lineKey,
        selectable = selectable,
        selectMode = selectMode,
        isSelected = isSelected,
        text = if (line.isWarning) "⚠️ ${line.text}" else line.text,
        indentDp = (8 + line.indent * 8).dp,
        fontSize = if (line.kind == "phase") 11.sp else 10.sp,
        fontWeight = if (line.kind == "phase") FontWeight.SemiBold else FontWeight.Normal,
        color = color,
        onLineLongPress = onLineLongPress,
        onLineTap = onLineTap,
    )
}

/**
 * P1-1 结算行（对齐 Flutter _FormattedLineWidget）：
 * 长按进入选择模式并选中；选择模式下行首显示 radio 指示（● 选中 / ○ 未选），点击多选/取消；
 * 选中行品牌色 0.08 淡底高亮。未选中/非选择模式下纯文本行（点击无副作用，对齐参考端 onTap=null）。
 */
@Composable
@OptIn(ExperimentalFoundationApi::class) // combinedClickable 实验性 API（2026-09-03 补）
private fun SettlementSelectableRow(
    lineKey: String,
    selectable: Boolean,
    selectMode: Boolean,
    isSelected: Boolean,
    text: String,
    indentDp: Dp,
    fontSize: TextUnit,
    color: Color,
    onLineLongPress: (String) -> Unit,
    onLineTap: (String) -> Unit,
    fontWeight: FontWeight = FontWeight.Normal,
    fontFamily: FontFamily? = null,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (selectable) {
                    Modifier.combinedClickable(
                        interactionSource = interactionSource,
                        indication = null,
                        // 非选择模式点击无行为（对齐 Flutter onTap: isSelectMode ? tap : null）。
                        onClick = { if (selectMode) onLineTap(lineKey) },
                        onLongClick = { onLineLongPress(lineKey) },
                    )
                } else {
                    Modifier
                }
            )
            .background(if (isSelected) LoyThemeColors.Primary.copy(alpha = 0.08f) else Color.Transparent)
            .padding(start = indentDp, top = Tokens.Spacing.Hairline, bottom = Tokens.Spacing.Hairline),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (selectMode) {
            Text(
                text = if (isSelected) "●" else "○",
                fontSize = Tokens.Text.TinySize,
                color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
        }
        // Expanded 已从较新 foundation 版本移除（2026-09-03 编译报 Unresolved）：
        // 改用 RowScope.weight(1f) 占满剩余宽度，语义等价（Row 内水平占位）。
        Text(
            text = text,
            fontSize = fontSize,
            fontWeight = fontWeight,
            color = color,
            fontFamily = fontFamily,
            modifier = Modifier.weight(1f),
        )
    }
}

/** P1-2：特性激活 Teal（tokens.json v1.6 traitActive/traitActiveBg 登记；原硬编码 Teal 600
 *  #00897B + 12% alpha 与令牌 Teal 700 #00695C / #E0F2F1 真值漂移，已收敛）。
 *  RM-AND-001（2026-11-11）：feature 域禁止直连 Tokens.Colors ⇒ 走 LoyThemeColors 同名成员
 *  （traitActive/traitActiveBg 无暗色档，LoyPalette 回落浅色值，零视觉变化；
 *  顶层非组合上下文不能调 @Composable 取色 ⇒ 在使用方组合内取，见 TraitNameRowUi）。 */

/** 特性激活胶囊（Teal 淡底圆角小胶囊，内部横向内容）。 */
@Composable
private fun TraitActivePill(content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.TraitActiveBg)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        content()
    }
}

/**
 * 特性名行（P1-2 · 对齐 Flutter TraitNameRow 三分支，effects_summary.dart:355-452）：
 * ① 被动数值标签非空 → Teal 胶囊「特性：X + 数值」（坦德无厌「物攻+120%」等被动查询特性）；
 * ② 未触发 → 灰文本「特性：X」；
 * ③ 本回合已触发 → Teal 胶囊「特性：X」+ 实底「生效」徽标。
 */
@Composable
private fun TraitNameRowUi(
    traitName: String,
    passiveLabel: String?,
    triggered: Boolean,
) {
    // RM-AND-001：主题感知取色须在组合内调用（traitActive 无暗色档 ⇒ 回落浅色值）。
    val traitActiveColor = LoyThemeColors.TraitActive
    if (!passiveLabel.isNullOrBlank()) {
        TraitActivePill {
            Text(
                text = "特性：$traitName $passiveLabel",
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.Medium,
                color = traitActiveColor,
                maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            )
        }
        return
    }
    if (!triggered) {
        Text(
            text = "特性：$traitName",
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextTertiary,
            maxLines = 1,
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        return
    }
    TraitActivePill {
        Text(
            text = "特性：$traitName",
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Medium,
            color = traitActiveColor,
            maxLines = 1,
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = "生效",
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = Color.White,
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(traitActiveColor)
                .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
        )
    }
}

/** 无事件流时的文本日志兜底列表（保持原有可读性）。 */
@Composable
private fun FallbackTurnList(groups: List<LogTurnGroup>) {
    var expandedTurns by remember { mutableStateOf(setOf(0)) }
    groups.forEachIndexed { groupIdx, group ->
        val expanded = groupIdx in expandedTurns
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable {
                    expandedTurns = if (expanded) expandedTurns - groupIdx else expandedTurns + groupIdx
                }
                .padding(vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = group.header,
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.Primary,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = "${group.lines.size} 条事件",
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(if (expanded) "▾" else "▸", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
        }
        if (expanded) {
            group.lines.forEach { line ->
                Text(
                    text = line,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = logLineColor(line),
                    fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace,
                )
            }
        }
    }
}

/** 日志行分类着色（兜底文本展示用；与结构化 kind 着色并存）。 */
@Composable
private fun logLineColor(line: String): Color = when {
    line.contains("获胜") || line.contains("倒下") || line.contains("无法战斗") ||
        line.contains("阵亡") || line.contains("失败") -> LoyThemeColors.Error
    line.contains("回合") -> LoyThemeColors.Primary
    line.contains("共鸣") -> Color(0xFF9C27B0)
    line.contains("进化") || line.contains("首领") -> Color(0xFF7B1FA2)
    line.contains("特性") -> Color(0xFF1565C0)
    line.contains("天气") -> Color(0xFF00838F)
    line.contains("伤害") -> Color(0xFFE65100)
    line.contains("使用") || line.contains("上场") || line.contains("切换") -> Color(0xFF2E7D32)
    line.startsWith("═══") -> Color(0xFF9E9E9E)
    else -> LoyThemeColors.TextSecondary
}

/** 回合日志分组（兜底文本展示用，保留原语义）。 */
private data class LogTurnGroup(
    /** 组标题（「回合 N」或「开场」）。 */
    val header: String,
    /** 组内事件行（含分隔行本身）。 */
    val lines: List<String>,
)

/**
 * 将平铺日志按引擎「行动回合」分隔行分组（`═══ 行动回合 N | 自然回合 N ═══`）。
 * 分隔行前的开场白归入「开场」组；无分隔行时整段作为一组（兜底）。
 */
private fun groupLogByTurn(logLines: List<String>): List<LogTurnGroup> {
    val groups = mutableListOf<LogTurnGroup>()
    var currentHeader: String? = null
    var currentLines = mutableListOf<String>()
    for (line in logLines) {
        if (line.contains("行动回合")) {
            if (currentHeader != null || currentLines.isNotEmpty()) {
                groups.add(LogTurnGroup(currentHeader?.let { turnHeader(it) } ?: "开场", currentLines.toList()))
            }
            currentHeader = line
            currentLines = mutableListOf()
        } else {
            currentLines.add(line)
        }
    }
    if (currentHeader != null || currentLines.isNotEmpty()) {
        groups.add(LogTurnGroup(currentHeader?.let { turnHeader(it) } ?: "开场", currentLines.toList()))
    }
    return groups
}

/** 从引擎分隔行提取「回合 N」（如 `═══ 行动回合 3 | 自然回合 3 ═══` → `回合 3`）。 */
private fun turnHeader(sepLine: String): String {
    val m = Regex("行动回合\\s*(\\d+)").find(sepLine)
    return m?.let { "回合 ${it.groupValues[1]}" } ?: sepLine
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BattleSidePanel(
    modifier: Modifier = Modifier,
    title: String,
    sideState: DebugBattleViewModel.SideState,
    /** 共鸣可用（对齐 Flutter canUseResonance：不可用时隐藏共鸣 chip）。 */
    canUseResonance: Boolean,
    /** 回合结算中（暂停弹窗选项禁用，防重复提交）。 */
    loading: Boolean,
    /** 回放模式（只读：禁用技能/换人/共鸣操作与暂停弹窗）。 */
    replayMode: Boolean = false,
    onSelectSkill: (Int) -> Unit,
    onSelectSwitch: (Int) -> Unit,
    onToggleResonance: (Boolean) -> Unit,
    /** 明暗分支提交（"light"/"dark"，E8 仅 isChoiceSkill 技能使用）。 */
    onSelectSkillChoice: (String) -> Unit = {},
    /** 强制换人提交（petIndex = alive_indices 实际精灵索引，complete_switch）。 */
    onCompleteForcedSwitch: (Int) -> Unit = {},
    /** 进化方向提交（direction = directions 下标，choose_evolution）。 */
    onChooseEvolution: (Int) -> Unit = {},
) {
    // 三态模式（对齐 Flutter 技能/换人/共鸣 切换 chip）：0=技能 1=换人 2=共鸣
    var mode by remember { mutableIntStateOf(0) }
    // 共鸣确认对话框（对齐 Flutter _showResonanceConfirmDialog：点击共鸣 chip 弹确认，确认后 armed）
    var showResonanceConfirm by remember { mutableStateOf(false) }
    // 明暗分支选择弹窗（点击 isChoiceSkill 技能后弹出；对齐 Flutter skill_choice_sheet 弹窗）
    var showSkillChoice by remember { mutableStateOf(false) }
    // 暂停弹窗显隐（本侧 pending_switch / pending_evolution_direction，choice=null 等待玩家选择；
    // LaunchedEffect 触发，一次只弹一个，换人优先——对齐 Flutter _maybeShowPendingDialog）。
    // P2-5：夺目技能重选不再弹模态，改为顶部横幅 + 技能区续选（见 BattlePhase）。
    var showForcedSwitch by remember { mutableStateOf(false) }
    var showEvolution by remember { mutableStateOf(false) }
    LaunchedEffect(sideState.pendingSwitch, sideState.pendingEvolution) {
        showForcedSwitch = sideState.pendingSwitch != null
        showEvolution = sideState.pendingEvolution != null && sideState.pendingSwitch == null
    }
    // P2-5：夺目技能重选暂停时锁在技能区（原「重新选择技能」模态交互已移除）。
    val reselectPending = sideState.pendingSkillReselect != null
    LaunchedEffect(reselectPending) {
        if (reselectPending) mode = 0
    }
    val currentPet = sideState.pets.getOrNull(sideState.currentIndex)
    val armed = sideState.pendingUseResonance
    // 共鸣取消/回合结算消耗后（un-armed）自动退回技能区，避免停留在空白说明区
    // （批次①删除了 un-armed 长文案，armed 态仅由本条提示 + 顶部共鸣 chip 表达）。
    LaunchedEffect(armed) {
        if (!armed && mode == 2) mode = 0
    }
    // 引擎技能列表（优先；首领化授予的 extra_skills 含在内，索引 4~6 可被夺目重选引用）
    val engineSkills = currentPet?.engineSkills
    // 当前所选技能是否明暗分支技能
    val selectedSkillChoiceSkill = engineSkills?.getOrNull(sideState.pendingSkillIndex ?: -1)?.isChoiceSkill == true

    // 面板容器：白底 + 圆角 + 0.5dp 边框（对齐 Flutter DebugBattleActionPanel Container）。
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(Tokens.Radius.Card))
            .background(MaterialTheme.colorScheme.surface)
            .then(
                Modifier.drawBorder0_5(LoyThemeColors.Divider, Tokens.Radius.Card),
            )
            .padding(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        // 标题「队伍1操作」/「队伍2操作」（对齐 Flutter titleSmall + 队伍名）。
        Text(
            text = "${title}操作 · ${sideState.teamName.takeIf { it.isNotBlank() }.orEmpty()}",
            fontWeight = FontWeight.SemiBold,
            fontSize = Tokens.Text.BodySecondarySize,
        )
        // 在场精灵（对齐 Flutter _buildSideInfo 双方状态卡：主场/客场徽章 + 类型 chip +
        // 萌化计数 + 特性行 + HP 条 + 能量条 + 状态/增益/特性增益 chips + 六维）。
        // 主场徽章在 TurnInfoRow（home_side_idx）；萌化/特性增益/六维下方渲染（Rust FFI 2026-08-24 补全）。
        if (currentPet != null) {
            val fainted = currentPet.fainted
            // 第 1 行：精灵名 + 类型 mini chip（类型来自静态 PetForm 数据，可用）
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = buildString {
                        append(currentPet.pet.petName)
                        if (fainted) append("（阵亡）")
                    },
                    fontSize = Tokens.Text.LabelMediumSize,
                    color = if (fainted) LoyThemeColors.Error else LoyThemeColors.Primary,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                listOfNotNull(currentPet.pet.primaryType, currentPet.pet.secondaryType).forEach { type ->
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    TypeIcon(type = type, zhName = Tokens.Type.zhNames[type.lowercase()] ?: type, size = 12.dp)
                }
            }
            // 特性行（P1-2 · 对齐 Flutter TraitNameRow 三分支：被动数值胶囊 / 灰文本 / 生效胶囊）。
            // 运行时特性名优先——首领化/进化后 spec.trait_name 可能与静态数据不同。
            val runtimeTrait = currentPet.traitName?.takeIf { it.isNotBlank() }
                ?: currentPet.pet.traitName?.takeIf { it.isNotBlank() }
            if (runtimeTrait != null) {
                TraitNameRowUi(
                    traitName = runtimeTrait,
                    passiveLabel = currentPet.traitPassiveLabel,
                    triggered = currentPet.traitTriggeredThisTurn,
                )
            }
            if (!fainted && currentPet.maxHp > 0) {
                val hpFraction = currentPet.currentHp.toFloat() / currentPet.maxHp
                // HP 条（保留原实现）
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(LoyThemeColors.Divider),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(hpFraction.coerceIn(0f, 1f))
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(hpBarColor(hpFraction)),
                    )
                }
                // 能量条（新增，对齐 Flutter BattleStatBar 能量：品牌色）
                if (currentPet.energyCap > 0) {
                    val energyFraction = currentPet.energy.toFloat() / currentPet.energyCap
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(4.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(LoyThemeColors.Divider),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxHeight()
                                .fillMaxWidth(energyFraction.coerceIn(0f, 1f))
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(LoyThemeColors.Primary),
                        )
                    }
                }
                Text(
                    text = "HP ${currentPet.currentHp}/${currentPet.maxHp} · 能量 ${currentPet.energy}/${currentPet.energyCap}",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            // 状态效果 / 增益减益 / 特性增益 chips（Rust state_to_json 2026-08-24 补全）。
            val chipTexts = buildList<Pair<String, Color>> {
                currentPet.statBuffs.forEach { b ->
                    val color = when (b.kind) {
                        "debuff", "permanent", "other" -> Color(0xFFEF5350)
                        else -> Color(0xFF66BB6A)
                    }
                    // 展示文本优先（引擎换算「物攻+100%」；旧快照缺 display 时回退 名称+层数）
                    add((b.display ?: "${b.label}${b.stacks}") to color)
                }
                currentPet.statusEffects.forEach { se ->
                    add(se.statusType to Color(0xFFFFA726))
                }
                currentPet.traitBuffs.forEach { (name, stacks) ->
                    add("$name ${currentPet.traitBuffLabels[name] ?: "×$stacks"}" to Color(0xFFAB47BC))
                }
            }
            if (chipTexts.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    chipTexts.forEach { (text, color) ->
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(color.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text(text = text, fontSize = Tokens.Text.TinySize, color = color)
                        }
                    }
                }
            }
            // 六维（对齐 Flutter 观察区 stats）。
            currentPet.stats?.let { st ->
                Text(
                    text = "物攻 ${st.attack} · 魔攻 ${st.magicAttack} · 物防 ${st.defense} · 魔防 ${st.magicDefense} · 速度 ${st.speed}",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                )
            }
            // 萌化 + 先制徽章（对齐 Flutter 观察区 moe/priority 徽章）。
            if (currentPet.moeStacks > 0 || currentPet.priorityDelta != 0) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    if (currentPet.moeStacks > 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text("萌化×${currentPet.moeStacks}", fontSize = Tokens.Text.TinySize, color = LoyThemeColors.Primary)
                        }
                    }
                    if (currentPet.priorityDelta != 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(LoyThemeColors.Warning.copy(alpha = 0.12f))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        ) {
                            Text(
                                "先制${if (currentPet.priorityDelta > 0) "+${currentPet.priorityDelta}" else currentPet.priorityDelta}",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.Warning,
                            )
                        }
                    }
                }
            }
            // 命格（对齐 Flutter 命格展示：首领血脉 / 系别血脉；数据源 Rust pet.bloodline_*）。
            currentPet.bloodlineType?.let { bl ->
                val label = when {
                    bl == "leader" -> "命格·首领"
                    // 系别血脉 element 为英文枚举（poison/grass…），展示须映射中文（ui.md 禁英文枚举）。
                    !currentPet.bloodlineElement.isNullOrBlank() ->
                        "命格·${Tokens.Type.zhNames[currentPet.bloodlineElement.lowercase()] ?: currentPet.bloodlineElement}"
                    else -> "命格"
                }
                Text(label, fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextTertiary)
            }
        }

        // 三态切换 chip（对齐 Flutter _buildActionTypeChip：方形 smBR、选中品牌 10% 底 + 品牌边框；
        // 回放模式禁用全部操作）。B3-2：换行流式布局（三枚 chip 窄屏挤压换行）。
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            ActionTypeChip("技能", mode == 0 && !armed, enabled = !replayMode) { mode = 0 }
            // P2-5：夺目技能重选期间锁定技能区（换人禁用、共鸣隐藏），对齐参考端「在技能选择区续选」。
            ActionTypeChip("换人", mode == 1, enabled = !replayMode && !reselectPending) { mode = 1 }
            // 共鸣：对齐 Flutter 仅 canUseResonance（有魔法/次数>0/冷却<=0/非暂停）显示；
            // 点击未 armed → 弹确认对话框（按魔法名区分文案）→ 确认后 armed 并进入共鸣说明区；
            // armed 时点击直接取消（回技能区）。技能重选暂停期间不显示（对齐 Flutter chip 条件）。
            if (canUseResonance && !replayMode && !reselectPending) {
                ActionTypeChip("共鸣", armed, color = Color(0xFF9C27B0), enabled = !replayMode) {
                    if (armed) {
                        onToggleResonance(false)
                        mode = 0
                    } else {
                        showResonanceConfirm = true
                    }
                }
            }
        }

        when (mode) {
            0 -> {
                // 技能列表：优先引擎技能（含首领化 extra_skills + is_choice_skill 明暗标记），
                // 兜底应用层 skills；对齐 Flutter _buildSkillChip 两行紧凑 chip（名称 + 威:耗）。
                // P2-5：重选暂停时技能区即为重选入口——点击记录 pendingReselectSkillIndex，
                // 额外技能（新技能）chip 追加「（新技能）」标记（对齐原模态高亮）。
                val pet = currentPet ?: return@Column
                // B3：cost 取引擎 effective_cost（特性减能/覆写后与引擎合法动作一致）。
                val skillList = engineSkills?.map { es ->
                    Triple(engineSkills.indexOf(es), es.name, es.effectiveCost)
                } ?: pet.skills.mapIndexed { i, s -> Triple(i, s.name, s.cost) }
                val extraNames = sideState.pendingSkillReselect?.extraSkills ?: emptyList()
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    skillList.forEach { (index, name, cost) ->
                        val skill = engineSkills?.getOrNull(index)
                        val affordable = pet.energy >= cost
                        val selected = if (reselectPending) {
                            sideState.pendingReselectSkillIndex == index
                        } else {
                            sideState.pendingSkillIndex == index
                        }
                        SkillChip(
                            name = buildString {
                                if (skill?.isChoiceSkill == true) append("$name ◆") else append(name)
                                if (reselectPending && skill?.name != null && skill.name in extraNames) append("（新技能）")
                            },
                            power = skill?.power ?: pet.skills.getOrNull(index)?.power ?: 0,
                            cost = cost,
                            selected = selected,
                            canUse = affordable && !replayMode,
                            onClick = {
                                if (affordable && !replayMode) {
                                    onSelectSkill(index)
                                    // 明暗分支技能：仅非重选态弹出（P2-5：重选态点击由 selectSkill 记录重选下标）。
                                    if (skill?.isChoiceSkill == true && !reselectPending) showSkillChoice = true
                                }
                            },
                        )
                    }
                }
            }
            1 -> {
                // 换人列表：排除当前在场 + 阵亡（对齐 Flutter 仅存活精灵 + _buildSwitchChip）。
                val aliveTargets = sideState.pets.mapIndexedNotNull { index, pet ->
                    if (index != sideState.currentIndex && !pet.fainted) index to pet else null
                }
                if (aliveTargets.isEmpty()) {
                    Text("无可换精灵", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
                } else {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        aliveTargets.forEach { (index, pet) ->
                            val selected = sideState.pendingSwitchIndex == index
                            SwitchChip(
                                name = pet.pet.petName,
                                hpText = "HP ${pet.currentHp}/${pet.maxHp}",
                                selected = selected,
                                onClick = { if (!replayMode) onSelectSwitch(index) },
                            )
                        }
                    }
                }
            }
            else -> {
                // 共鸣 armed 状态提示（对齐 Flutter：armed 由共鸣 chip 选中态表达，无独立说明文案；
                // 原「点击「共鸣」启用…（一局一次由引擎保证）」长文案属 Android 特有提示，
                // 2026-09-03 批次①删除——确认弹窗已按魔法名说明具体效果）。
                // 交互保留 Android 手动两步式（P2-8 · 2026-09-03 用户裁断）：确认弹窗 → armed →
                // 用户点「执行回合」提交（use_resonance=true）。引擎在 2.1 共鸣生效处暂停
                // （pause_after_resonance 协议，P0-3 已落地），横幅提示重选技能后再点
                // 「执行回合」恢复——与 Flutter「确认后立即执行回合」的差异属主动保留。
                if (armed) {
                    Text(
                        text = "● 共鸣魔法已 armed（本回合生效）",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = Color(0xFF9C27B0),
                    )
                }
            }
        }

        // 明暗分支选择弹窗（E8 · P1-5，对齐 Flutter skill_choice_sheet：isDismissible:false +
        // enableDrag:false + PopScope canPop:false 强制二选一——点外/返回均不可关闭，无取消路径，
        // 只能点「明」或「暗」提交；回放模式不弹）
        if (showSkillChoice && selectedSkillChoiceSkill && !replayMode) {
            val sk = engineSkills?.getOrNull(sideState.pendingSkillIndex ?: -1)
            AlertDialog(
                onDismissRequest = {},
                title = { Text("选择技能分支") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        Text(
                            text = "「${sk?.name ?: "技能"}」存在明/暗两种分支，效果不同：",
                            fontSize = Tokens.Text.BodySecondarySize,
                        )
                        listOf(
                            // ADR-371：描述随快照下发（含特性授予文案，如聚能暗分支偷能）
                            "明" to (sk?.choiceLightDescription ?: "光之分支：常规强化"),
                            "暗" to (sk?.choiceDarkDescription ?: "暗之分支：特殊效果"),
                        ).forEach { (label, d) ->
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                    .background(LoyThemeColors.SurfaceSecondary)
                                    .clickable {
                                        onSelectSkillChoice(if (label == "明") "light" else "dark")
                                        showSkillChoice = false
                                    }
                                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
                            ) {
                                Column {
                                    Text(
                                        "$label 分支",
                                        fontSize = Tokens.Text.BodySecondarySize,
                                        fontWeight = FontWeight.SemiBold,
                                        color = if (label == "明") LoyThemeColors.Primary else Color(0xFF7B1FA2),
                                    )
                                    Text(d, fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                                }
                            }
                        }
                        // 底部提示（对齐 Flutter skill_choice_sheet：「点击即选择并关闭」）。
                        Text(
                            "请选择明/暗分支，点击即提交并关闭（无取消，与参考端强制二选一一致）",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                },
                confirmButton = {},
                dismissButton = {},
            )
        }

        // P2-5：夺目技能重选已收敛为「横幅 + 技能区续选」（BattlePhase 顶部 PauseHintBanner，
        // 技能 chip 点击记录重选下标，「执行回合」统一提交 rechoose_skill）——原模态弹窗已移除。

        // 共鸣确认对话框（对齐 Flutter _showResonanceConfirmDialog：确认后 armed）。
        if (showResonanceConfirm) {
            AlertDialog(
                onDismissRequest = { showResonanceConfirm = false },
                title = { Text("确认使用共鸣魔法") },
                text = { Text(resonanceConfirmText(sideState.resonanceMagicName)) },
                confirmButton = {
                    TextButton(
                        onClick = {
                            showResonanceConfirm = false
                            onToggleResonance(true)
                            // 确认后进入共鸣说明区（对齐 Flutter 共鸣 chip 选中态）
                            mode = 2
                        },
                    ) { Text("确认") }
                },
                dismissButton = {
                    TextButton(onClick = { showResonanceConfirm = false }) { Text("取消") }
                },
            )
        }

        // ── 强制换人弹窗（本侧 Rust 引擎暂停等待玩家选择；barrierDismissible=false 不可取消，
        //    对齐 Flutter _showForcedSwitchDialog：列出存活精灵（N）名 HP:x/y + 点击即选择；
        //    回放模式不弹（只读展示历史快照））──
        if (showForcedSwitch && !replayMode) {
            val ps = sideState.pendingSwitch
            ForcedSwitchDialog(
                indices = ps?.aliveIndices ?: emptyList(),
                labels = (ps?.aliveIndices ?: emptyList()).map { idx ->
                    val pet = sideState.pets.getOrNull(idx)
                    val name = pet?.pet?.petName ?: "精灵$idx"
                    val hp = pet?.let { "HP ${it.currentHp}/${it.maxHp}" } ?: ""
                    "（${idx + 1}）$name $hp"
                },
                enabled = !loading,
                onSelect = onCompleteForcedSwitch,
            )
        }

        // ── 进化方向弹窗（本侧 Rust 引擎暂停等待玩家选择；不可取消；P1-6 方向卡 + 两步确认，
        //    空方向兜底走默认方向 0（对齐 Web），不再臆造「方向1/方向2」名；回放模式不弹）──
        if (showEvolution && !replayMode) {
            val pe = sideState.pendingEvolution
            EvolutionDirectionDialog(
                directions = pe?.directions ?: emptyList(),
                enabled = !loading,
                onSelect = onChooseEvolution,
                petName = currentPet?.pet?.petName,
            )
        }
    }
}

/**
 * 共鸣确认文案（对齐 Flutter _showResonanceConfirmDialog：按魔法名区分）。
 *
 * magicName 来自引擎 state_to_json side.resonance_magic_name（core/ffi lib.rs 2026-08-24 起输出，
 * ViewModel syncSideState 自动同步；仅开局快照带 resonance_magic 的队伍有值）——
 * null / 未知魔法名走通用文案兜底。
 */
private fun resonanceConfirmText(magicName: String?): String = when (magicName) {
    "愿力强化" -> "即将使用共鸣魔法「愿力强化」（首技能替换为愿力冲击）。确认继续？"
    "进化之力" -> "即将使用共鸣魔法「进化之力」（触发首领化）。确认继续？"
    else -> "即将使用共鸣魔法。确认继续？"
}

/** 0.5dp 边框修饰（对齐 Flutter Container border 0.5 dividerColor）。 */
private fun Modifier.drawBorder0_5(color: Color, radius: Dp): Modifier =
    this.then(
        Modifier.drawBehind {
            drawRoundRect(
                color = color,
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(radius.toPx()),
                style = androidx.compose.ui.graphics.drawscope.Stroke(width = 0.5.dp.toPx()),
            )
        },
    )

/** 操作类型切换 chip（对齐 Flutter _buildActionTypeChip：方形、选中品牌 10% 底 + 品牌边框）。 */
@Composable
private fun ActionTypeChip(
    label: String,
    selected: Boolean,
    color: Color = LoyThemeColors.Primary,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(
                if (selected) color.copy(alpha = 0.1f)
                else LoyThemeColors.SurfaceSecondary,
            )
            .then(
                if (selected) {
                    Modifier.drawBorder(color, Tokens.Radius.Sm)
                } else {
                    Modifier.drawBorder0_5(LoyThemeColors.Divider, Tokens.Radius.Sm)
                },
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = when {
                !enabled -> LoyThemeColors.TextTertiary
                selected -> color
                else -> LoyThemeColors.TextSecondary
            },
        )
    }
}

/** 1dp 边框修饰（对齐 Flutter Border.all width 1）。 */
private fun Modifier.drawBorder(color: Color, radius: Dp): Modifier =
    this.then(
        Modifier.drawBehind {
            drawRoundRect(
                color = color,
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(radius.toPx()),
                style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.dp.toPx()),
            )
        },
    )

/** 技能 chip（对齐 Flutter _buildSkillChip：两行「名称 + 威:耗」，选中 typeColor 10% 底 + 1.5dp 边框）。 */
@Composable
private fun SkillChip(
    name: String,
    power: Int,
    cost: Int,
    selected: Boolean,
    canUse: Boolean,
    onClick: () -> Unit,
) {
    val accent = LoyThemeColors.TextSecondary
    Column(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(
                if (selected) accent.copy(alpha = 0.1f)
                else LoyThemeColors.SurfaceSecondary,
            )
            .then(
                if (selected) {
                    Modifier.drawBorder(accent, Tokens.Radius.Sm)
                } else {
                    Modifier.drawBorder0_5(LoyThemeColors.Divider, Tokens.Radius.Sm)
                },
            )
            .clickable(enabled = canUse, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Hairline),
    ) {
        Text(
            text = name,
            fontSize = Tokens.Text.LabelMediumSize,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (canUse) LoyThemeColors.TextPrimary else LoyThemeColors.TextTertiary,
            maxLines = 1,
            // B3-2：长技能名（含「（新技能）」后缀）省略号截断，不再硬裁字符。
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        Text(
            text = "威:$power 耗:$cost",
            fontSize = Tokens.Text.TinySize,
            color = if (canUse) LoyThemeColors.TextSecondary else LoyThemeColors.TextTertiary,
        )
    }
}

/** 换人 chip（对齐 Flutter _buildSwitchChip：「名字 HP:x/y」，选中品牌 10% 底 + 品牌边框）。 */
@Composable
private fun SwitchChip(
    name: String,
    hpText: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Text(
        text = "$name $hpText",
        fontSize = Tokens.Text.LabelMediumSize,
        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(
                if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f)
                else LoyThemeColors.SurfaceSecondary,
            )
            .then(
                if (selected) {
                    Modifier.drawBorder(LoyThemeColors.Primary, Tokens.Radius.Sm)
                } else {
                    Modifier.drawBorder0_5(LoyThemeColors.Divider, Tokens.Radius.Sm)
                },
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    )
}

// ── FINISHED：胜负展示 ────────────────────────────────────────────────

// ── 效果总览（P0-2 · 对齐 Flutter DebugBattleEffectsSummary + effect_tag_chip）──

/** 效果标签（对齐 Flutter EffectTag：text/isPositive/category）。 */
private data class EffectTagUi(
    val text: String,
    val isPositive: Boolean,
    /** mark / buff / debuff（决定底色，对齐 EffectTagChip）。 */
    val category: String,
)

/** 印记英文标识 → 中文名（对齐 battle_core MarkType.label）。 */
private val MARK_ZH: Map<String, String> = mapOf(
    "wet" to "湿润印记", "dragon" to "龙噬印记", "charge" to "蓄势印记", "wind" to "风起印记",
    "electric" to "蓄电印记", "photo" to "光合印记", "attack" to "攻击印记", "sprout" to "萌芽印记",
    "slow" to "减速印记", "spirit" to "降灵印记", "meteor" to "星陨印记", "poison" to "中毒印记",
    "thorn" to "棘刺印记", "electric_induction" to "引电", "dark_surge" to "暗涌印记",
)

/** 状态效果英文标识 → 中文名（effects_summary 中麻痹特判「先手-1」）。 */
private val STATUS_ZH: Map<String, String> = mapOf(
    "poison" to "中毒", "burn" to "灼烧", "freeze" to "冻结",
    "parasite" to "寄生", "stun" to "眩晕", "paralysis" to "先手-1",
)

/** 聚合单侧效果标签（对齐 Flutter _buildSideEffects 的 9 源 + 状态效果）。 */
private fun buildSideEffectTags(side: DebugBattleViewModel.SideState): List<EffectTagUi> {
    val tags = mutableListOf<EffectTagUi>()
    // 1. 队伍级印记（pos/neg 主印记 + 共存 extra；对齐 mark 段）
    for (m in side.marks) {
        val zh = MARK_ZH[m.type] ?: m.type
        tags.add(EffectTagUi(text = "$zh${m.stacks}", isPositive = m.isPositive, category = "mark"))
    }
    val pet = side.pets.getOrNull(side.currentIndex) ?: return tags
    // 2~5. 增益减益（stat_buffs 已合并 buffs/permanent_buffs/permanent_debuffs：
    //      Rust 中文 label + stacks + 正负/永久标记，对齐 Flutter buffs/permanent 段）
    for (b in pet.statBuffs) {
        if (b.stacks == 0) continue
        val permanentSuffix = if (b.permanent) "（永久）" else ""
        tags.add(
            EffectTagUi(
                // 展示文本优先（引擎换算「物攻+100%」；旧快照缺 display 时回退 名称+层数）
                text = "${b.display ?: "${b.label}${b.stacks}"}$permanentSuffix",
                isPositive = b.positive,
                category = if (b.positive) "buff" else "debuff",
            )
        )
    }
    // 6. 技能覆写 uniform（对齐 _collectSkillOverrideTags：全部技能同一非零 delta 才展示）
    val overrides = pet.skillOverrides
    val uniform = { sel: (DebugBattleViewModel.SkillOverrideUi) -> Int ->
        if (overrides.isEmpty()) 0 else {
            val first = sel(overrides.first())
            if (overrides.all { sel(it) == first } && first != 0) first else 0
        }
    }
    val uCost = uniform { it.costDelta }
    if (uCost != 0) {
        tags.add(EffectTagUi(text = if (uCost < 0) "能耗$uCost" else "能耗+$uCost", isPositive = uCost < 0, category = if (uCost < 0) "buff" else "debuff"))
    }
    val uHit = uniform { it.hitCountDelta }
    if (uHit != 0) {
        tags.add(EffectTagUi(text = if (uHit > 0) "连击+$uHit" else "连击$uHit", isPositive = uHit > 0, category = if (uHit > 0) "buff" else "debuff"))
    }
    val uPower = uniform { it.powerDelta }
    if (uPower > 0) {
        tags.add(EffectTagUi(text = "威力+$uPower", isPositive = true, category = "buff"))
    }
    // 7. 先手加值（对齐 pendingPriorityDelta > 0）
    if (pet.priorityDelta > 0) {
        tags.add(EffectTagUi(text = "先手+${pet.priorityDelta}", isPositive = true, category = "buff"))
    }
    // 8. 一次性修正（对齐 nextSkillCostDelta / nextAttackCostDelta / nextAttackPowerFlatBonus）
    pet.nextSkillCostDelta?.let { d ->
        tags.add(EffectTagUi(text = "下次能耗${if (d >= 0) "+$d" else d}", isPositive = d < 0, category = if (d < 0) "buff" else "debuff"))
    }
    pet.nextAttackCostDelta?.let { d ->
        tags.add(EffectTagUi(text = "下次攻击能耗${if (d >= 0) "+$d" else d}", isPositive = d < 0, category = if (d < 0) "buff" else "debuff"))
    }
    pet.nextAttackPowerBonus?.let { b ->
        if (b > 0) tags.add(EffectTagUi(text = "下次攻击威力+$b", isPositive = true, category = "buff"))
    }
    // 9. 萌化（对齐 moeStacks > 0）
    if (pet.moeStacks > 0) {
        tags.add(EffectTagUi(text = "萌化${pet.moeStacks}", isPositive = false, category = "debuff"))
    }
    // 10. 状态效果（paralysis → 先手-1，其余中文 label；对齐 effects_summary status 段）
    for (se in pet.statusEffects) {
        val zh = STATUS_ZH[se.statusType] ?: se.statusType
        tags.add(EffectTagUi(text = zh, isPositive = false, category = "debuff"))
    }
    return tags
}

/** 效果标签 chip（对齐 Flutter EffectTagChip：mark 品牌色/错误色，buff 成功色，debuff 错误色）。 */
@Composable
private fun EffectTagChipUi(tag: EffectTagUi) {
    val (bg, border, fg) = when {
        tag.category == "mark" -> Triple(
            (if (tag.isPositive) LoyThemeColors.Primary else LoyThemeColors.Error).copy(alpha = 0.1f),
            (if (tag.isPositive) LoyThemeColors.Primary else LoyThemeColors.Error).copy(alpha = 0.3f),
            if (tag.isPositive) LoyThemeColors.Primary else LoyThemeColors.Error,
        )
        tag.category == "buff" -> Triple(
            LoyThemeColors.Success.copy(alpha = 0.1f),
            LoyThemeColors.Success.copy(alpha = 0.3f),
            LoyThemeColors.Success,
        )
        else -> Triple(
            LoyThemeColors.Error.copy(alpha = 0.1f),
            LoyThemeColors.Error.copy(alpha = 0.3f),
            LoyThemeColors.Error,
        )
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(bg)
            .then(Modifier.drawBorder0_5(border, Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = tag.text,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Medium,
            color = fg,
            maxLines = 1,
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
    }
}

/**
 * 效果总览卡（P0-2 · 对齐 Flutter DebugBattleEffectsSummary）：
 * 标题 + 双方并排（竖分隔线），各侧 = 队伍1/队伍2 label + 效果标签 Wrap；空态「无效果」。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EffectsSummaryCard(
    team1: DebugBattleViewModel.SideState,
    team2: DebugBattleViewModel.SideState,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = LoyThemeColors.SurfaceSecondary),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Sm),
            horizontalAlignment = Alignment.Start,
        ) {
            Text("效果总览", fontWeight = FontWeight.Bold, fontSize = Tokens.Text.BodySecondarySize)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // B3-2：IntrinsicSize.Min 让分隔线跟随两侧内容的实际高度（原固定 60dp，内容
            // 换行超 60dp 时分隔线明显短于内容）。
            Row(
                verticalAlignment = Alignment.Top,
                modifier = Modifier.height(IntrinsicSize.Min),
            ) {
                EffectsSideColumn(
                    sideLabel = "队伍1",
                    side = team1,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .fillMaxHeight()
                        .background(LoyThemeColors.Divider),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                EffectsSideColumn(
                    sideLabel = "队伍2",
                    side = team2,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/** 单侧效果列（label + 标签 Wrap；空态「无效果」对齐 Flutter）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EffectsSideColumn(
    sideLabel: String,
    side: DebugBattleViewModel.SideState,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier, horizontalAlignment = Alignment.Start) {
        Text(sideLabel, fontSize = Tokens.Text.CaptionSecondarySize, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.TextTertiary)
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        val tags = buildSideEffectTags(side)
        if (tags.isEmpty()) {
            Text("无效果", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
        } else {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), maxItemsInEachRow = Int.MAX_VALUE) {
                tags.forEach { tag -> EffectTagChipUi(tag) }
            }
        }
    }
}
