package com.loyshowdown.feature.tools.ui.screens

import android.util.Log
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.CollectionsBookmark
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalContext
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
import com.loyshowdown.core.data.TempLineupStore
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.CompositeScore
import com.loyshowdown.core.data.model.CompositeWeights
import com.loyshowdown.core.data.model.EffectiveStatsCalculator
import com.loyshowdown.core.data.model.EffectiveStatsProfile
import com.loyshowdown.core.data.model.MultiConditionMatchGroup
import com.loyshowdown.core.data.model.MultiConditionSearchResults
import com.loyshowdown.core.data.model.MultiMatchResult
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.PetSpeciesFeature
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.data.repository.AliasSubmitResult
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.FilterDropdown
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.fluidCardFontSize
import com.loyshowdown.core.ui.components.typeBackgroundColor
import com.loyshowdown.core.ui.components.TempLineupPanel
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.feature.tools.ui.components.AliasEmptyState
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.components.TraitIcon
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.screens.petlist.PetCompactCard
import com.loyshowdown.feature.tools.ui.screens.petlist.PetTableSection
import com.loyshowdown.feature.tools.ui.screens.petlist.PetViewModeSwitcher
import com.loyshowdown.feature.tools.viewmodel.PetListViewModel
import com.loyshowdown.feature.tools.viewmodel.PetViewMode
import com.loyshowdown.core.data.TempLineupViewModel
import kotlin.math.ceil
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.sharedPetArt

/**
 * 精灵图鉴列表页。
 *
 * Phase 2 端到端验收切片（2026-08-14）：
 * - 数据源：PetListViewModel → PetRepository → Rust Core（UniFFI）→ 种子库 seed.db
 *   （594 只真实精灵，替代原硬编码 mock）
 * - UI：间距/圆角/属色/文字一律取自 Tokens（tokens.json 单一真相源，无反向硬编码）
 *
 * 功能：
 * - 普通模式：实时搜索（名称/形态名）、18 系属性筛选、特征筛选（6 档）、排序、
 *   2 列网格、下拉刷新、骨架屏/错误/空态、embedded 模式
 * - 多条件筛选模式（对齐 Flutter _triggerMultiConditionSearch / _MultiConditionResultView，
 *   2026-08-21 新增）：搜索框回车/搜索按钮触发，多词 AND 匹配，按命中关键词数分组呈现
 *   （分组标签栏 + 分组结果卡片，每词命中维度 chip），清除按钮退出
 * - 临时阵容（2026-08-22 对齐 Flutter temp_lineup 全交互，2026-08-21 初版）：
 *   状态迁移至 @Singleton [TempLineupStore]（跨页面共享 + SharedPreferences 持久化），
 *   页面经 [TempLineupViewModel] 观察。FAB 书签图标（面板可见时隐藏），点击打开
 *   悬浮底部覆盖层面板（默认固定）：固定时点击精灵 = 加入临时阵容（不跳详情）、
 *   取消固定时点击精灵 = 跳详情；面板含图钉/关闭/清空/去编辑，成功加入无提示
 *   （仅重复/已满 SnackBar）。卡片无「+」按钮（对齐 Flutter _PetCard）。
 *
 * ✅ 符合 L1-007（无硬编码令牌值）、L1-003（组件只渲染，逻辑在 VM）、L2-007（ViewModel+StateFlow 单向数据流）
 */
