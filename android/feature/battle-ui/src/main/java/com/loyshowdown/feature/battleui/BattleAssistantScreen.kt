package com.loyshowdown.feature.battleui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Analytics
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.RadioButtonChecked
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedLineData
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SpeedLineChart
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.common.CoinTip
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch

/**
 * 对战助手页 —— 对齐 Flutter battle_assistant_page（分析型战斗助手）。
 *
 * 页面结构（对齐 Flutter）：
 * - Step 1 我方阵容：从本地队伍预选/切换（卡片展示队伍名 + 6 只精灵）
 * - Step 2 敌方精灵：6 槽顺序填充（点击空槽 PetSelectSheet 追加 / 点击已填槽重选 /
 *   长按或右上角 × 清除，清除「末位移来再移除」紧凑无洞）
 * - 速度线预览行：双方有选择即显示（我方最快摘要，点击弹窗展示 SpeedLineChart 垂直鱼骨图）
 * - 「开始分析」按钮：双方各满 6 只才可点（对齐 Flutter canAnalyze）
 * - 分析结果：首发建议卡（速度线兜底）+ 敌方性格 IV 推断卡列表
 * - Step 3 首发选择：双方各 6 只点选（选中 2dp 边框高亮）
 *
 * [TODO-悬浮对战链路·已串联]：「开始对局」已实现 startWithBattleData（start+bind+传阵容数据），
 * 截图识别 → LineupPanel 展示时携带预选数据（队伍匹配+首发高亮）。
 * 确认首发后 → WhoFirstPanel 弹出 → 选择谁先手后 → 状态机推进到 BATTLE + 浮窗更新。
 * 战斗数据闭环（2026-08-26）：① 首发槽位索引已缓存并传入引擎；
 * ② 战略画像已通过 EnemyConfigMatcher 接入（预选敌方反查 formId → 阵容广场匹配）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，零业务逻辑）、L1-007（令牌化取色）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BattleAssistantScreen(
    navController: NavController,
    viewModel: BattleAssistantViewModel = hiltViewModel(),
    coins: Int? = null,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 本地交互状态
    var showTeamPicker by remember { mutableStateOf(false) }
    // 敌方精灵选择器目标槽位（null = 关闭；已填槽点击重选 / 空槽点击追加，对齐 Flutter _showEnemyFormPicker(slotIndex)）
    var enemyPickerSlotIndex by remember { mutableStateOf<Int?>(null) }
    var showSpeedLine by remember { mutableStateOf(false) }
    // 广场阵容导入弹窗（ADR-064 AD-2；敌方 6 槽一键填充，对齐 Web PlazaLineupPickerDialog）
    var showPlazaPicker by remember { mutableStateOf(false) }
    // 「开始对局」悬浮窗权限引导对话框
    var showOverlayPermissionDialog by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val scrollState = rememberScrollState()

    LaunchedEffect(Unit) { viewModel.initialize() }

    // 广场导入结果提示（零命中/部分命中；消费即清除防重组重复弹出）
    LaunchedEffect(Unit) {
        viewModel.uiState.collect { state ->
            state.plazaImportMessage?.let { msg ->
                snackbarHostState.showSnackbar(msg)
                viewModel.consumePlazaImportMessage()
            }
        }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text(stringResource(R.string.battle_assistant_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                // AppBar 重置（对齐 Flutter：一键清空敌方/分析/首发）。
                actions = {
                    IconButton(onClick = { viewModel.resetAll() }) {
                        Icon(
                            Icons.Default.Refresh,
                            contentDescription = stringResource(R.string.battle_assistant_reset),
                            tint = LoyThemeColors.TextPrimary,
                        )
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(Tokens.Spacing.Md),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
        ) {
            // ADR-253 批 C：加载态消费——此前 isLoading 只写不读，初始化期间页面无任何反馈。
            if (uiState.isLoading) {
                LinearProgressIndicator(
                    modifier = Modifier.fillMaxWidth(),
                    color = LoyThemeColors.Primary,
                )
                Text(
                    text = stringResource(R.string.battle_assistant_loading),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            // ── Step 1 我方阵容（对齐 Flutter _buildSectionTitle 步骤圆标 + _buildTeamSection） ──
            AssistantSectionTitle(step = "1", title = stringResource(R.string.battle_assistant_step1_title))
            MyTeamCard(
                team = uiState.myTeam,
                pets = uiState.availablePets,
                onSelectTeam = { showTeamPicker = true },
            )

            // ── Step 2 敌方精灵（对齐 Flutter _buildEnemySection：6 槽顺序填充） ──
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(modifier = Modifier.weight(1f)) {
                    AssistantSectionTitle(step = "2", title = stringResource(R.string.battle_assistant_step2_title))
                }
                // 从广场导入（ADR-064 AD-2：一键填充敌方 6 槽；逐槽手选路径保持可用）
                TextButton(onClick = { showPlazaPicker = true }) {
                    Text(
                        text = stringResource(R.string.battle_assistant_plaza_import),
                        fontSize = Tokens.Text.CaptionSize,
                    )
                }
            }
            EnemySlotRow(
                enemyPets = uiState.enemyPets,
                onSlotClick = { enemyPickerSlotIndex = it },
                onRemove = { viewModel.removeEnemyPet(it) },
            )

            // ── 速度线预览（双方有选择即显示，对齐 Flutter _buildSpeedLineRow） ──
            uiState.speedLine?.let { speedLine ->
                SpeedLinePreview(
                    myPoints = speedLine.myPoints.map { it.petName to it.speed },
                    enemyRanges = speedLine.enemyRanges.map { it.petName to it.rangeText },
                    onExpand = { showSpeedLine = true },
                )
            }

            // ── 分析按钮（满 6 门控，对齐 Flutter FilledButton.icon：analytics/refresh 图标） ──
            Button(
                onClick = { viewModel.analyze() },
                enabled = viewModel.canAnalyze(),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = ButtonDefaults.buttonColors(
                    containerColor = LoyThemeColors.Primary,
                    disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.38f),
                ),
            ) {
                Icon(
                    imageVector = Icons.Filled.Analytics,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = if (viewModel.canAnalyze()) stringResource(R.string.battle_assistant_start_analyze) else stringResource(R.string.battle_assistant_start_analyze_disabled),
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.SemiBold,
                )
            }

            // ── 分析结果：首发建议 + 性格 IV 推断（对齐 Flutter _buildAnalysisResults） ──
            uiState.leadSuggestion?.let { suggestion ->
                LeadSuggestionCard(text = suggestion)
            }
            if (uiState.inferences.isNotEmpty()) {
                Text(
                    text = stringResource(R.string.battle_assistant_enemy_inference_title),
                    fontWeight = FontWeight.Bold,
                    fontSize = Tokens.Text.TitleTabSize,
                )
                uiState.inferences.forEach { inference ->
                    InferenceCard(inference = inference)
                }
            }

            // ── Step 3 首发选择（对齐 Flutter _buildLeadSelection） ──
            if (uiState.mySlots.isNotEmpty() && uiState.enemyPets.all { it != null }) {
                AssistantSectionTitle(step = "3", title = stringResource(R.string.battle_assistant_step3_title))
                StarterRow(
                    label = stringResource(R.string.battle_assistant_my_starter),
                    color = LoyThemeColors.Primary,
                    petNames = uiState.mySlots.map { it.first.petName },
                    selectedIndex = uiState.myStarterIndex,
                    onSelect = { viewModel.setStarter(0, it) },
                )
                StarterRow(
                    label = stringResource(R.string.battle_assistant_enemy_starter),
                    color = LoyThemeColors.Error,
                    petNames = uiState.enemyPets.filterNotNull().map { it.petName },
                    selectedIndex = uiState.enemyStarterIndex,
                    onSelect = { viewModel.setStarter(1, it) },
                )
                // 「开始对局」（对齐 Flutter _onStartBattle）：已授权 → startWithBattleData（start+bind+传阵容数据）
                // + SnackBar 提示切换到游戏；未授权 → 弹引导对话框去授权。
                // enabled 门控：双方首发都选定才可点（对齐 Flutter 双方首发选定才可开始）。
                // 完整链路：点悬浮球 → 截图识别 → LineupPanel（预选数据）→ 确认 → WhoFirstPanel → BATTLE
                Button(
                    onClick = {
                        // 浮窗助手余额检查（2026-08-25：5 币/局，余额不足禁用浮窗）。
                        // coins==null（未登录/尚未加载）放行，由后端扣费兜底（未登录不扣费）。
                        coins?.let {
                            if (it < 5) {
                                CoinTip.insufficient(context)
                                return@Button
                            }
                        }
                        // 悬浮窗权限检查（Settings.canDrawOverlays 需 API 23+；minSdk 26 恒可用）。
                        if (!Settings.canDrawOverlays(context)) {
                            showOverlayPermissionDialog = true
                        } else {
                            // 已授权：启动悬浮球服务并传入战斗预选数据（队伍/首发/敌方阵容），
                            // 切换到游戏后点击悬浮球 → 截图识别 → LineupPanel 展示时携带预选数据。
                            viewModel.startFloatingBallWithData(context)
                            scope.launch {
                                snackbarHostState.showSnackbar(context.getString(R.string.battle_assistant_floating_started))
                            }
                        }
                    },
                    enabled = viewModel.canStartBattle(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = LoyThemeColors.Primary,
                        disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.38f),
                    ),
                ) {
                    Icon(
                        Icons.Filled.PlayArrow,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(stringResource(R.string.battle_assistant_start_battle), fontSize = Tokens.Text.BodySmallSize)
                }
                // 对齐 Flutter：双方都选定首发后可开始对局提示
                Text(
                    text = stringResource(R.string.battle_assistant_starter_hint),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                )
                // 「本地推演（左右互搏）」（Android 本地推演链路：携带当前阵容直接进入
                // 左右互搏双方手动对局，Rust 引擎本地推演；悬浮球链路是打游戏内对战，本按钮是纯本地演练）
                OutlinedButton(
                    onClick = {
                        val s = viewModel.uiState.value
                        val myTeam = s.myTeam
                        if (myTeam == null) {
                            scope.launch {
                                snackbarHostState.showSnackbar(context.getString(R.string.battle_assistant_select_team_first))
                            }
                            return@OutlinedButton
                        }
                        DebugBattleViewModel.pendingAssistantLaunch = DebugBattleViewModel.AssistantLaunchData(
                            myTeam = myTeam,
                            enemyPets = s.enemyPets,
                            myStarter = s.myStarterIndex ?: 0,
                            enemyStarter = s.enemyStarterIndex ?: 0,
                            homeSideIdx = 0,
                        )
                        navController.navigate("debug_battle")
                    },
                    enabled = viewModel.canStartBattle(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                ) {
                    Text(stringResource(R.string.battle_assistant_local_simulation), fontSize = Tokens.Text.BodySecondarySize)
                }
            }

            // ── 错误提示（ADR-253 批 C：加「重试」，此前只有一行红字、失败后无出路） ──
            uiState.error?.let { err ->
                Surface(
                    color = LoyThemeColors.Error.copy(alpha = 0.08f),
                    shape = RoundedCornerShape(Tokens.Radius.Sm),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(
                            horizontal = Tokens.Spacing.Sm,
                            vertical = Tokens.Spacing.Xs,
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = err,
                            fontSize = Tokens.Text.CaptionSize,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = {
                            viewModel.clearError()
                            viewModel.initialize()
                        }) {
                            Text(
                                text = stringResource(R.string.battle_assistant_retry),
                                fontSize = Tokens.Text.CaptionSize,
                            )
                        }
                    }
                }
            }
        }
    }

    // ── 我方队伍选择弹窗（对齐 Flutter _showTeamPicker 底部弹窗） ──
    if (showTeamPicker) {
        TeamPickerSheet(
            teams = uiState.savedTeams,
            onSelect = { team ->
                viewModel.selectMyTeam(team)
                showTeamPicker = false
            },
            onDismiss = { showTeamPicker = false },
        )
    }

    // ── 广场阵容导入弹窗（ADR-064 AD-2：选中 → form 级匹配填敌方 6 槽） ──
    if (showPlazaPicker) {
        PlazaLineupPickerSheet(
            onPick = { members, title ->
                viewModel.fillEnemyFromPlaza(members, title)
                showPlazaPicker = false
            },
            onDismiss = { showPlazaPicker = false },
        )
    }

    // ── 敌方精灵选择弹窗（对齐 Flutter _showEnemyFormPicker：空槽追加 / 已填槽原位替换） ──
    enemyPickerSlotIndex?.let { slotIndex ->
        PetSelectSheet(
            pets = uiState.availablePets,
            onDismiss = { enemyPickerSlotIndex = null },
            onSelect = { formUid ->
                val form = uiState.availablePets.firstOrNull { it.id == formUid }
                if (form != null) viewModel.setEnemyFormAt(slotIndex, form)
                enemyPickerSlotIndex = null
            },
        )
    }

    // ── 速度线详情弹窗（对齐 Flutter _SpeedLineBottomSheet：70% 高底部弹窗 + 图例 + 鱼骨图） ──
    if (showSpeedLine) {
        uiState.speedLine?.let { speedLine ->
            SpeedLineBottomSheet(
                data = speedLine,
                onDismiss = { showSpeedLine = false },
            )
        }
    }

    // ── 悬浮窗权限引导对话框（对齐 Flutter「开始对局」未授权引导）──
    if (showOverlayPermissionDialog) {
        AlertDialog(
            onDismissRequest = { showOverlayPermissionDialog = false },
            title = { Text(stringResource(R.string.battle_assistant_overlay_permission_title)) },
            text = { Text(stringResource(R.string.battle_assistant_overlay_permission_desc)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showOverlayPermissionDialog = false
                        openOverlaySettings(context)
                    },
                ) {
                    Text(stringResource(R.string.battle_assistant_go_authorize), color = LoyThemeColors.Primary)
                }
            },
            dismissButton = {
                TextButton(onClick = { showOverlayPermissionDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }
}

/** 速度线底部弹窗（对齐 Flutter _SpeedLineBottomSheet：标题 + 图例 + SpeedLineChart 垂直鱼骨图）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SpeedLineBottomSheet(
    data: SpeedLineData,
    onDismiss: () -> Unit,
) {
    val sheetHeight = (LocalConfiguration.current.screenHeightDp * 0.7).dp
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .height(sheetHeight)
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
        ) {
            // 标题栏
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.battle_assistant_speed_line_compare), fontWeight = FontWeight.Bold, fontSize = Tokens.Text.TitleTabSize, modifier = Modifier.weight(1f))
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Default.Close, contentDescription = stringResource(R.string.battle_assistant_close))
                }
            }
            HorizontalDivider()
            // 图例（对齐 Flutter _LegendDot：我方品牌色 / 敌方 warning 色）
            Row(
                horizontalArrangement = Arrangement.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Xs),
            ) {
                SpeedLineLegendDot(color = LoyThemeColors.Primary, label = stringResource(R.string.battle_assistant_speed_legend_me))
                Spacer(Modifier.width(Tokens.Spacing.Xl))
                SpeedLineLegendDot(color = LoyThemeColors.Warning, label = stringResource(R.string.battle_assistant_speed_legend_enemy))
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 鱼骨图主体（对齐 Flutter SpeedLineChart：脊柱/刻度/我方横条/敌方锯齿括号）。
            // 数据模型 SpeedLineData 与组件完全匹配，直接消费（我方确定点 + 敌方理论区间）。
            SpeedLineChart(
                data = data,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            )
        }
    }
}

/** 速度线图例圆点（对齐 Flutter _LegendDot）。 */
@Composable
private fun SpeedLineLegendDot(color: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(10.dp)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .background(color),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(label, fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
    }
}

