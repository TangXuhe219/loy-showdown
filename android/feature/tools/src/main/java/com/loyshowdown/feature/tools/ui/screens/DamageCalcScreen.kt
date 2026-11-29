package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillGroupId
import com.loyshowdown.core.data.model.SkillGrouping
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.feature.tools.ui.components.CalcModeSwitchRow
import com.loyshowdown.feature.tools.ui.components.CultivationBar
import com.loyshowdown.feature.tools.ui.components.PveNatureInferenceSection
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.ErrorState
import com.loyshowdown.core.ui.components.IV_STAT_KEYS
import com.loyshowdown.core.ui.components.IvSelector
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyChip
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.BuildPickerSheet
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.Skeleton
import com.loyshowdown.core.ui.components.SkillFilterBar
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.SkillDetailOverlay
import com.loyshowdown.core.ui.components.SkillPoolCard
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.BloodlineIcon
import com.loyshowdown.feature.tools.ui.components.categoryZh
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.BattlePreviewState
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.DamageOutcome
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.FighterSlot
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.StarfallOutcome
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.StatusModifiers
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 伤害计算器（ADR-003 Phase 2 · P0，6v6 对齐 Flutter damage_calculator_page）。
 *
 * 双方各 6 槽位（我方/敌方），选中槽精灵 + 手选 4 技能 → 自动重算 8 次伤害：
 * 我方选中精灵技能打敌方选中精灵 + 敌方技能打我方。
 * 全部经 Rust damage-core（UniFFI `calculateDamage`）计算，含属性克制与本系加成。
 *
 * 实际实现效果（2026-08-21，[TODO-6v6] 落地 + 技能池/血脉/状态/队伍互通 补齐）：
 * - 双 6 槽选择（点击槽位弹 PetSelectSheet 选精灵）+ 同精灵形态下拉切换（familyId+petName 推导）
 * - 4 技能槽（2×2 网格，图标+名称+类型+威力）
 * - 血脉下拉（系别血脉 + 首领血脉，对齐 Flutter _buildBloodlineDropdown；
 *   血脉作为语义字段承载进 FfiBattleContext，静态公式不消费 [TODO-血脉计算] 保留说明）
 * - 攻防状态增减编辑（双方各 5 维 TextField，对齐 Flutter _buildSideStatusEditor；
 *   物攻/魔攻/物防/魔防按百分比折入攻防等级系数，速度不进公式 [TODO-状态] 保留说明）
 * - 从阵容导入（已保存队伍 → 我方 6 槽）+ 保存我方到队伍（AppBar 保存按钮）
 * - 自动重算（切换精灵/形态/技能/血脉/状态/等级/IV/性格自动触发）
 * - 8 次伤害结果（双方各技能，结果卡含分步展示）
 *
 * 技能槽交互（2026-09-14 · R-3 落码，参考端 `damage_calculator_page.dart` 为验收基准）：
 * - 点空技能槽 → 打开底部技能池浮层（对齐参考端 `_onSlotTapped` 空槽分支）
 * - 点已填技能槽 → **技能详情浮窗 + 技能池浮层同屏弹出**
 *   （参考端已填槽只弹详情、且开池时清详情；本页按拍板「详情与池并存」，
 *   登记为**有意偏离**，见 temp_references/docs/三端_术语传动跳转_逐页对齐检查表_20260914.md §八）
 * - 技能池内点选：同名取消 / 非血脉补第一个空位 / 血脉最多 1 个 / 满槽仅提示并弹详情
 *   （对齐参考端 `_onSkillPoolTapped`）；**点选后技能池保持打开**可连续筛选连选
 * - 技能池为**非模态自绘底部浮层**（半屏高 / 上圆角 / 顶部 1px 分隔线 / 上向阴影，
 *   对齐参考端 `_buildSkillSelectionOverlay` 的 Positioned + Container 形态），
 *   与页面顶部详情浮窗同屏并存
 * - 技能槽支持 **2×2 网格长按拖拽换位**（参考端 `damage_calculator_page.dart:1045` 明确
 *   「不支持拖拽排序（用户确认 2026-08-05）」，本页按拍板补回，登记为**有意偏离**）
 * - 技能详情浮窗描述走 `SkillDetailOverlay` → `TermRichText`，`<desc_id=1033>传动</>` 可点并
 *   在术语弹窗内追加「跳转传动模拟」按钮（携带本页形态 uid + 来源页 key）
 *
 * ✅ 符合 L1-003（UI 零业务逻辑，全部走 ViewModel → Rust Core）
 * ✅ 符合 L1-007（令牌化 UI）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DamageCalcScreen(navController: androidx.navigation.NavController) {
    val viewModel: DamageCalcViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }

    // 当前编辑的槽位（null=未打开选择器）
    var editingSlot by remember { mutableStateOf<Pair<Int, Int>?>(null) } // (side 0=my/1=enemy, index)
    // 保存队伍名称对话框
    var showSaveTeamDialog by remember { mutableStateOf(false) }
    // 「进入对战」队伍选择弹窗（对齐 Flutter damage_calculator AppBar sports_esports → showBattleEntryDialog）
    var showEnterBattleDialog by remember { mutableStateOf(false) }

    // 性格/血脉/IV 区展开状态（提升到页级，对齐 Flutter statsExpanded）：
    // 技能/状态编辑联动收起（_onSkillChanged / _buildStatusEditor.onStatusChanged）
    // + 点击编辑区以外区域收起（TapRegion.onTapOutside）
    var advancedExpanded by rememberSaveable { mutableStateOf(false) }
    // ADR-383：战斗内状态抽屉展开态（纯 UI 态，不参与计算；次数/首领化在 VM）
    var battleExpanded by rememberSaveable { mutableStateOf(false) }
    // 性格/血脉/IV 区在组合根坐标系中的边界（区外点击判定用）
    var advancedBounds by remember { mutableStateOf<Rect?>(null) }
    // 页级浮层容器在组合根中的原点（pointerInput 回调坐标是本节点局部坐标，需平移到根坐标系比对）
    var pageBoxOrigin by remember { mutableStateOf(Offset.Zero) }

    // 技能池筛选标签（页级记忆：跨浮层开合保留，对齐 Flutter _skillFilterIndex 页面态）；
    // 分类方式切换时筛选标签数变化（3↔4 节），重置回「全部」防索引错位（2026-10-04）。
    var skillFilterIndex by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(uiState.skillGroupMode) {
        skillFilterIndex = 0
    }

    LaunchedEffect(Unit) { viewModel.initialize() }

    // 一次性提示消息（Snackbar 展示后清空）
    val message = uiState.message
    LaunchedEffect(message) {
        if (message != null) {
            snackbarHostState.showSnackbar(message)
            viewModel.clearMessage()
        }
    }

    // 主内容滚动状态（纵向 scroll，回到顶部浮球与内容共用同一 state）
    val scrollState = rememberScrollState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_damage_calculator" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_damage_calculator" },
                title = { Text(stringResource(R.string.damage_calc_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                actions = {
                    // 专业版重构稿入口（2026-11-05 · [TODO] 验收通过后改为默认页）
                    Text(
                        text = "新版",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier
                            .clickable { navController.navigate("damage_pro") }
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                    )
                    // 进入对战（对齐 Flutter damage_calculator AppBar sports_esports → showBattleEntryDialog：
                    // 从已保存队伍选择后进入本地 AI 对战（battle 路由）。
                    // 语义对齐：计算器可先「保存我方到队伍」，再「进入对战」用该队伍开局）。
                    IconButton(onClick = { showEnterBattleDialog = true }) {
                        Icon(
                            Icons.Default.SportsEsports,
                            contentDescription = stringResource(R.string.damage_calc_enter_battle),
                        )
                    }
                    // 保存我方 6 槽到队伍（对齐 Flutter _onSaveMySideAsTeam）
                    IconButton(onClick = { showSaveTeamDialog = true }) {
                        Icon(Icons.Default.Save, contentDescription = stringResource(R.string.damage_calc_save_my_team))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        // 页级浮层容器（Stack 语义）：正文 + 顶部技能详情浮窗 + 底部非模态技能池浮层。
        // 放在 Scaffold 内容槽（而非包住整个 Scaffold）→ 浮层不遮挡顶部导航栏，
        // 与参考端 damage_calculator_page「Scaffold body 内 Stack + Positioned」层级一致。
        //
        // 区外点击收起（对齐 Flutter TapRegion.onTapOutside）：未被子组件 clickable/输入框
        // 消费的点击会冒泡到本节点的 detectTapGestures，按「落点是否在性格/血脉/IV 区边界内」
        // 判定区外，区外且展开态则收起（子组件已消费的点击不会触发，行为与 TapRegion 一致）。
        Box(
            modifier = Modifier
                .fillMaxSize()
                .onGloballyPositioned { pageBoxOrigin = it.positionInRoot() }
                .pointerInput(Unit) {
                    detectTapGestures { localPos ->
                        val bounds = advancedBounds
                        if (advancedExpanded && (bounds == null || !bounds.contains(pageBoxOrigin + localPos))) {
                            advancedExpanded = false
                        }
                    }
                },
        ) {
        when {
            // B25 · ADR-238：加载态单方块 → 结构骨架（对齐页面分区：双侧面板 + 详情卡 + 技能区）
            uiState.isLoading -> DamageCalcLoadingSkeleton(
                modifier = Modifier.fillMaxSize().padding(padding),
            )

            // B25 · ADR-238：错误态裸文本 → 共享 ErrorState（含重试；诊断原因保留为副标题）
            uiState.pets.isEmpty() -> Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                ErrorState(
                    title = stringResource(R.string.damage_calc_pets_load_failed),
                    subtitle = uiState.error?.let { stringResource(R.string.damage_calc_error_with_reason, it) },
                    actionLabel = stringResource(R.string.retry),
                    onAction = { viewModel.initialize() },
                )
            }

            else -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(scrollState)
                    // 根内边距 16dp（对齐 Flutter damage_calculator_page EdgeInsets.all(Spacing.lg)）
                    .padding(Tokens.Spacing.Lg),
            ) {
                val mySlot = uiState.mySlots.getOrNull(uiState.selectedMyIndex)
                val enemySlot = uiState.enemySlots.getOrNull(uiState.selectedEnemyIndex)
                val mySelected = mySlot?.pet != null
                val enemySelected = enemySlot?.pet != null
                // 首领血脉可选门控（对齐 Flutter `slot.pet?.hasLeaderForm ?? false`：
                // 种族任一形态为首领形态才展示首领血脉项；damage_calculator_page.dart:1672）
                val leaderBloodlineName = bloodIdToBloodlineName(19)
                fun hasLeaderForm(pet: PetForm?): Boolean =
                    pet != null && (pet.isLeaderForm || viewModel.alternateForms(pet).any { it.isLeaderForm })
                val myBloodlineOptions = viewModel.bloodlineOptions.filter {
                    it != leaderBloodlineName || hasLeaderForm(mySlot?.pet)
                }
                val enemyBloodlineOptions = viewModel.bloodlineOptions.filter {
                    it != leaderBloodlineName || hasLeaderForm(enemySlot?.pet)
                }

                // ADR-383：战斗内状态（仅我方选中「圣龙的心愿」形态时出现）。
                // 显示值全部来自 VM 的引擎预览（`wish_guardian_preview` 直出），UI 不复制公式。
                val battleSupported = mySlot?.pet?.traitName == DamageCalcViewModel.BATTLE_TRAIT_NAME

                // ── 档位切换 + 介绍（2026-10-25 公式 v2：简化版/专业版；档位记忆 DataStore + 云同步）──
                CalcModeSwitchRow(
                    calcMode = uiState.calcMode,
                    onModeChange = viewModel::setCalcMode,
                )

                // ── 顶部：双方精灵列表区（2026-10-31 多端收敛 · 检查表 S2/S3/G-06）
                // Web 形态（DamageCalculatorPage.tsx:1905-1978）：**一张卡内**「我方（培养条 + 6 槽）→ 分隔线 → 敌方（同）」，
                // 培养条跟随各自侧、不额外带侧标题（侧别由下方槽位行标题给出）。
                // 原实现：顶部独立两侧培养行 + 两个并排侧面板，手机恒双列（每列 158dp）——名称/技能/状态被挤的根因。
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Card(
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        val professional =
                            uiState.calcMode == DamageCalcViewModel.DamageCalcMode.PROFESSIONAL
                        if (professional) {
                            CultivationBar(
                                params = uiState.myCultivation,
                                maxStage = viewModel.maxBreakthroughStage,
                                onLevel = { viewModel.setSideLevel(0, it) },
                                onStage = { viewModel.setSideStage(0, it) },
                                onGrowth = { viewModel.setSideGrowth(0, it) },
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                        }
                        FighterSidePanel(
                            title = stringResource(R.string.damage_calc_side_my),
                            slots = uiState.mySlots,
                            selectedIndex = uiState.selectedMyIndex,
                            onSelectIndex = viewModel::setSelectedMyIndex,
                            onEditSlot = { index -> editingSlot = 0 to index },
                            onLoadFromTeam = { viewModel.openTeamLoadDialog(0) },
                        )

                        Spacer(Modifier.height(Tokens.Spacing.Md))
                        HorizontalDivider(thickness = 0.5.dp, color = LoyThemeColors.Divider)
                        Spacer(Modifier.height(Tokens.Spacing.Md))

                        if (professional) {
                            CultivationBar(
                                params = uiState.enemyCultivation,
                                maxStage = viewModel.maxBreakthroughStage,
                                onLevel = { viewModel.setSideLevel(1, it) },
                                onStage = { viewModel.setSideStage(1, it) },
                                onGrowth = { viewModel.setSideGrowth(1, it) },
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                        }
                        FighterSidePanel(
                            title = stringResource(R.string.damage_calc_side_enemy),
                            slots = uiState.enemySlots,
                            selectedIndex = uiState.selectedEnemyIndex,
                            onSelectIndex = viewModel::setSelectedEnemyIndex,
                            onEditSlot = { index -> editingSlot = 1 to index },
                            onLoadFromTeam = { viewModel.openTeamLoadDialog(1) },
                        )
                    }
                }

                // 中部：双方选中精灵详情 + 性格/血脉/IV + 技能 + 伤害结果（左右对称，对齐 Flutter 结构）
                if (mySelected || enemySelected) {
                    Spacer(Modifier.height(Tokens.Spacing.Md))

                    // 双方选中精灵详情（2026-10-31 多端收敛 · 检查表 S3/G-18/S19：
                    // Web 手机端为单列堆叠且每卡带侧标题；原实现手机恒双列，每列 158dp 把名称挤成逐字换行）
                    TwoPane(
                        first = {
                            Column {
                                SideTitle(stringResource(R.string.damage_calc_side_my))
                                if (mySelected) {
                                    PetPickerCard(
                                        pet = mySlot?.pet,
                                        subtitle = stringResource(R.string.damage_calc_click_slot_to_pick),
                                        forms = mySlot?.pet?.let { viewModel.alternateForms(it) } ?: emptyList(),
                                        onFormChange = { uid -> viewModel.changeSlotForm(0, uid) },
                                        onClick = { editingSlot = 0 to uiState.selectedMyIndex },
                                        statsPreview = uiState.myStatsPreview,
                                        // ADR-383：攻击方卡片头部的「战斗内状态」chip
                                        battleChip = if (battleSupported) {
                                            BattleChipUi(
                                                label = battleChipLabel(
                                                    preview = uiState.battlePreview,
                                                    cost3 = uiState.battleCost3,
                                                    transformed = uiState.battleTransformed,
                                                ),
                                                active = battleExpanded,
                                                onClick = { battleExpanded = !battleExpanded },
                                            )
                                        } else {
                                            null
                                        },
                                    )
                                } else {
                                    EmptyHint(stringResource(R.string.damage_calc_my_no_pet))
                                }
                            }
                        },
                        second = {
                            Column {
                                SideTitle(stringResource(R.string.damage_calc_side_enemy))
                                if (enemySelected) {
                                    PetPickerCard(
                                        pet = enemySlot?.pet,
                                        subtitle = stringResource(R.string.damage_calc_click_slot_to_pick),
                                        forms = enemySlot?.pet?.let { viewModel.alternateForms(it) } ?: emptyList(),
                                        onFormChange = { uid -> viewModel.changeSlotForm(1, uid) },
                                        onClick = { editingSlot = 1 to uiState.selectedEnemyIndex },
                                        statsPreview = uiState.enemyStatsPreview,
                                    )
                                } else {
                                    EmptyHint(stringResource(R.string.damage_calc_enemy_no_pet))
                                }
                            }
                        },
                    )

                    // ADR-383：战斗内状态抽屉（窄屏 = 流式卡片，紧跟双方详情卡；
                    // 不覆盖 chip / 伤害结果，改次数实时联动下方伤害）
                    if (battleSupported && battleExpanded) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        BattleStatusCard(
                            cost3 = uiState.battleCost3,
                            transformed = uiState.battleTransformed,
                            preview = uiState.battlePreview,
                            onCost3Change = viewModel::setBattleCost3,
                            onTransformedChange = viewModel::setBattleTransformed,
                            onClose = { battleExpanded = false },
                        )
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    // 性格 / 血脉/ 个体值（双方合并，整体展开/收起，对齐 Flutter _buildCombinedStatsSection；
                    // 展开态提升到页级：技能/状态编辑联动收起 + 区外点击收起）
                    CombinedAdvancedSection(
                        expanded = advancedExpanded,
                        onExpandedChange = { advancedExpanded = it },
                        onBoundsChange = { advancedBounds = it },
                        mySelected = mySelected,
                        enemySelected = enemySelected,
                        myIv = mySlot?.ivs ?: emptyList(),
                        myNature = mySlot?.nature,
                        myBloodline = mySlot?.bloodline,
                        enemyIv = enemySlot?.ivs ?: emptyList(),
                        enemyNature = enemySlot?.nature,
                        enemyBloodline = enemySlot?.bloodline,
                        myBloodlineOptions = myBloodlineOptions,
                        enemyBloodlineOptions = enemyBloodlineOptions,
                        onMyIvTap = { statIndex, value -> viewModel.setAttackerIv(statIndex, value) },
                        onMyNatureChange = viewModel::setAttackerNature,
                        onMyBloodlineChange = { viewModel.setSlotBloodline(0, it) },
                        onEnemyIvTap = { statIndex, value -> viewModel.setDefenderIv(statIndex, value) },
                        onEnemyNatureChange = viewModel::setDefenderNature,
                        onEnemyBloodlineChange = { viewModel.setSlotBloodline(1, it) },
                        // 按常见配装填入（wiki 众数性格/天分/血脉；显式动作只填选中槽位）
                        onMyFillCommonBuild = viewModel::fillAttackerCommonBuild,
                        onEnemyFillCommonBuild = viewModel::fillDefenderCommonBuild,
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    // 双方技能区（2026-10-31 多端收敛 · 检查表 S3/G-18：手机单列堆叠 + 侧标题；
                    // 技能变更（换位/移除/池勾选）联动收起性格/血脉/IV 区，对齐 Flutter _onSkillChanged）
                    TwoPane(
                        first = {
                            Column {
                                SideTitle(stringResource(R.string.damage_calc_side_my))
                                if (mySelected) {
                                    SkillDamageSection(
                                        skills = mySlot?.skills ?: emptyList(),
                                        damageResults = uiState.myResults,
                                        canDuplicate = mySlot?.pet?.canDuplicateSkills == true,
                                        onOpenSkillPool = { viewModel.openSkillPool(0) },
                                        // 已填槽点击：先开池（确定「当前侧」，详情浮窗的「传动」跳转据此取
                                        // 本侧精灵形态 uid），再弹详情浮窗 → 详情与池同屏并存。
                                        onSkillDetail = { skill ->
                                            viewModel.openSkillPool(0)
                                            viewModel.showSkillDetail(skill)
                                        },
                                        onReorder = { from, to ->
                                            viewModel.reorderSlotSkill(0, from, to)
                                            advancedExpanded = false
                                        },
                                        onRemoveSkill = { skillId ->
                                            viewModel.removeSlotSkill(0, skillId)
                                            advancedExpanded = false
                                        },
                                    )
                                } else {
                                    EmptyHint(stringResource(R.string.damage_calc_my_no_pet))
                                }
                            }
                        },
                        second = {
                            Column {
                                SideTitle(stringResource(R.string.damage_calc_side_enemy))
                                if (enemySelected) {
                                    SkillDamageSection(
                                        skills = enemySlot?.skills ?: emptyList(),
                                        damageResults = uiState.enemyResults,
                                        canDuplicate = enemySlot?.pet?.canDuplicateSkills == true,
                                        onOpenSkillPool = { viewModel.openSkillPool(1) },
                                        // 同上：已填槽点击 → 先开池（确定敌方）+ 弹详情浮窗。
                                        onSkillDetail = { skill ->
                                            viewModel.openSkillPool(1)
                                            viewModel.showSkillDetail(skill)
                                        },
                                        onReorder = { from, to ->
                                            viewModel.reorderSlotSkill(1, from, to)
                                            advancedExpanded = false
                                        },
                                        onRemoveSkill = { skillId ->
                                            viewModel.removeSlotSkill(1, skillId)
                                            advancedExpanded = false
                                        },
                                    )
                                } else {
                                    EmptyHint(stringResource(R.string.damage_calc_enemy_no_pet))
                                }
                            }
                        },
                    )

                    // 二次伤害区（星陨印记引爆，对齐 Flutter _buildSecondaryDamageSection）
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    StarfallSection(
                        myStacks = uiState.myStatus.starfallStacks,
                        enemyStacks = uiState.enemyStatus.starfallStacks,
                        myStarfall = uiState.myStarfall,
                        enemyStarfall = uiState.enemyStarfall,
                        myTrigger = uiState.myStatus.starfallTrigger,
                        enemyTrigger = uiState.enemyStatus.starfallTrigger,
                        onMyTriggerChange = { viewModel.setStarfallTrigger(0, it) },
                        onEnemyTriggerChange = { viewModel.setStarfallTrigger(1, it) },
                    )

                    // 双方状态编辑（底部，对齐 Flutter _buildStatusEditor；
                    // 状态变更联动收起性格/血脉/IV 区，对齐 Flutter _buildStatusEditor.onStatusChanged）
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    StatusEditorSection(
                        myStatus = uiState.myStatus,
                        enemyStatus = uiState.enemyStatus,
                        onMyStatusChange = { field, value ->
                            viewModel.setMyStatus(field, value)
                            advancedExpanded = false
                        },
                        onEnemyStatusChange = { field, value ->
                            viewModel.setEnemyStatus(field, value)
                            advancedExpanded = false
                        },
                        onMyStarfallChange = { value ->
                            viewModel.setMyStarfallStacks(value)
                            advancedExpanded = false
                        },
                        onEnemyStarfallChange = { value ->
                            viewModel.setEnemyStarfallStacks(value)
                            advancedExpanded = false
                        },
                    )

                    // PVE 野怪性格推算（仅专业版；2026-10-25 公式 v2，逻辑真源 Rust inferWildNature）
                    if (uiState.calcMode == DamageCalcViewModel.DamageCalcMode.PROFESSIONAL) {
                        Spacer(Modifier.height(Tokens.Spacing.Md))
                        PveNatureInferenceSection(
                            pets = uiState.pets,
                            result = uiState.pveResult,
                            loadSkillsForPet = { petId ->
                                // 挂起加载该精灵技能池（去重；攻击技过滤在面板内做）
                                viewModel.skillsForPet(petId)
                            },
                            // B25 · ADR-238 波3：观测态/FFI/推算下沉 VM，分区直接消费页面主 VM
                            viewModel = viewModel,
                        )
                    }
                }

                uiState.error?.let {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        text = stringResource(R.string.damage_calc_failed_with_reason, it),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        }

        // ── 浮层 1：技能详情浮窗（页面顶部悬浮） ──
        // 与队伍编辑 TeamEditScreen 同一共享组件（core/ui SkillDetailOverlay）与挂载范式：
        // 作为页级 Box 的子节点叠加在正文之上，不改变底层布局。
        // 「传动」跳转前携带当前侧精灵形态 uid + 来源页（伤害计算），传动模拟页据此显示返回浮球。
        uiState.skillDetailSkill?.let { skill ->
            val detailSide = uiState.skillPanelSide ?: 0
            val detailFormUid = if (detailSide == 1) {
                uiState.enemySlots.getOrNull(uiState.selectedEnemyIndex)?.pet?.id
            } else {
                uiState.mySlots.getOrNull(uiState.selectedMyIndex)?.pet?.id
            }
            SkillDetailOverlay(
                skill = skill,
                onClose = viewModel::closeSkillDetail,
                fetchSkillEffects = viewModel::skillEffectsForSkill,
                onTermTransmissionClick = {
                    navController.navigate(
                        transmissionRoute(
                            form = detailFormUid,
                            from = TransmissionSourcePages.DAMAGE_CALC,
                        ),
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            )
        }

        // ── 浮层 2：技能池（非模态自绘底部浮层，半屏高） ──
        // 对齐参考端 `_buildSkillSelectionOverlay` 的 Positioned(bottom:0) + Container 形态：
        // 上圆角 12 / 顶部 1px 分隔线（在 SkillPoolSheet 内绘制）/ 上向阴影。
        // 与上方详情浮窗**同屏并存**，点选技能后**不关闭**（可连续筛选连选）。
        val skillSide = uiState.skillPanelSide
        if (skillSide != null) {
            val targetSlot = if (skillSide == 0) {
                uiState.mySlots.getOrNull(uiState.selectedMyIndex)
            } else {
                uiState.enemySlots.getOrNull(uiState.selectedEnemyIndex)
            }
            val sheetShape = RoundedCornerShape(
                topStart = Tokens.Radius.Lg,
                topEnd = Tokens.Radius.Lg,
            )
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    // B25 · ADR-238：避让导航栏/输入法（原实现手势条压住最后一行技能卡）
                    .navigationBarsPadding()
                    .imePadding()
                    .fillMaxWidth()
                    .fillMaxHeight(0.5f)
                    .shadow(elevation = Tokens.Shadows.MdBlur, shape = sheetShape, clip = false)
                    .clip(sheetShape)
                    .background(MaterialTheme.colorScheme.surface),
            ) {
                SkillPoolSheet(
                    petName = targetSlot?.pet?.petName ?: "",
                    skills = uiState.skillPool,
                    selectedSkills = targetSlot?.skills ?: emptyList(),
                    filterIndex = skillFilterIndex,
                    onFilterChange = { skillFilterIndex = it },
                    onToggle = { id ->
                        viewModel.toggleSkill(id)
                        // 技能池勾选 = 技能变更，联动收起性格/血脉/IV 区（对齐 Flutter _onSkillChanged）
                        advancedExpanded = false
                    },
                    onDismiss = viewModel::closeSkillPool,
                    // 技能选择器分类方式（2026-10-04 用户设置，DataStore → UiState 下传）。
                    skillGroupMode = uiState.skillGroupMode,
                )
            }
        }
        }
    }

    // 槽位选择器（side 0=我方, 1=敌方）
    editingSlot?.let { (side, index) ->
        PetSelectSheet(
            pets = uiState.pets,
            onDismiss = { editingSlot = null },
            onSelect = { uid ->
                if (side == 0) viewModel.selectMySlot(index, uid) else viewModel.selectEnemySlot(index, uid)
                editingSlot = null
            },
            // 「选择已有精灵配置」入口（对齐 Flutter PetSelectionDialog 同名入口 →
            // PetBuildSelectionDialog；面板保持打开，配置弹层关闭后回到本面板继续选择）。
            onPickExistingBuild = { viewModel.openBuildPicker(side, index) },
        )
    }

    // 「选择已有精灵配置」弹层（对齐 Flutter PetBuildSelectionDialog：点击条目同时关闭
    // 本弹层与精灵选择面板，整载配置到目标槽位）。
    if (uiState.showBuildPicker) {
        BuildPickerSheet(
            builds = uiState.savedBuilds,
            onSelect = { build ->
                editingSlot = null
                viewModel.loadBuildIntoSlot(uiState.buildPickerSide, uiState.buildPickerSlotIndex, build)
            },
            onDismiss = viewModel::closeBuildPicker,
        )
    }

    // 技能池浮层已上移进入页级 Box（见上方「浮层 2」），此处不再重复渲染。

    // 从阵容导入浮层（对齐 Flutter TeamLoadDialog）
    if (uiState.showTeamLoadDialog) {
        TeamLoadSheet(
            teams = uiState.savedTeams,
            pets = uiState.pets,
            side = uiState.teamLoadSide ?: 0,
            onLoad = { team -> viewModel.loadTeamIntoSlots(uiState.teamLoadSide ?: 0, team) },
            onDismiss = viewModel::closeTeamLoadDialog,
        )
    }

    // 进入对战：队伍选择弹窗（对齐 Flutter showBattleEntryDialog → _BattleTeamSelectionDialog；
    // 选中已保存队伍 → 跳本地 AI 对战 battle 路由）。
    if (showEnterBattleDialog) {
        EnterBattleTeamSheet(
            teams = uiState.savedTeams,
            pets = uiState.pets,
            onSelect = { team ->
                showEnterBattleDialog = false
                navController.navigate("battle?teamId=${team.id}")
            },
            onDismiss = { showEnterBattleDialog = false },
        )
    }

    // 保存我方到队伍名称对话框（对齐 Flutter _showSaveTeamNameDialog）
    if (showSaveTeamDialog) {
        // B25 · ADR-238：默认名前缀资源化（原硬编码中文）
        val defaultName = stringResource(
            R.string.damage_calc_team_default_name,
            SimpleDateFormat("M-d HH:mm", Locale.getDefault()).format(Date()),
        )
        SaveTeamNameDialog(
            defaultName = defaultName,
            onConfirm = { name ->
                viewModel.saveMySideAsTeam(name)
                showSaveTeamDialog = false
            },
            onDismiss = { showSaveTeamDialog = false },
        )
    }
}

// ── 出战槽位行常量（B25 · ADR-238：6 槽折两行×3，立绘 32dp） ──
/** 每行槽位数：半宽列 6 槽单行每槽 ≈19dp 放不下立绘，折 3 列后每槽 ≈40dp+。 */
private const val FIGHTER_SLOTS_PER_ROW = 3
/** 槽内立绘尺寸：折行后槽宽可容纳；空槽「+」占位与此同高保证两态等高。 */
private val FIGHTER_SLOT_SPRITE_SIZE = 32.dp

/**
 * 加载态结构骨架（B25 · ADR-238）：对齐页面分区——双侧槽位面板 + 详情卡 + 技能区，
 * 替代原单方块骨架（B1 骨架规范：结构骨架优先，形态与最终布局对应）。
 */
@Composable
private fun DamageCalcLoadingSkeleton(modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.padding(Tokens.Spacing.Lg),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        // 双方 6 槽面板区
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
            Skeleton(modifier = Modifier.weight(1f).height(120.dp), borderRadius = Tokens.Radius.Lg)
            Skeleton(modifier = Modifier.weight(1f).height(120.dp), borderRadius = Tokens.Radius.Lg)
        }
        // 选中精灵详情卡
        Skeleton(modifier = Modifier.fillMaxWidth().height(160.dp), borderRadius = Tokens.Radius.Lg)
        // 性格/血脉/IV + 技能/伤害区
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
            Skeleton(modifier = Modifier.weight(1f).height(140.dp), borderRadius = Tokens.Radius.Lg)
            Skeleton(modifier = Modifier.weight(1f).height(140.dp), borderRadius = Tokens.Radius.Lg)
        }
    }
}

/**
 * 双栏 / 单栏自适应容器（2026-10-31 多端收敛 · 检查表 S3）。
 *
 * Web 端唯一响应式原语是 `COLUMN_WRAP`（`flex:1 1 300px`，视口 ≥644px 才并排），手机端全部单列堆叠；
 * Android 原先 5 处恒 `Row + weight(1f)`，360dp 下每列仅 158dp，把精灵名 / 技能名 / 状态标签挤到临界。
 * 这里以 `Tokens.Breakpoints.Tablet`（600dp，与 Web 的 medium 档同义）为阈值：窄屏纵向堆叠、宽屏两列等分。
 *
 * ⚠️ 每个 slot 内容必须是**单一子节点**（宽屏分支用 `Box` 承载，多子节点会重叠）。
 */
@Composable
private fun TwoPane(
    modifier: Modifier = Modifier,
    spacing: Dp = Tokens.Spacing.Md,
    first: @Composable () -> Unit,
    second: @Composable () -> Unit,
) {
    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        if (maxWidth < Tokens.Breakpoints.Tablet) {
            Column(verticalArrangement = Arrangement.spacedBy(spacing)) {
                first()
                second()
            }
        } else {
            Row(
                horizontalArrangement = Arrangement.spacedBy(spacing),
                verticalAlignment = Alignment.Top,
            ) {
                Box(Modifier.weight(1f)) { first() }
                Box(Modifier.weight(1f)) { second() }
            }
        }
    }
}

/** 侧标题（我方 / 敌方）：对齐 Web `ColumnTitle`；单列堆叠后靠它区分左右侧（检查表 S4/G-18）。 */
@Composable
private fun SideTitle(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = Tokens.Text.LetterSpacing.Title,
        modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
    )
}

/**
 * 单侧 6 槽面板（对齐 Flutter _buildSidePanel）：标题行 + 「从阵容导入」按钮 + 6 槽横排。
 *
 * 槽位交互（对齐 Flutter 2026-08-05 修订）：已填充槽点击 = 选中；空槽点击 = 弹精灵选择器替换。
 * B25 · ADR-238：槽区布局改为两行×3（见 [FighterSlotRow]），面板结构不变。
 */
@Composable
private fun FighterSidePanel(
    title: String,
    slots: List<FighterSlot>,
    selectedIndex: Int,
    onSelectIndex: (Int) -> Unit,
    onEditSlot: (Int) -> Unit,
    onLoadFromTeam: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        // 标题行 + 从阵容导入（对齐 Flutter _buildSidePanel 顶部 TextButton.icon）
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
                modifier = Modifier.weight(1f),
            )
            TextButton(
                onClick = onLoadFromTeam,
                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm, vertical = 0.dp),
            ) {
                Text(
                    text = stringResource(R.string.damage_calc_load_from_team),
                    style = MaterialTheme.typography.labelSmall,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        FighterSlotRow(
            slots = slots,
            selectedIndex = selectedIndex,
            onSelectIndex = onSelectIndex,
            onEditSlot = onEditSlot,
        )
    }
}