@OptIn(
    ExperimentalMaterial3Api::class,
    ExperimentalSharedTransitionApi::class,
    androidx.compose.foundation.layout.ExperimentalLayoutApi::class,
)
@Composable
fun PetListScreen(
    navController: NavController,
    embedded: Boolean = false,
    // ADR-286 D2：图鉴整屏转场（共享元素）。深链/预览不传 → 自动降级为普通布局。
    sharedTransitionScope: SharedTransitionScope? = null,
    animatedVisibilityScope: AnimatedVisibilityScope? = null,
) {
    val viewModel: PetListViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 下拉刷新局部状态（非业务状态，仅控制刷新动画）
    val scope = rememberCoroutineScope()
    var isRefreshing by remember { mutableStateOf(false) }

    // 多条件分组跳转的滚动状态（标签栏与结果列表共享，对齐 Flutter _resultsScrollController）
    val groupListState = rememberLazyListState()
    // 普通模式精灵网格的滚动状态（供回到顶部浮球判定）
    val gridState = rememberLazyGridState()
    // 当前可见分组索引（分组标签高亮；滚动联动标注 [TODO-滚动高亮]：当前仅点击跳转时更新）
    var currentGroupIndex by remember { mutableStateOf(0) }
    // 新查询结果变化时重置高亮到第一组（全命中组）
    val multiResults = uiState.multiMatchResults
    LaunchedEffect(multiResults) { currentGroupIndex = 0 }

    // Snackbar（加入临时阵容失败 / 空查询提示，对齐 Flutter AppMessage）
    val snackbarHostState = remember { SnackbarHostState() }
    // 临时阵容面板显隐 + 固定态（对齐 Flutter _tempLineupVisible / _tempLineupPinned，
    // 默认固定：固定时点击精灵 = 加入阵容，取消固定时点击精灵 = 跳详情）
    var tempLineupSheetVisible by remember { mutableStateOf(false) }
    var tempLineupPinned by remember { mutableStateOf(true) }

    // 临时阵容状态（@Singleton Store，跨页面共享 + 持久化，对齐 Flutter tempLineupProvider）
    val tempLineupViewModel: TempLineupViewModel = hiltViewModel()
    val tempLineup by tempLineupViewModel.lineup.collectAsStateWithLifecycle()

    val context = LocalContext.current

    // 指认选靶弹层显隐（ADR-129 D5：复用既有全图鉴选择器 PetSelectSheet）
    var aliasPickerOpen by remember { mutableStateOf(false) }

    // 指认结果一次性事件 → Snackbar（晋升 / 待他人指认 / 逐项失败原因，文案对齐 Web `pet_list_alias_*`）
    val aliasSubmitResult = uiState.aliasSubmitResult
    LaunchedEffect(aliasSubmitResult) {
        if (aliasSubmitResult != null) {
            snackbarHostState.showSnackbar(aliasSubmitMessage(context, aliasSubmitResult))
            viewModel.consumeAliasSubmitResult()
        }
    }

    /** 提交多条件搜索（对齐 Flutter onSubmitted：空输入提示，非空进入多条件模式）。 */
    fun submitMultiConditionSearch() {
        val q = uiState.searchQuery.trim()
        if (q.isEmpty()) {
            scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.pet_list_enter_keyword)) }
            return
        }
        viewModel.onSearchSubmitted()
    }

    /**
     * 加入临时阵容并反馈（对齐 Flutter _addToTempLineup 的 Snackbar 策略）：
     * - 成功：面板头像行自动刷新（watch Store），无额外提示（快速点选不打断用户）
     * - 重复（familyId/pokedexNo 已存在）：SnackBar「该精灵已在临时阵容中」
     * - 已满（≥ 6）：SnackBar「临时阵容已满（6/6）」
     */
    fun addToTempLineup(pet: PetForm) {
        scope.launch {
            when (tempLineupViewModel.add(pet)) {
                TempLineupStore.AddResult.Added -> { /* 成功：无提示，面板自动刷新 */ }
                TempLineupStore.AddResult.Duplicate ->
                    snackbarHostState.showSnackbar(context.getString(R.string.pet_list_already_added))
                TempLineupStore.AddResult.Full ->
                    snackbarHostState.showSnackbar(
                        context.getString(
                            R.string.pet_list_full_format,
                            TempLineupStore.MAX_TEMP_LINEUP_SIZE,
                            TempLineupStore.MAX_TEMP_LINEUP_SIZE,
                        ),
                    )
            }
        }
    }

    /**
     * 精灵卡片点击统一处理（对齐 Flutter _onPetTap，行为随面板状态分流）：
     * - 面板可见且固定（[tempLineupSheetVisible] && [tempLineupPinned]）：
     *   加入临时阵容，不跳转详情页（固定模式下快速连续点选批量加入）
     * - 其他情况（面板不可见 / 未固定）：跳转精灵详情页
     */
    fun onPetTap(pet: PetForm) {
        if (tempLineupSheetVisible && tempLineupPinned) {
            addToTempLineup(pet)
            return
        }
        navController.navigate("pets/${pet.id}")
    }

    val isMultiConditionMode = uiState.multiTerms.isNotEmpty()

    // 页面主体（搜索 + 筛选 + 列表）。embedded=true（图鉴 Hub 内嵌）时跳过
    // Scaffold/TopAppBar 外壳直接渲染，对齐 Flutter PetListPage(embedded: true)。
    val content: @Composable (PaddingValues) -> Unit = { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // ── 筛选栏（对齐 Flutter SearchFilterBar，2026-08-22 复刻）──
                // 视觉：二级灰底（backgroundSecondary）+ 底部 hairline 分隔线 +
                // 3 下拉（属性/特征/排序）等宽排布 + 计数与「清除筛选」行。
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(LoyThemeColors.Background)
                        .padding(
                            horizontal = Tokens.Spacing.Lg,
                            vertical = Tokens.Spacing.Sm,
                        ),
                ) {
                    // 筛选下拉行（属性 + 特征 + 排序；2026-08-20 交互统一为下拉，
                    // 对齐 Flutter FilterDropdown/SortDropdown）。
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        // 属性筛选下拉（含「全部」；选项 = 18 系，中英文名取自 Tokens）。
                        var typeExpanded by remember { mutableStateOf(false) }
                        FilterDropdown(
                            label = stringResource(R.string.pet_list_filter_element),
                            selectedLabel = uiState.selectedType
                                ?.let { Tokens.Type.zhNames[it] ?: it }
                                ?: stringResource(R.string.pet_list_all),
                            expanded = typeExpanded,
                            onExpandedChange = { typeExpanded = it },
                            options = listOf<Pair<String?, String>>(null to stringResource(R.string.pet_list_all)) +
                                viewModel.allTypes.map { it to (Tokens.Type.zhNames[it] ?: it) },
                            onSelect = { viewModel.onTypeSelected(it) },
                            modifier = Modifier.weight(1f),
                            // ui.md §3.3：属性下拉的选项与选中态都必须「TypeIcon + 中文名」
                            leadingIcon = { type ->
                                if (type != null) {
                                    TypeIcon(type = type, zhName = Tokens.Type.zhNames[type] ?: type, size = 16.dp)
                                }
                            },
                            selectedValue = uiState.selectedType,
                        )
                        // 特征筛选下拉（对齐 Flutter PetFeatureFilter：不限/不可进化/最高阶/多形态/分支进化/首领化）。
                        var featureExpanded by remember { mutableStateOf(false) }
                        FilterDropdown(
                            label = stringResource(R.string.pet_list_filter_trait),
                            selectedLabel = stringResource(uiState.selectedFeature.labelRes),
                            expanded = featureExpanded,
                            onExpandedChange = { featureExpanded = it },
                            options = PetListViewModel.FeatureFilter.entries.map { it to stringResource(it.labelRes) },
                            onSelect = { viewModel.onFeatureSelected(it) },
                            modifier = Modifier.weight(1f),
                        )
                        // 排序下拉（枚举单选；label 自带方向箭头，如「图鉴↑」）。
                        var sortExpanded by remember { mutableStateOf(false) }
                        FilterDropdown(
                            label = stringResource(R.string.pet_list_sort),
                            selectedLabel = stringResource(uiState.sortMode.labelRes),
                            expanded = sortExpanded,
                            onExpandedChange = { sortExpanded = it },
                            // B4-8：下拉只列字段代表档（inDropdown），方向由右侧切换钮控制
                            // （对齐 Web PetListPage 字段×sortAsc 两维模型）。
                            options = PetListViewModel.SortMode.entries
                                .filter { it.inDropdown }
                                .map { it to stringResource(it.labelRes) },
                            onSelect = { viewModel.onSortModeChanged(it) },
                            modifier = Modifier.weight(1f),
                        )
                        // 方向切换钮（同字段升降互换；B4-8）。
                        IconButton(onClick = { viewModel.flipSortDirection() }, modifier = Modifier.size(32.dp)) {
                            Icon(
                                imageVector = if (uiState.sortMode.isAscending) {
                                    Icons.Default.ArrowUpward
                                } else {
                                    Icons.Default.ArrowDownward
                                },
                                contentDescription = if (uiState.sortMode.isAscending) "切换为降序" else "切换为升序",
                                tint = LoyThemeColors.Primary,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }

                    // 计数 + 清除筛选行（对齐 Flutter SearchFilterBar 计数行）。
                    val resultCount = if (isMultiConditionMode) {
                        uiState.multiMatchResults?.totalCount ?: 0
                    } else {
                        uiState.pets.size
                    }
                    val hasFilter = isMultiConditionMode ||
                        uiState.selectedType != null ||
                        uiState.selectedFeature != PetListViewModel.FeatureFilter.Any ||
                        uiState.sortMode != PetListViewModel.SortMode.PokedexAsc
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = Tokens.Spacing.Sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.count_format, resultCount),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.weight(1f))
                        // 呈现方式切换（仅普通模式；多条件分组视图没有列/卡的概念）
                        if (!isMultiConditionMode) {
                            PetViewModeSwitcher(
                                current = uiState.viewMode,
                                onSelect = viewModel::onViewModeChanged,
                            )
                            Spacer(Modifier.size(Tokens.Spacing.Sm))
                        }
                        // 条件行已承载「清除全部」时不再重复显示（仅排序等无 chip 的条件时保留）
                        val showLegacyClear = hasFilter && !isMultiConditionMode &&
                            uiState.selectedType == null &&
                            uiState.selectedFeature == PetListViewModel.FeatureFilter.Any
                        if (showLegacyClear) {
                            // 「清除筛选」（2026-11-03 B4-8 像素级对齐批）：按 Web
                            // `toolbar.clearBtn*` 令牌做成带描边的 pill，替换原 TextButton
                            // （Web padding 10/18、圆角 12、14 号字；Android 原为紧凑文字钮）。
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(Tokens.Toolbar.ClearBtnRadius))
                                    .border(
                                        width = 1.dp,
                                        color = LoyThemeColors.Divider,
                                        shape = RoundedCornerShape(Tokens.Toolbar.ClearBtnRadius),
                                    )
                                    .clickable(onClick = viewModel::clearAllFilters)
                                    .padding(
                                        horizontal = Tokens.Toolbar.ClearBtnPaddingH,
                                        vertical = Tokens.Toolbar.ClearBtnPaddingV,
                                    ),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = stringResource(R.string.clear_filters),
                                    fontSize = Tokens.Toolbar.ClearBtnFontSize,
                                    color = LoyThemeColors.Primary,
                                )
                            }
                        }
                    }
                }
                // 筛选栏底部 hairline 分隔线（对齐 Flutter SearchFilterBar bottom border）。
                HorizontalDivider(
                    thickness = 0.5.dp,
                    color = LoyThemeColors.Divider,
                )

                // 已选条件行（ADR-382：搜索词 + 属性 + 特征，逐条可移除）
                if (isMultiConditionMode || uiState.selectedType != null ||
                    uiState.selectedFeature != PetListViewModel.FeatureFilter.Any
                ) {
                    androidx.compose.foundation.layout.FlowRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        uiState.multiTerms.forEachIndexed { index, term ->
                            InputChip(
                                selected = false,
                                onClick = { viewModel.removeMultiTerm(index) },
                                label = {
                                    Text(
                                        text = stringResource(R.string.tools_search_condition_label, term),
                                        fontSize = Tokens.Text.CaptionSize,
                                    )
                                },
                                trailingIcon = {
                                    Icon(
                                        Icons.Default.Close,
                                        contentDescription = stringResource(R.string.tools_search_remove_condition, term),
                                        modifier = Modifier.size(14.dp),
                                    )
                                },
                            )
                        }
                        uiState.selectedType?.let { type ->
                            InputChip(
                                selected = false,
                                onClick = { viewModel.onTypeSelected(null) },
                                label = {
                                    Text(
                                        text = stringResource(
                                            R.string.tools_search_condition_label,
                                            Tokens.Type.zhNames[type] ?: type,
                                        ),
                                        fontSize = Tokens.Text.CaptionSize,
                                    )
                                },
                                trailingIcon = {
                                    Icon(
                                        Icons.Default.Close,
                                        contentDescription = stringResource(R.string.clear_filters),
                                        modifier = Modifier.size(14.dp),
                                    )
                                },
                            )
                        }
                        if (uiState.selectedFeature != PetListViewModel.FeatureFilter.Any) {
                            InputChip(
                                selected = false,
                                onClick = { viewModel.onFeatureSelected(PetListViewModel.FeatureFilter.Any) },
                                label = {
                                    Text(
                                        text = stringResource(
                                            R.string.tools_search_condition_label,
                                            stringResource(uiState.selectedFeature.labelRes),
                                        ),
                                        fontSize = Tokens.Text.CaptionSize,
                                    )
                                },
                                trailingIcon = {
                                    Icon(
                                        Icons.Default.Close,
                                        contentDescription = stringResource(R.string.clear_filters),
                                        modifier = Modifier.size(14.dp),
                                    )
                                },
                            )
                        }
                        if (uiState.multiTerms.size >= 2) {
                            TextButton(onClick = viewModel::clearMultiConditionSearch) {
                                Text(
                                    text = stringResource(R.string.tools_search_clear_all),
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.SemiBold,
                                    color = LoyThemeColors.Primary,
                                )
                            }
                        }
                    }
                }

                // ── 内容区域 ──
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                ) {
                    when {
                        uiState.isLoading -> ShimmerGrid()
                        uiState.error != null -> ErrorState(
                            message = uiState.error.orEmpty(),
                            onRetry = if (isMultiConditionMode) {
                                // 多条件模式搜索异常 → 重试重新执行多条件搜索
                                { viewModel.onSearchSubmitted() }
                            } else {
                                viewModel::loadPets
                            },
                        )
                        // ── 多条件筛选模式（对齐 Flutter _buildMultiConditionResults）──
                        isMultiConditionMode -> {
                            val results = uiState.multiMatchResults
                            when {
                                uiState.isMultiSearching || results == null -> ShimmerGrid()
                                results.isEmpty -> EmptyState(
                                    icon = Icons.Filled.Search,
                                    title = stringResource(R.string.tools_no_result),
                                    subtitle = stringResource(R.string.pet_list_no_match_hint),
                                )
                                else -> MultiConditionResultView(
                                    results = results,
                                    listState = groupListState,
                                    currentGroupIndex = currentGroupIndex,
                                    // 「传动」名词跳转所需（2026-09-14 · p3-3）：多条件结果子卡内
                                    // 技能/特性描述可点击术语 → 「传动」弹窗跳传动模拟页。
                                    navController = navController,
                                    onGroupClick = { groupIndex, rowIndex ->
                                        // 点击分组标签 → 滚动定位到该分组（对齐 Flutter _scrollToGroup）
                                        scope.launch { groupListState.animateScrollToItem(rowIndex) }
                                        currentGroupIndex = groupIndex
                                    },
                                    // 滚动联动高亮（2026-09-16 接通，对齐 Flutter _onResultsScroll）：
                                    // 滚动停止后按首个可见行回推当前分组并更新高亮。
                                    onScrollGroupChange = { groupIndex ->
                                        if (groupIndex != currentGroupIndex) {
                                            currentGroupIndex = groupIndex
                                        }
                                    },
                                    onPetClick = { pet ->
                                        Log.d("LoyShowdown", "[PetListScreen] 多条件结果点击: ${pet.petName}")
                                        onPetTap(pet)
                                    },
                                    // 技能子卡点击 → 跳技能详情（对齐 Flutter _navigateToSkillDetail，
                                    // 路由 skill/{skillId}，Int 参数见 LoyShowdownApp NavHost）。
                                    onSkillClick = { skill ->
                                        Log.d("LoyShowdown", "[PetListScreen] 技能子卡点击: ${skill.name}")
                                        navController.navigate("skill/${skill.id}")
                                    },
                                )
                            }
                        }
                        // ── ADR-129 普通模式未命中态（建议 + 指认）──
                        // 零命中且有搜索词：显示「你是不是要找」建议 + 指认 CTA；
                        // 未命中上报已由 VM（applyFilters 空结果分支）触发，会话内去重。
                        uiState.pets.isEmpty() && uiState.searchQuery.isNotBlank() -> AliasEmptyState(
                            query = uiState.searchQuery.trim(),
                            suggestions = uiState.aliasSuggestions,
                            onPickSuggestion = viewModel::onAliasSuggestionPicked,
                            onClaimClick = { aliasPickerOpen = true },
                        )
                        uiState.pets.isEmpty() -> EmptyState(
                            message = if (uiState.selectedType != null) {
                                stringResource(R.string.pet_list_no_match)
                            } else {
                                stringResource(R.string.pet_list_empty)
                            },
                        )
                        else -> PullToRefreshBox(
                            isRefreshing = isRefreshing,
                            onRefresh = {
                                Log.d("LoyShowdown", "[PetListScreen] 下拉刷新")
                                isRefreshing = true
                                viewModel.loadPets()
                                // 短延迟后再结束动画，避免快速闪烁
                                scope.launch {
                                    kotlinx.coroutines.delay(600)
                                    isRefreshing = false
                                }
                            },
                            modifier = Modifier.fillMaxSize(),
                        ) {
                            // USS 统一标识（§4.7）：与 Flutter PetListPage GridView key 同名。
                            // 列数 = ceil(可用宽 / 120dp)（对齐 Flutter maxCrossAxisExtent 120 的
                            // ceil 语义：移动端 400dp 宽 → 3 列；Compose Adaptive 为 floor 语义会得 2 列，
                            // 2026-08-22 复刻时改为显式计算）。
                            when (uiState.viewMode) {
                                // 卡片：立绘网格（视觉优先，认脸）
                                PetViewMode.Card -> BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                                    val colCount = ceil(this.maxWidth / 120.dp).toInt().coerceAtLeast(2)
                                    LazyVerticalGrid(
                                        columns = GridCells.Fixed(colCount),
                                        state = gridState,
                                        modifier = Modifier.semantics { testTag = "grid_pet_list" },
                                        contentPadding = PaddingValues(Tokens.Spacing.Md),
                                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                                    ) {
                                        items(uiState.pets, key = { it.id }) { pet ->
                                            PetCard(
                                                pet = pet,
                                                sortMode = uiState.sortMode,
                                                // 评级排序上下文（ADR-111 二批；角标「评分 N」）
                                                ratingDims = uiState.ratingDims,
                                                traitScores = uiState.traitScores,
                                                compositeWeights = uiState.compositeWeights,
                                                onClick = { onPetTap(pet) },
                                                sharedTransitionScope = sharedTransitionScope,
                                                animatedVisibilityScope = animatedVisibilityScope,
                                            )
                                        }
                                    }
                                }

                                // 紧凑：横向卡网格（窄屏 2 列、宽屏按 190dp 均分；一屏卡数约为卡片档的 2~3 倍）
                                PetViewMode.Compact -> BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                                    val colCount = ceil(this.maxWidth / 190.dp).toInt().coerceAtLeast(2)
                                    LazyVerticalGrid(
                                        columns = GridCells.Fixed(colCount),
                                        state = gridState,
                                        modifier = Modifier.semantics { testTag = "grid_pet_list_compact" },
                                        contentPadding = PaddingValues(Tokens.Spacing.Md),
                                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                                    ) {
                                        items(uiState.pets, key = { it.id }) { pet ->
                                            PetCompactCard(
                                                pet = pet,
                                                sortValue = sortValueLabelForPet(
                                                    pet,
                                                    uiState.sortMode,
                                                    uiState.ratingDims,
                                                    uiState.traitScores,
                                                    uiState.compositeWeights,
                                                ),
                                                onClick = { onPetTap(pet) },
                                            )
                                        }
                                    }
                                }

                                // 表格：二维呈现（列可选、表头可排、名称列冻结）
                                PetViewMode.Table -> PetTableSection(
                                    pets = uiState.pets,
                                    sortMode = uiState.sortMode,
                                    hiddenColumns = uiState.hiddenColumns,
                                    onSortColumn = { col ->
                                        val desc = col.descSort
                                        val asc = col.ascSort
                                        if (desc != null && asc != null) viewModel.onSortColumn(desc, asc)
                                    },
                                    onVisibleColumnsChange = viewModel::onHiddenColumnsChanged,
                                    onRowClick = { onPetTap(it) },
                                    ratingDims = uiState.ratingDims,
                                    traitScores = uiState.traitScores,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                        }
                    }
                }
            }

            // ── 临时阵容 FAB（对齐 Flutter floatingActionButton）──
            // 书签图标（collections_bookmark_outlined）；面板可见时隐藏（floatingActionButton: null）。
            // 点击打开面板并恢复默认固定态。
            // 与「回到顶部浮球」并排于右下角（浮球在左，书签 FAB 顺序与视觉不变）。
            Row(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(Tokens.Spacing.Md),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
                if (isMultiConditionMode) {
                    BackToTopFab(listState = groupListState)
                } else {
                    BackToTopFab(gridState = gridState)
                }
                if (!tempLineupSheetVisible) {
                    FloatingActionButton(
                        onClick = {
                            tempLineupSheetVisible = true
                            tempLineupPinned = true // 默认固定
                        },
                        containerColor = LoyThemeColors.Primary,
                        contentColor = LoyThemeColors.Surface,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.CollectionsBookmark,
                            contentDescription = stringResource(R.string.pet_list_temp_lineup),
                        )
                    }
                }
            }

            // ── 临时阵容覆盖层（对齐 Flutter TempLineupPanel：悬浮底部，非弹窗）──
            // 面板悬浮在页面底部，不遮挡图鉴列表，用户可自由操作：
            // - 固定（pinned=true）：点击精灵 → 加入临时阵容（不跳详情）
            // - 未固定（pinned=false）：点击精灵 → 跳转详情页（面板仍显示）
            // 关闭通过面板上的关闭按钮，无遮罩（对齐 Flutter 设计）。
            if (tempLineupSheetVisible) {
                TempLineupPanel(
                    lineup = tempLineup,
                    pinned = tempLineupPinned,
                    onPinToggle = { tempLineupPinned = !tempLineupPinned },
                    onClose = { tempLineupSheetVisible = false },
                    onRemove = { petId -> scope.launch { tempLineupViewModel.removeById(petId) } },
                    onClear = { scope.launch { tempLineupViewModel.clear() } },
                    // 去编辑：跳转队伍编辑页并携带 tempLineup 标记，由 TeamEditViewModel
                    // 读取 Store 预填槽位并清空（草稿消费语义，对齐 Flutter _goToEdit）。
                    // 注：NavType.BoolType 用 "true"（parseBoolean("1") = false）。
                    onGoToEdit = {
                        tempLineupSheetVisible = false
                        navController.navigate("teams?tempLineup=true")
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Lg)
                        .fillMaxWidth(),
                )
            }

            // ── 指认选靶弹层（ADR-129 D5：复用既有全图鉴选择器，按既有用法）──
            // 选中形态 → 提交指认（alias = 当前搜索词，靶 = 选中形态的 petName/formName）；
            // 关闭弹层由 onSelect/onDismiss 各自负责（选中即关闭，避免二次误触）。
            if (aliasPickerOpen) {
                PetSelectSheet(
                    pets = uiState.allPets,
                    onDismiss = { aliasPickerOpen = false },
                    // 指认 = 用户指认实拍精灵（ADR-129 D5）：必须能看到低阶形态，
                    // 显式关闭「默认最高阶」（2026-11-07 ADR-301，与 Web PetAliasCalibration 同口径）
                    defaultFeature = PetSpeciesFeature.Any,
                    // 标题与 Web `pet_list_alias_claim_pick_title` 同文（「指认：这是哪只精灵？」）
                    title = stringResource(R.string.pet_list_alias_claim_pick_title),
                    onSelect = { formUid ->
                        val target = uiState.allPets.firstOrNull { it.id == formUid }
                        aliasPickerOpen = false
                        if (target != null) {
                            Log.i(
                                "LoyShowdown",
                                "[PetListScreen] 指认选靶: formUid=$formUid petName=${target.petName}",
                            )
                            viewModel.submitAlias(petName = target.petName, formName = target.formName)
                        }
                    },
                )
            }
        }
    }

    if (embedded) {
        // 内嵌模式（图鉴 Hub Tab）：无 Scaffold/TopAppBar 外壳，直接渲染主体。
        // Snackbar 置于内容之上（面板可见时提示不被遮挡，对齐 Flutter floating SnackBar）。
        Box(modifier = Modifier.fillMaxSize()) {
            content(PaddingValues(0.dp))
            SnackbarHost(
                hostState = snackbarHostState,
                modifier = Modifier.align(Alignment.BottomCenter),
            )
        }
    } else {
        Scaffold(
            // USS 统一标识（§4.7）：与 Flutter PetListPage ResponsiveScaffold key 同名。
            modifier = Modifier.semantics { testTag = "scaffold_pet_list" },
            // Snackbar 走 Scaffold 层级：面板可见时提示绘制在内容之上（对齐 Flutter floating SnackBar）。
            snackbarHost = { SnackbarHost(snackbarHostState) },
            topBar = {
                // USS 统一标识（§4.7）：与 Flutter PetListPage AppBar key 同名。
                HarmonyTopBar(
                    modifier = Modifier.semantics { testTag = "appbar_pet_list" },
                    title = { Text(stringResource(R.string.pet_list_title)) },
                    navigationIcon = {
                        IconButton(onClick = { navController.popBackStack() }) {
                            Icon(
                                Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = stringResource(R.string.back),
                            )
                        }
                    },
                    actions = {
                        // 右上角胶囊搜索框（对齐 Flutter SearchAppBarField，2026-08-22 复刻）：
                        // 回车/搜索按钮触发多条件筛选（对齐 Flutter onSubmitted）。
                        OutlinedTextField(
                            modifier = Modifier
                                .semantics { testTag = "search_field_global" }
                                .padding(end = Tokens.Spacing.Sm)
                                .height(Tokens.Dimensions.SearchInputHeight)
                                .width(190.dp),
                            value = uiState.searchQuery,
                            onValueChange = viewModel::onSearchQueryChanged,
                            placeholder = {
                                Text(stringResource(R.string.search_hint), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Search, contentDescription = stringResource(R.string.search), modifier = Modifier.size(18.dp))
                            },
                            trailingIcon = {
                                // ADR-382：有输入 → 添加条件；无输入且多条件 → 清除全部条件；
                                // 普通模式无输入 → 提交搜索（回车同义）。
                                if (uiState.searchQuery.isNotBlank()) {
                                    IconButton(onClick = { submitMultiConditionSearch() }) {
                                        Icon(
                                            if (isMultiConditionMode) Icons.Default.Add else Icons.Default.Search,
                                            contentDescription = if (isMultiConditionMode) {
                                                stringResource(R.string.tools_search_add_condition)
                                            } else {
                                                stringResource(R.string.search)
                                            },
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                } else if (isMultiConditionMode) {
                                    IconButton(onClick = viewModel::clearMultiConditionSearch) {
                                        Icon(
                                            Icons.Default.Close,
                                            contentDescription = stringResource(R.string.clear_filters),
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                } else {
                                    IconButton(onClick = { submitMultiConditionSearch() }) {
                                        Icon(
                                            Icons.Default.Search,
                                            contentDescription = stringResource(R.string.search),
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                }
                            },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(
                                onSearch = { submitMultiConditionSearch() },
                                onDone = { submitMultiConditionSearch() },
                            ),
                            shape = RoundedCornerShape(Tokens.Radius.Full),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = LoyThemeColors.Primary,
                                unfocusedBorderColor = LoyThemeColors.Divider,
                                focusedContainerColor = MaterialTheme.colorScheme.surface,
                                unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                            ),
                        )
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                )
            },
        ) { padding ->
            content(padding)
        }
    }
}

// ── 子组件 ──

/**
 * 指认结果 → Snackbar 文案（ADR-129 D5）。
 *
 * 逐项如实提示，禁止把内容安全 / 靶缺失混报为网络错误（对齐 Web `PetListPage.PetSearchEmptyState`
 * 的 switch 分支与 `pet_list_alias_*` i18n key）。
 */
internal fun aliasSubmitMessage(context: android.content.Context, result: AliasSubmitResult): String =
    when {
        result.ok && result.promoted -> context.getString(R.string.pet_list_alias_ok_promoted)
        result.ok -> context.getString(
            R.string.pet_list_alias_ok_pending,
            result.alias.orEmpty(),
            result.petName.orEmpty(),
        )
        result.error == "login_required" -> context.getString(R.string.pet_list_alias_login_required)
        result.error == "rate_limited" -> context.getString(R.string.pet_list_alias_rate_limited)
        result.error == "target_unknown" -> context.getString(R.string.pet_list_alias_err_target_unknown)
        result.error == "moderation_blocked" -> context.getString(R.string.pet_list_alias_err_moderation_blocked)
        result.error == "alias_too_long" -> context.getString(R.string.pet_list_alias_err_alias_too_long)
        result.error == "empty" -> context.getString(R.string.pet_list_alias_err_empty)
        result.error == "network" -> context.getString(R.string.pet_list_alias_err_network)
        else -> context.getString(R.string.pet_list_alias_err_generic)
    }

/**
 * 普通模式精灵卡片 —— 2026-08-22 忠实复刻 Flutter _PetCard。
 *
 * 视觉对齐：
 * - HarmonyUtilityCard（白底 + 16dp 圆角 + 右下定向中性阴影 0x1A000000，无 M3 elevation）
 * - 立绘透明底（去品牌色 12% 背景块）60dp 高 contain
 * - 编号 9sp 弱灰 + 名称 12sp bold（Flutter bodySmall）
 * - 属性紧凑 chip（10sp）
 * - 右下角排序数值标签（对齐 _sortValueLabelForPet：仅数值排序字段显示）
 * - 无「+」加入按钮（对齐 Flutter _PetCard；加入临时阵容经固定面板点击分流，
 *   2026-08-22 移除原 Android 简化「+」按钮）
 *
 * 立绘右上角**不使用率排名角标**：2026-10-16 用户拍板移除（该信息有专门呈现位置——
 * 「工具-数据」使用率表 / 「工具-分析」页），勿按 Flutter _UsageRankBadge / Web D8 补回。
 */
@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
private fun PetCard(
    pet: PetForm,
    sortMode: PetListViewModel.SortMode,
    sharedTransitionScope: SharedTransitionScope? = null,
    animatedVisibilityScope: AnimatedVisibilityScope? = null,
    /** 评级排序上下文（ADR-111 二批；评级维角标取值，空表无角标）。 */
    ratingDims: Map<String, PetDimensionScores> = emptyMap(),
    traitScores: Map<String, TraitDimScore> = emptyMap(),
    compositeWeights: CompositeWeights? = null,
    onClick: () -> Unit,
) {
    val pinyin = pet.spritePinyin
    // DEBUG: 追踪变体形态立绘拼音解析（用户反馈变体形态全回退爪子占位）
    if (pet.formType == "variant" && pinyin == null) {
        android.util.Log.w("PetCard", "[spritePinyin=null] petName=${pet.petName}, formName=${pet.formName}, spriteUrl=${pet.spriteUrl}")
    }
    // 排序数值标签（对齐 Flutter _sortValueLabelForPet）。
    val sortValue = sortValueLabelForPet(pet, sortMode, ratingDims, traitScores, compositeWeights)

    // B5 卡壳收敛（2026-10-28）：私有 Surface+loyCardShadow 壳改 LoyCard
    // （描边 + 令牌卡影 + 按压 0.96，对齐 Web HarmonyCard）；内容自带内边距。
    LoyCard(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(0.dp),
    ) {
        // 像素级对齐 Web（2026-11-03）：Web 卡片 = cardGrid.cardPadding(6) 内边距 +
        // 1:1 立绘区（类型色底 + imageRadius 10 圆角）+ 名称 clamp(9,5cqi,14) +
        // 属性图标 14 间距 2 + 编号右下角。原实现用 Spacing.Sm(8) 内边距、固定 60dp
        // 高透明立绘、名称固定 12sp ⇒ 与 Web 观感差异明显（白底灰爪、无衬色）。
        BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
            // 卡片内联宽扣除内边距后的立绘/文字可用宽（cqi 基准）。
            val cardWidthDp = maxWidth.value - Tokens.CardGrid.CardPadding.value * 2
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.CardGrid.CardPadding),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // 立绘区：1:1 正方形 + 属性浅色底 + 圆角 10（对齐 Web aspectRatio 1/1）。
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(1f)
                        .clip(RoundedCornerShape(Tokens.CardGrid.ImageRadius))
                        .background(typeBackgroundColor(pet.primaryType)),
                    contentAlignment = Alignment.Center,
                ) {
                    PetSpriteImage(
                        pinyin = pinyin,
                        petName = pet.petName,
                        type = pet.primaryType,
                        // 立绘随立绘区自适应（正方形内 contain，不溢出裁切）。
                        size = (cardWidthDp).dp,
                        // ADR-286 D2：与详情头图共享同一 key（仅 id，形态名不参与）。
                        modifier = Modifier.sharedPetArt(
                            sharedTransitionScope = sharedTransitionScope,
                            animatedVisibilityScope = animatedVisibilityScope,
                            key = "pet-art-${pet.id}",
                        ),
                    )
                }

                Spacer(Modifier.height(Tokens.CardGrid.TitleMarginTop))

                // 名称（独立整行，占满宽度；对齐 Web nameFontSize clamp(9,5cqi,14)，
                // 窄卡取下限 9sp 不被截断为「…」）。
                Text(
                    text = pet.petName,
                    modifier = Modifier.fillMaxWidth(),
                    fontSize = fluidCardFontSize(
                        cardWidthDp = cardWidthDp,
                        cqiPercent = 5f,
                        minSp = 9f,
                        maxSp = 14f,
                    ).sp,
                    fontWeight = FontWeight.Bold,
                    lineHeight = (fluidCardFontSize(cardWidthDp, 5f, 9f, 14f) * 1.2f).sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )

                Spacer(Modifier.height(Tokens.CardGrid.IconRowGap))

                // 属性图标行（纯图标，无边框无文字，对齐 Web TypeDot 间距 2 / 尺寸 14）。
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.CardGrid.IconRowGap),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TypeIcon(
                        type = pet.primaryType,
                        zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType,
                        size = Tokens.CardGrid.TypeIconSize,
                    )
                    pet.secondaryType?.let {
                        TypeIcon(
                            type = it,
                            zhName = Tokens.Type.zhNames[it.lowercase()] ?: it,
                            size = Tokens.CardGrid.TypeIconSize,
                        )
                    }
                }

                Spacer(Modifier.height(Tokens.CardGrid.IconRowGap))

                // 右下角独行：排序数值（数值排序）替换编号（对齐 Web badgeFontSize clamp(9,4cqi,11)）。
                Row(modifier = Modifier.fillMaxWidth()) {
                    Spacer(Modifier.weight(1f))
                    Text(
                        text = sortValue ?: "#${pet.pokedexNo.toString().padStart(3, '0')}",
                        fontSize = fluidCardFontSize(
                            cardWidthDp = cardWidthDp,
                            cqiPercent = 4f,
                            minSp = 9f,
                            maxSp = 11f,
                        ).sp,
                        fontWeight = if (sortValue != null) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (sortValue != null) LoyThemeColors.TextSecondary else LoyThemeColors.TextTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/**
 * 排序数值标签（对齐 Flutter _sortValueLabelForPet）。
 *
 * 仅数值排序字段返回标签（如「HP 130」「有效·物攻 451」），图鉴号/名称排序返回 null
 * （卡片右下角不显示）。有效种族值 ×5 复用 [EffectiveStatsCalculator]
 * （与 ViewModel 排序键同源）；星光值/洛克贝 [TODO-API] 种子库缺列，暂返回 null。
 */
@Composable
private fun sortValueLabelForPet(
    pet: PetForm,
    sortMode: PetListViewModel.SortMode,
    ratingDims: Map<String, PetDimensionScores> = emptyMap(),
    traitScores: Map<String, TraitDimScore> = emptyMap(),
    compositeWeights: CompositeWeights? = null,
): String? = when (sortMode) {
    // B4-8：Asc 档与 Desc 档角标同值（角标是「该字段数值」，与方向无关）。
    PetListViewModel.SortMode.TotalDesc, PetListViewModel.SortMode.TotalAsc ->
        stringResource(R.string.pet_list_stat_base, pet.hp + pet.attack + pet.magicAttack + pet.defense + pet.magicDefense + pet.speed)
    PetListViewModel.SortMode.HpDesc, PetListViewModel.SortMode.HpAsc -> stringResource(R.string.pet_list_stat_hp, pet.hp)
    PetListViewModel.SortMode.AttackDesc, PetListViewModel.SortMode.AttackAsc ->
        stringResource(R.string.pet_list_stat_attack, pet.attack)
    PetListViewModel.SortMode.MagicAttackDesc, PetListViewModel.SortMode.MagicAttackAsc ->
        stringResource(R.string.pet_list_stat_magic_attack, pet.magicAttack)
    PetListViewModel.SortMode.DefenseDesc, PetListViewModel.SortMode.DefenseAsc ->
        stringResource(R.string.pet_list_stat_defense, pet.defense)
    PetListViewModel.SortMode.MagicDefenseDesc, PetListViewModel.SortMode.MagicDefenseAsc ->
        stringResource(R.string.pet_list_stat_magic_defense, pet.magicDefense)
    PetListViewModel.SortMode.SpeedDesc, PetListViewModel.SortMode.SpeedAsc ->
        stringResource(R.string.pet_list_stat_speed, pet.speed)
    PetListViewModel.SortMode.EffectiveDefaultDesc, PetListViewModel.SortMode.EffectiveDefaultAsc ->
        stringResource(R.string.pet_list_stat_effective, effectiveTotalForLabel(pet, EffectiveStatsProfile.Default))
    PetListViewModel.SortMode.EffectiveAttackDesc, PetListViewModel.SortMode.EffectiveAttackAsc ->
        stringResource(R.string.pet_list_stat_effective_attack, effectiveTotalForLabel(pet, EffectiveStatsProfile.PhysicalAttack))
    PetListViewModel.SortMode.EffectiveMagicAttackDesc, PetListViewModel.SortMode.EffectiveMagicAttackAsc ->
        stringResource(R.string.pet_list_stat_effective_magic, effectiveTotalForLabel(pet, EffectiveStatsProfile.MagicAttack))
    PetListViewModel.SortMode.EffectiveDefenseDesc, PetListViewModel.SortMode.EffectiveDefenseAsc ->
        stringResource(R.string.pet_list_stat_effective_defense, effectiveTotalForLabel(pet, EffectiveStatsProfile.PhysicalDefense))
    PetListViewModel.SortMode.EffectiveMagicDefenseDesc, PetListViewModel.SortMode.EffectiveMagicDefenseAsc ->
        stringResource(R.string.pet_list_stat_effective_magic_defense, effectiveTotalForLabel(pet, EffectiveStatsProfile.MagicDefense))
    // 星光值/洛克贝（2026-09-16 接通：PetForm.starValue/reviewPrice 已有，0 = 未知/无
    // 等价 Flutter null → 不显示数值标签）。
    PetListViewModel.SortMode.StarValueDesc, PetListViewModel.SortMode.StarValueAsc ->
        pet.starValue.takeIf { it > 0 }?.let { stringResource(R.string.pet_list_stat_star_value, it) }
    PetListViewModel.SortMode.ReviewPriceDesc, PetListViewModel.SortMode.ReviewPriceAsc ->
        pet.reviewPrice.takeIf { it > 0 }?.let { stringResource(R.string.pet_list_stat_review_price, it) }
    // 评级六维（ADR-111 二批）：评分 0-100；无数据（-1 垫底项）不显示角标。
    // PetForm.id 即 form_uid（与详情路由/阵容码同一业务键）。
    PetListViewModel.SortMode.RatingOutputDesc, PetListViewModel.SortMode.RatingOutputAsc ->
        ratingDims[pet.id]?.output?.let { stringResource(R.string.pet_list_stat_rating, it) }
    PetListViewModel.SortMode.RatingDurabilityDesc, PetListViewModel.SortMode.RatingDurabilityAsc ->
        ratingDims[pet.id]?.durability?.let { stringResource(R.string.pet_list_stat_rating, it) }
    PetListViewModel.SortMode.RatingSpeedDesc, PetListViewModel.SortMode.RatingSpeedAsc ->
        ratingDims[pet.id]?.speed?.let { stringResource(R.string.pet_list_stat_rating, it) }
    PetListViewModel.SortMode.RatingTypeDesc, PetListViewModel.SortMode.RatingTypeAsc ->
        ratingDims[pet.id]?.typeScore?.let { stringResource(R.string.pet_list_stat_rating, it) }
    PetListViewModel.SortMode.RatingSkillDesc, PetListViewModel.SortMode.RatingSkillAsc ->
        ratingDims[pet.id]?.skill?.let { stringResource(R.string.pet_list_stat_rating, it) }
    PetListViewModel.SortMode.RatingTraitDesc, PetListViewModel.SortMode.RatingTraitAsc ->
        pet.traitName?.let { traitScores[it]?.consensusScore }?.let { stringResource(R.string.pet_list_stat_rating, it) }
    // 综合总分（ADR-111 §4.4）：六维加权带档位徽章；特性无票/低置信 → 产物五维 composite 兜底。
    PetListViewModel.SortMode.RatingCompositeDesc, PetListViewModel.SortMode.RatingCompositeAsc -> {
        val row = ratingDims[pet.id]
        if (row == null || row.composite <= 0.0) {
            null
        } else {
            val t = pet.traitName?.let { traitScores[it] }
            val score = if (compositeWeights != null && t != null && t.confidence != "low") {
                CompositeScore.of(row, t.consensusScore, compositeWeights)
            } else {
                row.composite
            }
            stringResource(R.string.pet_list_stat_rating_composite, score, CompositeScore.tier(score))
        }
    }
    PetListViewModel.SortMode.PokedexAsc,
    PetListViewModel.SortMode.PokedexDesc,
    PetListViewModel.SortMode.NameAsc,
    PetListViewModel.SortMode.NameDesc -> null
}

/** 有效种族值计算（对齐 Flutter EffectiveStatsCalculator.compute(...).total）。 */
private fun effectiveTotalForLabel(pet: PetForm, profile: EffectiveStatsProfile): Int =
    EffectiveStatsCalculator.compute(
        hp = pet.hp,
        attack = pet.attack,
        magicAttack = pet.magicAttack,
        defense = pet.defense,
        magicDefense = pet.magicDefense,
        speed = pet.speed,
        profile = profile,
    ).total

// ── 多条件筛选模式（对齐 Flutter _MultiConditionResultView / _buildGroupedResults）──

/** 展平列表行模型：分组头 + 结果卡片，便于分组标签按行号滚动定位。 */
private sealed interface MultiRow {
    val key: String

    /** 分组头行（对齐 Flutter 分组标签栏跳转锚点）。 */
    data class GroupHeader(val group: MultiConditionMatchGroup) : MultiRow {
        override val key: String get() = "group-${group.matchedKeywordCount}"
    }

    /** 单个精灵形态结果卡片行。 */
    data class Result(val result: MultiMatchResult) : MultiRow {
        override val key: String get() = "result-${result.pet.id}"
    }
}

/**
 * 多条件分组结果视图（分组标签栏 + 分组列表）。
 *
 * 对齐 Flutter _buildGroupedResults / _buildGroupTagBar：
 * - 顶部横排分组标签（M/N 命中数 + 精灵数量），点击滚动定位到对应分组
 * - 滚动联动高亮（2026-09-16 接通，对齐 Flutter _onResultsScroll）：
 *   按首个可见行回推当前分组；点击标签跳转期间抑制联动（避免高亮在
 *   中间分组间闪烁，对齐 Flutter _isProgrammaticScroll 语义）
 */
@Composable
private fun MultiConditionResultView(
    results: MultiConditionSearchResults,
    listState: LazyListState,
    currentGroupIndex: Int,
    // 「传动」名词跳转所需（2026-09-14 · p3-3）：逐层透传至 MultiResultSubCard 的 TermRichText。
    navController: NavController,
    onGroupClick: (groupIndex: Int, rowIndex: Int) -> Unit,
    onScrollGroupChange: (groupIndex: Int) -> Unit = {},
    onPetClick: (PetForm) -> Unit,
    onSkillClick: (Skill) -> Unit,
) {
    // 展平行模型（分组头 + 结果卡片），LazyColumn 单列表渲染
    val rows = remember(results) {
        buildList {
            for (group in results.groups) {
                add(MultiRow.GroupHeader(group))
                group.results.forEach { add(MultiRow.Result(it)) }
            }
        }
    }
    // 分组命中数 → 该分组头所在行号（标签点击滚动定位用）
    val headerRowIndexByCount = remember(rows) {
        rows.mapIndexedNotNull { index, row ->
            (row as? MultiRow.GroupHeader)?.let { it.group.matchedKeywordCount to index }
        }.toMap()
    }
    // 分组头行号列表（升序；滚动联动回推用）
    val headerRowIndexes = remember(rows) {
        rows.mapIndexedNotNull { index, row ->
            (row as? MultiRow.GroupHeader)?.let { index }
        }
    }
    val currentCount = results.groups.getOrNull(currentGroupIndex)?.matchedKeywordCount

    // 程序化跳转目标行（点击分组标签时置位）：跳转期间抑制滚动联动高亮，避免高亮在
    // 中间分组间闪烁（对齐 Flutter _isProgrammaticScroll 语义）。到达目标行或 2s 超时
    // （列表末端 clamp 时目标行可能永不可达）后解除。
    var programmaticTargetRow by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(programmaticTargetRow) {
        if (programmaticTargetRow != null) {
            kotlinx.coroutines.delay(2000)
            programmaticTargetRow = null
        }
    }
    // 滚动联动：当前首个可见行之前（含）的最后一个分组头所在分组 = 当前分组
    //（对齐 Flutter「最后一个 revealOffset ≤ scrollOffset 的分组」语义）。
    LaunchedEffect(listState, headerRowIndexes) {
        snapshotFlow { listState.firstVisibleItemIndex }.collect { firstVisible ->
            val target = programmaticTargetRow
            if (target != null) {
                // 跳转已到位（目标分组头成为首个可见行或越过）→ 解除抑制
                if (firstVisible >= target) programmaticTargetRow = null
                return@collect
            }
            var current = 0
            for ((groupIdx, headerIdx) in headerRowIndexes.withIndex()) {
                if (headerIdx <= firstVisible) current = groupIdx else break
            }
            onScrollGroupChange(current)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // ── 分组标签栏（顶部横排，固定在结果列表上方）──
        LazyRow(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(
                horizontal = Tokens.Spacing.Md,
                vertical = Tokens.Spacing.Xs,
            ),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            itemsIndexed(results.groups) { groupIndex, group ->
                GroupTag(
                    group = group,
                    isCurrent = group.matchedKeywordCount == currentCount,
                    onClick = {
                        // 置位程序化跳转目标（抑制跳转途中滚动联动高亮），再滚动+更新高亮。
                        programmaticTargetRow = headerRowIndexByCount[group.matchedKeywordCount] ?: 0
                        onGroupClick(
                            groupIndex,
                            headerRowIndexByCount[group.matchedKeywordCount] ?: 0,
                        )
                    },
                )
            }
        }

        // ── 分组结果列表 ──
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
                horizontal = Tokens.Spacing.Md,
                vertical = Tokens.Spacing.Sm,
            ),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            items(rows, key = { it.key }) { row ->
                when (row) {
                    is MultiRow.GroupHeader -> GroupHeader(row.group)
                    is MultiRow.Result -> MultiConditionResultCard(
                        result = row.result,
                        navController = navController,
                        onClick = { onPetClick(row.result.pet) },
                        onSkillClick = onSkillClick,
                    )
                }
            }
        }
    }
}

/**
 * 分组标签（对齐 Flutter _buildGroupTagBar 的胶囊标签）。
 *
 * 视觉策略：当前分组实色填充（全命中主色 / 部分命中近黑），
 * 非当前分组浅色 tint；内容为「M/N」命中数 + 「X只」精灵数量。
 */
@Composable
private fun GroupTag(
    group: MultiConditionMatchGroup,
    isCurrent: Boolean,
    onClick: () -> Unit,
) {
    val bgColor = when {
        isCurrent && group.isFullMatch -> LoyThemeColors.Primary
        isCurrent -> LoyThemeColors.TextPrimary
        group.isFullMatch -> LoyThemeColors.Primary.copy(alpha = 0.12f)
        else -> LoyThemeColors.TextPrimary.copy(alpha = 0.06f)
    }
    val fgColor = when {
        isCurrent -> LoyThemeColors.Surface
        group.isFullMatch -> LoyThemeColors.Primary
        else -> LoyThemeColors.TextPrimary
    }
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Pill),
        color = bgColor,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Md,
                vertical = Tokens.Spacing.Xs,
            ),
        ) {
            Text(
                text = "${group.matchedKeywordCount}/${group.totalKeywordCount}",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = fgColor,
            )
            Text(
                text = stringResource(R.string.multi_group_count_format, group.resultCount),
                style = MaterialTheme.typography.labelSmall,
                color = fgColor.copy(alpha = 0.85f),
            )
        }
    }
}