/** 步骤圆标章节标题（对齐 Flutter _buildSectionTitle：24dp 品牌圆标 + titleMedium w700）。 */
@Composable
private fun AssistantSectionTitle(step: String, title: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(24.dp)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .background(LoyThemeColors.Primary),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = step,
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.Bold,
                color = Color.White,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = title,
            fontWeight = FontWeight.Bold,
            fontSize = Tokens.Text.TitleTabSize,
        )
    }
}

/** 我方阵容卡（对齐 Flutter _buildTeamSection 队伍卡：队伍名 + 共鸣魔法 + 6 只立绘横排）。 */
@Composable
private fun MyTeamCard(
    team: Team?,
    pets: List<PetForm>,
    onSelectTeam: () -> Unit,
) {
    Card(
        onClick = onSelectTeam,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            if (team == null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        Icons.Filled.AddCircle,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(24.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = stringResource(R.string.battle_assistant_click_select_team),
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        Icons.Filled.ChevronRight,
                        contentDescription = null,
                        tint = LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(20.dp),
                    )
                }
            } else {
                // 队伍名 + 共鸣魔法 + 切换图标（对齐 Flutter 队伍名行）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = team.name.ifBlank { stringResource(R.string.battle_assistant_unnamed_team) },
                        fontWeight = FontWeight.SemiBold,
                        fontSize = Tokens.Text.TitleSmallSize,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        Icons.Filled.SwapHoriz,
                        contentDescription = null,
                        tint = LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 6 只精灵立绘横排（对齐 Flutter 48×56 立绘行）。
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    team.slots.forEach { slot ->
                        val form = slot.petFormId?.let { id -> pets.firstOrNull { it.id == id } }
                        if (form != null) {
                            PetSpriteImage(
                                pinyin = form.spritePinyin,
                                petName = form.petName,
                                type = form.primaryType,
                                size = 44.dp,
                                modifier = Modifier.size(width = 44.dp, height = 48.dp),
                            )
                        }
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.battle_assistant_team_pet_count_format, team.slots.count { it.petFormId != null }),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/** 敌方 6 槽（对齐 Flutter 6 槽水平小头像条：52dp 宽、已填=品牌边框+立绘+右上× / 空=灰边+加号+「选」/ 锁=灰边半透+锁）。 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun EnemySlotRow(
    enemyPets: List<PetForm?>,
    onSlotClick: (Int) -> Unit,
    onRemove: (Int) -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        modifier = Modifier.fillMaxWidth(),
    ) {
        enemyPets.forEachIndexed { index, pet ->
            val isFilled = pet != null
            // 对齐 Flutter _buildEnemySection：isNextEmpty = 第一个空位（紧凑无洞，即追加位置 = enemyForms.length）。
            val isNextEmpty = !isFilled && index == enemyPets.indexOfFirst { it == null }
            val isLocked = !isFilled && !isNextEmpty
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(
                        when {
                            isFilled -> LoyThemeColors.Primary.copy(alpha = 0.06f)
                            isLocked -> LoyThemeColors.SurfaceSecondary.copy(alpha = 0.5f)
                            else -> LoyThemeColors.SurfaceSecondary
                        },
                    )
                    .then(
                        if (isFilled) {
                            Modifier.draw1_5Border(LoyThemeColors.Primary, 6)
                        } else if (isLocked) {
                            Modifier.draw1Border(LoyThemeColors.Divider.copy(alpha = 0.5f), 6)
                        } else {
                            Modifier.draw1_5Border(LoyThemeColors.Divider, 6)
                        },
                    )
                    // 交互语义对齐 Flutter GestureDetector：
                    // - 点击主体 → onSlotClick(index)：空槽追加 / 已填槽重选（_showEnemyFormPicker 同款）
                    // - 长按已填槽 → 清除（保留历史肌肉记忆，与 Step 3 首发长按一致）
                    // - 右上角 × → 清除（内层 clickable 消费点击，不冒泡到外层）
                    .combinedClickable(
                        enabled = !isLocked,
                        onClick = { onSlotClick(index) },
                        onLongClick = { if (pet != null) onRemove(index) },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                when {
                    // 已填：立绘 + 底部名 + 右上角 ×（对齐 Flutter _buildEnemySlotFilled）。
                    pet != null -> Box {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                            modifier = Modifier.padding(Tokens.Spacing.Chip),
                        ) {
                            PetSpriteImage(
                                pinyin = pet.spritePinyin,
                                petName = pet.petName,
                                type = pet.primaryType,
                                size = 34.dp,
                            )
                            Text(
                                text = pet.petName,
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.TextSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .size(16.dp)
                                .clip(androidx.compose.foundation.shape.CircleShape)
                                .background(LoyThemeColors.TextTertiary.copy(alpha = 0.7f))
                                .clickable { onRemove(index) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                Icons.Default.Close,
                                contentDescription = stringResource(R.string.battle_assistant_remove),
                                tint = Color.White,
                                modifier = Modifier.size(10.dp),
                            )
                        }
                    }
                    // 空槽：+ 图标 + 「选」（对齐 Flutter _buildEnemySlotEmpty）。
                    isNextEmpty -> Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Icon(
                            Icons.Filled.AddCircle,
                            contentDescription = null,
                            tint = LoyThemeColors.Primary.copy(alpha = 0.6f),
                            modifier = Modifier.size(22.dp),
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Chip))
                        Text(stringResource(R.string.battle_assistant_select), fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextTertiary)
                    }
                    // 锁槽：锁图标（对齐 Flutter _buildEnemySlotLocked）。
                    else -> Icon(
                        Icons.Filled.Lock,
                        contentDescription = stringResource(R.string.battle_assistant_locked),
                        tint = LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

/** 1.5dp 边框修饰（对齐 Flutter Border.all width 1.5）。 */
private fun Modifier.draw1_5Border(color: Color, radius: Int): Modifier =
    this.then(
        Modifier.drawBehind {
            drawRoundRect(
                color = color,
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(radius.dp.toPx()),
                style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.5.dp.toPx()),
            )
        },
    )

/** 1dp 边框修饰（对齐 Flutter Border.all width 1.0）。 */
private fun Modifier.draw1Border(color: Color, radius: Int): Modifier =
    this.then(
        Modifier.drawBehind {
            drawRoundRect(
                color = color,
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(radius.dp.toPx()),
                style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.dp.toPx()),
            )
        },
    )