/**
 * 单侧 6 槽行（B25 · ADR-238：折两行×3）。
 *
 * 历史：对齐 Flutter 2026-08-05 修订——已填充点击=选中、空槽点击=弹选择器、
 * **已填充长按=替换精灵**（Flutter PetSlotCard `onLongPress: hasPet ? () => onPickPet(i) : null`）。
 * 行为不变，仅布局折行：原 6 槽单行在手机半宽列每槽仅 ≈19dp，塞 44dp 立绘必然重叠错位、
 * 名字只显示半个字（ADR-238 §3 E1）；折两行×3 后每槽 ≈40dp+，立绘 32dp、名字 Ellipsis。
 * 折行修法为 2026-10-30 用户拍板（ADR-238 D2），非回参考端。
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FighterSlotRow(
    slots: List<FighterSlot>,
    selectedIndex: Int,
    onSelectIndex: (Int) -> Unit,
    onEditSlot: (Int) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        slots.indices.chunked(FIGHTER_SLOTS_PER_ROW).forEach { rowIndices ->
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                rowIndices.forEach { index ->
                    FighterSlotCell(
                        slot = slots[index],
                        index = index,
                        selected = index == selectedIndex,
                        onSelectIndex = onSelectIndex,
                        onEditSlot = onEditSlot,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

/** 单个出战槽位（已填充：32dp 立绘 + 名字；空槽：「+」占位高度与立绘一致保证两态等高）。 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FighterSlotCell(
    slot: FighterSlot,
    index: Int,
    selected: Boolean,
    onSelectIndex: (Int) -> Unit,
    onEditSlot: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val pet = slot.pet
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(
                when {
                    selected -> LoyThemeColors.PrimarySoft
                    pet != null -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                    else -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f)
                }
            )
            .combinedClickable(
                onClick = {
                    // 已填充＝选中；空槽＝弹精灵选择器
                    if (pet != null) onSelectIndex(index) else onEditSlot(index)
                },
                // 长按已填充槽位 = 替换精灵（空槽长按无操作，与既有行为一致）
                onLongClick = if (pet != null) {
                    { onEditSlot(index) }
                } else {
                    null
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(vertical = Tokens.Spacing.Sm, horizontal = Tokens.Spacing.Chip),
        ) {
            if (pet != null) {
                PetSpriteImage(
                    pinyin = pet.spritePinyin,
                    petName = pet.petName,
                    size = FIGHTER_SLOT_SPRITE_SIZE,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = pet.petName,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                    color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            } else {
                // 「+」占位与立绘同高，保证空槽/满槽等高（同排两卡不错位）
                Box(
                    modifier = Modifier.height(FIGHTER_SLOT_SPRITE_SIZE),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "+",
                        style = MaterialTheme.typography.titleMedium,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = stringResource(R.string.damage_calc_slot_empty, index + 1),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 空占位提示（对齐 Flutter _EmptyHint：垂直居中、原文案、fontTertiary）。 */
