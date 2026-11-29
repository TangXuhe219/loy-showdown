package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringArrayResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.MarkClearCatalog
import com.loyshowdown.core.data.model.MarkClearType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedEntry
import com.loyshowdown.core.data.model.SpeedGroup
import com.loyshowdown.core.data.model.SpeedMarkerSlot
import com.loyshowdown.core.data.model.SpeedTier
import com.loyshowdown.core.data.model.SpeedTierLevel
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.ErrorState
import com.loyshowdown.core.ui.components.FilterDropdown
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.rememberCollapseOnScrollUp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.SpeedCompareDialog
import com.loyshowdown.feature.tools.ui.components.SpeedPositionPanel
import com.loyshowdown.feature.tools.viewmodel.SpeedRankingViewModel
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.HarmonyTopBar

/**
 * 速度线 —— 速度排行 5 区间分组（对齐 Flutter speed_ranking_page 完整版）。
 *
 * 结构：搜索（300ms 防抖）→ 属性/特征筛选（下拉，默认最高阶）→ 特性加成模式 →
 * 顶部 5 区间 Tab（跳转定位，选中态随滚动同步）→ 5 区间（彩色标题栏 + 速度范围 +
 * 形态数）→ 同速分组卡片（排名区间 + 立绘条目 + 可选特性加成标签）。
 * 右上角「?」弹出公式说明对话框（对齐 Flutter _showFormulaDialog）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化；数据语义色与特性标签色说明见下方）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SpeedRankingScreen(navController: NavController) {
    val viewModel: SpeedRankingViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 列表滚动状态：颜色条滑块位置同步 + 点击区间跳转 + 拖动定位
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    // 筛选设置区展开态（默认收起；点击摘要条手动切换）。
    // 提升到页面顶层（2026-11-05）：档位跳转也要收起，`scrollToTier` 需直接置位。
    var filtersExpanded by rememberSaveable { mutableStateOf(false) }

    // 公式说明对话框开关（对齐 Flutter _showFormulaDialog）
    var showFormula by remember { mutableStateOf(false) }

    // 扁平化条目规格（对齐 Flutter _TierListView._buildSlots）：空区间不渲染标题。
    // 结构：[标题, 分组1, 分组2, ..., 标题, 分组...]
    // 2026-09-13「全量速度线 + 定位标记」：定位标记行按落位插在对应分组之前（落位 = 区间末尾则追加）。
    val slots = remember(uiState.tiers, uiState.positionMarkerSlot) {
        buildSlots(uiState.tiers, uiState.positionMarkerSlot)
    }
    val totalSlots = slots.size

    // 定位标记落位标识（区间-分组）：仅当标记**跨分组移动**时滚动视口，同分组内改性格 / 个体
    // 只更新标记行数值（不抖动视口）。对齐 Web markerSlotKey。
    val markerSlotKey = uiState.positionMarkerSlot?.let { "${it.tierIndex}-${it.groupIndex}" }
    val markerSlotIndex = remember(slots, markerSlotKey) {
        slots.indexOfFirst { it.type == SLOT_MARKER }
    }
    // 瓦片点击开浮窗时不抢视口（ADR-314 D4）：标记就落在刚点的精灵附近，再滚一次是无意义跳动；
    // 置位后由下一次落位变化消费（对齐 Web markerScrollSilentRef）。
    var skipNextMarkerScroll by remember { mutableStateOf(false) }
    LaunchedEffect(markerSlotKey) {
        if (markerSlotIndex < 0) return@LaunchedEffect
        if (skipNextMarkerScroll) {
            skipNextMarkerScroll = false
            return@LaunchedEffect
        }
        listState.animateScrollToItem(markerSlotIndex)
    }

    // 浮窗目标形态 id 集合：全量速度线上高亮这些瓦片（描主色环 + 名字主色），对齐 Web highlightedKeys。
    // 搜索命中与瓦片直选**同源**（ADR-314 D5）：被浮窗指向的那只 = 用户正在编辑的那只。
    // `position.matches` 在同一次定位内引用稳定（改档位不重建集合），故按引用缓存。
    val highlightedFormIds = remember(uiState.position?.matches) {
        uiState.position?.matches?.mapTo(mutableSetOf()) { it.id } ?: emptySet()
    }

    // 定位标记行的展示条目（复用瓦片渲染契约；标记行只表达「位置」，故不带清印记标记）
    val markerEntry = remember(uiState.position) {
        uiState.position?.let { p ->
            p.matches.getOrNull(p.index)?.let { form ->
                SpeedEntry(petName = form.petName, form = form, speed = p.speed, baseSpeed = p.speed)
            }
        }
    }

    // 区间等级 → 列表 item 索引（onTierTap 精确跳转；空区间无标题时走比例兜底）
    val tierHeaderIndex = remember(slots, uiState.tiers) {
        buildMap<SpeedTierLevel, Int> {
            slots.forEachIndexed { index, slot ->
                if (slot.type == SLOT_TIER_HEADER && slot.tierIndex in uiState.tiers.indices) {
                    put(uiState.tiers[slot.tierIndex].level, index)
                }
            }
        }
    }

    // 当前可见区间索引（顶部 Tab 选中态）：以「首个可见 item 所属区间」近似，随滚动同步。
    // 因 classify 按 level.order(0~4) 顺序组装 tiers，slot.tierIndex 即 Tab 索引（0~4）。
    val selectedTab by remember(listState, slots, totalSlots) {
        derivedStateOf {
            if (totalSlots == 0) {
                0
            } else {
                val firstVisible = listState.layoutInfo.visibleItemsInfo.firstOrNull()?.index ?: 0
                slots.getOrNull(firstVisible)?.tierIndex ?: 0
            }
        }
    }

    /** 点击颜色条区间：优先滚动到对应区间标题；空区间按形态数比例兜底（对齐 Flutter _scrollToTier）。 */
    fun scrollToTier(level: SpeedTierLevel) {
        // 跳转 = 明确要读内容 → 筛选设置区同步收起（用户口径：点档位跳转也折叠）。
        // 先收起再滚：目标 item 索引不变，列表可视区上移只是让目标更靠上，定位不受影响。
        filtersExpanded = false
        val index = tierHeaderIndex[level]
        if (index != null) {
            scope.launch { listState.animateScrollToItem(index) }
            return
        }
        val totalForms = uiState.tiers.sumOf { it.formCount }
        if (totalForms > 0 && totalSlots > 1) {
            val formsBefore = uiState.tiers
                .takeWhile { it.level.order < level.order }
                .sumOf { it.formCount }
            // scrollToItem 为挂起函数，需在协程作用域内调用。
            scope.launch {
                listState.scrollToItem(((formsBefore.toFloat() / totalForms) * (totalSlots - 1)).toInt())
            }
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_speed_ranking" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_speed_ranking" },
                title = { Text(stringResource(R.string.speed_line_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                actions = {
                    // 公式说明（对齐 Flutter _showFormulaDialog）
                    IconButton(onClick = { showFormula = true }) {
                        Icon(Icons.Filled.Info, contentDescription = stringResource(R.string.speed_line_formula_icon))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        // Box 承载「内容 + 定位浮窗」叠加（对齐 TeamEditScreen 技能详情浮窗的叠加范式：无遮罩）。
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Column(
                modifier = Modifier.fillMaxSize(),
            ) {
                // ── 筛选摘要（默认收起；点击整条展开/收起，2026-11-05 用户口径：像 Tab 栏一样收窄）──
                Surface(
                    onClick = { filtersExpanded = !filtersExpanded },
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    color = LoyThemeColors.Surface,
                    border = BorderStroke(1.dp, LoyThemeColors.Divider),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                    ) {
                        Text(
                            text = stringResource(R.string.speed_line_filter_summary),
                            style = MaterialTheme.typography.labelMedium,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = (uiState.typeFilter?.let { Tokens.Type.zhNames[it] ?: it }
                                ?: stringResource(R.string.speed_line_filter_all)) +
                                " · " + uiState.featureFilter.label,
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(
                            imageVector = if (filtersExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                            contentDescription = null,
                            tint = LoyThemeColors.TextSecondary,
                        )
                    }
                }

                AnimatedVisibility(
                    visible = filtersExpanded,
                    enter = fadeIn() + expandVertically(),
                    exit = fadeOut() + shrinkVertically(),
                ) {
                    Column {
                // ── 搜索框（防抖在 VM 层 300ms；回车提交后弹出定位浮窗） ──
                OutlinedTextField(
                    value = uiState.searchQuery,
                    onValueChange = viewModel::setSearch,
                    placeholder = { Text(stringResource(R.string.speed_line_search_hint)) },
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { viewModel.submitSearch() }),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                )

                // ── 属性筛选 + 特征筛选（下拉，对齐 PetListScreen 筛选下拉样式，等宽排布） ──
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    // 属性筛选下拉（含「全部」；选项 = 18 系，中英文名取自 Tokens）。
                    var typeExpanded by remember { mutableStateOf(false) }
                    FilterDropdown(
                        label = stringResource(R.string.speed_line_filter_type),
                        selectedLabel = uiState.typeFilter
                            ?.let { Tokens.Type.zhNames[it] ?: it }
                            ?: stringResource(R.string.speed_line_filter_all),
                        expanded = typeExpanded,
                        onExpandedChange = { typeExpanded = it },
                        options = listOf<Pair<String?, String>>(
                            null to stringResource(R.string.speed_line_filter_all),
                        ) + Tokens.Type.allNames.map { it to (Tokens.Type.zhNames[it] ?: it) },
                        onSelect = { viewModel.setTypeFilter(it) },
                        modifier = Modifier.weight(1f),
                        // ui.md §3.3：属性下拉的选项与选中态都必须「TypeIcon + 中文名」
                        leadingIcon = { type ->
                            if (type != null) {
                                TypeIcon(type = type, zhName = Tokens.Type.zhNames[type] ?: type, size = 16.dp)
                            }
                        },
                        selectedValue = uiState.typeFilter,
                    )
                    // 特征筛选（对齐 Flutter PetFeatureFilter：不限/不可进化/最高阶/多形态/分支进化/首领化）
                    // 注：选项文案 = VM 枚举 label（i18n 债随 VM 枚举资源化另行处理，见 B25 交付说明）
                    var featureExpanded by remember { mutableStateOf(false) }
                    FilterDropdown(
                        label = stringResource(R.string.speed_line_filter_feature),
                        selectedLabel = uiState.featureFilter.label,
                        expanded = featureExpanded,
                        onExpandedChange = { featureExpanded = it },
                        options = SpeedRankingViewModel.FeatureFilter.entries.map { it to it.label },
                        onSelect = { viewModel.setFeatureFilter(it) },
                        modifier = Modifier.weight(1f),
                    )
                }

                // ── 特性加成模式切换 ──
                // B25 · ADR-238：Switch 移除 height(24.dp) 强制压高——原实现触控目标仅 24dp，
                // 低于 Material 48dp 最小命中区（难点中）；恢复默认尺寸后由 M3 保证 48dp 命中区。
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.speed_line_trait_bonus_mode),
                        style = MaterialTheme.typography.labelMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Switch(
                        checked = uiState.traitBonusMode,
                        onCheckedChange = viewModel::setTraitBonusMode,
                    )
                    Spacer(Modifier.weight(1f))
                    Text(
                        text = stringResource(
                            if (uiState.traitBonusMode) R.string.speed_line_trait_bonus_on
                            else R.string.speed_line_trait_bonus_off,
                        ),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }

                // ── 颠倒速度（2026-11-05 用户需求）：下赛季颠倒速度机制下，速度线改为低速在前（慢者先手）。
                // 纯展示开关：档位与同档分组整体镜像，筛选 / 搜索 / 定位 / 对比口径不变（见 VM.setInverted）。
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.speed_line_inverted_mode),
                        style = MaterialTheme.typography.labelMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Switch(
                        checked = uiState.inverted,
                        onCheckedChange = viewModel::setInverted,
                    )
                    Spacer(Modifier.weight(1f))
                    Text(
                        text = stringResource(
                            if (uiState.inverted) R.string.speed_line_inverted_on
                            else R.string.speed_line_inverted_off,
                        ),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }

                // ── 清印记标记多选（全部 + 我方/敌方/双方；标记为纯展示叠加，见 MarkClearFilterRow） ──
                MarkClearFilterRow(
                    filter = uiState.markClearFilter,
                    onToggleAll = viewModel::toggleMarkClearAll,
                    onToggleDirection = viewModel::toggleMarkClearDirection,
                )
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Sm))

                when {
                    // B25 · ADR-238：初始化失败不再静默卡骨架（原 UiState 无 error 字段、协程静默死亡），
                    // 走共享 ErrorState + 重试（retry 重新走 VM 初始化链路）。
                    // 加载态骨架已由并行批 ADR-239 收口为 SkeletonListRows（本批不重做）。
                    uiState.loadError != null -> ErrorState(
                        title = stringResource(R.string.speed_line_load_error),
                        subtitle = uiState.loadError,
                        actionLabel = stringResource(R.string.retry),
                        onAction = viewModel::retry,
                        modifier = Modifier.fillMaxSize(),
                    )

                    uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                    uiState.tiers.all { it.formCount == 0 } -> EmptyState(
                        icon = Icons.Filled.Search,
                        title = stringResource(R.string.speed_line_no_match),
                        subtitle = stringResource(R.string.speed_line_no_match_hint),
                        modifier = Modifier.fillMaxSize(),
                    )

                    else -> Column(
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        // ── 顶部：5 区间 Tab（点击跳转定位，选中态随滚动同步） ──
                        SpeedTierTabRow(
                            tiers = uiState.tiers,
                            selectedIndex = selectedTab,
                            onSelect = { index ->
                                scrollToTier(uiState.tiers[index].level)
                            },
                        )
                        // ── 区间列表 ──
                        LazyColumn(
                            state = listState,
                            // 对齐 Flutter ListView.padding horizontal 16
                            contentPadding = PaddingValues(
                                start = Tokens.Spacing.Lg,
                                end = Tokens.Spacing.Sm,
                                bottom = Tokens.Spacing.Lg,
                            ),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            // 上滑阅读 → 筛选设置区自动收起；下滑不展开（只收不放，2026-11-05 用户口径）
                            modifier = Modifier
                                .weight(1f)
                                .nestedScroll(
                                    rememberCollapseOnScrollUp(
                                        collapsed = !filtersExpanded,
                                        onCollapse = { filtersExpanded = false },
                                    ),
                                ),
                        ) {
                            // 槽位带稳定 key（tierIndex+groupIndex 复合），筛选/搜索变化时避免按 index 错位复用。
                            items(slots.size, key = { index ->
                                val slot = slots[index]
                                "${slot.tierIndex}_${slot.groupIndex}_${slot.type}"
                            }) { index ->
                                val slot = slots[index]
                                when (slot.type) {
                                    SLOT_TIER_HEADER -> TierHeader(tier = uiState.tiers[slot.tierIndex])
                                    // 定位标记行：当前配置速度在速度线上的落点（虚线主色框 + 精灵瓦片 + 当前速度）
                                    SLOT_MARKER -> markerEntry?.let { entry ->
                                        SpeedPositionMarkerRow(entry = entry)
                                    }
                                    else -> SpeedGroupRow(
                                        tier = uiState.tiers[slot.tierIndex],
                                        group = uiState.tiers[slot.tierIndex].groups[slot.groupIndex],
                                        markClearFilter = uiState.markClearFilter,
                                        highlightedFormIds = highlightedFormIds,
                                        // 点击瓦片 = 以该形态打开速度编辑条（ADR-314 D1，不再直跳图鉴）
                                        onEntryClick = { form ->
                                            skipNextMarkerScroll = true
                                            viewModel.openPositionForEntry(form)
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // ── 定位浮窗（搜索提交后弹出；置顶叠加、无遮罩，对齐 Web SpeedPositionPanel） ──
            uiState.position?.let { position ->
                SpeedPositionPanel(
                    matches = position.matches,
                    index = position.index,
                    natureLevel = position.natureLevel,
                    ivUserView = position.ivUserView,
                    bonus = position.bonus,
                    speed = position.speed,
                    fullSpeed = position.fullSpeed,
                    location = position.location,
                    onSelectForm = viewModel::selectPositionForm,
                    onNatureChange = viewModel::setPositionNature,
                    onIvChange = viewModel::setPositionIv,
                    onBonusChange = viewModel::setPositionBonus,
                    onCompare = viewModel::openCompareFromPosition,
                    // 头部立绘 → 图鉴（ADR-314 D2）：该路由参数即 form_uid，进图鉴即落在被编辑的形态
                    onOpenDetail = { form -> navController.navigate("pets/${form.id}") },
                    onClose = viewModel::closePosition,
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                )
            }

            // ── 两两对比弹窗（Dialog 自带遮罩；与上方无遮罩浮窗互不冲突） ──
            if (uiState.compareOpen) {
                SpeedCompareDialog(
                    sideA = uiState.compareA,
                    sideB = uiState.compareB,
                    result = uiState.compareResult,
                    onSelectForm = viewModel::selectCompareForm,
                    onNatureChange = viewModel::setCompareNature,
                    onIvChange = viewModel::setCompareIv,
                    onBonusChange = viewModel::setCompareBonus,
                    onSearchForms = viewModel::searchCompareForms,
                    onClose = viewModel::closeCompare,
                )
            }
        }
    }

    // ── 公式说明对话框（对齐 Flutter _showFormulaDialog；B25 · ADR-238 文案资源化 + 小屏高度上限） ──
    if (showFormula) {
        AlertDialog(
            onDismissRequest = { showFormula = false },
            title = { Text(stringResource(R.string.speed_line_formula_title)) },
            text = {
                Column(
                    modifier = Modifier
                        .verticalScroll(rememberScrollState())
                        // 按屏高上限（小屏不溢出；上限取屏高 45%）
                        .heightIn(max = LocalConfiguration.current.screenHeightDp.dp * 0.45f),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
                ) {
                    // B25 · ADR-238：公式说明拆两组资源（空 <item/> 会触发 aapt2 values 编译 NPE），
                    // 组间分隔空行由代码渲染
                    stringArrayResource(R.array.speed_line_formula_lines).forEach { line ->
                        Text(text = line, style = MaterialTheme.typography.bodyMedium)
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    stringArrayResource(R.array.speed_line_formula_rules).forEach { line ->
                        Text(text = line, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showFormula = false }) {
                    Text(stringResource(R.string.speed_line_formula_confirm))
                }
            },
        )
    }
}

/**
 * 速度区间 Tab 栏（顶部 5 个，替代原右侧 SpeedTierColorBar）。
 *
 * - 行高 48dp，水平 padding 16；5 区间均分占满一行（窄屏不横向滚动），Tab 间距 Xs(4)
 *   （B25 · ADR-238：原注释写「间距 12」与代码 spacedBy(Xs=4) 漂移，已按实际实现修正）
 * - 选中 = 所属区间语义色药丸填充 + 白字；未选中 = 透明底 + 次级文字色
 * - 点击回调 [onSelect] 交由调用方滚动列表；选中态由调用方随滚动位置同步（[selectedIndex]）
 * - label 展示「区间名 + 形态数」（如「高速 32」），形态数随筛选结果动态变化
 *
 * ✅ 符合 L1-003（组件只渲染、选中态由调用方传入）、L1-007（颜色取自区间语义色，见 [tierColor]）
 */
@Composable
private fun SpeedTierTabRow(
    tiers: List<SpeedTier>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(TIER_TAB_ROW_HEIGHT)
            .padding(horizontal = Tokens.Spacing.Md),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        tiers.forEachIndexed { index, tier ->
            val selected = selectedIndex == index
            Surface(
                onClick = { onSelect(index) },
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                color = if (selected) tierColor(tier.level) else Color.Transparent,
                modifier = Modifier.weight(1f),
            ) {
                Text(
                    text = "${tier.level.label} ${tier.formCount}",
                    style = MaterialTheme.typography.titleSmall,
                    fontSize = Tokens.Text.CaptionSize,
                    color = if (selected) TIER_BAR_FOREGROUND else LoyThemeColors.TextSecondary,
                    maxLines = 1,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Xs,
                        vertical = Tokens.Spacing.Sm,
                    ),
                )
            }
        }
    }
}

/** 区间标题栏（彩色背景 + 速度范围 + 形态数，对齐 Flutter _TierHeader）。 */
@Composable
private fun TierHeader(tier: SpeedTier) {
    val color = tierColor(tier.level)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(color)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = tier.level.label,
            fontSize = Tokens.Text.TitleMediumSize,
            fontWeight = FontWeight.Bold,
            color = TIER_BAR_FOREGROUND,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = stringResource(
                R.string.speed_line_tier_speed_fmt,
                if (tier.speedRange.min == tier.speedRange.max) {
                    "${tier.speedRange.max}"
                } else {
                    "${tier.speedRange.min}~${tier.speedRange.max}"
                },
            ),
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.W500,
            color = TIER_BAR_FOREGROUND.copy(alpha = 0.9f),
        )
        Spacer(Modifier.weight(1f))
        Text(
            text = stringResource(R.string.speed_line_tier_form_count, tier.formCount),
            fontSize = Tokens.Text.CaptionSize,
            color = TIER_BAR_FOREGROUND.copy(alpha = 0.8f),
        )
    }
}

/** 同速分组卡片：排名区间副标题 + 立绘条目网格（对齐 Flutter _SpeedGroupCard）。
 * 移动端（compact<600 对齐 Web useResponsive）：速度值独立成行 + 立绘铺满整卡，提升信息密度。
 * [highlightedFormIds] = 浮窗目标形态 id 集合（搜索命中与瓦片直选同源），命中瓦片描主色环高亮（对齐 Web GroupCard.highlightedKeys）。
 * [onEntryClick] = 点击瓦片（ADR-314：以该形态打开速度编辑条）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SpeedGroupRow(
    tier: SpeedTier,
    group: SpeedGroup,
    markClearFilter: Set<MarkClearType>,
    highlightedFormIds: Set<String>,
    onEntryClick: (PetForm) -> Unit,
) {
    // 移动端判定（compact < Tokens.Breakpoints.Tablet=600，对齐 Web useResponsive compact）→ 窄屏收紧密度
    // （B25 · ADR-238：原两处硬编码 <600 双写，统一消费令牌断点）
    val compact = LocalConfiguration.current.screenWidthDp < Tokens.Breakpoints.Tablet.value.toInt()
    // 排名区间（#startRank - #endRank，同速并列共享同一段排名，对齐 Flutter rankRange）
    val endRank = group.startRank + group.entries.size - 1
    val rankRange = if (group.entries.size == 1) {
        "#${group.startRank}"
    } else {
        "#${group.startRank} - #$endRank"
    }

    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 0.dp,
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (compact) {
            // 移动端（对齐 Web compact）：速度值独立成行（大号区间色）+ 数量小字，立绘从下一行铺满整卡
            Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "${group.speed}",
                        fontSize = Tokens.Text.TitleLargeSize,
                        fontWeight = FontWeight.Bold,
                        color = tierColor(tier.level),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = "${group.entries.size}个",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    group.entries.forEach { entry ->
                        SpeedEntryTile(
                            entry = entry,
                            markClearFilter = markClearFilter,
                            highlighted = entry.form.id in highlightedFormIds,
                            onClick = { onEntryClick(entry.form) },
                        )
                    }
                }
            }
        } else {
            // 桌面端（保留原布局）：排名区间副标题行 + 立绘网格
            Column {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                        color = LoyThemeColors.Primary,
                    ) {
                        Text(
                            text = "${group.speed}",
                            modifier = Modifier.padding(
                                horizontal = Tokens.Spacing.Sm,
                                vertical = Tokens.Spacing.Micro,
                            ),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Bold,
                            color = Color.White,
                        )
                    }
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = "速度线",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.W500,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.weight(1f))
                    Text(
                        text = "$rankRange · ${group.entries.size}个",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                // 立绘条目网格（对齐 Flutter _SpeedGroupCard 网格：头部与网格同灰底，无分隔线）
                FlowRow(
                    modifier = Modifier.padding(Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    group.entries.forEach { entry ->
                        SpeedEntryTile(
                            entry = entry,
                            markClearFilter = markClearFilter,
                            highlighted = entry.form.id in highlightedFormIds,
                            onClick = { onEntryClick(entry.form) },
                        )
                    }
                }
            }
        }
    }
}

/** 单个速度条目：精灵立绘 + 名字 + 可选特性加成标签（对齐 Flutter _SpeedEntryTile）。
 * 移动端（compact<600 对齐 Web useResponsive）：瓦片宽 60dp / 立绘 44dp 收紧，一行可放 4~5 只。
 * [highlighted] = 该形态被浮窗指向（搜索命中或瓦片直选同源；描主色环 + 名字转主色，对齐 Web PetTile.highlighted）。
 * [onClick] = 点击瓦片（ADR-314 D1：打开速度编辑条；图鉴入口在浮窗头部立绘）。
 * null = 不可点（定位标记行的瓦片是「当前配置落点」展示，点了没有新语义 → 不给可点语义）。 */
@Composable
private fun SpeedEntryTile(
    entry: SpeedEntry,
    markClearFilter: Set<MarkClearType>,
    highlighted: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val pinyin = entry.form.spritePinyin
    // 响应式瓦片尺寸（compact 移动端收紧，对齐 Web compact 60/44；断点统一取 Tokens.Breakpoints.Tablet）
    val compact = LocalConfiguration.current.screenWidthDp < Tokens.Breakpoints.Tablet.value.toInt()
    val tileWidth = if (compact) ENTRY_TILE_WIDTH_COMPACT else ENTRY_TILE_WIDTH
    val spriteSize = if (compact) ENTRY_SPRITE_SIZE_COMPACT else ENTRY_SPRITE_SIZE
    Column(
        // 对齐 Flutter _SpeedEntryTile：固定宽 64（与 skill_detail 页 PetFormTile 网格一致）
        // 2026-11-08 ADR-314：整块可点（开速度编辑条）——视觉不变，点击区 = 立绘 + 名字区
        modifier = Modifier
            .width(tileWidth)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // 精灵立绘 56（align Flutter PetFormTile 立绘 56×56）+ 清印记标记叠加（纯展示）
        // highlighted：命中瓦片描主色 2dp 环（对齐 Web PetTile boxShadow 0 0 0 2px primary）
        val spriteShape = RoundedCornerShape(Tokens.Radius.Md)
        Box(
            modifier = Modifier
                .size(spriteSize)
                .then(
                    if (highlighted) {
                        Modifier
                            .clip(spriteShape)
                            .border(BorderStroke(2.dp, LoyThemeColors.Primary), spriteShape)
                    } else {
                        Modifier
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            PetSpriteImage(
                pinyin = pinyin,
                petName = entry.form.petName,
                type = entry.form.primaryType,
                size = spriteSize,
            )
            MarkClearOverlay(
                types = entry.markClearTypes,
                filter = markClearFilter,
                modifier = Modifier.matchParentSize(),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        // 精灵名单行省略居中（对齐 Flutter PetFormTile bodySmall）
        // highlighted：命中名字转主色 + 加粗（对齐 Web PetTile 名字 700 / color primary）
        Text(
            text = entry.form.petName,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = if (highlighted) FontWeight.Bold else FontWeight.Normal,
            color = if (highlighted) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        // 形态名（小字，与 Web 对齐 2026-09-03）：同一精灵不同形态靠形态名区分，
        // 如板板壳「蜕皮时的样子」；无形态名的形态不显示该行。
        if (entry.form.formName.isNotBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Hairline))
            Text(
                text = entry.form.formName,
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
            )
        }
        // 特性加成标签（仅含特性加成模式且有加成时显示，对齐 Flutter entry.hasTraitBonus）
        if (entry.hasTraitBonus) {
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(LoyThemeColors.TraitActiveBg)
                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = entry.traitBonusDescription,
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TraitActive,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * 定位标记行：当前配置速度在速度线上的落点（2026-09-13 新增 · 全量速度线 + 定位标记）。
 *
 * 视觉对齐 Web `data-testid="speed_position_marker"`：虚线主色框 + 主色 8% 淡底 + 高亮精灵瓦片 +
 * 「当前配置定位」文案与提示 + 右侧主色大号速度值。标记行只表达「位置」，不参与排行名次。
 * 浮窗改性格 / 速度个体 → ViewModel 重算 speed → 落位变化 → 本行随之移动。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（色/圆角/间距取令牌）、L1-012（语义与 Web 同名同义）
 */
@Composable
private fun SpeedPositionMarkerRow(entry: SpeedEntry) {
    val shape = RoundedCornerShape(Tokens.Radius.Lg)
    val borderColor = LoyThemeColors.Primary
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics { testTag = "speed_position_marker" }
            .clip(shape)
            // 主色 8% 淡底（对齐 Web tint(colors.primary, 8)）
            .background(borderColor.copy(alpha = 0.08f))
            // 虚线主色框：Modifier.border 无法表达 dash，故用 drawBehind 手绘（对齐 Web 1px dashed）
            .drawBehind {
                val strokeWidth = 1.dp.toPx()
                drawRoundRect(
                    color = borderColor,
                    topLeft = Offset(strokeWidth / 2f, strokeWidth / 2f),
                    size = Size(size.width - strokeWidth, size.height - strokeWidth),
                    cornerRadius = CornerRadius(Tokens.Radius.Lg.toPx()),
                    style = Stroke(
                        width = strokeWidth,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f)),
                    ),
                )
            }
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        // 当前配置形态瓦片（标记行恒高亮；标记行不表达清印记，故清印记过滤传空集）
        SpeedEntryTile(
            entry = entry,
            markClearFilter = emptySet(),
            highlighted = true,
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stringResource(R.string.speed_line_position_marker),
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.W600,
                color = borderColor,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = stringResource(R.string.speed_line_position_marker_hint),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        // 当前配置速度（大号主色，对齐 Web 22/700 primary）
        Text(
            text = entry.speed.toString(),
            fontSize = Tokens.Text.H3Size,
            fontWeight = FontWeight.W700,
            color = borderColor,
        )
    }
}

/** 区间配色（tokens.json v1.7 speedTier：高速 → 低速 红/橙/黄/绿 + low=主色）。 */
@Composable
private fun tierColor(level: SpeedTierLevel): Color = when (level) {
    SpeedTierLevel.high -> Tokens.SpeedTier.High
    SpeedTierLevel.midHigh -> Tokens.SpeedTier.MidHigh
    SpeedTierLevel.mid -> Tokens.SpeedTier.Mid
    SpeedTierLevel.midLow -> Tokens.SpeedTier.MidLow
    SpeedTierLevel.low -> LoyThemeColors.Primary // v1.7 收敛：跟随主色（原 #0A59F7 与 Web 漂移）
}

// ═════════════════════════════════════════════════════════════════════
//  清印记标记（2026-09-03 新增 · 纯展示叠加层）
//
//  用户在速度线精灵立绘上叠加「能否清印记」可视化标记：
//  - 驱散我方（SELF）  → 左下到右上斜杠 `/`
//  - 驱散/偷取敌方（ENEMY）→ 左上到右下斜杠 `\`
//  - 驱散双方（BOTH） → 圆圈 `○`
//  同一精灵可叠加多个方向。方向判定在数据层/ViewModel（Rust 内核锚定），UI 仅按
//  [MarkClearOverlay] 过滤并绘制符号。颜色取 v1.6 已登记的 markClear 语义色
//  （LoyThemeColors.MarkClear，随主题浅/暗取值）。 ✅ 符合 L1-003（UI 零业务）、L1-007（颜色取令牌）
// ═════════════════════════════════════════════════════════════════════

/**
 * 清印记标记多选行：「全部」+ 我方/敌方/双方 三个 FilterChip（多选）。
 * 「全部」由 [onToggleAll] 全选/取消全选；单项 chip 由 [onToggleDirection] 增删该方向。
 *
 * 选中态在标题下方呈现「筛选依据」清单（替换原灰色说明文本，2026-09-13 需求）：
 * - 「全部」选中 = 单行全方向并集（[MarkClearCatalog.BASIS_ALL]，去重）；
 * - 部分选中 = 逐方向多行（无合并行）；
 * - 空选 = 无依据可呈现，回落原提示文案。
 */
@Composable
private fun MarkClearFilterRow(
    filter: Set<MarkClearType>,
    onToggleAll: () -> Unit,
    onToggleDirection: (MarkClearType) -> Unit,
    modifier: Modifier = Modifier,
) {
    val basisLines = if (filter.size == MarkClearType.entries.size) {
        listOf("全部包含：${MarkClearCatalog.BASIS_ALL.joinToString("、")}")
    } else {
        MarkClearType.entries.filter { it in filter }.map { type ->
            "${type.label}包含：${MarkClearCatalog.BASIS_BY_DIRECTION.getValue(type).joinToString("、")}"
        }
    }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = stringResource(R.string.speed_line_mark_clear_title),
                style = MaterialTheme.typography.labelMedium,
                color = LoyThemeColors.TextSecondary,
            )
            if (basisLines.isEmpty()) {
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = stringResource(R.string.speed_line_mark_clear_hint),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        if (basisLines.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            basisLines.forEach { line ->
                Text(
                    text = line,
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val all = MarkClearType.entries.toSet()
            FilterChip(
                selected = filter == all,
                onClick = onToggleAll,
                label = { Text(stringResource(R.string.speed_line_mark_clear_all)) },
            )
            MarkClearType.entries.forEach { type ->
                FilterChip(
                    selected = type in filter,
                    onClick = { onToggleDirection(type) },
                    label = { Text("${type.label} ${type.symbol}") },
                )
            }
        }
    }
}

/**
 * 清印记标记叠加层：在精灵立绘上绘制命中的方向符号。
 *
 * 仅绘制「形态命中方向 ∩ 当前显示过滤」的标记（[types] 为全量命中，[filter] 为当前显示的多选）。
 * 若过滤后为空则不绘制。实现用 Canvas drawLine/drawCircle，笔画宽随尺寸等比缩放。
 */
@Composable
private fun MarkClearOverlay(
    types: Set<MarkClearType>,
    filter: Set<MarkClearType>,
    modifier: Modifier = Modifier,
) {
    val visible = types.intersect(filter)
    if (visible.isEmpty()) return
    // 组合期取主题色：Canvas 的 DrawScope 闭包内不能调 @Composable getter，故在此上提一次。
    val markClearColor = LoyThemeColors.MarkClear
    Canvas(modifier = modifier) {
        // 笔画宽：随瓦片尺寸等比（约 9%），保证小瓦片可辨识
        val stroke = Stroke(width = size.minDimension * 0.09f)
        for (type in visible) {
            when (type) {
                MarkClearType.SELF ->
                    // 驱散我方：左下到右上斜杠 `/`
                    drawLine(
                        color = markClearColor,
                        start = Offset(0f, size.height),
                        end = Offset(size.width, 0f),
                        strokeWidth = stroke.width,
                    )
                MarkClearType.ENEMY ->
                    // 驱散/偷取敌方：左上到右下斜杠 `\`
                    drawLine(
                        color = markClearColor,
                        start = Offset(0f, 0f),
                        end = Offset(size.width, size.height),
                        strokeWidth = stroke.width,
                    )
                MarkClearType.BOTH ->
                    // 驱散双方：圆圈 `○`
                    drawCircle(
                        color = markClearColor,
                        radius = size.minDimension * 0.4f,
                        center = Offset(size.width / 2f, size.height / 2f),
                        style = stroke,
                    )
            }
        }
    }
}

// ═════════════════════════════════════════════════════════════════════
//  列表条目规格（对齐 Flutter _TierListView._buildSlots）与常量
// ═════════════════════════════════════════════════════════════════════

/** 列表条目类型：区间标题。 */
private const val SLOT_TIER_HEADER = 0

/** 列表条目类型：同速分组卡片。 */
private const val SLOT_GROUP = 1

/** 列表条目类型：当前配置定位标记行（2026-09-13 新增 · 全量速度线 + 定位标记）。 */
private const val SLOT_MARKER = 2

/** 扁平化列表条目规格（仅数据引用，不创建 Widget，对齐 Flutter _buildSlots）。 */
private data class Slot(
    val type: Int,
    val tierIndex: Int,
    val groupIndex: Int,
)

/**
 * 构建扁平化条目规格：输出 [标题, 分组1, 分组2, ..., 标题, 分组...]，空区间不渲染。
 *
 * [markerSlot] = 当前配置速度的落位（`locateMarkerSlot` 结果，基于页面实际渲染分组速度求得）。
 * 落位语义对齐 Web `markerInTier === gi ? markerRow : null`：
 * - `groupIndex < groups.size` → 插在该分组**之前**（同速排该速段首位）；
 * - `groupIndex == groups.size` → 追加到该区间**末尾**（比该区间所有分组都慢）。
 * 目标区间为空区间时不渲染（与 Web 空区间 `return null` 一致）。
 */
private fun buildSlots(tiers: List<SpeedTier>, markerSlot: SpeedMarkerSlot?): List<Slot> {
    val slots = mutableListOf<Slot>()
    tiers.forEachIndexed { tierIndex, tier ->
        if (tier.groups.isEmpty()) return@forEachIndexed
        slots.add(Slot(SLOT_TIER_HEADER, tierIndex, -1))
        val markerInTier = if (markerSlot != null && markerSlot.tierIndex == tierIndex) {
            markerSlot.groupIndex
        } else {
            -1
        }
        tier.groups.forEachIndexed { groupIndex, _ ->
            if (markerInTier == groupIndex) slots.add(Slot(SLOT_MARKER, tierIndex, groupIndex))
            slots.add(Slot(SLOT_GROUP, tierIndex, groupIndex))
        }
        // 落位 = 区间末尾（所有分组之后）时追加标记行
        if (markerInTier == tier.groups.size) slots.add(Slot(SLOT_MARKER, tierIndex, tier.groups.size))
    }
    return slots
}

/**
 * 特性加成标签前景/背景色：v1.6 已登记 tokens.json traitActive/traitActiveBg 语义色
 * （对齐 Flutter AppColors.traitActive #00695C / traitActiveBg #E0F2F1），消费 Tokens。
 */

/** 条目立绘尺寸（对齐 Flutter PetFormTile 立绘 56px 规格的 Android 端 56dp）。 */
private val ENTRY_SPRITE_SIZE = 56.dp

/** 条目立绘 compact 尺寸（对齐 Web compact 头像 44）。 */
private val ENTRY_SPRITE_SIZE_COMPACT = 44.dp

/** 条目瓦片宽度（对齐 Flutter PetFormTile 固定宽 64）。 */
private val ENTRY_TILE_WIDTH = 64.dp

/** 条目瓦片 compact 宽度（对齐 Web compact 60）。 */
private val ENTRY_TILE_WIDTH_COMPACT = 60.dp

/** 区间 Tab 行高（药丸行，含上下呼吸空间）。 */
private val TIER_TAB_ROW_HEIGHT = 48.dp

/**
 * 区间色条前景色（Tab 药丸选中态 / TierHeader 文字）。
 * 区间语义色（Tokens.SpeedTier，high 红~low 主色）为固定域色不随主题切换（Tokens.kt 注明），
 * 前景固定白与其同源固定，两处共用本常量（B25 · ADR-238 收敛此前散落的 Color.White 裸值）。
 */
private val TIER_BAR_FOREGROUND = Color.White

// B25 · ADR-238：公式说明文案已资源化为 string-array（values/speed_line_formula_lines，双语见 values-en），
// 原硬编码 listOf 已删除；空行元素渲染为分隔间距。