/** 分组头标题（对齐 Flutter 分组标题「全命中 2/2」/「部分命中 1/2」）。 */
@Composable
private fun GroupHeader(group: MultiConditionMatchGroup) {
    Text(
        text = stringResource(R.string.multi_group_header_format, group.title, group.resultCount),
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.TextPrimary,
        modifier = Modifier.padding(
            top = Tokens.Spacing.Sm,
            bottom = Tokens.Spacing.Xs,
        ),
    )
}

/**
 * 多条件结果卡片（主卡 + 特性子卡 + 技能子卡，用 Divider 分隔）。
 *
 * 2026-08-23 对齐 Flutter _buildPetFormMatchCard 语义：
 * - 主卡：精灵名/形态名/属性 + 命中关键词 chips（对齐 Flutter MultiConditionPetFormMainCard）
 * - 特性子卡：特性名 + 特性描述（数据来自 [MultiMatchResult.traitDescription]）
 * - 技能子卡：每个命中技能一张，技能名 + 技能描述（数据来自 [MultiMatchResult.hitSkills]），
 *   点击跳技能详情（对齐 Flutter 技能卡 onTap → SkillDetailPage）
 * - 无「+」加入按钮（对齐 Flutter；加入临时阵容经固定面板点击分流）
 */
@Composable
private fun MultiConditionResultCard(
    result: MultiMatchResult,
    // 「传动」名词跳转所需（2026-09-14 · p3-3）：透传至子卡描述（TermRichText）。
    navController: NavController,
    onClick: () -> Unit,
    onSkillClick: (Skill) -> Unit,
) {
    val pet = result.pet
    val pinyin = pet.spritePinyin

    // B5 卡壳收敛（2026-10-28）：裸 M3 Card（12 圆角 + elevation 档）改 LoyCard，
    // 消除同屏 12/16 圆角混用与第二套阴影档（审计 #1「卡片装配碎片化」）。
    LoyCard(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = false) {},
        contentPadding = PaddingValues(0.dp),
    ) {
        Column {
            Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
                // 主卡行：立绘 + 名称/形态名/属性
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PetSpriteImage(
                        pinyin = pinyin,
                        petName = pet.petName,
                        type = pet.primaryType,
                        size = 48.dp,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = "#${pet.pokedexNo.toString().padStart(3, '0')}",
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Micro))
                            Text(
                                text = pet.petName,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (pet.formName.isNotEmpty()) {
                            Text(
                                text = pet.formName,
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip), verticalAlignment = Alignment.CenterVertically) {
                            TypeIcon(type = pet.primaryType, zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType, size = 16.dp)
                            pet.secondaryType?.let { TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 16.dp) }
                        }
                    }
                }

                // 命中关键词标签行：每词一个 chip，显示该词匹配的维度
                // （如「草」命中属性 → 「草·属性」；对齐 Flutter hitKeywords 展示）
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = Tokens.Spacing.Xs)
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    result.matchedKeywords.forEach { kw ->
                        KeywordChip(
                            keyword = kw.keyword,
                            dimension = kw.hitFields.map { it.label }.distinct().joinToString("/"),
                        )
                    }
                }
            }

            // ── 特性子卡（对齐 Flutter：Divider + 特性标签 + 特性名 + 特性描述）──
            // 特性卡点击与主卡一致（跳精灵详情，对齐 Flutter onTap = _onPetTap）。
            if (pet.traitName != null) {
                HorizontalDivider(
                    thickness = 1.dp,
                    color = LoyThemeColors.Divider,
                )
                MultiResultSubCard(
                    label = stringResource(R.string.pet_list_filter_trait_label),
                    title = pet.traitName!!,
                    description = result.traitDescription.orEmpty(),
                    onClick = onClick,
                    // 2026-08-24 真实接入：特性图标（trait_{拼音}.webp，对齐 Flutter TraitIcon）
                    traitName = pet.traitName,
                    // 「传动」名词跳转（2026-09-14 · p3-3）：带精灵（`?form=` = 本卡片形态），
                    // 不带技能；来源页 key = 精灵图鉴。
                    navController = navController,
                    pet = pet,
                )
            }

            // ── 技能子卡（对齐 Flutter：每个命中技能一张，Divider + 技能标签 +
            //    技能名 + 技能描述；点击跳 SkillDetail）──
            result.hitSkills.forEach { skill ->
                HorizontalDivider(
                    thickness = 1.dp,
                    color = LoyThemeColors.Divider,
                )
                MultiResultSubCard(
                    label = stringResource(R.string.pet_list_filter_skill_label),
                    title = skill.name,
                    description = skill.description,
                    onClick = { onSkillClick(skill) },
                    skill = skill,
                    // 「传动」名词跳转（2026-09-14 · p3-3）：带精灵（`?form=` = 本卡片形态），
                    // 不带技能；来源页 key = 精灵图鉴。
                    navController = navController,
                    pet = pet,
                )
            }
        }
    }
}