@Composable
private fun EmptyHint(text: String, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(80.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

// ── 子组件 ──

/** 选中精灵信息卡：主体行点击弹出精灵选择；形态下拉独立区域（避免嵌套点击冲突）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PetPickerCard(
    pet: PetForm?,
    subtitle: String,
    forms: List<PetForm>,
    onFormChange: (String) -> Unit,
    onClick: () -> Unit,
    statsPreview: List<Pair<String, Int>> = emptyList(),
    /** ADR-383：攻击方卡片头部「战斗内状态」chip；非阿布家族为 null。 */
    battleChip: BattleChipUi? = null,
) {
    // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onClick)
                    .padding(Tokens.Spacing.Md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val petPinyin = if (pet != null) pet.spritePinyin else null
                PetSpriteImage(
                    pinyin = petPinyin,
                    petName = pet?.petName ?: "?",
                    type = pet?.primaryType ?: "normal",
                    size = 48.dp,
                )
                // 8dp（B25：原写令牌算术 Md−Xs，直接取同值档位 Sm）
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = pet?.petName ?: subtitle,
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = if (pet != null) {
                            MaterialTheme.colorScheme.onSurface
                        } else {
                            MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f)
                        },
                        // 检查表 D-02：名称原无 maxLines，半宽列（旧双列 34-40dp 可用宽）会逐字换行并撑高卡片；
                        // 现手机已改单列但仍保留约束，避免超长名/异体名撑破卡头
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (pet != null) {
                        Text(
                            text = pet.formName.ifEmpty { stringResource(R.string.damage_calc_default_form) },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (pet != null) {
                    TypeIcon(type = pet.primaryType, zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType)
                    pet.secondaryType?.let {
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it)
                    }
                }
            }
            // ADR-383：战斗内状态 chip（点开/收起抽屉；默认只给结论，明细进抽屉）
            if (pet != null && battleChip != null) {
                Row(
                    modifier = Modifier.padding(
                        start = Tokens.Spacing.Md,
                        end = Tokens.Spacing.Md,
                        bottom = Tokens.Spacing.Xs,
                    ),
                ) {
                    Text(
                        text = battleChip.label + if (battleChip.active) "  ⌃" else "  ⌄",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                        color = if (battleChip.active) LoyThemeColors.OnPrimary else LoyThemeColors.Primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Pill))
                            .background(if (battleChip.active) LoyThemeColors.Primary else LoyThemeColors.PrimarySoft)
                            .clickable(onClick = battleChip.onClick)
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }
            // 形态切换（同家族 + 同名候选，对齐 Flutter 形态下拉；无候选不显示）
            if (pet != null && forms.isNotEmpty()) {
                FormDropdown(
                    currentFormName = pet.formName.ifEmpty { stringResource(R.string.damage_calc_default_form) },
                    forms = forms,
                    onFormChange = onFormChange,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                )
            }
            // 简要属性预览（HP/物攻/魔攻/物防/魔防/速度，对齐 Flutter _buildStatsPreview：
            // 种族值 + 个体值 + 性格修正后的实际数值；速度 = 引擎速度 + 状态速度增减）
            if (pet != null && statsPreview.isNotEmpty()) {
                FlowRow(
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Md,
                        vertical = Tokens.Spacing.Sm,
                    ),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                ) {
                    statsPreview.forEach { (key, value) ->
                        Text(
                            text = "$key: $value",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                        )
                    }
                }
            }
        }
    }
}

