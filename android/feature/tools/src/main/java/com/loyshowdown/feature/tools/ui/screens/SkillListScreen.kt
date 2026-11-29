package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillScore
import com.loyshowdown.feature.tools.ui.screens.petlist.SkillViewModeSwitcher
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.FilterDropdown
import com.loyshowdown.core.ui.components.SkeletonListRows
import kotlin.math.ceil
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.feature.tools.ui.screens.skilllist.SkillGridCard
import com.loyshowdown.feature.tools.viewmodel.SkillViewMode
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.SkillMechanicTags
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.SkillListViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.feature.tools.ui.components.categoryZh

/// 技能分类 key → 中文名（对齐 Flutter SkillCategory 的 label）。

/**
 * 技能图鉴 —— 列表页（对齐 Flutter skill_list_page 基础版）。
 *
 * 结构：搜索 + 分类筛选（物理/魔法/变化）+ 属性筛选（横向 chips）+
 * 排序按钮（名称/威力/能耗 × 升降序）→ 技能列表（点击进详情）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun SkillListScreen(
    navController: NavController,
    embedded: Boolean = false,
) {
    val viewModel: SkillListViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()

    // 页面主体（搜索 + 筛选 + 列表）。embedded=true（图鉴 Hub 内嵌）时跳过
    // Scaffold/TopAppBar 外壳直接渲染，对齐 Flutter SkillListPage(embedded: true)。
    val content: @Composable (PaddingValues) -> Unit = { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 筛选栏（对齐 Flutter SearchFilterBar，2026-08-22 复刻）──
            // 视觉：二级灰底 + 底部 hairline + 3 下拉（属性/类型/排序）等宽排布 +
            // 计数与「清除筛选」行。
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(LoyThemeColors.Background)
                    .padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Sm,
                    ),
            ) {
                // 筛选下拉行（属性 + 类型 + 排序；对齐 Flutter FilterDropdown/SortDropdown）。
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    // 属性筛选下拉：全部 + 18 系（中文名取自 Tokens）。
                    var typeExpanded by remember { mutableStateOf(false) }
                    FilterDropdown(
                        label = stringResource(R.string.skill_list_filter_element),
                        selectedLabel = uiState.typeFilter
                            ?.let { Tokens.Type.zhNames[it] ?: it }
                            ?: stringResource(R.string.skill_list_all),
                        expanded = typeExpanded,
                        onExpandedChange = { typeExpanded = it },
                        options = listOf<Pair<String?, String>>(null to stringResource(R.string.skill_list_all)) +
                            Tokens.Type.allNames.map { it to (Tokens.Type.zhNames[it] ?: it) },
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
                    // 类型（分类）筛选下拉：全部 / 物理 / 魔法 / 变化。
                    var categoryExpanded by remember { mutableStateOf(false) }
                    FilterDropdown(
                        label = stringResource(R.string.skill_list_filter_category),
                        selectedLabel = uiState.categoryFilter
                            ?.let { categoryZh(it) }
                            ?: stringResource(R.string.skill_list_all),
                        expanded = categoryExpanded,
                        onExpandedChange = { categoryExpanded = it },
                        options = listOf<Pair<String?, String>>(null to stringResource(R.string.skill_list_all)) +
                            // B4-8：补「防御/defense」类（对齐 Web SkillListPage categories 四项；
                            // categoryZh 已有 defense 映射，仅筛选入口缺）。
                            listOf(
                                "physical" to categoryZh("physical"),
                                "magical" to categoryZh("magical"),
                                "defense" to categoryZh("defense"),
                                "status" to categoryZh("status"),
                            ),
                        onSelect = { viewModel.setCategoryFilter(it) },
                        modifier = Modifier.weight(1f),
                    )
                    // 排序下拉：二态切换（同字段再点翻转方向）由 toggleSort 处理。
                    var sortExpanded by remember { mutableStateOf(false) }
                    FilterDropdown(
                        label = stringResource(R.string.skill_list_sort),
                        selectedLabel = "${stringResource(uiState.sortMode.labelRes)} ${if (uiState.ascending) "↑" else "↓"}",
                        expanded = sortExpanded,
                        onExpandedChange = { sortExpanded = it },
                        options = SkillListViewModel.SortMode.entries.map { it to stringResource(it.labelRes) },
                        onSelect = { viewModel.toggleSort(it) },
                        modifier = Modifier.weight(1f),
                    )
                }

                // 计数 + 清除筛选行（对齐 Flutter SearchFilterBar 计数行）。
                val hasFilter = uiState.terms.isNotEmpty() ||
                    uiState.typeFilter != null ||
                    uiState.categoryFilter != null ||
                    uiState.sortMode != SkillListViewModel.SortMode.NAME ||
                    !uiState.ascending
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = Tokens.Spacing.Sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.count_format, uiState.skills.size),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.weight(1f))
                    // 呈现方式切换（图标卡 / 详细）：纯图标方形钮，与精灵图鉴同一套组件口径
                    SkillViewModeSwitcher(
                        current = uiState.viewMode,
                        onSelect = viewModel::onViewModeChanged,
                    )
                    Spacer(Modifier.size(Tokens.Spacing.Sm))
                    if (hasFilter) {
                        TextButton(
                            onClick = viewModel::clearAllFilters,
                            contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                        ) {
                            Text(stringResource(R.string.clear_filters), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Primary)
                        }
                    }
                }
            }
            // 筛选栏底部 hairline 分隔线（对齐 Flutter SearchFilterBar bottom border）。
            HorizontalDivider(
                thickness = 0.5.dp,
                color = LoyThemeColors.Divider,
            )

            // 已选条件行（ADR-382：搜索词 + 属性 + 分类，逐条可移除）
            if (uiState.terms.isNotEmpty() || uiState.typeFilter != null || uiState.categoryFilter != null) {
                androidx.compose.foundation.layout.FlowRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    uiState.terms.forEachIndexed { index, term ->
                        InputChip(
                            selected = false,
                            onClick = { viewModel.removeTerm(index) },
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
                    uiState.typeFilter?.let { type ->
                        InputChip(
                            selected = false,
                            onClick = { viewModel.setTypeFilter(null) },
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
                    uiState.categoryFilter?.let { cat ->
                        InputChip(
                            selected = false,
                            onClick = { viewModel.setCategoryFilter(cat) },
                            label = {
                                Text(
                                    text = stringResource(
                                        R.string.tools_search_condition_label,
                                        com.loyshowdown.feature.tools.ui.components.categoryZh(cat),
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
                    if (uiState.terms.size >= 2) {
                        TextButton(onClick = viewModel::clearConditions) {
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

            // 并集放宽横幅（ADR-382：显式开启后可见、可一键恢复交集）
            if (uiState.loose) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs)
                        .background(
                            color = LoyThemeColors.Primary.copy(alpha = 0.12f),
                            shape = RoundedCornerShape(Tokens.Radius.Md),
                        )
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    Text(
                        text = stringResource(R.string.tools_search_loose_banner),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextPrimary,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = { viewModel.setLoose(false) }) {
                        Text(
                            text = stringResource(R.string.tools_search_loose_revert),
                            fontSize = Tokens.Text.CaptionSize,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
            }

            // ── 列表 ──
            when {
                uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                uiState.error != null -> EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = stringResource(R.string.skill_list_load_error),
                    subtitle = uiState.error,
                    actionLabel = stringResource(R.string.retry),
                    onAction = { viewModel.refresh() },
                    modifier = Modifier.fillMaxSize(),
                )

                uiState.skills.isEmpty() -> EmptyState(
                    icon = Icons.Filled.Search,
                    title = stringResource(R.string.skill_list_empty),
                    subtitle = stringResource(R.string.skill_list_empty_hint),
                    actionLabel = if (uiState.terms.size > 1 && !uiState.loose) {
                        stringResource(R.string.tools_search_loosen)
                    } else if (uiState.terms.isNotEmpty() || uiState.typeFilter != null || uiState.categoryFilter != null) {
                        stringResource(R.string.tools_search_clear_conditions)
                    } else {
                        null
                    },
                    onAction = {
                        if (uiState.terms.size > 1 && !uiState.loose) viewModel.setLoose(true)
                        else viewModel.clearConditions()
                    },
                    modifier = Modifier.fillMaxSize(),
                )

                // USS 统一标识（§4.7）：与 Flutter SkillListPage LazyColumn key 同名。
                // 图标档：列数按容器宽自适应（每格约 96dp），一屏可见 4~6 列 × 多行。
                uiState.viewMode == SkillViewMode.IconLabel -> BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                    val colCount = ceil(this.maxWidth / 96.dp).toInt().coerceAtLeast(3)
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(colCount),
                        modifier = Modifier.semantics { testTag = "grid_skill_list" },
                        contentPadding = PaddingValues(Tokens.Spacing.Md),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        items(uiState.skills, key = { it.id }) { skill ->
                            SkillGridCard(
                                skill = skill,
                                onClick = { navController.navigate("skill/${skill.id}") },
                            )
                        }
                    }
                }

                else -> LazyColumn(
                    state = listState,
                    modifier = Modifier.semantics { testTag = "list_skill_list" },
                    // 对齐 Flutter ListView padding 16 + item bottom 6。
                    contentPadding = PaddingValues(Tokens.Spacing.Lg),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    items(uiState.skills, key = { it.id }) { skill ->
                        SkillRow(
                            skill = skill,
                            scoreEntry = uiState.skillScores[skill.id.toLong()],
                            onClick = { navController.navigate("skill/${skill.id}") },
                        )
                    }
                }
            }
        }
    }

    if (embedded) {
        // 内嵌模式（图鉴 Hub Tab）：无 Scaffold/TopAppBar 外壳，直接渲染主体。
        Box(modifier = Modifier.fillMaxSize()) {
            content(PaddingValues(0.dp))
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(
                listState = listState,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(Tokens.Spacing.Md),
            )
        }
    } else {
        Scaffold(
            // USS 统一标识（§4.7）：与 Flutter SkillListPage ResponsiveScaffold key 同名。
            modifier = Modifier.semantics { testTag = "scaffold_skill_list" },
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            floatingActionButton = { BackToTopFab(listState = listState) },
            topBar = {
                // USS 统一标识（§4.7）：与 Flutter SkillListPage AppBar key 同名。
                HarmonyTopBar(
                    modifier = Modifier.semantics { testTag = "appbar_skill_list" },
                    title = { Text(stringResource(R.string.skill_list_title)) },
                    navigationIcon = {
                        IconButton(onClick = { navController.popBackStack() }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                        }
                    },
                    actions = {
                        // 右上角胶囊搜索框（对齐 Flutter SearchAppBarField，2026-08-22 复刻）。
                        OutlinedTextField(
                            modifier = Modifier
                                .semantics { testTag = "search_field_global" }
                                .padding(end = Tokens.Spacing.Sm)
                                .height(40.dp)
                                .width(190.dp),
                            value = uiState.searchQuery,
                            onValueChange = viewModel::setSearch,
                            placeholder = {
                                Text(stringResource(R.string.search_hint), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Search, contentDescription = stringResource(R.string.search), modifier = Modifier.size(18.dp))
                            },
                            trailingIcon = {
                                when {
                                    uiState.searchQuery.isNotEmpty() -> IconButton(onClick = viewModel::addTerm) {
                                        Icon(
                                            Icons.Default.Add,
                                            contentDescription = stringResource(R.string.tools_search_add_condition),
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                    uiState.terms.isNotEmpty() -> IconButton(onClick = viewModel::clearConditions) {
                                        Icon(
                                            Icons.Default.Close,
                                            contentDescription = stringResource(R.string.clear_filters),
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                    else -> IconButton(onClick = {}) {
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
                            keyboardActions = KeyboardActions(onSearch = { viewModel.addTerm() }),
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

/** 技能列表行 —— 2026-08-22 忠实复刻 Flutter _SkillListTile。 */
@Composable
private fun SkillRow(skill: Skill, scoreEntry: SkillScore? = null, onClick: () -> Unit) {
    // 对齐 Flutter HarmonyUtilityCard 技能行变体：白底 + 18dp 圆角 +
    // 1dp hairline 边框 + 0 elevation（无阴影）。
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val skillPinyin = SkillAssetMap.getPinyin(skill.name)
            SkillIcon(
                pinyin = skillPinyin,
                skillName = skill.name,
                type = skill.type,
                size = 52.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))

            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = skill.name,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    TypeIcon(type = skill.type, zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type, size = 14.dp)
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = categoryZh(skill.category),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                    // 机制标签（蓄力 / 迅捷 / 巧变 / 连击 / 打断）：2026-09-21 新增，
                    // 与 Web 技能列表角标同标签集（此前 Android 端完全没有机制角标）
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    SkillMechanicTags(skill = skill)
                }

                Row {
                    Text(
                        text = stringResource(R.string.skill_list_cost, skill.cost),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Md))
                    if (skill.power > 0) {
                        Text(
                            text = stringResource(R.string.skill_list_power, skill.power),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    } else {
                        // 无威力技能用「威力—」占位（对齐 Web）：与「威力140」同前缀同长度，
                        // 纵向扫视时数字列能对齐；原「无威力」三字会把这一列顶歪。
                        Text(
                            text = "${stringResource(R.string.skill_list_power_dash)}—",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                    if (skill.priority != 0) {
                        Spacer(Modifier.width(Tokens.Spacing.Md))
                        Text(
                            text = stringResource(R.string.skill_list_priority, skill.priority),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
                // 描述：详细档与图标档的实质差别（图标档只有名字与数值）
                if (skill.description.isNotBlank()) {
                    Text(
                        text = skill.description,
                        style = MaterialTheme.typography.labelSmall,
                        fontSize = 11.sp,
                        lineHeight = 15.sp,
                        color = LoyThemeColors.TextSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
            }

            // 评分分两层（2026-11-05 对齐 Web）：上层 = 全局评价（评分 / 合模，所有技能恒有）；
            // 下层 = 分支评价（应对失败/成功、明/暗，仅分支技能有）。语义有层次：先看整体强度，
            // 需要时再看分支差异——原来单列平铺 6 个标签，读不出哪两个是一组。
            val variants = scoreEntry?.variants
            val primaryChips = buildList {
                scoreEntry?.let {
                    add(stringResource(R.string.pet_detail_skill_score, it.score))
                    it.templateRatio?.let { ratio ->
                        add(
                            stringResource(
                                R.string.skill_score_template_ratio,
                                String.format(java.util.Locale.US, "%.2f", ratio),
                            ),
                        )
                    }
                }
            }
            val variantChips = buildList {
                variants?.counterFail?.let { add(stringResource(R.string.skill_score_counter_fail, it.score)) }
                variants?.counterSuccess?.let { add(stringResource(R.string.skill_score_counter_success, it.score)) }
                variants?.light?.let { add(stringResource(R.string.skill_score_light, it.score)) }
                variants?.dark?.let { add(stringResource(R.string.skill_score_dark, it.score)) }
            }
            if (primaryChips.isNotEmpty() || variantChips.isNotEmpty()) {
                Column(
                    horizontalAlignment = Alignment.End,
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.padding(end = Tokens.Spacing.Xs),
                ) {
                    if (primaryChips.isNotEmpty()) {
                        Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            primaryChips.forEachIndexed { index, label ->
                                SkillScoreChip(label = label, strong = index == 0)
                            }
                        }
                    }
                    if (variantChips.isNotEmpty()) {
                        Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            variantChips.forEach { label -> SkillScoreChip(label = label) }
                        }
                    }
                }
            }

            // 右侧 chevron（对齐 Flutter Icon chevron_right 20 tertiary）。
            Icon(
                Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/** 评分小标签（strong = 主评分，用主色描边拉开层次；对齐 Web `ScoreChip`）。 */
@Composable
private fun SkillScoreChip(label: String, strong: Boolean = false) {
    Text(
        text = label,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .border(
                width = 1.dp,
                color = if (strong) LoyThemeColors.Primary else LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = 5.dp, vertical = 1.dp),
        fontSize = 10.sp,
        fontWeight = FontWeight.Bold,
        color = if (strong) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
        maxLines = 1,
    )
}