/**
 * 多条件结果子卡（特性 / 技能）。
 *
 * 对齐 Flutter MultiConditionResultCard 横向布局：
 * 标签 chip + 技能图标 / 特性图标（36dp）+ 标题 + 描述（最多 2 行省略）。
 */
@Composable
private fun MultiResultSubCard(
    label: String,
    title: String,
    description: String,
    onClick: () -> Unit,
    skill: Skill? = null,
    traitName: String? = null,
    // 「传动」名词跳转（2026-09-14 · p3-3，来源页 key = 精灵图鉴）：
    // 导航能力 + 本卡片形态（跳传动页携带 `?form=` 做形态级预选）。
    navController: NavController,
    pet: PetForm,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 标签 chip（对齐 Flutter _TypeLabels：弱灰底、小圆角）。
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Chip),
            color = LoyThemeColors.TextTertiary.copy(alpha = 0.12f),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextSecondary,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        if (skill != null) {
            SkillIcon(
                pinyin = SkillAssetMap.getPinyin(skill.name),
                skillName = skill.name,
                type = skill.type,
                size = 36.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
        } else if (traitName != null) {
            // 2026-08-24 真实接入：特性图标（对齐 Flutter TraitIcon，trait_{拼音}.webp）
            TraitIcon(traitName = traitName, size = 36.dp)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // 描述（最多 2 行省略；2026-09-14 · p3-2c）：改用 TermRichText 解析 `<desc_id=N>名词</>` 标记。
            // 当前实际实现效果：命中术语表的名词渲染为主色 + 下划线、点击弹出解释弹窗；
            // 未命中（库中无对应记录）弱化为主色半透明、不可点击；无标记时内部短路，
            // 等价于原纯文本渲染。
            // 本组件同时承载技能子卡与特性子卡，二者描述均可能含标记，故整体替换。
            if (description.isNotEmpty()) {
                TermRichText(
                    text = description,
                    // TermRichText 无独立 color 参数，颜色并入 style（原 LoyThemeColors.TextTertiary）
                    style = MaterialTheme.typography.labelSmall.copy(color = LoyThemeColors.TextTertiary),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    // 「传动」名词弹窗内追加「跳转到传动模拟」按钮（2026-09-14 · p3-3）。
                    // 精灵图鉴来源：带精灵（`?form=` = 本卡片形态 form_uid），不带技能；
                    // 来源页 key = 精灵图鉴。本页为只读列表，无本地编辑态，无需回写。
                    termAction = { term ->
                        TermTransmissionAction(
                            term = term,
                            onClick = {
                                navController.navigate(
                                    transmissionRoute(
                                        form = pet.id,
                                        from = TransmissionSourcePages.PET_LIST,
                                    ),
                                )
                            },
                        )
                    },
                )
            }
        }
    }
}