/** ADR-383：计算器攻击方卡片头部的「战斗内状态」chip（最多一个；非阿布家族不传）。 */
private data class BattleChipUi(
    val label: String,
    val active: Boolean,
    val onClick: () -> Unit,
)

/**
 * ADR-383：战斗内 chip 文案（默认只给结论；封顶显式标注）。
 *
 * 数值全部来自引擎预览 [preview]（`wish_guardian_preview` 直出），本函数只做拼串。
 */
private fun battleChipLabel(preview: BattlePreviewState?, cost3: Int, transformed: Boolean): String {
    if (preview == null) return "战斗内状态"
    if (cost3 == 0) return "战斗内 · 入场 ${preview.entryLevel} 级"
    if (!transformed) return "战斗内 · Lv.${preview.entryLevel} · 无守护加成"
    val percent = ((preview.attackMultiplier - 1.0) * 100).roundToInt()
    val capped = if (preview.capped) " · 封顶" else ""
    return "战斗内 · Lv.${preview.entryLevel} · +${percent}%$capped"
}

/**
 * ADR-383：战斗内状态抽屉（3 耗次数 → 入场等级 → 守护物攻）。
 *
 * - 只渲染引擎派生值；次数 / 首领化开关回 VM 触发重算，下方伤害实时联动；
 * - 不显示「比未首领化」增量（用户 2026-11-22 明确）；
 * - 窄屏为流式卡片（位于双方详情卡之后），不覆盖 chip / 伤害结果。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BattleStatusCard(
    cost3: Int,
    transformed: Boolean,
    preview: BattlePreviewState?,
    onCost3Change: (Int) -> Unit,
    onTransformedChange: (Boolean) -> Unit,
    onClose: () -> Unit,
) {
    LoyCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
    ) {
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("战斗内状态", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "3 耗 → 入场等级 → 守护",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                )
                Spacer(Modifier.weight(1f))
                Icon(
                    Icons.Default.Close,
                    contentDescription = "收起战斗内状态",
                    tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                    modifier = Modifier
                        .size(24.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Pill))
                        .clickable(onClick = onClose)
                        .padding(4.dp),
                )
            }
            if (preview == null) {
                Text(
                    text = "核心未就绪，稍后重试。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                )
                return@Column
            }
            StatusField("3 耗次数", cost3, minValue = 0) { onCost3Change(it) }
            FlowRow(
                modifier = Modifier.padding(vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                LoyChip(text = "入场 Lv.${preview.entryLevel}")
                LoyChip(text = "守护升级 ${preview.gainedLevels}")
                LoyChip(
                    text = if (transformed) {
                        "物攻 +${((preview.attackMultiplier - 1.0) * 100).roundToInt()}%"
                    } else {
                        "物攻 —"
                    },
                    selected = transformed,
                )
                LoyChip(
                    text = if (preview.capped) "已封顶 99" else "未封顶",
                    selected = preview.capped,
                )
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onTransformedChange(!transformed) }
                    .padding(vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = transformed, onCheckedChange = onTransformedChange)
                Text("已使用进化之力（首领化）", style = MaterialTheme.typography.bodySmall)
            }
            Text(
                text = "2 级/次 · 99 封顶 · 培养等级仍 ${DamageCalcViewModel.BATTLE_BASE_LEVEL}；" +
                    "入场 <80 时受到伤害 +30%（心愿/守护同阈）。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
            )
            if (preview.fragileBelow80) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        Icons.Outlined.Warning,
                        contentDescription = null,
                        tint = LoyThemeColors.Warning,
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = "入场 ${preview.entryLevel} 级 < 80：受到伤害 +30%（输出数值不受影响）",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.Warning,
                    )
                }
            }
        }
    }
}

/** 形态切换下拉（对齐 Flutter 精灵详情区形态下拉，切换后保留技能/血脉/性格/IV）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FormDropdown(
    currentFormName: String,
    forms: List<PetForm>,
    onFormChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }

    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = modifier.fillMaxWidth(),
    ) {
        OutlinedTextField(
            value = currentFormName,
            onValueChange = {},
            readOnly = true,
            label = { Text(stringResource(R.string.damage_calc_form_label)) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier
                // menuAnchor 新签名（旧无参重载已废弃）：MenuAnchorType.PrimaryEditable 等价旧默认行为
                .menuAnchor(MenuAnchorType.PrimaryEditable, enabled = true)
                .fillMaxWidth(),
            textStyle = MaterialTheme.typography.bodySmall,
        )
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            forms.forEach { form ->
                DropdownMenuItem(
                    text = { Text(form.formName.ifEmpty { stringResource(R.string.damage_calc_default_form) }) },
                    onClick = {
                        onFormChange(form.id)
                        expanded = false
                    },
                )
            }
        }
    }
}

/**
 * 单侧技能区：4 技能槽（2×2 网格）+ 按槽位伤害结果 4 行（对齐 Flutter DamageSkillSection）。
 *
 * [canDuplicate] = 当前精灵家族可重复携带「复写/借用/取念」技能（牵线/帅帅魔偶），
 * 为 true 时标题下方展示黄色提示条（对齐 Flutter `_canDuplicate` 提示，damage_skill_section.dart:418-438）。
 */