/** 速度线预览行（对齐 Flutter _buildSpeedLineRow：speed 图标 + 「速度线」 + 摘要/点击查看 + chevron，白卡）。 */
@Composable
private fun SpeedLinePreview(
    myPoints: List<Pair<String, Int>>,
    enemyRanges: List<Pair<String, String>>,
    onExpand: () -> Unit,
) {
    val myFastest = myPoints.maxByOrNull { it.second }
    Card(
        onClick = onExpand,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Lg),
        ) {
            Icon(
                Icons.Filled.Speed,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(22.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(stringResource(R.string.battle_assistant_speed_line), fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.Medium)
            Spacer(Modifier.weight(1f))
            Text(
                text = buildString {
                    if (myFastest != null) append(stringResource(R.string.battle_assistant_speed_fastest_format, myFastest.first, myFastest.second))
                    if (enemyRanges.isNotEmpty()) append(stringResource(R.string.battle_assistant_speed_enemy_count_format, enemyRanges.size))
                    if (myFastest == null) append(stringResource(R.string.battle_assistant_click_to_view))
                },
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Icon(
                Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

/** 首发建议卡（对齐 Flutter _buildLeadSuggestionCard：lightbulb 图标 + 标题 + 文本，白卡）。 */
@Composable
private fun LeadSuggestionCard(text: String) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Filled.AutoAwesome,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    stringResource(R.string.battle_assistant_lead_suggestion),
                    fontWeight = FontWeight.Bold,
                    fontSize = Tokens.Text.TitleSmallSize,
                    color = LoyThemeColors.TextPrimary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text,
                fontSize = Tokens.Text.BodySecondarySize,
                color = LoyThemeColors.TextPrimary,
                lineHeight = 20.sp,
            )
        }
    }
}

/** 敌方性格 IV 推断卡（对齐 Flutter _buildInferenceCard：名字+速度范围 + 性格 chips + IV 范围）。 */
@Composable
private fun InferenceCard(inference: com.loyshowdown.core.data.model.NatureIvInference) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 精灵名 + 速度范围（对齐 Flutter Row）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = inference.petName,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = Tokens.Text.TitleSmallSize,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = stringResource(R.string.battle_assistant_speed_value_format, inference.speedRange.rangeText),
                    fontSize = Tokens.Text.LabelMediumSize,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.Primary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 可能性格 chips（对齐 Flutter _NatureChip：加速度绿/减速度红/中性灰）。
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                inference.possibleNatures.take(3).forEach { nature ->
                    val chipColor = when {
                        nature.speedModifier >= 1.1 -> Color(0xFF2E7D32)
                        nature.speedModifier <= 0.95 -> Color(0xFFC62828)
                        else -> LoyThemeColors.TextTertiary
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(chipColor.copy(alpha = 0.1f))
                            .then(
                                Modifier.draw1Border(chipColor.copy(alpha = 0.3f), 4),
                            )
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    ) {
                        Text(
                            text = nature.natureName,
                            fontSize = Tokens.Text.TinySize,
                            fontWeight = FontWeight.Medium,
                            color = chipColor,
                        )
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            // IV 范围（对齐 Flutter「速度个体: X」弱灰）。
            Text(
                text = stringResource(R.string.battle_assistant_iv_range_format, inference.possibleIvRange.displayRange),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 首发选择行（对齐 Flutter _buildLeadRow：label 彩色 + 52dp 立绘槽，选中 2dp 边框 + 8% 底；null = 未选定）。 */
@Composable
private fun StarterRow(
    label: String,
    color: Color,
    petNames: List<String>,
    selectedIndex: Int?,
    onSelect: (Int) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        Text(
            text = label,
            fontSize = Tokens.Text.LabelMediumSize,
            fontWeight = FontWeight.SemiBold,
            color = color,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            petNames.forEachIndexed { index, name ->
                val selected = index == selectedIndex
                Box(
                    modifier = Modifier
                        .size(52.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(
                            if (selected) color.copy(alpha = 0.08f)
                            else LoyThemeColors.SurfaceSecondary,
                        )
                        .then(
                            if (selected) {
                                Modifier.draw1_5Border(color, 6)
                            } else {
                                Modifier.draw1Border(LoyThemeColors.Divider, 6)
                            },
                        )
                        .clickable { onSelect(index) }
                        .padding(horizontal = Tokens.Spacing.Chip),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        PetSpriteImage(
                            pinyin = PetAssetMap.getPinyin(name),
                            petName = name,
                            size = 34.dp,
                        )
                        Text(
                            text = name,
                            fontSize = Tokens.Text.TinySize,
                            color = if (selected) color else LoyThemeColors.TextTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

/** 我方队伍选择弹窗（对齐 Flutter _showTeamPicker：ModalBottomSheet + ListTile radio + 副标题 + 不足 6 禁用）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TeamPickerSheet(
    teams: List<Team>,
    onSelect: (Team) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = Tokens.Spacing.Lg),
        ) {
            Text(
                text = stringResource(R.string.battle_assistant_select_team),
                fontWeight = FontWeight.SemiBold,
                fontSize = Tokens.Text.TitleTabSize,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
            )
            HorizontalDivider()
            teams.forEach { team ->
                val filled = team.slots.count { it.petFormId != null }
                val isFull = filled >= 6
                ListItem(
                    leadingContent = {
                        Icon(
                            imageVector = if (isFull) {
                                Icons.Filled.RadioButtonChecked
                            } else {
                                Icons.Filled.RadioButtonUnchecked
                            },
                            contentDescription = null,
                            tint = if (isFull) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                        )
                    },
                    headlineContent = {
                        Text(
                            team.name.ifBlank { stringResource(R.string.battle_assistant_unnamed_team) },
                            fontSize = Tokens.Text.BodySmallSize,
                            color = if (isFull) LoyThemeColors.TextPrimary else LoyThemeColors.TextTertiary,
                        )
                    },
                    supportingContent = {
                        Text(
                            stringResource(
                                if (isFull) R.string.battle_assistant_team_picker_count_full else R.string.battle_assistant_team_picker_count_incomplete,
                                filled,
                            ),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextSecondary,
                        )
                    },
                    colors = ListItemDefaults.colors(
                        containerColor = Color.Transparent,
                    ),
                    modifier = Modifier.clickable(enabled = isFull) { onSelect(team) },
                )
            }
        }
    }
}

/** 跳转系统悬浮窗权限设置页（Settings.ACTION_MANAGE_OVERLAY_PERMISSION，API 23+；minSdk 26 恒可用）。 */
private fun openOverlaySettings(context: Context) {
    val intent = Intent(
        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
        Uri.parse("package:${context.packageName}"),
    )
    context.startActivity(intent)
}