/** 命中关键词 chip（关键词 + 命中维度标签，如「草·属性」）。 */
@Composable
private fun KeywordChip(
    keyword: String,
    dimension: String,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = LoyThemeColors.Primary.copy(alpha = 0.12f),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Chip,
            ),
        ) {
            Text(
                text = keyword,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.Primary,
            )
            if (dimension.isNotEmpty()) {
                Spacer(Modifier.width(Tokens.Spacing.Micro))
                Text(
                    text = "·$dimension",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

@Composable
private fun ShimmerGrid() {
    val infiniteTransition = rememberInfiniteTransition(label = "shimmer")
    val alpha by infiniteTransition.animateFloat(
        initialValue = 0.3f,
        targetValue = 0.7f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 800, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "shimmerAlpha",
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Md),
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = alpha * 0.1f),
        ) {}

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            repeat(6) {
                Surface(
                    modifier = Modifier
                        .width(60.dp)
                        .height(32.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = alpha * 0.1f),
                ) {}
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Md))

        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            // 与真实网格一致的列数（ceil(宽/120dp)）。
            val colCount = ceil(this.maxWidth / 120.dp).toInt().coerceAtLeast(2)
            LazyVerticalGrid(
                columns = GridCells.Fixed(colCount),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md - Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md - Tokens.Spacing.Xs),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(6) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(120.dp),
                        shape = RoundedCornerShape(Tokens.Radius.Card),
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = alpha * 0.08f),
                    ) {}
                }
            }
        }
    }
}

@Composable
private fun ErrorState(
    message: String,
    onRetry: () -> Unit,
) {
    EmptyState(
        icon = Icons.Outlined.ErrorOutline,
        title = stringResource(R.string.pet_list_load_error),
        subtitle = message,
        actionLabel = stringResource(R.string.retry),
        onAction = onRetry,
    )
}

@Composable
private fun EmptyState(message: String) {
    EmptyState(
        icon = Icons.Filled.Search,
        title = message,
    )
}