@Composable
private fun SkillDamageSection(
    skills: List<Skill>,
    damageResults: List<DamageOutcome?>,
    canDuplicate: Boolean,
    onOpenSkillPool: () -> Unit,
    onSkillDetail: (Skill) -> Unit,
    onReorder: (Int, Int) -> Unit,
    onRemoveSkill: (Int) -> Unit,
) {
    // 2×2 网格长按拖拽换位（**有意增强**：参考端 `damage_calculator_page.dart:1045` 明确
    // 「不支持拖拽排序（用户确认 2026-08-05）」，本页按拍板补回）。
    // 网格为二维布局，无法沿用队伍编辑的「单行步距 × 位移」换算，故记录各槽根坐标区间
    // （boundsInRoot），拖动结束后用「起始槽中心 + 累计位移」命中手指落点所在槽。
    var draggingIndex by remember { mutableStateOf<Int?>(null) }
    var dragOffset by remember { mutableStateOf(Offset.Zero) }
    var slotBounds by remember { mutableStateOf<Map<Int, Rect>>(emptyMap()) }

    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = stringResource(R.string.damage_calc_skill_section_title),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = Tokens.Text.LetterSpacing.Title,
        )
        // 魔偶家族可重复携带提示条（对齐 Flutter damage_skill_section.dart:418-438 黄色提示）
        if (canDuplicate) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Outlined.Info,
                    contentDescription = null,
                    tint = LoyThemeColors.Warning,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.damage_calc_can_duplicate_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Warning,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 4 技能槽 2×2 网格（对齐 Flutter _buildSkillSlotsGrid）
        repeat(2) { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                repeat(2) { col ->
                    val index = row * 2 + col
                    val isDragging = draggingIndex == index
                    SkillSlotCard(
                        skill = skills.getOrNull(index),
                        slotIndex = index,
                        onClick = {
                            val skill = skills.getOrNull(index)
                            if (skill == null) {
                                // 空槽 → 仅打开技能池浮层（对齐参考端 _onSlotTapped 空槽分支）
                                onOpenSkillPool()
                            } else {
                                // 已填槽 → 先开池（据此确定「当前侧」，详情浮窗的「传动」跳转据此取
                                // 本侧精灵形态 uid），再弹详情浮窗 → 详情与池同屏并存
                                onOpenSkillPool()
                                onSkillDetail(skill)
                            }
                        },
                        onRemove = onRemoveSkill,
                        modifier = Modifier
                            .weight(1f)
                            // 拖动中的卡片浮到同层最上，视觉上不被相邻卡片裁剪
                            .zIndex(if (isDragging) 1f else 0f)
                            .offset {
                                if (isDragging) {
                                    IntOffset(
                                        x = dragOffset.x.roundToInt(),
                                        y = dragOffset.y.roundToInt(),
                                    )
                                } else {
                                    IntOffset.Zero
                                }
                            }
                            // 记录每槽在根坐标系中的矩形（拖拽落点命中判定用；值不变时不触发重组）
                            .onGloballyPositioned { slotBounds = slotBounds + (index to it.boundsInRoot()) }
                            .pointerInput(index) {
                                detectDragGesturesAfterLongPress(
                                    onDragStart = {
                                        draggingIndex = index
                                        dragOffset = Offset.Zero
                                    },
                                    onDrag = { change, amount ->
                                        change.consume()
                                        dragOffset += amount
                                    },
                                    onDragEnd = {
                                        val from = draggingIndex
                                        val moved = dragOffset
                                        draggingIndex = null
                                        dragOffset = Offset.Zero
                                        val startCenter = from?.let { slotBounds[it]?.center }
                                        if (from != null && startCenter != null) {
                                            val dropPoint = startCenter + moved
                                            val target = slotBounds.entries
                                                .firstOrNull { it.value.contains(dropPoint) }?.key
                                            // 落在空槽（index ≥ 技能数）时由 ViewModel 收敛到末位
                                            if (target != null && target != from) onReorder(from, target)
                                        }
                                    },
                                    onDragCancel = {
                                        draggingIndex = null
                                        dragOffset = Offset.Zero
                                    },
                                )
                            },
                    )
                }
            }
            if (row == 0) Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 伤害结果（按槽位顺序 4 行，与技能槽左上角序号一一对应，对齐 Flutter _buildDamageResults）
        repeat(4) { i ->
            DamageResultRow(
                slotIndex = i,
                skill = skills.getOrNull(i),
                result = damageResults.getOrNull(i),
            )
            if (i < 3) Spacer(Modifier.height(Tokens.Spacing.Xs))
        }
    }
}

/**
 * 单个技能槽的伤害结果展示（对齐 Flutter _buildSkillDamageResult）。
 *
 * 为保证区域高度稳定，空槽 / 无结果分支使用固定高度占位（仅展示序号）：
 * - 攻击技能 + 有结果：常规伤害 → 品牌色淡底；超过 100% HP 的致命伤害 → error 语义红淡底
 * - 非攻击技能：统一「非伤害技能」提示
 * - 空槽 / 无结果：仅序号占位（固定高度）
 */
