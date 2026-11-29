package com.loyshowdown.feature.team.ui.screens
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.ui.graphics.Color

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.RemoveCircleOutline
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.TeamCoverage
import com.loyshowdown.core.data.model.ivsMap
import com.loyshowdown.core.ui.components.ArticleContentRenderer
import com.loyshowdown.core.ui.components.ArticleResourcePanel
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.BoxPickerSheet
import com.loyshowdown.core.ui.components.BuildPickerSheet
import com.loyshowdown.core.ui.components.EditorToolbarButton
import com.loyshowdown.core.ui.components.EditorToolbarDivider
import com.loyshowdown.core.ui.components.EditorToolbarIcons
import com.loyshowdown.core.ui.components.MarkdownBlockEditor
import com.loyshowdown.core.ui.components.MarkdownDelta
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.ResonanceMagicIcon
import com.loyshowdown.core.ui.components.ResonanceMagicPill
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkillDetailOverlay
import com.loyshowdown.core.ui.components.SlotEditorPanel
import com.loyshowdown.core.ui.components.SlotTagRef
import com.loyshowdown.core.ui.components.TagEditor
import com.loyshowdown.core.ui.components.TeamWeaknessCoverage
import com.loyshowdown.feature.team.ui.components.AdvisorFloatBall
import com.loyshowdown.feature.team.ui.components.LineupAnalysisSheet
import com.loyshowdown.feature.team.ui.components.CounterPickCard
import com.loyshowdown.feature.team.ui.components.ThreatCrossSection
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.components.RandomPetTypeSheet
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.TeammateRecommendationCard
import com.loyshowdown.core.ui.components.buildResourceTabs
import com.loyshowdown.core.ui.components.rememberMarkdownBlockEditorState
import com.loyshowdown.core.data.constants.PetAssetMap
import java.io.File
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.TeamEditViewModel
import androidx.compose.ui.res.stringResource
import kotlin.math.roundToInt
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.HarmonyTopBar