@Composable
private fun DamageResultRow(slotIndex: Int, skill: Skill?, result: DamageOutcome?) {
    val numberText: @Composable () -> Unit = {
        Text(
            text = "${slotIndex + 1}",
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextTertiary,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
        )
    }

    when {
        // 空槽：固定高度占位（仅显示序号保持对应关系）
        skill == null -> {
            Box(
                modifier = Modifier.height(30.dp).fillMaxWidth(),
                contentAlignment = Alignment.CenterStart,
            ) { numberText() }
        }
        // 非攻击技能：统一提示
        !skill.isDamageSkill() -> {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                    .border(
                        width = 1.dp,
                        color = LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    )
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                numberText()
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Icon(
                    Icons.Outlined.Info,
                    contentDescription = stringResource(R.string.damage_calc_non_damage_skill),
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.damage_calc_non_damage_skill),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        // 攻击技能但无结果（如对面未选中精灵，理论上不会走到）：固定高度占位
        result == null -> {
            Box(
                modifier = Modifier.height(30.dp).fillMaxWidth(),
                contentAlignment = Alignment.CenterStart,
            ) { numberText() }
        }
        // 常规 / 致命伤害结果
        else -> {
            val hpPercent = result.hpPercent
            val isOverHp = hpPercent > 100
            val bgColor = if (isOverHp) LoyThemeColors.Error.copy(alpha = 0.08f)
            else LoyThemeColors.Primary.copy(alpha = 0.08f)
            val borderColor = if (isOverHp) LoyThemeColors.Error.copy(alpha = 0.3f)
            else LoyThemeColors.Primary.copy(alpha = 0.3f)
            val contentColor = if (isOverHp) LoyThemeColors.Error else LoyThemeColors.Primary
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(bgColor)
                    .border(1.dp, borderColor, RoundedCornerShape(Tokens.Radius.Md))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                numberText()
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Icon(
                    Icons.Default.Bolt,
                    contentDescription = stringResource(R.string.damage_calc_damage_cd),
                    tint = contentColor,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(
                        R.string.damage_calc_expected_damage,
                        result.damage,
                        "%.2f".format(hpPercent),
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Medium,
                    color = contentColor,
                )
            }
        }
    }
}

/** 单个技能槽卡片：空槽显示「+ 选择技能」，满槽显示图标 + 名称 + 类型 + 威力 + 移除按钮。 */
@Composable
private fun SkillSlotCard(
    skill: Skill?,
    slotIndex: Int,
    onClick: () -> Unit,
    onRemove: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(
                if (skill != null) MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)
                else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.25f)
            )
            .border(
                width = 1.dp,
                color = if (skill != null) LoyThemeColors.Divider else LoyThemeColors.Divider.copy(alpha = 0.5f),
                shape = RoundedCornerShape(Tokens.Radius.Xl),
            )
            .clickable(onClick = onClick)
            .padding(Tokens.Spacing.Sm),
    ) {
        if (skill == null) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Sm),
            ) {
                Text(
                    text = "+",
                    style = MaterialTheme.typography.titleMedium,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = stringResource(R.string.damage_calc_slot_n, slotIndex + 1),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        } else {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "${slotIndex + 1}",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Spacer(Modifier.weight(1f))
                    // B25 · ADR-238：删除按钮恢复 M3 默认尺寸（40dp 视觉 + 48dp 命中区）；
                    // 原强制 size(22.dp) 把触控目标钳到 22dp，密集卡上几乎点不中
                    IconButton(
                        onClick = { onRemove(skill.id) },
                    ) {
                        Icon(
                            Icons.Default.Close,
                            contentDescription = stringResource(R.string.damage_calc_remove_skill),
                            tint = MaterialTheme.colorScheme.error,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
                SkillIcon(
                    pinyin = SkillAssetMap.getPinyin(skill.name),
                    skillName = skill.name,
                    type = skill.type,
                    size = 32.dp,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = skill.name,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TypeIcon(type = skill.type, zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type)
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = if (skill.power > 0) {
                            "${categoryZh(skill.category)} ${skill.power}"
                        } else {
                            categoryZh(skill.category)
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }
        }
    }
}

/**
 * 技能池内容区（**非模态自绘底部浮层**，对齐 Flutter `_buildSkillSelectionOverlay`：
 * 筛选标签 + 技能网格）。
 *
 * 形态由调用方（本页页级 Box）提供：位于底部、半屏高、上圆角 12、上向阴影。
 * 与参考端 `Positioned(bottom:0) → Container(上圆角 + 顶部 1px 分隔线)` 一致，
 * 顶部 1px 分隔线在本组件内绘制。
 *
 * **非模态**（有意偏离 ModalBottomSheet）：不使用 ModalBottomSheet，避免其全屏遮罩挡住
 * 页面顶部的技能详情浮窗；点选技能后**不关闭**，可连续筛选 / 连选（对齐参考端全程不关池）。
 *
 * [filterIndex]/[onFilterChange] 由页级持有（rememberSaveable）：筛选标签跨浮层开合记忆，
 * 对齐 Flutter `_skillFilterIndex` 页面态（damage_calculator_page.dart:162）。
 */
@Composable
private fun SkillPoolSheet(
    petName: String,
    skills: List<Skill>,
    selectedSkills: List<Skill>,
    filterIndex: Int,
    onFilterChange: (Int) -> Unit,
    onToggle: (Int) -> Unit,
    onDismiss: () -> Unit,
    /** 技能选择器分类方式（2026-10-04 用户设置；默认按习得方式）。 */
    skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
) {
    // 技能池分节（2026-10-04 收敛 SkillGrouping 单一实现，替代本组件旧 base/stone/bloodline 三桶；
    // learnMethod 兼容 stone/skill_stone/machine 与 bloodline/blood 在 SkillGrouping → SkillLearnMethod）。
    val skillSections = remember(skills, skillGroupMode) { SkillGrouping.buildSections(skills, skillGroupMode) }
    // 索引 0 = 全部：分节呈现（节标题带数量，空节跳过）；1..n = 对应节平铺（现状行为）。
    val grouped = filterIndex == 0
    val visibleSections = if (grouped) {
        skillSections.filter { it.skills.isNotEmpty() }
    } else {
        listOfNotNull(skillSections.getOrNull(filterIndex - 1))
    }
    val totalSkills = visibleSections.sumOf { it.skills.size }
    val selectedNames = selectedSkills.map { it.name }.toSet()

    Column(modifier = Modifier.fillMaxSize()) {
        // 顶部 1px 分隔线（对齐参考端 Container 的 border: Border(top: 1px compDivider)）
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(LoyThemeColors.Divider),
        )
        Text(
            text = stringResource(R.string.damage_calc_skill_pool_title, petName, selectedSkills.size),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(
                start = Tokens.Spacing.Md,
                end = Tokens.Spacing.Md,
                top = Tokens.Spacing.Sm,
                bottom = Tokens.Spacing.Xs,
            ),
        )

        // 分类筛选标签（learn_method=全部/基础/技能石/血脉；category=全部/攻击/状态/防御/血脉单列；
        // 文案走资源保留英文本地化，节序与 SkillGrouping.sectionOrder 一致）
        val sectionLabelRes = mapOf(
            SkillGroupId.BASE to R.string.damage_calc_filter_base,
            SkillGroupId.STONE to R.string.damage_calc_filter_stone,
            SkillGroupId.BLOODLINE to R.string.damage_calc_filter_bloodline,
            SkillGroupId.ATTACK to R.string.damage_calc_filter_attack,
            SkillGroupId.STATUS to R.string.damage_calc_filter_status,
            SkillGroupId.DEFENSE to R.string.damage_calc_filter_defense,
        )
        SkillFilterBar(
            filterLabels = listOf(stringResource(R.string.damage_calc_filter_all)) +
                SkillGrouping.sectionOrder(skillGroupMode).map { stringResource(sectionLabelRes.getValue(it)) },
            selectedIndex = filterIndex,
            onChanged = onFilterChange,
            onClose = onDismiss,
        )

        if (totalSkills == 0) {
            Text(
                text = stringResource(R.string.damage_calc_pool_empty_category),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Xl),
            )
        }

        // 非模态浮层高度由外层给定（半屏），网格占满剩余空间并可独立滚动；
        // 「全部」分节呈现：节标题整行占位（maxLineSpan），各节互斥去重 key 全局唯一。
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 180.dp),
            contentPadding = PaddingValues(Tokens.Spacing.Md),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
        ) {
            visibleSections.forEach { section ->
                if (grouped) {
                    item(key = "section_header_${section.id.name}", span = { GridItemSpan(maxLineSpan) }) {
                        Text(
                            text = "${stringResource(sectionLabelRes.getValue(section.id))} · ${section.skills.size}",
                            fontSize = Tokens.Text.CaptionSize,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                        )
                    }
                }
                items(section.skills, key = { it.id }) { skill ->
                    SkillPoolCard(
                        skill = skill,
                        selected = skill.name in selectedNames,
                        onClick = { onToggle(skill.id) },
                    )
                }
            }
        }
    }
}

/** 从阵容导入底部浮层（对齐 Flutter TeamLoadDialog，复用队伍编辑 SavedTeamCard 风格）。
 *  [side] 0=我方，1=敌方；标题与描述按目标方动态化。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TeamLoadSheet(
    teams: List<Team>,
    pets: List<PetForm>,
    side: Int,
    onLoad: (Team) -> Unit,
    onDismiss: () -> Unit,
) {
    val sideName = if (side == 0) {
        stringResource(R.string.damage_calc_side_my)
    } else {
        stringResource(R.string.damage_calc_side_enemy)
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Text(
                text = stringResource(R.string.damage_calc_import_to_side, sideName),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
            )
            Text(
                text = stringResource(R.string.damage_calc_import_desc, sideName),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
            )

            if (teams.isEmpty()) {
                Text(
                    text = stringResource(R.string.damage_calc_no_saved_teams),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Xl),
                )
            }

            LazyColumn(contentPadding = PaddingValues(bottom = Tokens.Spacing.Xl)) {
                items(teams, key = { it.id }) { team ->
                    TeamLoadRow(team = team, pets = pets, onLoad = { onLoad(team) })
                }
            }
        }
    }
}

/** 单条队伍导入行：名称 + 6 槽头像 + 导入按钮。 */
@Composable
private fun TeamLoadRow(
    team: Team,
    pets: List<PetForm>,
    onLoad: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onLoad)
            .padding(vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = team.name,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                team.slots.forEach { slot ->
                    val pet = slot.petFormId?.let { id -> pets.firstOrNull { it.id == id } }
                    val slotPinyin = if (pet != null) pet.spritePinyin else null
                    PetSpriteImage(
                        pinyin = slotPinyin,
                        petName = pet?.petName ?: "-",
                        type = if (pet != null) pet.primaryType else "normal",
                        size = 20.dp,
                    )
                }
            }
        }
        TextButton(
            onClick = onLoad,
            shape = RoundedCornerShape(Tokens.Radius.Pill),
        ) {
            Text(stringResource(R.string.damage_calc_import))
        }
    }
}

/**
 * 「进入对战」队伍选择弹窗（对齐 Flutter showBattleEntryDialog → _BattleTeamSelectionDialog）。
 *
 * 从已保存队伍中选择一支出战，选中后由调用方跳 battle 路由（本地 AI 对战）。
 * 复用 [TeamLoadRow] 的队伍行样式（名称 + 6 槽头像），按钮文案改为「出战」。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EnterBattleTeamSheet(
    teams: List<Team>,
    pets: List<PetForm>,
    onSelect: (Team) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Text(
                text = stringResource(R.string.damage_calc_pick_battle_team),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
            )
            Text(
                text = stringResource(R.string.damage_calc_pick_battle_team_desc),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
            )

            if (teams.isEmpty()) {
                Text(
                    text = stringResource(R.string.damage_calc_no_saved_teams_battle),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(Tokens.Spacing.Xl),
                )
            }

            LazyColumn(contentPadding = PaddingValues(bottom = Tokens.Spacing.Xl)) {
                items(teams, key = { it.id }) { team ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(onClick = { onSelect(team) })
                            .padding(vertical = Tokens.Spacing.Sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = team.name,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                                team.slots.forEach { slot ->
                                    val pet = slot.petFormId?.let { id -> pets.firstOrNull { it.id == id } }
                                    val slotPinyin = if (pet != null) pet.spritePinyin else null
                                    PetSpriteImage(
                                        pinyin = slotPinyin,
                                        petName = pet?.petName ?: "-",
                                        type = if (pet != null) pet.primaryType else "normal",
                                        size = 20.dp,
                                    )
                                }
                            }
                        }
                        TextButton(
                            onClick = { onSelect(team) },
                            shape = RoundedCornerShape(Tokens.Radius.Pill),
                        ) {
                            Text(stringResource(R.string.damage_calc_deploy))
                        }
                    }
                }
            }
        }
    }
}

/** 保存我方到队伍：队伍名称输入对话框（对齐 Flutter _showSaveTeamNameDialog）。 */
@Composable
private fun SaveTeamNameDialog(
    defaultName: String,
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var name by remember { mutableStateOf(defaultName) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.damage_calc_save_team_dialog_title)) },
        text = {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text(stringResource(R.string.damage_calc_team_name)) },
                singleLine = true,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            )
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val trimmed = name.trim()
                    if (trimmed.isNotEmpty()) onConfirm(trimmed)
                },
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            ) {
                Text(stringResource(R.string.damage_calc_save))
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            ) {
                Text(stringResource(R.string.damage_calc_cancel))
            }
        },
    )
}

/** 双方状态编辑区（对齐 Flutter _buildStatusEditor，左右分栏；含星陨印记层数）。 */
@Composable
private fun StatusEditorSection(
    myStatus: StatusModifiers,
    enemyStatus: StatusModifiers,
    onMyStatusChange: (String, Int) -> Unit,
    onEnemyStatusChange: (String, Int) -> Unit,
    onMyStarfallChange: (Int) -> Unit,
    onEnemyStarfallChange: (Int) -> Unit,
) {
    // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter _buildStatusEditor 的 HarmonyUtilityCard）
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surface,
        ),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Text(
                text = stringResource(R.string.damage_calc_status_editor_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
            )
            Text(
                text = stringResource(R.string.damage_calc_status_editor_hint),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 2026-10-31 多端收敛（检查表 S3/G-35）：Web 手机端两栏堆叠、输入为窄框；
            // 原实现恒双列（每列 146dp）+ 44dp 高输入框（低于 M3 最小 56dp，浮动 label 易被裁）
            TwoPane(
                first = {
                    Column {
                        Text(
                            text = stringResource(R.string.damage_calc_side_my),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        StatusField(stringResource(R.string.damage_calc_stat_pa_percent), myStatus.physicalAttackChangePercent) {
                            onMyStatusChange("physicalAttack", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_ma_percent), myStatus.magicalAttackChangePercent) {
                            onMyStatusChange("magicalAttack", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_pd_percent), myStatus.physicalDefenseChangePercent) {
                            onMyStatusChange("physicalDefense", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_md_percent), myStatus.magicalDefenseChangePercent) {
                            onMyStatusChange("magicalDefense", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_speed), myStatus.speedChange) {
                            onMyStatusChange("speed", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_starfall), myStatus.starfallStacks, minValue = 0) {
                            onMyStarfallChange(it)
                        }
                    }
                },
                second = {
                    Column {
                        Text(
                            text = stringResource(R.string.damage_calc_side_enemy),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        StatusField(stringResource(R.string.damage_calc_stat_pa_percent), enemyStatus.physicalAttackChangePercent) {
                            onEnemyStatusChange("physicalAttack", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_ma_percent), enemyStatus.magicalAttackChangePercent) {
                            onEnemyStatusChange("magicalAttack", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_pd_percent), enemyStatus.physicalDefenseChangePercent) {
                            onEnemyStatusChange("physicalDefense", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_md_percent), enemyStatus.magicalDefenseChangePercent) {
                            onEnemyStatusChange("magicalDefense", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_speed), enemyStatus.speedChange) {
                            onEnemyStatusChange("speed", it)
                        }
                        StatusField(stringResource(R.string.damage_calc_stat_starfall), enemyStatus.starfallStacks, minValue = 0) {
                            onEnemyStarfallChange(it)
                        }
                    }
                },
            )
        }
    }
}

/** 单个状态增减输入行（数字 TextField；非法输入忽略，失去焦点空值回补 0）。 */
@Composable
private fun StatusField(
    label: String,
    value: Int,
    minValue: Int = Int.MIN_VALUE,
    onValueChange: (Int) -> Unit,
) {
    // 以外部 value 为 key：导入队伍等重置状态时自动回显 0（对齐 Flutter 控制器重置语义）。
    var text by remember(value) { mutableStateOf(value.toString()) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
            modifier = Modifier.width(72.dp),
        )
        OutlinedTextField(
            value = text,
            onValueChange = { new ->
                // 仅允许空串或「-」开头的整数（输入过程中「-」不解析，避免光标跳动）
                if (new.isEmpty() || new.matches(Regex("-?\\d*"))) {
                    text = new
                    new.toIntOrNull()?.let {
                        // 星陨印记层数等下限约束（对齐 Web NumInput min=0）
                        if (it >= minValue) onValueChange(it)
                    }
                }
            },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            textStyle = MaterialTheme.typography.bodySmall,
            shape = RoundedCornerShape(Tokens.Radius.Md),
            modifier = Modifier
                .weight(1f)
                .height(44.dp)
                // 失焦时空值回补「0」并触发重算（对齐 Flutter onTapOutside：先清焦点，
                // 空值补 '0' 再 onChanged，damage_calculator_page.dart:2006-2011）
                .onFocusChanged { state ->
                    if (!state.isFocused && text.isEmpty()) {
                        text = "0"
                        onValueChange(0)
                    }
                },
        )
    }
}

@Composable
private fun BreakdownRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun BreakdownRow(label: String, value: Int) = BreakdownRow(label, value.toString())

// ── 二次伤害（星陨印记引爆，对齐 Web StarfallCard） ──

/** 二次伤害区：我方/敌方身上印记被引爆两张卡（对齐 Web _buildStarfallDamageCard）。 */
@Composable
private fun StarfallSection(
    myStacks: Int,
    enemyStacks: Int,
    myStarfall: StarfallOutcome?,
    enemyStarfall: StarfallOutcome?,
    myTrigger: String,
    enemyTrigger: String,
    onMyTriggerChange: (String) -> Unit,
    onEnemyTriggerChange: (String) -> Unit,
) {
    // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surface,
        ),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Text(
                text = stringResource(R.string.damage_calc_secondary_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
            )
            Text(
                text = stringResource(R.string.damage_calc_secondary_hint),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            StarfallCard(
                title = stringResource(R.string.damage_calc_my_starfall_detonated),
                stacks = myStacks,
                outcome = myStarfall,
                // 攻击方 = 敌方（我方身上的印记被敌方引爆）
                trigger = enemyTrigger,
                onTriggerChange = onEnemyTriggerChange,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            StarfallCard(
                title = stringResource(R.string.damage_calc_enemy_starfall_detonated),
                stacks = enemyStacks,
                outcome = enemyStarfall,
                // 攻击方 = 我方（敌方身上的印记被我方引爆）
                trigger = myTrigger,
                onTriggerChange = onMyTriggerChange,
            )
        }
    }
}

/** 单方向星陨引爆结果卡（层数为 0 显示无印记提示；无结果显示无法计算提示）。
 *  触发来源（CORR-BATTLE-073）：物/魔基准跟随触发伤害类型，静态计算器让用户
 *  显式指定（auto = 按较高攻击项估算）。 */
@Composable
private fun StarfallCard(
    title: String,
    stacks: Int,
    outcome: StarfallOutcome?,
    trigger: String,
    onTriggerChange: (String) -> Unit,
) {
    Column {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))

        when {
            // 有结果：显示引爆双方 + 伤害 + 分步
            outcome != null -> {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = stringResource(
                            R.string.damage_calc_detonates,
                            outcome.attackerName,
                            outcome.defenderName,
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                    )
                    Text(
                        text = stringResource(R.string.damage_calc_starfall_n, outcome.stacks),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    Text(
                        text = stringResource(R.string.damage_calc_stack_unit),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        text = "${outcome.damage}",
                        style = MaterialTheme.typography.displayMedium,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = stringResource(
                            R.string.damage_calc_damage_hp_percent,
                            "%.1f".format(outcome.hpPercent),
                        ),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                        modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_power), outcome.power)
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_attack), outcome.attackValue)
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_defense), outcome.defenseValue)
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_rank), "%.3f".format(outcome.attackDefenseRankModifier))
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_level), "%.4f".format(outcome.levelCoefficient))
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_type_modifier), "%.1f".format(outcome.typeModifier))
                BreakdownRow(stringResource(R.string.damage_calc_breakdown_raw), "%.1f".format(outcome.rawDamage))
            }
            // 层数 > 0 但无结果：双方精灵未选中（上层 compute 早停）
            stacks > 0 -> {
                Text(
                    text = stringResource(R.string.damage_calc_starfall_no_both),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                )
            }
            // 默认：无印记
            else -> {
                Text(
                    text = stringResource(R.string.damage_calc_starfall_no_mark, stacks),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                )
            }
        }

        // 触发来源（CORR-BATTLE-073）：物/魔基准跟触发伤害类型
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            Text(
                text = stringResource(R.string.damage_calc_starfall_trigger),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
            )
            LoyChip(
                text = stringResource(R.string.damage_calc_starfall_trigger_auto),
                selected = trigger == "auto",
                onClick = { onTriggerChange("auto") },
            )
            LoyChip(
                text = stringResource(R.string.damage_calc_starfall_trigger_physical),
                selected = trigger == "physical",
                onClick = { onTriggerChange("physical") },
            )
            LoyChip(
                text = stringResource(R.string.damage_calc_starfall_trigger_magical),
                selected = trigger == "magical",
                onClick = { onTriggerChange("magical") },
            )
        }
        if (trigger == "auto" && outcome != null) {
            Text(
                text = stringResource(
                    R.string.damage_calc_starfall_trigger_current,
                    stringResource(
                        if (outcome.isPhysical) {
                            R.string.damage_calc_starfall_trigger_physical
                        } else {
                            R.string.damage_calc_starfall_trigger_magical
                        },
                    ),
                ),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
            )
        }
    }
}