/**
 * 队伍编辑页。
 *
 * Phase 2 真实数据接入（2026-08-14）：
 * - 精灵选择 / 槽位展示走 TeamEditViewModel → PetRepository → Rust Core（594 真实精灵），
 *   替代原本地 mockPets（模拟队伍从 SharedPreferences 持久化）。
 * - 队伍持久化仍为 SharedPreferences（TeamRepository），后续由 Rust Core 替换。
 *
 * Phase 3 功能补齐（2026-08-21，对齐 Flutter team_edit_page.dart）：
 * - 队伍分析区：TeamWeaknessCoverage 六维（定位/攻向/弱点/易被克制/抵抗/打击面），
 *   计算由 VM 经 PetPositionAnalyzer 纯函数完成；队友推荐（0<成员<6）TeammateRecommendationCard。
 * - 公开/私有模式横幅（点击直接切换，保存按钮文案「保存/发布」随模式切换）。
 * - 共鸣魔法数据驱动菜单（首项「不携带」，选中态按 itemId 比较）。
 * - 队伍标签 TagEditor（默认标签 + 自定义标签输入）。
 * - 保存前合理性校验（未配置共鸣魔法 / 精灵未携带技能 → 确认对话框）。
 * - 阵容码导入：预校验（「请先复制适用的阵容码」）+ 导入确认（精灵数量 + 共鸣魔法名）。
 * - 6 槽位长按拖拽排序（detectDragGesturesAfterLongPress，对齐 Flutter ReorderableListView._onSlotReorder）。
 * - 草稿（2026-08-21，对齐 Flutter team_draft_provider + team_list_page._showDraftRecoveryDialog）：
 *   新建模式（teamId 为空）加载时检测草稿，有则弹「继续上次的编辑？」对话框
 *   （默认「继续」FilledButton 恢复 / 「新建」TextButton 清除草稿）；
 *   返回（TopAppBar 返回按钮 + 系统返回手势 BackHandler）时新建未保存 → 存草稿；
 *   保存成功后自动清除草稿。
 *
 * 功能：队伍名称输入、6 槽位横排（点击弹底层面板选精灵、右上角移除）、保存/发布、
 * 已保存队伍列表（加载/删除）、技能/性格/血脉/个体值配置、共鸣魔法、标签与描述。
 *
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）、L2-015~018
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun TeamEditScreen(
    navController: NavController,
    teamId: String? = null,
    autoImportClipboard: Boolean = false,
    tempLineupImport: Boolean = false,
    scanResult: String = "",
    /** 扫描页解码「导入队伍」带入的阵容码（ADR-063 D4；非空时自动预填导入对话框并解析）。 */
    scanImportCode: String = "",
    /**
     * 扫码原图落盘路径（2026-10-27）：修正界面内对照原图逐条核对缺失项。
     * 空串 = 无图（粘贴导入 / OCR 旁路 / 落盘失败），此时不渲染对照区。
     */
    scanImagePath: String = "",
) {
    val context = LocalContext.current
    val viewModel: TeamEditViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    // 页面滚动状态（供回到顶部浮球判定显隐）。
    val scrollState = rememberScrollState()

    // g1 修复（2026-08-21）：带 teamId 进入时加载对应队伍（编辑已有队伍），
    // 否则保持新建空队伍状态。
    LaunchedEffect(teamId) {
        if (!teamId.isNullOrEmpty()) {
            viewModel.loadTeamById(teamId)
        }
    }

    // 临时阵容去编辑预填（2026-08-22，对齐 Flutter TempLineupPanel._goToEdit）：
    // 列表页/详情页面板「去编辑」跳转带入 tempLineup=1，VM 读取 TempLineupStore
    // 预填槽位并清空（草稿消费语义）；空阵容时静默跳过。
    LaunchedEffect(tempLineupImport) {
        if (tempLineupImport) {
            viewModel.fillSlotsFromTempLineup()
        }
    }

    // 阵容截图识别结果预填（P0-5，2026-09-01，对齐 Flutter TeamEditPage.initialScanResult）：
    // 扫描结果页「确认导入阵容」带入 scanResult（LineupRecognizerResult.toJson），
    // 静默填充槽位/队伍名/共鸣魔法（无确认弹窗，区别于阵容码 importConfirm 流程）。
    LaunchedEffect(scanResult) {
        if (scanResult.isNotBlank()) {
            viewModel.fillSlotsFromScanResult(scanResult)
        }
    }

    // 阵容码导入（2026-08-22，对齐 Flutter autoImportClipboard）：
    // 队伍列表「剪贴板导入」FAB 带入，读取剪贴板文本预填导入对话框（用户点「导入」确认）。
    LaunchedEffect(autoImportClipboard) {
        if (autoImportClipboard) {
            val clipboard = context.getSystemService(
                android.content.Context.CLIPBOARD_SERVICE,
            ) as android.content.ClipboardManager
            val text = clipboard.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString()
            if (!text.isNullOrBlank()) {
                viewModel.openImportDialog()
                viewModel.updateLineupCodeText(text)
            }
        }
    }

    // 扫描页解码「导入队伍」自动导入（ADR-063 D4，2026-09-25）：
    // LineupScanScreen 携带 scanImportCode 直跳本页；预填导入对话框并自动解析
    // （停在确认态，用户点「确认导入」才落槽，与手动粘贴同一确认链路）。
    LaunchedEffect(scanImportCode) {
        if (scanImportCode.isNotBlank()) {
            viewModel.openImportDialog()
            viewModel.updateLineupCodeText(scanImportCode)
            viewModel.importLineupCode()
        }
    }

    // 草稿恢复（2026-08-21，对齐 Flutter team_list_page._navigateToEdit 的草稿检测）：
    // 仅新建模式（teamId 为空）检测；存在有内容的草稿时弹「继续上次的编辑？」对话框。
    // 关闭对话框 → 不跳转不恢复；「继续」→ restoreDraft；「新建」→ clearDraft 保持空队伍。
    // 临时阵容预填（tempLineupImport=true）时跳过草稿对话框（草稿已被去编辑预填覆盖，
    // 对齐 Flutter：TeamEditPage(team: team) 预填模式不触发草稿恢复）。
    var pendingDraft by remember { mutableStateOf<TeamEditViewModel.TeamDraft?>(null) }
    LaunchedEffect(teamId, tempLineupImport) {
        if (teamId.isNullOrEmpty() && !tempLineupImport) {
            pendingDraft = viewModel.loadDraft()
        }
    }

    // g2 提示用 Snackbar（对齐 Flutter _showError 的 SnackBar；系统 Toast 不在 Compose 语义树内，无法被 B3 断言捕获）。
    val snackbarHostState = remember { SnackbarHostState() }

    // g2 同家族拦截提示（2026-08-21）：blockMessage 由 ViewModel 设置，
    // Snackbar 展示后清空，避免重复弹出。
    LaunchedEffect(uiState.blockMessage) {
        uiState.blockMessage?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearBlockMessage()
        }
    }

    // 保存/发布成功 → pop 返回列表页（对齐 Flutter _onSave 成功后 Navigator.pop）。
    // 2026-08-24（P0-1/P1-1）：保存语义修复配套——保存成功后自动返回，
    // 不再停留在编辑页等待用户手动返回。
    LaunchedEffect(uiState.saveCompleted) {
        if (uiState.saveCompleted) {
            viewModel.consumeSaveCompleted()
            navController.popBackStack()
        }
    }

    var showPetSelector by remember { mutableStateOf(false) }
    // 随机精灵「指定属性」二级面板（2026-08-24：点选精灵面板「随机精灵」入口后弹出，选择属性入槽）。
    var showRandomTypePicker by remember { mutableStateOf(false) }
    // 行内编辑面板（对齐 Flutter TeamMemberEditor：点已填槽 → 页面内嵌展开，非模态弹层）。
    var showSlotEditor by remember { mutableStateOf(false) }
    var showTeamCodeDialog by remember { mutableStateOf(false) }
    var teamCodeText by remember { mutableStateOf("") }
    var isImportMode by remember { mutableStateOf(true) }

    // P2-4：分享选项 BottomSheet 状态（分享按钮弹「图片分享/复制阵容码」）。
    var showShareSheet by remember { mutableStateOf(false) }
    // B4-8「使用已有配置」弹层（槽位配置面板上方入口；选中整组套用到当前编辑槽位）。
    var showSlotBuildPicker by remember { mutableStateOf(false) }
    // ADR-301「从盒子选择」弹层（选宠面板快捷入口；选中把盒子真实养成预填进编辑槽位）。
    var showBoxPicker by remember { mutableStateOf(false) }
    var pendingShareCode by remember { mutableStateOf<String?>(null) }

    // 长按拖拽排序状态（对齐 Flutter _onSlotReorder；null = 未在拖拽）。
    var slotDrag by remember { mutableStateOf<SlotDragState?>(null) }

    // 输入本地化（2026-08-31 性能优化）：队伍名/描述 TextField 击键只改本地 state，
    // 失焦或保存/返回时回写 VM，避免每次击键触发整页重组（原实现直接写 uiState）。
    // VM 外部变化（加载队伍/导入/恢复草稿）经 LaunchedEffect 同步回本地。
    var teamNameLocal by remember { mutableStateOf(uiState.teamName) }
    LaunchedEffect(uiState.teamName) {
        if (teamNameLocal != uiState.teamName) teamNameLocal = uiState.teamName
    }
    var descLocal by remember { mutableStateOf(uiState.description) }
    LaunchedEffect(uiState.description) {
        if (descLocal != uiState.description) descLocal = uiState.description
    }

    // 技能详情浮窗（2026-08-27 对齐 Flutter _skillDetailSkill：点技能池/已填技能槽 →
    // 页面顶部浮层展示；开/关技能选择面板联动清除）。渲染见 Scaffold 内容 Box 内的
    // TeamSkillDetailOverlay（Positioned top:0 语义，不改变底层布局）。
    var slotDetailSkill by remember { mutableStateOf<Skill?>(null) }
    // 详情随编辑会话结束 / 切换精灵而清除（避免孤立浮窗挂在页面上）。
    LaunchedEffect(
        uiState.editingSlotIndex,
        uiState.slots.getOrNull(uiState.editingSlotIndex ?: -1)?.petFormId,
    ) {
        slotDetailSkill = null
    }

    Scaffold(
        // USS 统一标识：与 Flutter TeamEditPage Scaffold key 同名（B3 走查定位）。
        modifier = Modifier.semantics { testTag = "scaffold_team_edit" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                // 标题随模式切换（对齐 Flutter widget.team == null ? '新建队伍' : '编辑队伍'）。
                title = { Text(if (teamId.isNullOrEmpty()) "新建队伍" else "编辑队伍") },
                navigationIcon = {
                    IconButton(onClick = {
                        // 返回前回写本地输入（避免未失焦时草稿/返回丢最新输入）。
                        viewModel.updateTeamName(teamNameLocal)
                        viewModel.updateDescription(descLocal)
                        // 返回前按草稿逻辑处理（对齐 Flutter PopScope）：新建未保存 → 存草稿；
                        // 已保存 / 编辑已有队伍 → 不存。处理完成后再 pop。
                        scope.launch {
                            viewModel.saveDraftOnExit(teamId)
                            navController.popBackStack()
                        }
                    }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    // ── AppBar 操作组（对齐 Flutter AppBar actions：导入/复制/分享/保存） ──
                    // 导入阵容码（ADR-063 D8：读剪贴板预填，对齐队伍列表 FAB；剪贴板空
                    // 则打开空对话框由用户手动粘贴——Android 无 Web 三重门禁，直接读）。
                    IconButton(onClick = {
                        val clipboard = context.getSystemService(
                            android.content.Context.CLIPBOARD_SERVICE,
                        ) as android.content.ClipboardManager
                        val text = clipboard.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString()
                        viewModel.openImportDialog(prefill = text)
                    }) {
                        Icon(
                            Icons.Default.ContentPaste,
                            contentDescription = "从剪贴板导入阵容码",
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    // 复制阵容码（直接生成并写入剪贴板，对齐 Flutter _onCopyLineupCode）。
                    // ADR-063 D6：有导出提示（缺槽/兜底）时 Snackbar 汇总，明细在导出对话框。
                    // ADR-065 D1：复制的是**游戏原生格式完整文本**（含魔法/血脉备注，可直接
                    // 粘贴进游戏编队界面）；纯码仍经 buildExportLineupCodeOrNull 供分享/发布用。
                    IconButton(onClick = {
                        scope.launch {
                            val export = viewModel.buildLineupExportOrNull()
                            if (export != null) {
                                val clipboard = context.getSystemService(
                                    android.content.Context.CLIPBOARD_SERVICE,
                                ) as android.content.ClipboardManager
                                clipboard.setPrimaryClip(
                                    android.content.ClipData.newPlainText("阵容码", export.formattedText),
                                )
                                snackbarHostState.showSnackbar(
                                    if (export.notices.isEmpty()) "阵容码已复制（含备注，可直接粘贴进游戏）"
                                    else "阵容码已复制（含备注；${export.notices.size} 项提示，导出对话框可查看）",
                                )
                            } else {
                                snackbarHostState.showSnackbar("请先配置至少 1 只精灵")
                            }
                        }
                    }) {
                        Icon(
                            Icons.Default.ContentCopy,
                            contentDescription = "复制阵容码",
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    // 分享阵容（P2-4：先弹 BottomSheet 选「图片分享 / 链接分享」，对齐 Flutter
                    // _showShareOptions；原实现直接跳转分享页）。
                    IconButton(onClick = {
                        // 分享前回写本地输入（生成的分享链接/阵容码带最新队名）。
                        viewModel.updateTeamName(teamNameLocal)
                        viewModel.updateDescription(descLocal)
                        scope.launch {
                            val code = viewModel.buildExportLineupCodeOrNull()
                            if (code != null) {
                                pendingShareCode = code
                                showShareSheet = true
                            } else {
                                snackbarHostState.showSnackbar("请先配置至少 1 只精灵")
                            }
                        }
                    }) {
                        Icon(
                            Icons.Default.Share,
                            contentDescription = "分享阵容",
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    // 配队分析（ADR-368：整队打法 + 字段级建议；本地 FFI 零计费）
                    IconButton(
                        onClick = { viewModel.openLineupAnalysis() },
                        modifier = Modifier.semantics { testTag = "btn_lineup_analysis" },
                    ) {
                        Icon(
                            Icons.Default.Pets,
                            contentDescription = "配队分析",
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    // 保存/发布按钮（公开模式=发布、私有模式=保存；文案随模式切换，对齐 Flutter）。
                    // 2026-08-24（P1-5）：去掉空队名禁用条件——空名允许保存，VM 自动命名「队伍N」
                    // （对齐 Flutter _onSave；原实现队名空时按钮禁用，与 Flutter 行为不一致）。
                    TextButton(
                        // 保存前先回写本地输入（输入本地化：击键不改 VM，此处统一提交再保存）。
                        onClick = {
                            viewModel.updateTeamName(teamNameLocal)
                            viewModel.updateDescription(descLocal)
                            viewModel.requestSave()
                        },
                        enabled = !uiState.isSaving && uiState.slots.any { it.petFormId != null || it.slotType == "random" },
                        modifier = Modifier.semantics { testTag = "btn_save_team" },
                    ) {
                        // P2-6：保存中显示 loading（对齐 Flutter _saving 时按钮禁用 + 遮罩）。
                        if (uiState.isSaving) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                        }
                        Text(if (uiState.isSharedMode) "发布" else "保存")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        // 页面级 Box：滚动内容为底层，技能详情浮窗叠加在顶部（对齐 Flutter Stack +
        // Positioned top:0 的浮窗层语义，不改变底层布局）。
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scrollState),
        ) {
            // ADR-253 批 C：加载失败出口——旧实现 `uiState.error` 只写不读，点开已被删除的队伍
            // 会看到一个全新空编辑页（还有误保存覆盖的风险）。此处显式呈现并给返回动作。
            uiState.error?.let { loadError ->
                Surface(
                    color = LoyThemeColors.ErrorBg,
                    shape = RoundedCornerShape(Tokens.Radius.Sm),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                ) {
                    Row(
                        modifier = Modifier.padding(
                            horizontal = Tokens.Spacing.Sm,
                            vertical = Tokens.Spacing.Xs,
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = loadError,
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.Error,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { navController.popBackStack() }) {
                            Text("返回队伍列表", fontSize = Tokens.Text.CaptionSize)
                        }
                    }
                }
            }
            // ── 公开/私有模式横幅（对齐 Flutter _buildModeBanner，点击直接切换无确认弹窗） ──
            // 私有=灰底 + cloud_off +「私有阵容 · 保存在本地和云端，仅自己可见」；
            // 公开=橙色淡底 + cloud_done +「公开阵容 · 同步共享到阵容广场」。
            val isSharedMode = uiState.isSharedMode
            // 模式横幅：material3 无 InkWell，改用 Box + clickable（对齐 Flutter GestureDetector）。
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .clickable(onClick = viewModel::toggleSharedMode),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(
                            if (isSharedMode) LoyThemeColors.Warning.copy(alpha = 0.1f)
                            else LoyThemeColors.SurfaceSecondary,
                        )
                        .border(
                            width = 1.dp,
                            color = if (isSharedMode) LoyThemeColors.Warning.copy(alpha = 0.3f)
                            else LoyThemeColors.Divider,
                            shape = RoundedCornerShape(Tokens.Radius.Sm),
                        )
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = if (isSharedMode) Icons.Filled.CloudDone else Icons.Filled.CloudOff,
                        contentDescription = null,
                        tint = if (isSharedMode) LoyThemeColors.Warning else LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = if (isSharedMode) "公开阵容 · 同步共享到阵容广场"
                        else "私有阵容 · 保存在本地和云端，仅自己可见",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                        color = if (isSharedMode) LoyThemeColors.Warning else LoyThemeColors.TextSecondary,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        imageVector = Icons.Filled.SwapHoriz,
                        contentDescription = "切换公开/私有模式",
                        tint = if (isSharedMode) LoyThemeColors.Warning else LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }

            // ── 队伍名称 ──
            OutlinedTextField(
                value = teamNameLocal,
                // 击键仅改本地 state（不触发 VM 整页重组），失焦时回写 VM。
                onValueChange = { teamNameLocal = it },
                label = { Text("队伍名称") },
                placeholder = { Text("留空则自动命名，如：排位主队") },
                singleLine = true,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                modifier = Modifier
                    // B3 走查定位（对齐剧本 input key=team_name）。
                    .semantics { testTag = "team_name" }
                    // onFocusChanged 并非 OutlinedTextField 参数，需挂在 Modifier 上；
                    // 失焦时回写 VM（击键时不触发，避免整页重组）。
                    .onFocusChanged { if (!it.isFocused) viewModel.updateTeamName(teamNameLocal) }
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Md),
            )

            // ── 队伍成员（对齐 Flutter _buildSlotSelectors：标题行 + 右侧共鸣魔法图标按钮） ──
            // 标题行：左「队伍成员（最多6只）」+ 右共鸣魔法 pill 按钮（Flutter 2026-07-27 布局）。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg)
                    .padding(top = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "队伍成员（最多6只）",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                ResonanceMagicPill(
                    selected = uiState.resonanceMagics.firstOrNull { it.itemId == uiState.resonanceMagicId },
                    magics = uiState.resonanceMagics,
                    onSelect = viewModel::setResonanceMagic,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 6 槽位横排（自适应槽宽，对齐 Flutter _buildHorizontalPetSlots 的 LayoutBuilder
            // 计算：槽宽 = (可用宽 - 5×间距) / 6，夹在 40~72dp）。
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg),
            ) {
                val spacing = 8.dp
                val slotSize = ((maxWidth - spacing * 5) / 6).coerceIn(40.dp, 72.dp)
                // 槽位拖拽间距（px）= 槽宽 + 间距，用于把累计位移换算为目标索引（对齐 Flutter 换位判定）。
                val slotPitchPx = with(LocalDensity.current) { (slotSize + spacing).toPx() }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing),
                ) {
                    uiState.slots.forEachIndexed { index, slot ->
                        val pet = slot.petFormId?.let { id ->
                            uiState.availablePets.firstOrNull { it.id == id }
                        }
                        if (slot.slotType == "random") {
                            // 随机精灵位：小爪子占位卡（拖拽排序同常规槽位）。
                            // 2026-11-02 用户口径：槽位不再挂移除叉叉——点击选中后，下方渲染
                            // 随机精灵配置卡（右上「移除精灵」），移除入口收敛到配置卡。
                            val drag = slotDrag
                            val isDragging = drag?.startIndex == index
                            val dragOffsetX = if (isDragging) drag?.offsetX ?: 0f else 0f
                            PetSlotCard(
                                pet = null,
                                isRandom = true,
                                randomType = slot.randomType,
                                tag = "slot_pos_$index",
                                slotSize = slotSize,
                                isSelected = uiState.selectedSlotIndex == index,
                                onClick = {
                                    // 随机槽被选中 → 展开随机精灵配置卡；同时收起上一只精灵的编辑面板
                                    viewModel.selectSlot(index)
                                    viewModel.closeSkillConfig()
                                    showSlotEditor = false
                                },
                                modifier = Modifier
                                    .zIndex(if (isDragging) 1f else 0f)
                                    .scale(if (isDragging) 1.05f else 1f)
                                    .offset { IntOffset(x = dragOffsetX.roundToInt(), y = 0) }
                                    .shadow(
                                        elevation = if (isDragging) 8.dp else 0.dp,
                                        shape = RoundedCornerShape(Tokens.Radius.Md),
                                        clip = false,
                                    )
                                    .pointerInput(index) {
                                        detectDragGesturesAfterLongPress(
                                            onDragStart = {
                                                slotDrag = SlotDragState(
                                                    startIndex = index,
                                                    offsetX = 0f,
                                                    targetIndex = index,
                                                )
                                            },
                                            onDrag = { change, dragAmount ->
                                                change.consume()
                                                slotDrag = slotDrag?.let { d ->
                                                    val offsetX = d.offsetX + dragAmount.x
                                                    val target = (d.startIndex + (offsetX / slotPitchPx).roundToInt())
                                                        .coerceIn(0, uiState.slots.size - 1)
                                                    d.copy(offsetX = offsetX, targetIndex = target)
                                                }
                                            },
                                            onDragEnd = {
                                                slotDrag?.let { d ->
                                                    if (d.targetIndex != d.startIndex) {
                                                        viewModel.reorderSlot(d.startIndex, d.targetIndex)
                                                    }
                                                }
                                                slotDrag = null
                                            },
                                            onDragCancel = { slotDrag = null },
                                        )
                                    },
                            )
                        } else if (pet != null) {
                            // 长按拖拽排序（对齐 Flutter ReorderableDragStartListener 嵌套 GestureDetector：
                            // 点击仍走槽位内部 clickable，长按后手势竞技场转交拖拽）。
                            val drag = slotDrag
                            val isDragging = drag?.startIndex == index
                            val dragOffsetX = if (isDragging) drag?.offsetX ?: 0f else 0f
                            PetSlotCard(
                                pet = pet,
                                tag = "slot_pos_$index",
                                slotSize = slotSize,
                                isSelected = uiState.editingSlotIndex == index,
                                onClick = {
                                    // 对齐 Flutter：点已填槽 → 行内展开编辑面板（非模态弹层）。
                                    // 修复（2026-08-24）：openSkillConfig 加载该精灵可学技能到
                                    // uiState.slotSkills（原实现只 selectSlot，slotSkills 恒空导致
                                    // 编辑面板技能池为空、无法配置技能）。
                                    viewModel.selectSlot(index)
                                    viewModel.openSkillConfig(index)
                                    showSlotEditor = true
                                },
                                modifier = Modifier
                                    .zIndex(if (isDragging) 1f else 0f)
                                    .scale(if (isDragging) 1.05f else 1f)
                                    // 拖动中项跟随手指（松手复位；对齐 Flutter proxyDecorator 的视觉抬升）。
                                    .offset { IntOffset(x = dragOffsetX.roundToInt(), y = 0) }
                                    .shadow(
                                        elevation = if (isDragging) 8.dp else 0.dp,
                                        shape = RoundedCornerShape(Tokens.Radius.Md),
                                        clip = false,
                                    )
                                    .pointerInput(index) {
                                        detectDragGesturesAfterLongPress(
                                            onDragStart = {
                                                slotDrag = SlotDragState(
                                                    startIndex = index,
                                                    offsetX = 0f,
                                                    targetIndex = index,
                                                )
                                            },
                                            onDrag = { change, dragAmount ->
                                                change.consume()
                                                slotDrag = slotDrag?.let { d ->
                                                    val offsetX = d.offsetX + dragAmount.x
                                                    // 累计位移 ÷ 槽位间距 → 目标索引（对齐 Flutter 换位判定）。
                                                    val target = (d.startIndex + (offsetX / slotPitchPx).roundToInt())
                                                        .coerceIn(0, uiState.slots.size - 1)
                                                    d.copy(offsetX = offsetX, targetIndex = target)
                                                }
                                            },
                                            onDragEnd = {
                                                slotDrag?.let { d ->
                                                    if (d.targetIndex != d.startIndex) {
                                                        viewModel.reorderSlot(d.startIndex, d.targetIndex)
                                                    }
                                                }
                                                slotDrag = null
                                            },
                                            onDragCancel = { slotDrag = null },
                                        )
                                    },
                            )
                        } else {
                            PetSlotCard(
                                pet = null,
                                tag = "slot_pos_$index",
                                slotSize = slotSize,
                                isSelected = false,
                                onClick = {
                                    // 空槽点击 = 新增精灵唯一入口；同时收起上一只精灵的编辑面板
                                    viewModel.selectSlot(index)
                                    viewModel.closeSkillConfig()
                                    showSlotEditor = false
                                    showPetSelector = true
                                },
                            )
                        }
                    }
                }
            }

            // ── 行内编辑面板（点已填槽展开，对齐 Flutter TeamMemberEditor 行内卡片） ──
            val editorIndex = uiState.editingSlotIndex
            if (showSlotEditor && editorIndex != null) {
                val editorSlot = uiState.slots.getOrNull(editorIndex)
                val editorPet = editorSlot?.petFormId?.let { id ->
                    uiState.availablePets.firstOrNull { it.id == id }
                }
                if (editorPet != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    // P1-3 形态选择：同 petName 的非首领形态列表（对齐 Flutter Pet.forms；
                    // 从已缓存 availablePets 过滤，语义见 PetRepository.formsByName）。
                    // 2026-08-24（数据契约缺口）：以 formType != "leader" 判定首领（权威字段），
                    // 源库 is_leader_form 列未填（全 0），"霜翼领主/鸭吉吉国王"等首领不可被误选为普通形态。
                    val slotForms = uiState.availablePets
                        .filter { it.petName == editorPet.petName && it.formType != "leader" }
                    SlotEditorPanel(
                        pet = editorPet,
                        skillPool = uiState.slotSkills,
                        selectedSkillIds = editorSlot?.skills ?: emptyList(),
                        nature = editorSlot?.nature,
                        bloodline = editorSlot?.bloodline,
                        ivs = editorSlot?.ivsMap() ?: emptyMap(),
                        onSkillToggle = viewModel::toggleSlotSkill,
                        onSkillReorder = viewModel::reorderSlotSkill,
                        onRemoveSlotSkill = viewModel::removeSlotSkill,
                        onNatureChange = viewModel::updateSlotNature,
                        onBloodlineChange = { viewModel.updateSlotBloodline(it) },
                        onIvChange = viewModel::updateSlotIv,
                        // 咕噜球（"契约的形状"特性持有者；BallType.name 字符串 → 枚举，未知兜底 null）
                        ballType = editorSlot?.ballType?.let { name ->
                            BallType.entries.firstOrNull { it.name == name }
                        },
                        onBallTypeChange = viewModel::updateSlotBallType,
                        // P1-4：头部定位标签数据源 + 点击分发到 VM explain* 生成规则说明
                        position = uiState.slotPosition,
                        onExplainPosition = { ref ->
                            when (ref) {
                                is SlotTagRef.Main -> viewModel.explainSlotPosition(ref.position)
                                is SlotTagRef.Role -> viewModel.explainSlotTeamRole(ref.role)
                                SlotTagRef.MarkClear -> viewModel.explainSlotMarkClear()
                            }
                        },
                        // P1-3：形态选择（切换 = VM switchSlotForm：清空技能/调血脉/重载技能池）
                        forms = slotForms,
                        onSwitchForm = viewModel::switchSlotForm,
                        // P0 数据源闭环（2026-08-25）：技能结构化效果（skill_effects 表）
                        fetchSkillEffects = viewModel::skillEffectsForSkill,
                        // 2026-08-27：技能详情浮窗页面顶部渲染（对齐 Flutter SkillDetailPopup）。
                        onSkillDetailChange = { slotDetailSkill = it },
                        // 首领血脉仅对存在首领形态的精灵提供（对齐 Flutter canHaveLeader）。
                        showLeaderBloodline = uiState.availablePets.any {
                            it.petName == editorPet.petName && it.formType == "leader"
                        },
                        // 技能选择器分类方式（2026-10-04 用户设置，DataStore → UiState 下传）。
                        skillGroupMode = uiState.skillGroupMode,
                        // AD-408 AD-1（2026-11-25）：技能 tab 内嵌传动预览。
                        // 触发判定（4 槽全满 + 任一技能传动值 > 0）与引擎计算均在 VM；
                        // 2026-11-28 v1.1：卡片默认展开、不再有「打开完整传动模拟」深链出口
                        //（工具页无额外能力，跳过去等于重选技能）。
                        transmissionPreview = uiState.transmissionPreview,
                        onChangePet = {
                            viewModel.selectSlot(editorIndex)
                            showSlotEditor = false
                            showPetSelector = true
                        },
                        onRemovePet = {
                            viewModel.removePetFromSlot(editorIndex)
                            showSlotEditor = false
                        },
                    )
                }
            }

            // ── 随机精灵位配置卡（ADR-254 D6，2026-11-02 用户口径） ──
            // 槽位小头像不再挂移除叉：随机槽被选中时渲染最小配置卡（标题 + 右上「移除精灵」），
            // 保证「取消叉叉」不产生「随机槽删不掉」的死角。随机槽不绑定具体精灵，故无血脉/资质/技能可配。
            val selectedSlotIndex = uiState.selectedSlotIndex
            val selectedSlot = selectedSlotIndex?.let { uiState.slots.getOrNull(it) }
            if (selectedSlotIndex != null && selectedSlot?.slotType == "random") {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                RandomSlotConfigCard(
                    randomType = selectedSlot.randomType,
                    onChangePet = {
                        viewModel.selectSlot(selectedSlotIndex)
                        showSlotEditor = false
                        showPetSelector = true
                    },
                    onRemove = { viewModel.removePetFromSlot(selectedSlotIndex) },
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 队伍分析区（六维，对齐 Flutter _buildTeamAnalysisSection） ──
            // 计算全部由 VM 经 PetPositionAnalyzer 纯函数完成（chart 来自 Rust
            // getFullTypeChart），本组件只渲染 TeamWeaknessCoverage 结果；
            // 队友推荐仅在「阵容已有精灵且未满 6 只」时展示（一次只推一个）。
            uiState.teamPositions?.let { positions ->
                TeamWeaknessCoverage(
                    memberCount = uiState.slots.count { it.petFormId != null },
                    positions = positions,
                    weaknessCounts = uiState.teamWeaknessCounts,
                    resistanceCounts = uiState.teamResistanceCounts,
                    coverage = uiState.teamPetCoverage
                        ?: TeamCoverage(covered = emptySet(), superEffective = emptySet()),
                    // ADR-312：抵抗面/打击面 chip 点击轻提示（克制表加载后由 VM 预生成）
                    typeHints = uiState.typeHints,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                )

                // 弱点×热门威胁交叉（ADR-060 AD-10：易被克制 → 热门威胁精灵小头像
                // + 它打我的属性倍率 + 我方可克面；threatCrossViewJson 引擎口径）。
                if (uiState.threatCross.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    ThreatCrossSection(rows = uiState.threatCross)
                }

                // AI 反制推荐（ADR-060 v2.2 · AD-12 唯一推荐入口：伤害实证 + 配好 + 理由；
                // 合并旧「队友推荐（拦截倾泻）」与「AI 完善」两入口——v2.2 用户裁定，
                // 旧两卡 UI 下线、能力层保留）。
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                CounterPickCard(
                    pick = uiState.v2Pick,
                    onAdopt = viewModel::adoptV2Pick,
                    onRotate = viewModel::rotateV2Pick,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                )

                // 旧队友推荐卡（ADR-040 能力层保留：VM buildSimplifiedRecommendation / addRecommendedBuild
                // 均在；UI 已由 v2.2 CounterPickCard 合并取代——用户裁定「只推荐一个精灵」，故不渲染）。

                // AI 完善卡（ADR-040 能力层保留：VM generateAiProposal / adoptAiProposal / rotateAiProposal
                // 均在；UI 已由 v2.2 CounterPickCard 合并取代——用户裁定入口合并，故不渲染）。
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 标签与描述（2026-08-22 对齐 Flutter _buildTagsAndDescription 顺序：
            //    描述在上、标签在下；描述为多行纯文本降级，标签为默认标签 chips 切换） ──
            SectionTitle("标签与描述")
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Card(
                shape = RoundedCornerShape(Tokens.Radius.Lg),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                    // B4-8 富文本阵容思路（对齐 Web TeamEditPage MarkdownEditor：格式工具栏 +
                    // 编辑/预览双态 + 资源引用标记【精灵:xx】插入；自 ArticleEditorScreen 共享件下沉复用）。
                    // 存储契约不变：本地存纯文本标记串（markdown + 【类型:…】），发布时编码
                    // Delta JSON（见 TeamEditViewModel.confirmPublish，对齐 Web mdToDeltaJson）。
                    var descPreview by remember { mutableStateOf(false) }
                    var showDescResourcePanel by remember { mutableStateOf(false) }
                    var showDescLinkDialog by remember { mutableStateOf(false) }
                    var fullscreenDesc by remember { mutableStateOf<String?>(null) }
                    val descEditorState = rememberMarkdownBlockEditorState()
                    // 编辑/预览 pill（对齐 Web MarkdownEditor 的 edit/preview 切换）。
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Pill))
                                .background(LoyThemeColors.SurfaceSecondary),
                        ) {
                            TextButton(onClick = { descPreview = false }) {
                                Text(
                                    "编辑",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = if (!descPreview) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (!descPreview) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                                )
                            }
                            TextButton(onClick = {
                                // 切预览前回写 VM（与返回/传动跳转同一回写口径，保存链拿最新值）。
                                viewModel.updateDescription(descLocal)
                                descPreview = true
                            }) {
                                Text(
                                    "预览",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = if (descPreview) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (descPreview) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                                )
                            }
                        }
                        Spacer(Modifier.weight(1f))
                        // 全屏编辑按钮（对齐 Flutter _showFullScreenDescriptionEditor，保留既有能力）
                        IconButton(onClick = { fullscreenDesc = descLocal }) {
                            Icon(
                                imageVector = Icons.Filled.Fullscreen,
                                contentDescription = "展开编辑",
                                tint = LoyThemeColors.TextSecondary,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                    if (descPreview) {
                        // 预览：与广场详情同渲染链（标记串 → Delta JSON → ArticleContentRenderer）。
                        if (descLocal.isBlank()) {
                            Text(
                                "暂无内容",
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextTertiary,
                                modifier = Modifier.padding(vertical = Tokens.Spacing.Md),
                            )
                        } else {
                            // B58：预览态不传 onGameEmbedClick = 资源引用仅呈现「图标 + 名称」
                            // 不可点击（对齐 Web 编辑器预览 interactive=false 防误触跳离编辑态）。
                            ArticleContentRenderer(
                                contentJson = MarkdownDelta.markdownToDelta(descLocal).toString(),
                            )
                        }
                    } else {
                        // 格式工具栏（按钮原子共享自 :core:ui；加粗 ** / 斜体 *，对齐 Web mdToDelta 语法）。
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            EditorToolbarButton(EditorToolbarIcons.Bold, "B") { descEditorState.toggleWrap("**") }
                            EditorToolbarButton(EditorToolbarIcons.Italic, "I") { descEditorState.toggleWrap("*") }
                            EditorToolbarButton(EditorToolbarIcons.Strikethrough, "S") { descEditorState.toggleWrap("~~") }
                            EditorToolbarDivider()
                            EditorToolbarButton(EditorToolbarIcons.ListBullet, "•") { descEditorState.toggleLinePrefix("- ") }
                            EditorToolbarButton(EditorToolbarIcons.Quote, "❝") { descEditorState.toggleLinePrefix("> ") }
                            EditorToolbarDivider()
                            EditorToolbarButton(EditorToolbarIcons.Link, "🔗") { showDescLinkDialog = true }
                            EditorToolbarButton(EditorToolbarIcons.Add, "资源") { showDescResourcePanel = !showDescResourcePanel }
                        }
                        // 资源引用面板（六类词库，点击插入【精灵:xx】等标记到光标处）。
                        if (showDescResourcePanel) {
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            ArticleResourcePanel(tabs = buildResourceTabs(uiState.resourceLexicon, descEditorState))
                        }
                        MarkdownBlockEditor(
                            fullText = descLocal,
                            // 击键仅改本地 state（不触发 VM 整页重组）；VM 回写点 = 切预览 /
                            // 全屏完成 / 返回 / 传动跳转 / 分享菜单（既有口径不变）。
                            onFullTextChange = { descLocal = it },
                            state = descEditorState,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 96.dp),
                        )
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    // 标签编辑器（对齐 Flutter TagEditor：默认标签点选 + 自定义标签输入）。
                    TagEditor(
                        selectedTags = uiState.tags.toSet(),
                        defaultTags = TeamEditViewModel.DEFAULT_TAGS,
                        onChanged = viewModel::setTags,
                        labelText = "标签",
                    )
                    // 全屏描述编辑对话框（对齐 Flutter _FullScreenDescriptionEditor：
                    // 全屏 Dialog 内编辑本地副本，点「完成」回写 VM）。
                    fullscreenDesc?.let { initial ->
                        Dialog(
                            onDismissRequest = { fullscreenDesc = null },
                            properties = DialogProperties(usePlatformDefaultWidth = false),
                        ) {
                            var localText by remember { mutableStateOf(initial) }
                            Surface(
                                modifier = Modifier.fillMaxSize(),
                                color = MaterialTheme.colorScheme.surface,
                            ) {
                                Column {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = Tokens.Spacing.Sm),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = "编辑阵容思路",
                                            style = MaterialTheme.typography.titleMedium,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextButton(
                                            onClick = {
                                                viewModel.updateDescription(localText)
                                                fullscreenDesc = null
                                            },
                                        ) {
                                            Text("完成")
                                        }
                                    }
                                    OutlinedTextField(
                                        value = localText,
                                        onValueChange = { localText = it },
                                        placeholder = { Text("介绍你的阵容思路、搭配逻辑等") },
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .weight(1f)
                                            .padding(horizontal = Tokens.Spacing.Md),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // ── 技能详情浮窗（页面顶部悬浮，2026-08-27 对齐 Flutter SkillDetailPopup） ──
        // 点击技能池/已填技能槽展示；关闭按钮 / 开关技能选择面板联动清除。
        // 浮窗关联形态 uid（2026-09-14 · p3-3）：技能详情来自「正在编辑的槽位」，
        // 与 slotDetailSkill 同生命周期（编辑槽变化时上方 LaunchedEffect 已清除浮窗），
        // 供「传动」名词跳转传动模拟页携带 `?form=` 做形态级预选。
        val detailSlotFormUid = uiState.editingSlotIndex
            ?.let { uiState.slots.getOrNull(it)?.petFormId }
        slotDetailSkill?.let { skill ->
            SkillDetailOverlay(
                skill = skill,
                onClose = { slotDetailSkill = null },
                fetchSkillEffects = viewModel::skillEffectsForSkill,
                // 「传动」跳转前回写本地输入（与 TopAppBar 返回按钮 / BackHandler 同一回写口径），
                // 再携带来源页（阵容编辑）+ 当前编辑槽位形态 uid 跳转传动模拟页。
                onTermTransmissionClick = {
                    viewModel.updateTeamName(teamNameLocal)
                    viewModel.updateDescription(descLocal)
                    navController.navigate(
                        transmissionRoute(
                            form = detailSlotFormUid,
                            from = TransmissionSourcePages.TEAM_EDIT,
                        ),
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            )
        }

        // AI 军师悬浮球（ADR-060 v1.7 M4-Android · AD-7 + ADR-076 P3b LLM 对话接入：
        // 拟人化悬浮球 + 漫画气泡 + 面板（待机语/威胁交叉/反制推荐 + SSE 对话流 + 配队提案卡）。
        // 抬高 88dp 避让 Scaffold 的 BackToTopFab；赛前域，CORR-BATTLE-006 边界不受影响。
        val advisorSpeech = remember(uiState.teamWeaknessCounts, uiState.slots) {
            val configured = uiState.slots.count { it.petFormId != null }
            val topWeak = uiState.teamWeaknessCounts.entries
                .filter { it.value >= 2 }
                .maxByOrNull { it.value }
            when {
                configured == 0 -> "把精灵加进阵容，我来帮你把关克属和耐久！"
                // 说人话（用户 2026-09-24 口径，与 Web/Windows 同句）：不写「草×4」——「×N」
                // 极易被读成伤害倍率；改为「你这队伍有 4 只精灵被草系克制」。
                // 属性名取 Tokens.Type.zhNames（中文名唯一真相源，CORR-LINEUP-001），
                // 兜底也用中文（旧写法兜底会直出英文枚举，违反 UI 规范 §3.3）。
                topWeak != null ->
                    "你这队伍有 " + topWeak.value + " 只精灵被" +
                        (Tokens.Type.zhNames[topWeak.key.lowercase()] ?: "普通") + "系克制，点我问怎么补！"
                else -> "阵容克属面我看过了，有问题随时问我！"
            }
        }
        AdvisorFloatBall(
            idleSpeech = advisorSpeech,
            threatCross = uiState.threatCross,
            v2Pick = uiState.v2Pick,
            messages = uiState.aiMessages,
            streaming = uiState.aiStreaming,
            profileMissing = uiState.aiProfileMissing,
            onAsk = viewModel::askAdvisor,
            onAdoptProposal = viewModel::adoptAiProposalCard,
            modifier = Modifier.align(Alignment.BottomEnd),
        )
        }
    }

    // 系统返回手势：先按草稿逻辑处理再 pop（对齐 Flutter PopScope.onPopInvokedWithResult；
    // 与 TopAppBar 返回按钮共用 saveDraftOnExit，编辑已有队伍 / 已保存时不落草稿）。
    BackHandler {
        // 回写本地输入后再存草稿（对齐 TopAppBar 返回按钮）。
        viewModel.updateTeamName(teamNameLocal)
        viewModel.updateDescription(descLocal)
        scope.launch {
            viewModel.saveDraftOnExit(teamId)
            navController.popBackStack()
        }
    }

    // ── 草稿恢复确认对话框（对齐 Flutter team_list_page._showDraftRecoveryDialog） ──
    // 默认选项「继续」（FilledButton 高亮）；「新建」（TextButton）清除草稿保持空队伍；
    // 关闭对话框（onDismissRequest）→ 不跳转不恢复。
    pendingDraft?.let { draft ->
        AlertDialog(
            onDismissRequest = { pendingDraft = null },
            title = { Text("继续上次的编辑？") },
            text = { Text("检测到上次有未保存的队伍编辑，是否继续？") },
            confirmButton = {
                Button(onClick = {
                    pendingDraft = null
                    scope.launch { viewModel.restoreDraft(draft) }
                }) { Text("继续") }
            },
            dismissButton = {
                TextButton(onClick = {
                    pendingDraft = null
                    scope.launch { viewModel.clearDraft() }
                }) { Text("新建") }
            },
        )
    }

    // ── 阵容码导入/导出对话框 ──
    if (uiState.showLineupCodeDialog) {
        AlertDialog(
            onDismissRequest = { viewModel.dismissLineupCodeDialog() },
            title = { Text(if (uiState.isImportMode) "导入阵容码" else "导出阵容码") },
            text = {
                Column {
                    if (uiState.isImportMode) {
                        // 解码成功 → 进入确认态：展示替换说明 + 精灵数量 + 共鸣魔法名
                        //（P2-5，对齐 Flutter _showImportConfirmDialog 文案）。
                        val confirm = uiState.importConfirm
                        if (confirm != null) {
                            // 2026-10-27：带图导入在「导入前确认态」先展示原图，核对识别是否靠谱
                            ScanSourceImagePreview(scanImagePath)
                            Text(
                                text = "已识别到剪贴板中的阵容码，将替换当前阵容。",
                                fontSize = Tokens.Text.BodySecondarySize,
                                color = LoyThemeColors.TextSecondary,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            Text(
                                text = "精灵数量：${confirm.petCount}" +
                                    (confirm.magicName?.let { "　共鸣魔法：$it" } ?: ""),
                                fontSize = Tokens.Text.BodySecondarySize,
                                color = LoyThemeColors.TextPrimary,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            Text(
                                text = "提示：若精灵使用道具修改了性格增益，实际导入和游戏内可能会有出入",
                                fontSize = Tokens.Text.CaptionSize,
                                color = LoyThemeColors.TextTertiary,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        } else {
                            OutlinedTextField(
                                value = uiState.lineupCodeText,
                                onValueChange = viewModel::updateLineupCodeText,
                                placeholder = { Text("粘贴阵容码...") },
                                minLines = 5,
                                maxLines = 10,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            // 预校验提示：解码失败时提示先复制适用的阵容码（[TODO-导入] 完整错误分类）。
                            uiState.importMessage?.let {
                                Spacer(Modifier.height(Tokens.Spacing.Sm))
                                Text(
                                    text = it,
                                    fontSize = Tokens.Text.CaptionSize,
                                    color = if (it.startsWith("导入成功"))
                                        Tokens.BattleState.Positive
                                    else
                                        MaterialTheme.colorScheme.error,
                                )
                            }
                        }
                    } else {
                        SelectionContainer {
                            Text(
                                text = uiState.lineupCodeText,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(Tokens.Spacing.Sm),
                            )
                        }
                        // ADR-063 D6：导出提示明细（缺槽点名 / pokedexNo 兜底告知，
                        // 对齐 Web 缺槽明示口径；原实现缺槽静默跳过、用户零知情）。
                        uiState.exportNotices?.let { notices ->
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            notices.forEach { notice ->
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(
                                        Icons.Filled.WarningAmber,
                                        contentDescription = null,
                                        tint = LoyThemeColors.Warning,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                                    Text(
                                        text = notice,
                                        fontSize = Tokens.Text.CaptionSize,
                                        color = LoyThemeColors.Warning,
                                    )
                                }
                                Spacer(Modifier.height(Tokens.Spacing.Xs))
                            }
                        }
                    }
                }
            },
            confirmButton = {
                if (uiState.isImportMode) {
                    // 确认态 → 「确认导入」；否则「导入」（解码 + 预校验）。
                    val onConfirm = if (uiState.importConfirm != null) {
                        viewModel::confirmImportLineup
                    } else {
                        viewModel::importLineupCode
                    }
                    TextButton(
                        onClick = onConfirm,
                        enabled = !uiState.isLoading,
                    ) {
                        if (uiState.isLoading) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                        }
                        Text(if (uiState.importConfirm != null) "确认导入" else "导入")
                    }
                } else {
                    TextButton(
                        onClick = {
                            val clipboard = navController.context.getSystemService(
                                android.content.Context.CLIPBOARD_SERVICE
                            ) as android.content.ClipboardManager
                            clipboard.setPrimaryClip(
                                android.content.ClipData.newPlainText("阵容码", uiState.lineupCodeText)
                            )
                            viewModel.dismissLineupCodeDialog()
                        },
                    ) {
                        Text("复制")
                    }
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismissLineupCodeDialog() }) {
                    Text("取消")
                }
            },
        )
    }

    // ── 保存前合理性校验确认对话框（对齐 Flutter _showValidationConfirmDialog） ──
    // 否=FilledButton（高亮、居左，推荐返回修正）；是，保存=TextButton（次要、居右）。
    uiState.pendingSaveCheck?.let { message ->
        AlertDialog(
            onDismissRequest = viewModel::cancelSave,
            title = { Text("保存确认") },
            text = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        Icons.Filled.WarningAmber,
                        contentDescription = null,
                        tint = LoyThemeColors.Warning,
                        modifier = Modifier.size(22.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = message,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = viewModel::confirmSave) {
                    Text("是，保存")
                }
            },
            dismissButton = {
                Button(onClick = viewModel::cancelSave) {
                    Text("否")
                }
            },
        )
    }

    // ── 登录引导对话框（公开模式未登录，对齐 Flutter _showLoginGuideDialog） ──
    // 未登录不落本地保存（对齐 Flutter：401 前置检查在保存前，避免歧义提示）；
    // 「去登录」跳转 login 路由（LoginRegisterScreen），「取消」关闭中止保存。
    if (uiState.showLoginGuideDialog) {
        AlertDialog(
            onDismissRequest = viewModel::dismissLoginGuideDialog,
            icon = { Icon(Icons.Filled.Lock, contentDescription = null, tint = LoyThemeColors.Primary) },
            title = { Text("登录后分享阵容") },
            text = { Text("分享阵容到广场需要登录账号，未登录时只能保存在本地。") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.dismissLoginGuideDialog()
                    navController.navigate("login")
                }) {
                    Text("去登录", color = LoyThemeColors.Primary)
                }
            },
            dismissButton = {
                TextButton(onClick = viewModel::dismissLoginGuideDialog) {
                    Text("取消", color = LoyThemeColors.TextSecondary)
                }
            },
        )
    }

    // ── 公开/私有切换引导对话框（2026-11-20）：未勾选「不再提示」的用户点击模式横幅时弹出，
    // 讲清两种模式语义（公开=发布到广场所有人可见 / 私有=本地和云端仅自己可见）；
    // 确认 → confirmModeToggle(勾选状态) 执行切换；取消不切换不写标记（Web TeamEditPage 同款交互）。 ──
    if (uiState.showModeGuideDialog) {
        var modeGuideDontShow by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = viewModel::dismissModeGuide,
            title = { Text("公开还是私有？") },
            text = {
                Column {
                    Text(
                        // 2026-11-24 用户反馈（三端同步）：文案只描述模式语义，并用控件**自身标签**指路，
                        // 不再写「顶部横幅」这类位置描述——ADR-380 已把 Web 的模式行移到保存按钮上一行，
                        // 位置一改文案就成了假话（只靠用户发现才改）。
                        text = "点「私有阵容 / 公开阵容」那一行即可切换。公开阵容会同步发布到阵容广场，" +
                            "所有用户可见；私有阵容保存在本地和云端，仅自己可见。" +
                            "切换只改模式，保存/发布时才真正上广场，发布前仍会再弹确认。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable { modeGuideDontShow = !modeGuideDontShow }
                            .padding(vertical = Tokens.Spacing.Xs),
                    ) {
                        Checkbox(
                            checked = modeGuideDontShow,
                            onCheckedChange = { modeGuideDontShow = it },
                        )
                        Text(
                            text = "不再提示",
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.confirmModeToggle(modeGuideDontShow) }) {
                    Text("确认切换")
                }
            },
            dismissButton = {
                TextButton(onClick = viewModel::dismissModeGuide) {
                    Text("取消")
                }
            },
        )
    }

    // ── 个体值加点说明对话框（2026-11-21 · RM-UI-011，对齐 Web iv_warning 弹窗）：
    // 未落账号级「不再提示」标记时进入阵容编辑自动弹一次；勾选框默认不勾，
    // 勾选 +「我知道了」才永久关闭（账号级持久化），未勾选只在本次会话内不再弹。 ──
    if (uiState.showIvTipDialog) {
        var ivTipDontShow by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { viewModel.dismissIvTip(ivTipDontShow) },
            title = { Text("个体值加点说明") },
            text = {
                Column {
                    Text(
                        text = "本地阵容请使用真实加点以便将真实配置代入对战助手计算；" +
                            "分享到社区时，个体值将按所选加点自动加满。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable { ivTipDontShow = !ivTipDontShow }
                            .padding(vertical = Tokens.Spacing.Xs),
                    ) {
                        Checkbox(
                            checked = ivTipDontShow,
                            onCheckedChange = { ivTipDontShow = it },
                        )
                        Text(
                            text = "不再提示",
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.dismissIvTip(ivTipDontShow) }) {
                    Text("我知道了")
                }
            },
        )
    }

    // ── 发布确认对话框（公开模式已登录，对齐 Flutter _showPublishConfirmDialog） ──
    // 标题/描述输入预填编辑器当前值；确认 → confirmPublish（本地保存 + publishLineup），
    // 取消 → cancelPublish（中止发布，不保存本地）。发布中禁用按钮防重复提交。
    if (uiState.showPublishConfirmDialog) {
        var publishTitle by remember { mutableStateOf(uiState.teamName) }
        var publishDesc by remember { mutableStateOf(uiState.description) }
        AlertDialog(
            onDismissRequest = viewModel::cancelPublish,
            title = { Text("发布到阵容广场") },
            text = {
                Column {
                    Text(
                        text = "发布后，本地会同步保存阵容。公开阵容将在阵容广场展示给其他玩家。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    OutlinedTextField(
                        value = publishTitle,
                        onValueChange = { publishTitle = it },
                        label = { Text("标题") },
                        placeholder = { Text("留空则使用队伍名称") },
                        singleLine = true,
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    OutlinedTextField(
                        value = publishDesc,
                        onValueChange = { publishDesc = it },
                        label = { Text("描述（公开发布至少 20 字）") },
                        placeholder = { Text("写清：①核心打法（靠什么赢）②关键技巧（先做什么、怎么衔接）③怕什么/怎么应对") },
                        minLines = 2,
                        maxLines = 6,
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val descLen = remember(publishDesc) { publishDesc.replace(Regex("\\s+"), "").length }
                    Text(
                        text = "已写 $descLen 字（公开发布至少 20 字）",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (descLen >= 20) LoyThemeColors.Success else LoyThemeColors.Warning,
                        modifier = Modifier.padding(start = Tokens.Spacing.Xs, top = 2.dp),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = { viewModel.confirmPublish(publishTitle, publishDesc) },
                    enabled = !uiState.isPublishing,
                ) {
                    if (uiState.isPublishing) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                    }
                    Text(if (uiState.isPublishing) "发布中..." else "发布")
                }
            },
            dismissButton = {
                TextButton(
                    onClick = viewModel::cancelPublish,
                    enabled = !uiState.isPublishing,
                ) {
                    Text("取消")
                }
            },
        )
    }

    // ── 定位标签规则说明弹窗（P1-4，对齐 Flutter showPositionRuleSheet） ──
    // 展示标签含义 + 类别 + 命中的判定条件 + 触发技能/特性。
    uiState.slotPositionRule?.let { rule ->
        AlertDialog(
            onDismissRequest = viewModel::clearSlotPositionRule,
            title = { Text(rule.label) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    Text(
                        text = rule.description,
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Text(
                        text = "类别：${rule.category}",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                    if (rule.matchedConditions.isNotEmpty()) {
                        Text(
                            text = "判定条件",
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Bold,
                        )
                        rule.matchedConditions.forEach { cond ->
                            Text(
                                text = "· $cond",
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextPrimary,
                            )
                        }
                    }
                    if (rule.triggeringSkills.isNotEmpty()) {
                        Text(
                            text = "触发技能/特性",
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Bold,
                        )
                        rule.triggeringSkills.forEach { skill ->
                            Text(
                                text = "· $skill",
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextPrimary,
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = viewModel::clearSlotPositionRule) {
                    Text("知道了")
                }
            },
        )
    }

    // ── 导入完成（有警告）对话框（P1-5，对齐 Flutter _showImportWarnings） ──
    // 阵容码导入后存在映射问题（未知/错误映射）时展示，便于用户知晓导入结果可能不精确。
    // ADR-057：结构化缺失项升级为可操作行——手动补选正确目标，保存队伍时自动上报映射更正。
    var showCorrectionPetPicker by remember { mutableStateOf(false) }
    var correctionSkillTarget by remember { mutableStateOf<Pair<Int, String>?>(null) } // gameId to petName
    uiState.importWarnings?.let { warnings ->
        AlertDialog(
            onDismissRequest = viewModel::clearImportWarnings,
            title = { Text("导入完成（有警告）") },
            text = {
                Column(
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    // 2026-10-27：修正界面顶部展示扫码原图（仅有图导入；粘贴/OCR 旁路不占位）
                    ScanSourceImagePreview(scanImagePath)
                    warnings.forEach { warning ->
                        Row(verticalAlignment = Alignment.Top) {
                            Icon(
                                Icons.Filled.WarningAmber,
                                contentDescription = null,
                                tint = LoyThemeColors.Warning,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = warning,
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextPrimary,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                    val missingPets = uiState.importMissingPets
                    val missingSkills = uiState.importMissingSkills
                    // ADR-066 D4：冲突/错配询问行（保持映射 / 采用备注 / 手动指定）
                    val asks = uiState.importAsks
                    if (asks.isNotEmpty()) {
                        Text(
                            text = "映射存在分歧，请确认（确认后记为你的映射偏好，保存队伍时上报）",
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                        asks.forEach { ask ->
                            Column(modifier = Modifier.fillMaxWidth()) {
                                Text(
                                    text = if (ask.kind == "conflict") {
                                        "「${ask.petName ?: ""}」备注「${ask.remarkName ?: "-"}」，" +
                                            "你的指认「${ask.mineName ?: "-"}」，现行映射「${ask.effectiveName ?: "-"}」"
                                    } else {
                                        "「${ask.petName ?: ""}」备注「${ask.remarkName ?: "-"}」，" +
                                            "本地映射「${ask.effectiveName ?: "-"}」"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextPrimary,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                                    TextButton(
                                        onClick = { viewModel.keepImportAsk(ask) },
                                        enabled = !ask.effectiveUid.isNullOrEmpty(),
                                    ) { Text("保持映射") }
                                    TextButton(
                                        onClick = { viewModel.useRemarkImportAsk(ask) },
                                        enabled = !ask.remarkName.isNullOrEmpty(),
                                    ) { Text("采用备注") }
                                    TextButton(
                                        onClick = {
                                            viewModel.manualPickForAsk(ask)
                                            if (ask.correctionType == "pet") {
                                                showCorrectionPetPicker = true
                                            } else {
                                                correctionSkillTarget = ask.gameId to (ask.petName ?: "")
                                            }
                                        },
                                    ) { Text(if (ask.correctionType == "pet") "选择精灵" else "选择技能") }
                                }
                            }
                        }
                    }
                    // ADR-066 D4：本次导入自动落票的撤销入口
                    if (uiState.importAutoVoteKeys.isNotEmpty()) {
                        TextButton(onClick = { viewModel.revokeImportAutoVotes() }) {
                            Text("撤销本次自动上报（${uiState.importAutoVoteKeys.size} 条）")
                        }
                    }
                    if (missingPets.isNotEmpty() || missingSkills.isNotEmpty()) {
                        Text(
                            text = stringResource(com.loyshowdown.core.ui.R.string.lineup_code_missing_manual_hint),
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                        missingPets.forEach { missing ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    // B12：gameId 为 null = OCR 行（无协议 id），按槽位+名字提示；
                                    // 有 id 的扫码/粘贴行保持原「编号」文案。
                                    text = missing.gameId?.let { gid ->
                                        stringResource(
                                            com.loyshowdown.core.ui.R.string.lineup_code_missing_pet_item,
                                            gid,
                                        )
                                    } ?: "第 ${missing.slotIndex + 1} 槽「${missing.displayName}」未匹配到本地精灵" +
                                        "（按名称识别，请手动选择）",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextPrimary,
                                    modifier = Modifier.weight(1f),
                                )
                                // 上报型补选只对有 gameId 的行开放（无 id 无法落映射票）。
                                if (missing.gameId != null) {
                                    TextButton(onClick = { showCorrectionPetPicker = true }) {
                                        Text(stringResource(com.loyshowdown.core.ui.R.string.lineup_code_missing_pick_pet))
                                    }
                                }
                            }
                        }
                        missingSkills.forEach { missing ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = missing.gameId?.let { gid ->
                                        stringResource(
                                            com.loyshowdown.core.ui.R.string.lineup_code_missing_skill_item,
                                            missing.petName,
                                            gid,
                                        )
                                    } ?: "第 ${missing.slotIndex + 1} 槽「${missing.petName}」的" +
                                        "「${missing.skillName ?: "技能"}」未匹配到本地技能（已留空，请手动补选）",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextPrimary,
                                    modifier = Modifier.weight(1f),
                                )
                                missing.gameId?.let { gid ->
                                    TextButton(
                                        onClick = { correctionSkillTarget = gid to missing.petName }
                                    ) {
                                        Text(stringResource(com.loyshowdown.core.ui.R.string.lineup_code_missing_pick_skill))
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = viewModel::clearImportWarnings) {
                    Text("知道了")
                }
            },
        )
    }

    // ── ADR-057 缺失精灵补选（复用全端 PetSelectSheet）──
    if (showCorrectionPetPicker) {
        PetSelectSheet(
            pets = uiState.availablePets,
            onDismiss = { showCorrectionPetPicker = false },
            onSelect = { formUid ->
                showCorrectionPetPicker = false
                viewModel.pickCorrectionPet(formUid, "")
            },
        )
    }

    // ── ADR-057 缺失技能补选（全局技能目录搜索对话框）──
    correctionSkillTarget?.let { (gameId, petName) ->
        SkillCorrectionDialog(
            query = { viewModel.skillCorrectionCandidates(it) },
            petName = petName,
            onPick = { skill ->
                correctionSkillTarget = null
                viewModel.pickCorrectionSkill(skill, gameId)
            },
            onDismiss = { correctionSkillTarget = null },
        )
    }

    // ── 分享选项 BottomSheet（P2-4，对齐 Flutter _showShareOptions；B4-8 链接分享改复制阵容码） ──
    // 图片分享 → 跳转分享页 lineup_share（分享图需展示队名：路由带 URL 编码 teamName）；
    // 复制阵容码 → 游戏原生格式阵容码写入剪贴板（对齐 Web LineupShareModal 复制码能力）。
    if (showShareSheet) {
        ModalBottomSheet(
            onDismissRequest = { showShareSheet = false },
            shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = Tokens.Spacing.Md),
            ) {
                Text(
                    text = "分享阵容",
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.padding(Tokens.Spacing.Md),
                )
                HorizontalDivider(color = LoyThemeColors.Divider, thickness = 1.dp)
                // 图片分享
                Surface(onClick = {
                    val code = pendingShareCode
                    showShareSheet = false
                    pendingShareCode = null
                    if (code != null) {
                        navController.navigate(
                            "lineup_share/$code?teamName=${Uri.encode(uiState.teamName)}",
                        )
                    }
                }) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Default.Image,
                            contentDescription = null,
                            tint = LoyThemeColors.Primary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Md))
                        Column {
                            Text(
                                text = "图片分享",
                                style = MaterialTheme.typography.bodyMedium,
                            )
                            Text(
                                text = "生成阵容图片并分享",
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                }
                HorizontalDivider(color = LoyThemeColors.Divider, thickness = 1.dp)
                // 复制阵容码（B4-8 对齐 Web LineupShareModal 四件套之一；原「链接分享开发中」
                // 占位删除——分享面 = 图片分享 / 复制阵容码，与 Web shareModal 能力集对齐）
                Surface(onClick = {
                    val code = pendingShareCode
                    showShareSheet = false
                    pendingShareCode = null
                    if (code != null) {
                        val clipboard = context.getSystemService(
                            android.content.Context.CLIPBOARD_SERVICE,
                        ) as android.content.ClipboardManager
                        clipboard.setPrimaryClip(
                            android.content.ClipData.newPlainText("阵容码", code),
                        )
                        scope.launch { snackbarHostState.showSnackbar("阵容码已复制，可粘贴给好友") }
                    } else {
                        scope.launch { snackbarHostState.showSnackbar("阵容码生成失败，请稍后重试") }
                    }
                }) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Default.ContentCopy,
                            contentDescription = null,
                            tint = LoyThemeColors.Primary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Md))
                        Column {
                            Text(
                                text = "复制阵容码",
                                style = MaterialTheme.typography.bodyMedium,
                            )
                            Text(
                                text = "复制游戏原生格式阵容码，可粘贴进游戏编队",
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                }
            }
        }
    }

    // ── 配队分析报告（ADR-368：整队打法 + 字段级建议；应用后自动重跑） ──
    LineupAnalysisSheet(
        state = uiState,
        onClose = { viewModel.closeLineupAnalysis() },
        onToggle = { viewModel.toggleLineupOptimization(it) },
        onSelectAll = { viewModel.selectAllLineupOptimizations(it) },
        onApplyOne = { viewModel.applyLineupOptimization(it) },
        onApplySelected = { viewModel.applySelectedLineupOptimizations() },
        onUndo = { viewModel.undoLineupAnalysis() },
        onRetry = { viewModel.openLineupAnalysis() },
        onAskAi = { viewModel.askLineupReportAi(it) },
        onApplyAiPick = { viewModel.applyLineupOptimization(it) },
    )

    // ── B4-8「使用已有配置」弹层（共享 BuildPickerSheet）：选中即整组套用到当前编辑槽位。 ──
    if (showSlotBuildPicker) {
        BuildPickerSheet(
            builds = uiState.savedBuilds,
            onSelect = { build ->
                showSlotBuildPicker = false
                viewModel.applyBuildToEditingSlot(build)
            },
            onDismiss = { showSlotBuildPicker = false },
        )
    }

    if (showPetSelector) {
        // 共享精灵选择面板（core/ui，与伤害计算 / 传递 / 对战助手 / 军师 / 配置编辑同源）。
        PetSelectSheet(
            pets = uiState.availablePets,
            onDismiss = { showPetSelector = false },
            onSelect = { petFormId ->
                // 先捕获目标槽位（assignPetToSlot 成功后会清空 selectedSlotIndex/editingSlotIndex）。
                val targetIndex = uiState.selectedSlotIndex
                viewModel.assignPetToSlot(petFormId)
                showPetSelector = false
                // 选完立即展开行内编辑面板（对齐 Flutter _showPetPickerFromPokedex
                // 的 setState(_selectedIndex = slotIndex)）。
                if (targetIndex != null) {
                    viewModel.selectSlot(targetIndex)
                    viewModel.openSkillConfig(targetIndex)
                    showSlotEditor = true
                }
            },
            // 按技能反查后选中精灵 → 该技能随精灵入槽（2026-11-07 用户需求）
            onSelectWithSkill = { petFormId, skillIds ->
                val targetIndex = uiState.selectedSlotIndex
                viewModel.assignPetToSlotWithSkill(petFormId, skillIds)
                showPetSelector = false
                if (targetIndex != null) {
                    viewModel.selectSlot(targetIndex)
                    viewModel.openSkillConfig(targetIndex)
                    showSlotEditor = true
                }
            },
            // 随机精灵位（大师以下可携带）：顶部入口 → 弹出「指定属性」二级面板（可为纯随机，2026-08-24）
            onSelectRandom = {
                showPetSelector = false
                showRandomTypePicker = true
            },
            // B4-8「使用已有配置」入口归位（2026-11-05 P1）：从槽位面板上方迁入选宠弹层
            // （对齐 Web PetSelectionDialog 工具行内入口形态）。空槽路径未走 openSkillConfig
            //（其对本填精灵提前返回），先锚定编辑槽位再开配置列表。
            onPickExistingBuild = {
                showPetSelector = false
                uiState.selectedSlotIndex?.let { viewModel.anchorEditingSlot(it) }
                showSlotBuildPicker = true
            },
            // ADR-301「从盒子选择」入口（2026-11-07）：先锚定编辑槽位并装载盒子行，再开二级弹层
            onPickFromBox = {
                showPetSelector = false
                uiState.selectedSlotIndex?.let { viewModel.anchorEditingSlot(it) }
                viewModel.loadBoxPickRows()
                showBoxPicker = true
            },
            // ADR-301「按技能/特性反查」（三轮两段式）：技能名/描述/效果 + 特性名/描述匹配出
            // 「匹配技能」「匹配特性」chip 预选行，点选才进对应精灵视图（可返回）；
            // 第二参 = PetSelectSheet 的特性筛选命中集合，计数/网格跟随特性筛选
            skillSearch = { query, featurePokedexNos -> viewModel.searchSkillMatches(query, featurePokedexNos) },
            formsLearningSkill = { skill -> viewModel.formsLearningSkill(skill) },
            traitSearch = { query, featurePokedexNos -> viewModel.searchTraitMatches(query, featurePokedexNos) },
            formsWithTrait = { traitName -> viewModel.formsWithTrait(traitName) },
        )
    }

    // ── ADR-301「从盒子选择」二级弹层：选中把盒子真实养成预填进编辑槽位（面板保持打开）。 ──
    if (showBoxPicker) {
        BoxPickerSheet(
            rows = uiState.boxPickRows,
            isLoading = uiState.isBoxLoading,
            onSelect = { row ->
                showBoxPicker = false
                viewModel.applyBoxPetToEditingSlot(row)
            },
            onDismiss = { showBoxPicker = false },
        )
    }

    // 随机精灵「指定属性」二级面板：选中属性（或「不指定属性」）→ setSlotRandom(randomType)
    if (showRandomTypePicker) {
        RandomPetTypeSheet(
            onDismiss = { showRandomTypePicker = false },
            onConfirm = { randomType ->
                viewModel.setSlotRandom(randomType)
                showRandomTypePicker = false
            },
        )
    }
}

// ── 子组件 ──

/**
 * 长按拖拽中的槽位拖动状态（对齐 Flutter _onSlotReorder 的拖拽过程）。
 *
 * @param startIndex 拖拽起始槽位索引
 * @param offsetX 累计横向位移（px，正值向右，拖动中叠加到项上跟随手指）
 * @param targetIndex 当前目标槽位索引（松手时据此调用 reorderSlot）
 */
private data class SlotDragState(
    val startIndex: Int,
    val offsetX: Float,
    val targetIndex: Int,
)

/**
 * 精灵槽位卡片（对齐 Flutter widgets/pet_slot_card.dart 的 PetSlotCard）。
 *
 * - 空态：圆角方形边框 + 「+」图标（点击添加精灵）
 * - 随机态（isRandom=true）：圆角方形边框 + 品牌色小爪子 + 属性角标，点击选中
 * - 填充态：精灵小头像铺满、圆角 slotSize×0.12，点击展开配置卡
 * - 选中态：品牌色 2dp 边框 + 品牌色 8% 淡底
 *
 * 2026-11-02 用户口径：**槽位小头像不再挂移除叉**（误触会连性格/个体/技能一起清空），
 * 移除入口统一收敛到下方配置卡右上角「移除精灵」（随机槽走随机精灵配置卡）。
 *
 * @param pet 槽位精灵（null = 空槽位）
 * @param isRandom 是否随机精灵位（pet 为 null 且为随机位时显示占位）
 * @param tag B3 走查定位（剧本 keyPrefix=slot_ 按索引定位槽位）
 * @param slotSize 槽位边长（40~72dp 自适应，对齐 Flutter clamp(40.0, 72.0)）
 * @param isSelected 是否选中（对齐 Flutter isSelected 品牌色边框）
 * @param onClick 点击回调（填充态展开编辑 / 空态打开精灵选择 / 随机态选中）
 */
@Composable
private fun PetSlotCard(
    pet: PetForm?,
    tag: String,
    slotSize: Dp,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    isRandom: Boolean = false,
    /** 随机精灵指定属性（英文枚举名；isRandom 时叠加属性图标，2026-08-22）。 */
    randomType: String? = null,
) {
    if (pet == null && !isRandom) {
        // 空态：圆角方形边框 + 「+」（**2026-09-21 用户拍板：槽位统一圆角方形**——
        // 原为圆形（对齐 Flutter 空态 borderRadius slotSize×0.5），与同桌位方形实槽混排出现
        // 形态分叉；现按 slotSize×0.12 与实槽同形，对齐 Web 队伍编辑页空槽口径）。
        Box(
            modifier = modifier
                .semantics { testTag = tag }
                .size(slotSize)
                .border(
                    width = 1.dp,
                    color = LoyThemeColors.Divider.copy(alpha = 0.5f),
                    shape = RoundedCornerShape(slotSize * 0.12f),
                )
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Default.Add,
                contentDescription = "添加精灵",
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(slotSize * 0.3f),
            )
        }
    } else if (pet == null && isRandom) {
        // 随机态：圆角方形边框 + 小爪子占位 + 指定属性图标（游戏无随机精灵立绘，2026-08-22）
        // + 右上角移除叉叉（随机槽位无具体精灵，点击仅选中）。
        // 2026-09-21：边框形状由圆形改圆角方形（与实槽 / 空槽同形，消除同排混排）。
        Box(
            modifier = modifier
                .semantics { testTag = tag }
                .size(slotSize)
                .border(
                    width = if (isSelected) 2.dp else 1.dp,
                    color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.Primary.copy(alpha = 0.5f),
                    shape = RoundedCornerShape(slotSize * 0.12f),
                )
                .background(LoyThemeColors.Primary.copy(alpha = 0.06f))
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Default.Pets,
                contentDescription = "随机精灵",
                // 2026-11-01 与卡面小头像同口径（主色淡化 65%）——此前用 TextTertiary 灰，
                // 与队伍卡/广场卡头像行的随机槽不同色；角标仍在右下避让右上移除叉（有意差异）。
                tint = LoyThemeColors.Primary.copy(alpha = 0.65f),
                modifier = Modifier.size(slotSize * 0.65f),
            )
            // 指定属性图标（随机精灵可指定属性；未指定不叠加）
            randomType?.let { type ->
                TypeIcon(
                    type = type,
                    zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
                    size = slotSize * 0.4f,
                    modifier = Modifier.align(Alignment.BottomEnd),
                )
            }
        }
    } else if (pet != null) {
        val corner = RoundedCornerShape(slotSize * 0.12f)
        Box(
            modifier = modifier
                .semantics { testTag = tag }
                .size(slotSize)
                .clip(corner)
                .background(
                    if (isSelected) LoyThemeColors.Primary.copy(alpha = 0.08f)
                    else Color.Transparent,
                )
                .border(
                    width = if (isSelected) 2.dp else 0.dp,
                    color = if (isSelected) LoyThemeColors.Primary else Color.Transparent,
                    shape = corner,
                )
                .clickable(onClick = onClick),
        ) {
            // 小头像（复用 PetHeadImage 回退链 head_big→head→立绘→爪子，无底色；
            // 对齐 Flutter 槽位展示精灵小头像而非立绘）。
            // 2026-09-13（形态头像修复）：补传 formType——此前漏传导致三维 key 退化为
            // `名|default|`，首领/变体形态（如满月砣|leader|上弦的样子）三级资源全落空 → 爪子。
            PetHeadImage(
                petName = pet.petName,
                formName = pet.formName.ifEmpty { null },
                formType = pet.formType,
                primaryType = pet.primaryType,
                size = slotSize,
            )
        }
    }
}

// 共鸣魔法 pill 选择器已抽取共享组件（core/ui ResonanceMagicPill.kt，2026-10-15；
// 选秀反制配置 DraftBattleScreen 同源消费，L2-011 禁止复制粘贴）。

/**
 * 随机精灵位配置卡（ADR-254 D6，2026-11-02 用户口径）。
 *
 * 实际实现效果：**卡头**与精灵配置卡同形（「配置 随机精灵（X系）」+ 右上「更换精灵 / 移除精灵」），
 * **卡体无内容**——随机槽不绑定具体精灵，无血脉/资质/技能可配，保留这张卡只为与其他精灵的 UI 对齐，
 * 同时保证去掉小头像叉叉后仍能更换/移除该槽位。
 * 移除后 `removePetFromSlot` 会把槽位恢复为普通空槽并收起选中态（卡片随之隐藏）。
 */
@Composable
private fun RandomSlotConfigCard(
    randomType: String?,
    onChangePet: () -> Unit,
    onRemove: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = buildString {
                    append("配置 随机精灵")
                    if (!randomType.isNullOrBlank()) {
                        append("（")
                        append(Tokens.Type.zhNames[randomType.lowercase()] ?: randomType)
                        append("系）")
                    }
                },
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onChangePet) {
                Text("更换精灵")
            }
            TextButton(onClick = onRemove) {
                Text("移除精灵", color = MaterialTheme.colorScheme.error)
            }
        }
    }
}

/**
 * ADR-057 缺失技能补选对话框：全技能目录按查询过滤（candidates 由 VM 提供，
 * 读 PetRepository 全量缓存），选中后由调用方落槽 + 记入待上报更正队列。
 * 与编辑器 SlotEditorPanel（当前形态可学池）的差异：缺失技能的正确目标
 * 可能不在形态池内，故覆盖全量目录。
 */
@Composable
private fun SkillCorrectionDialog(
    query: (String) -> List<Skill>,
    petName: String,
    onPick: (Skill) -> Unit,
    onDismiss: () -> Unit,
) {
    var keyword by remember { mutableStateOf("") }
    val candidates = remember(keyword) { query(keyword) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择技能（$petName）") },
        text = {
            Column(modifier = Modifier.fillMaxWidth()) {
                OutlinedTextField(
                    value = keyword,
                    onValueChange = { keyword = it },
                    singleLine = true,
                    placeholder = { Text("搜索技能名") },
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Column(
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 320.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    if (candidates.isEmpty()) {
                        Text(
                            text = "没有匹配的技能",
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextSecondary,
                            modifier = Modifier.padding(vertical = Tokens.Spacing.Sm),
                        )
                    }
                    candidates.forEach { skill ->
                        TextButton(
                            onClick = { onPick(skill) },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = skill.name,
                                color = LoyThemeColors.TextPrimary,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = "能耗 ${skill.cost}",
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextSecondary,
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

/**
 * 扫码原图对照区（2026-10-27）：带图导入时在确认态与修正弹窗内展示原图，点击全屏查看。
 *
 * 无图（粘贴导入 / OCR 旁路）、路径为空或文件已被清理 → 直接不占位。
 * 图片由 `LineupScanScreen.persistScanImage` 落盘（filesDir/scan_images），不经 cacheDir。
 */
@Composable
private fun ScanSourceImagePreview(imagePath: String, modifier: Modifier = Modifier) {
    if (imagePath.isBlank()) return
    val file = remember(imagePath) { File(imagePath) }
    if (!file.exists()) return
    var expanded by remember(imagePath) { mutableStateOf(false) }
    Column(modifier = modifier.fillMaxWidth()) {
        AsyncImage(
            model = file,
            contentDescription = "扫码原图",
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 160.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(Tokens.Radius.Md))
                .clickable { expanded = true },
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = "原图对照（点击放大，逐条核对缺失项）",
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
    if (expanded) {
        Dialog(
            onDismissRequest = { expanded = false },
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.9f))
                    .clickable { expanded = false },
                contentAlignment = Alignment.Center,
            ) {
                AsyncImage(
                    model = file,
                    contentDescription = "扫码原图",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize().padding(Tokens.Spacing.Lg),
                )
            }
        }
    }
}