// ── 进阶参数（IV + 性格 + 血脉） ──

/** IV 六项标签资源（HP/物攻/魔攻/物防/魔防/速度，组合时经 stringResource 解析）。 */
private val ivLabelRes = listOf(
    R.string.damage_calc_iv_hp,
    R.string.damage_calc_iv_attack,
    R.string.damage_calc_iv_magic_attack,
    R.string.damage_calc_iv_defense,
    R.string.damage_calc_iv_magic_defense,
    R.string.damage_calc_iv_speed,
)

/**
 * 双方合并的性格/血脉/个体值编辑区（整体展开/收起，对齐 Flutter _buildCombinedStatsSection）。
 *
 * 点击标题行展开/收起；展开后左右分栏展示双方的性格/血脉/IV。
 * 未选中精灵一侧显示 EmptyHint，展开状态默认收起（对齐 Flutter statsExpanded 初始 false）。
 * 展开态 [expanded] 由页级持有：技能/状态编辑联动收起 + 区外点击收起（页级 detectTapGestures
 * 按 [onBoundsChange] 上报的本区边界判定区外）。
 */
@Composable
private fun CombinedAdvancedSection(
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    onBoundsChange: (Rect) -> Unit,
    mySelected: Boolean,
    enemySelected: Boolean,
    myIv: List<Int>,
    myNature: String?,
    myBloodline: String?,
    enemyIv: List<Int>,
    enemyNature: String?,
    enemyBloodline: String?,
    myBloodlineOptions: List<String>,
    enemyBloodlineOptions: List<String>,
    onMyIvTap: (Int, Int) -> Unit,
    onMyNatureChange: (String) -> Unit,
    onMyBloodlineChange: (String?) -> Unit,
    onEnemyIvTap: (Int, Int) -> Unit,
    onEnemyNatureChange: (String) -> Unit,
    onEnemyBloodlineChange: (String?) -> Unit,
    /** 按常见配装填入（wiki 众数性格/天分/血脉；显式动作只填选中槽位，2026-10-14）。 */
    onMyFillCommonBuild: () -> Unit,
    onEnemyFillCommonBuild: () -> Unit,
) {
    // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter _buildCombinedStatsSection 的 HarmonyUtilityCard）
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl))
            // 上报本区边界（组合根坐标系），页级区外点击收起判定用
            .onGloballyPositioned { onBoundsChange(it.boundsInRoot()) },
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 展开/收起头部（点击整行切换，对齐 Flutter InkWell + expand_less/expand_more）
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onExpandedChange(!expanded) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                    contentDescription = if (expanded) {
                        stringResource(R.string.damage_calc_collapse)
                    } else {
                        stringResource(R.string.damage_calc_expand)
                    },
                    tint = LoyThemeColors.TextSecondary,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.damage_calc_advanced_title),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                )
            }

            if (expanded) {
                Spacer(Modifier.height(Tokens.Spacing.Md))
                // 2026-10-31 多端收敛（检查表 S3/S4/G-18）：手机单列堆叠 + 每列带侧标题
                TwoPane(
                    first = {
                        Column {
                            SideTitle(stringResource(R.string.damage_calc_side_my))
                            if (mySelected) {
                                StatsContentColumn(
                                    ivs = myIv,
                                    nature = myNature,
                                    bloodline = myBloodline,
                                    bloodlineOptions = myBloodlineOptions,
                                    onIvTap = onMyIvTap,
                                    onNatureChange = onMyNatureChange,
                                    onBloodlineChange = onMyBloodlineChange,
                                    onFillCommonBuild = onMyFillCommonBuild,
                                )
                            } else {
                                EmptyHint(stringResource(R.string.damage_calc_my_no_pet))
                            }
                        }
                    },
                    second = {
                        Column {
                            SideTitle(stringResource(R.string.damage_calc_side_enemy))
                            if (enemySelected) {
                                StatsContentColumn(
                                    ivs = enemyIv,
                                    nature = enemyNature,
                                    bloodline = enemyBloodline,
                                    bloodlineOptions = enemyBloodlineOptions,
                                    onIvTap = onEnemyIvTap,
                                    onNatureChange = onEnemyNatureChange,
                                    onBloodlineChange = onEnemyBloodlineChange,
                                    onFillCommonBuild = onEnemyFillCommonBuild,
                                )
                            } else {
                                EmptyHint(stringResource(R.string.damage_calc_enemy_no_pet))
                            }
                        }
                    },
                )
            }
        }
    }
}

/**
 * 单方性格/血脉/个体值内容（不含展开/收起按钮，由合并区块统一管理，对齐 Flutter _buildNatureBloodlineIvContent）。
 * 顺序：性格 → 血脉 → 个体值（与 Flutter 一致）。
 */
@Composable
private fun StatsContentColumn(
    ivs: List<Int>,
    nature: String?,
    bloodline: String?,
    bloodlineOptions: List<String>,
    onIvTap: (Int, Int) -> Unit,
    onNatureChange: (String) -> Unit,
    onBloodlineChange: (String?) -> Unit,
    onFillCommonBuild: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        // 按常见配装填入（wiki 众数性格/天分/血脉；显式动作只填本槽位，对齐 Web 同名入口）
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            Text(
                text = stringResource(R.string.damage_calc_fill_common_build),
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.Primary,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .clickable(onClick = onFillCommonBuild)
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        NatureDropdown(nature = nature, onChange = onNatureChange)
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        BloodlineDropdown(bloodline = bloodline, options = bloodlineOptions, onChange = onBloodlineChange)
        Spacer(Modifier.height(Tokens.Spacing.Md))
        // B25 · ADR-238：改用共享 IvSelector（compact 模式，标签上置 + chips 均分宽度，半宽列不溢出）；
        // 私有版（左标签 44dp + 4 宽 chips ≈ 260dp）在半宽列必然溢出压进敌方分栏，已删除。
        // 契约适配：本页 FighterSlot.ivs = 用户视角 List（域恒为 0/7/8/9/10，全部经
        // GameConstants.ivToUserView 构造），共享组件 = 存储值 Map；换算经 GameConstants
        // 单点（ivToStored/ivToUserView）对该域无损可逆。上限拦截由共享组件行内提示承担
        // （拦截后不回调，VM 的 Snackbar 通道不再重复触发）。
        IvSelector(
            ivs = IV_STAT_KEYS.mapIndexed { i, key ->
                key to GameConstants.ivToStored(ivs.getOrElse(i) { 0 })
            }.toMap(),
            onIvChange = { key, stored ->
                onIvTap(IV_STAT_KEYS.indexOf(key), GameConstants.ivToUserView(stored))
            },
            compact = true,
            // 标签注入本页既有双语资源（共享组件默认标签为硬编码中文，会丢英文 locale）
            labels = ivLabelRes.map { stringResource(it) },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NatureDropdown(
    nature: String?,
    onChange: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }

    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = Modifier.fillMaxWidth(),
    ) {
        OutlinedTextField(
            // 性格非空（不存在「无性格」精灵）；null 仅在未选中精灵时出现，此时本组件不渲染，故空串兜底即可。
            value = nature.orEmpty(),
            onValueChange = {},
            readOnly = true,
            label = { Text(stringResource(R.string.damage_calc_nature_label)) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier
                // menuAnchor 新签名（旧无参重载已废弃）：MenuAnchorType.PrimaryEditable 等价旧默认行为
                .menuAnchor(MenuAnchorType.PrimaryEditable, enabled = true)
                .fillMaxWidth(),
            textStyle = MaterialTheme.typography.bodySmall,
        )
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            // 游戏不存在「中性/无性格」档位，故无空选项（对齐 Flutter 参考端）。
            GameConstants.NATURE_OPTIONS.forEach { option ->
                DropdownMenuItem(
                    text = { Text(option) },
                    onClick = {
                        onChange(option)
                        expanded = false
                    },
                )
            }
        }
    }
}

/**
 * 血脉下拉（[TODO-血脉计算]：仅记录到槽位，Rust damage-core 无血脉参数，不影响伤害）。
 *
 * 下拉项带血脉徽章图标（对齐 Flutter `_buildBloodlineDropdown` 的 BloodlineIcon，
 * damage_calculator_page.dart:1650-1684；「无血脉」项参考端为纯文本，同样保持纯文本）。
 * [options] 已由调用方按「种族含首领形态才含首领血脉」门控过滤。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BloodlineDropdown(
    bloodline: String?,
    options: List<String>,
    onChange: (String?) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }

    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = Modifier.fillMaxWidth(),
    ) {
        OutlinedTextField(
            value = bloodline ?: stringResource(R.string.damage_calc_bloodline_none),
            onValueChange = {},
            readOnly = true,
            label = { Text(stringResource(R.string.damage_calc_bloodline_label)) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier
                // menuAnchor 新签名（旧无参重载已废弃）：MenuAnchorType.PrimaryEditable 等价旧默认行为
                .menuAnchor(MenuAnchorType.PrimaryEditable, enabled = true)
                .fillMaxWidth(),
            textStyle = MaterialTheme.typography.bodySmall,
        )
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            // 游戏不存在「无血脉」：不再提供空选项；空值（旧存档）显示为「默认（首个系别）」
            options.forEach { option ->
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            BloodlineIcon(bloodline = option, size = 16.dp)
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(option)
                        }
                    },
                    onClick = {
                        onChange(option)
                        expanded = false
                    },
                )
            }
        }
    }
}

// ── 技能池分组辅助（对齐 PetDetailScreen 技能 Tab 的分组常量与排序） ──

/** 判定技能是否参与伤害计算（物理/魔法且威力 > 0，与 ViewModel isAttackSkill 同构）。 */
private fun Skill.isDamageSkill(): Boolean =
    power > 0 && (category == "physical" || category == "magical")

// B25 · ADR-238：私有 skillCategoryZh（硬编码中文）已删除，改用模块内单一实现
// components.categoryZh（ADR-072 P2b 收敛点，走 i18n 资源）。


// ── 「选择已有精灵配置」弹层（2026-09-16 新增；2026-11-03 B4-8 下沉 :core:ui 共享，
//    供 PetBuildEdit「使用已有配置回灌」与 TeamEdit「使用已有配置」复用）──
// 组件本体见 core/ui/components/BuildPickerSheet.kt（import com.loyshowdown.core.ui.components.BuildPickerSheet）。
