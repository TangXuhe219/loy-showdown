package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.AutoFixHigh
import androidx.compose.material.icons.filled.AutoStories
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.GridOn
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import androidx.compose.ui.res.stringResource
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.Skeleton
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.TypeLabel
import com.loyshowdown.core.ui.components.UtilityCard
import com.loyshowdown.core.ui.components.TraitIcon
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.SkillDetailOverlay
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.ToolsHubViewModel
import com.loyshowdown.feature.tools.viewmodel.ToolsSearchReturnState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.feature.tools.ui.components.PetAliasCalibrationRow
import com.loyshowdown.feature.tools.ui.components.PetAliasSuggestionChips
import com.loyshowdown.feature.tools.ui.components.categoryZh

/**
 * 工具 Hub —— Tab 2，忠实复刻 Flutter query_hub_page（2026-08-22）。
 *
 * 视觉对齐（逐像素复刻 Flutter）：
 * - AppBar 标题「工具」+ 右上角常驻胶囊搜索框（对齐 SearchAppBarField：
 *   白底 + divider 边框 + 18dp 搜索图标 + 清除按钮 + 提交即搜）
 * - 默认视图 = 2 列入口卡片（对齐 _QueryEntry）：
 *   HarmonyUtilityCard（16dp 圆角 + 右下中性阴影）+ 44×44 icon 容器
 *   （品牌色 12% 底 + 11dp 圆角 + 22dp 图标）+ 标题(16sp w600 黑89%)
 *   + 描述(12sp 黑40%，完整展示)；禁用项 40% 透明 + badge
 * - 搜索态 = 分区结果（精灵/技能/术语），保留原有跨表搜索
 *
 * ✅ L1-003 / L1-007 / L2-007
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ToolsHubScreen(
    navController: NavController,
    initialQuery: String = "",
) {
    val viewModel: ToolsHubViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 两个互斥网格各自的滚动状态（默认入口网格 / 搜索结果网格）
    val entriesGridState = rememberLazyGridState()
    val resultsGridState = rememberLazyGridState()

    // ── ADR-129 扩展批（2026-10-17）：工具页校准入口（建议 / 指认）──
    // 与图鉴页同件同文案：精灵分区零命中 → 建议 chips + 「找不到「X」？指认它是哪只精灵」；
    // 选靶复用既有全图鉴选择器 PetSelectSheet；结果一次性事件经 Snackbar 回执。
    var aliasPickerOpen by remember { mutableStateOf(false) }
    /** 技能详情浮窗（ADR-382：技能结果卡先看浮窗，再由浮窗进图鉴） */
    var detailSkill by remember { mutableStateOf<Skill?>(null) }
    /** 返回还原：滚动位只还原一次 */
    var scrollRestored by rememberSaveable { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }
    val context = LocalContext.current
    val aliasSubmitResult = uiState.aliasSubmitResult
    LaunchedEffect(aliasSubmitResult) {
        if (aliasSubmitResult != null) {
            snackbarHostState.showSnackbar(aliasSubmitMessage(context, aliasSubmitResult))
            viewModel.consumeAliasSubmitResult()
        }
    }

    // 带入初始搜索词（ShowdownHub 全局搜索提交 → push 本页，对齐 Flutter
    // QueryHubPage(initialQuery:) 预填搜索框并自动执行跨表搜索）。
    LaunchedEffect(Unit) {
        if (initialQuery.isNotBlank()) {
            viewModel.onInitialQuery(initialQuery)
        }
    }

    /** 跳详情前写返回快照（ADR-382：返回时还原条件与滚动位） */
    fun go(route: String) {
        ToolsSearchReturnState.save(
            terms = uiState.terms,
            loose = uiState.loose,
            scrollIndex = resultsGridState.firstVisibleItemIndex,
            scrollOffset = resultsGridState.firstVisibleItemScrollOffset,
        )
        navController.navigate(route)
    }

    // 返回还原：条件词由 VM 恢复，这里只把结果网格滚回原位（一次性）
    LaunchedEffect(uiState.terms) {
        if (!scrollRestored) {
            val snap = ToolsSearchReturnState.peek()
            if (snap != null && snap.terms == uiState.terms) {
                scrollRestored = true
                if (snap.scrollIndex > 0 || snap.scrollOffset > 0) {
                    resultsGridState.scrollToItem(snap.scrollIndex, snap.scrollOffset)
                }
                ToolsSearchReturnState.clear()
            }
        }
    }

    // 对齐 Flutter _buildEntries（图标与文案一致）。
    val entries = listOf(
        ToolsEntryData(Icons.Filled.Pets, stringResource(R.string.tools_pet_dex), stringResource(R.string.tools_pet_dex_desc), "pets"),
        ToolsEntryData(Icons.Filled.AutoFixHigh, stringResource(R.string.tools_skill_dex), stringResource(R.string.tools_skill_dex_desc), "skills"),
        ToolsEntryData(Icons.Filled.Calculate, stringResource(R.string.tools_calculator), stringResource(R.string.tools_calculator_desc), "damage"),
        ToolsEntryData(Icons.Filled.Speed, stringResource(R.string.tools_speed_ranking), stringResource(R.string.tools_speed_ranking_desc), "speed_ranking"),
        ToolsEntryData(Icons.Filled.GridOn, stringResource(R.string.tools_type_chart), stringResource(R.string.tools_type_chart_desc), "type_chart"),
        ToolsEntryData(Icons.Filled.SwapVert, stringResource(R.string.tools_transmission), stringResource(R.string.tools_transmission_desc), "transmission"),
        ToolsEntryData(Icons.Filled.AutoStories, stringResource(R.string.tools_terms), stringResource(R.string.tools_terms_desc), "terms"),
        ToolsEntryData(Icons.Filled.BarChart, stringResource(R.string.tools_data), stringResource(R.string.tools_data_desc), "data_hub"),
        // 通用 AI 助手（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）
        ToolsEntryData(Icons.Filled.AutoAwesome, stringResource(R.string.tools_ai_assistant), stringResource(R.string.tools_ai_assistant_desc), "ai_assistant"),
        // 特性评级（2026-10-27 · ADR-201 D3「一功能一入口」）：独立页 route=trait_rating。
        // 不再深链 DataHub 子 Tab（那会让页面归属错、且白跑 analytics 请求）。
        // 战斗助手入口已移除——与首页悬浮助手/左右互搏功能重复。
        ToolsEntryData(Icons.Filled.EmojiEvents, stringResource(R.string.trait_rating_page_title), stringResource(R.string.trait_rating_entry_desc), "trait_rating"),
        // ADR-295：精灵盒子（账号级全量收藏；采集运行中自动累积）
        ToolsEntryData(Icons.Filled.Inventory2, stringResource(R.string.tools_pet_box), stringResource(R.string.tools_pet_box_desc), "pet_box"),
    )

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_tools_hub" },
        // 指认结果回执（升级 / 待他人指认 / 逐项失败原因，文案与图鉴页同源）
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab；按当前网格选择滚动源）
        floatingActionButton = {
            if (uiState.terms.isEmpty()) {
                BackToTopFab(gridState = entriesGridState)
            } else {
                BackToTopFab(gridState = resultsGridState)
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 页头：masthead 标题 + 全宽搜索（2026-10-27 · ADR-201 D1 对齐 Web
            //    ToolsHubPage：标题 24sp、页 padding 20、搜索独占一行 40dp/12 圆角）──
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Xl, vertical = Tokens.Spacing.Lg),
            ) {
                Text(
                    text = stringResource(R.string.tools_title),
                    style = androidx.compose.material3.MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    LoyTextField(
                        value = uiState.queryInput,
                        onValueChange = viewModel::onQueryInput,
                        modifier = Modifier
                            .weight(1f)
                            .semantics { testTag = "search_field_global" },
                        placeholder = stringResource(R.string.search_hint),
                        singleLine = true,
                        leadingIcon = {
                            Icon(Icons.Default.Search, contentDescription = stringResource(R.string.search), modifier = Modifier.size(18.dp))
                        },
                        trailingIcon = {
                            if (uiState.queryInput.isNotEmpty()) {
                                IconButton(onClick = { viewModel.onQueryInput("") }) {
                                    Icon(
                                        Icons.Default.Clear,
                                        contentDescription = stringResource(R.string.clear_search),
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                        },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { viewModel.onSearchSubmit() }),
                    )
                    // 首条「搜索」、之后「添加条件」（ADR-382：显式加条件）
                    Button(
                        onClick = viewModel::onSearchSubmit,
                        enabled = uiState.queryInput.isNotBlank(),
                        modifier = Modifier.semantics { testTag = "search_submit" },
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                    ) {
                        Text(
                            text = stringResource(
                                if (uiState.terms.isEmpty()) R.string.search else R.string.tools_search_add_condition,
                            ),
                            fontSize = Tokens.Text.BodySecondarySize,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                // 已选条件行：逐条可移除，≥2 条给「清除全部」
                if (uiState.terms.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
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
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) {
                if (uiState.terms.isEmpty()) {
                // ── 默认视图：2 列入口卡片（对齐 Flutter _buildEntryList） ──
                LazyVerticalGrid(
                    state = entriesGridState,
                    columns = GridCells.Adaptive(minSize = 160.dp),
                    // B25 · ADR-238：页面沟槽统一 Lg(16)（原默认视图 Xl(20) 与搜索态 Lg(16) 双写）
                    contentPadding = PaddingValues(Tokens.Spacing.Lg),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(entries.size) { index ->
                        val entry = entries[index]
                        ToolsEntryCard(
                            data = entry,
                            onClick = { entry.route?.let { navController.navigate(it) } },
                        )
                    }
                }
            } else {
                // ── 搜索态：跨表结果分区（精灵 / 技能 / 术语） ──
                when {
                    // 加载态：结果卡片骨架屏网格（对齐 Flutter _buildSkeletonGrid 6 卡）。
                    uiState.isSearching -> SearchSkeletonGrid()

                    uiState.error != null -> EmptyState(
                        icon = Icons.Outlined.ErrorOutline,
                        title = stringResource(R.string.search_failed),
                        subtitle = uiState.error ?: stringResource(R.string.search_failed_subtitle),
                        actionLabel = stringResource(R.string.retry),
                        onAction = viewModel::onRetry,
                    )

                    uiState.results.isEmpty -> EmptyState(
                        icon = Icons.Filled.SearchOff,
                        title = stringResource(R.string.tools_no_result),
                        subtitle = stringResource(R.string.tools_no_result_hint),
                        // ADR-129 扩展批：三分区全空 → 同一套校准入口（文案沿用工具页空态，
                        // 仅追加指认 CTA + 建议 chips，视觉与接入前一致）
                        actionLabel = stringResource(R.string.pet_list_alias_claim_cta, uiState.terms.lastOrNull() ?: ""),
                        onAction = { aliasPickerOpen = true },
                        extraContent = {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                if (uiState.terms.size > 1 && !uiState.loose) {
                                    TextButton(
                                        onClick = { viewModel.setLoose(true) },
                                        modifier = Modifier.semantics { testTag = "search_loosen" },
                                    ) {
                                        Text(
                                            text = stringResource(R.string.tools_search_loosen),
                                            fontSize = Tokens.Text.CaptionSize,
                                            fontWeight = FontWeight.SemiBold,
                                            color = LoyThemeColors.Primary,
                                        )
                                    }
                                }
                                if (uiState.aliasSuggestions.isNotEmpty()) {
                                    PetAliasSuggestionChips(
                                        suggestions = uiState.aliasSuggestions,
                                        onPickSuggestion = viewModel::onAliasSuggestionPicked,
                                    )
                                }
                            }
                        },
                    )

                    // 结果网格：自适应列数（B25 · ADR-238：min 卡宽统一 160dp，与默认入口网格
                    // 同档〔B5 工具网格拍板档〕，原 180 双写易漂移）；分区标题横跨整行。
                    else -> LazyVerticalGrid(
                        state = resultsGridState,
                        columns = GridCells.Adaptive(minSize = 160.dp),
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Lg),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        if (uiState.loose) {
                            item(span = { GridItemSpan(maxLineSpan) }) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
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
                        }
                        if (uiState.results.isEmpty && uiState.terms.isNotEmpty()) {
                            // ADR-430：仅**全部分区零命中**才显示指认校准行。
                            // 旧口径「精灵分区零命中即可」会在技能/特性已命中时仍显示
                            // 「找不到X？指认它是哪只精灵」，把部分命中误报成整次搜索失败。
                            item(span = { GridItemSpan(maxLineSpan) }) {
                                PetAliasCalibrationRow(
                                    query = uiState.terms.joinToString(" "),
                                    suggestions = uiState.aliasSuggestions,
                                    onPickSuggestion = viewModel::onAliasSuggestionPicked,
                                    onClaimClick = { aliasPickerOpen = true },
                                )
                            }
                        }
                        if (uiState.results.pets.isNotEmpty()) {
                            item(span = { GridItemSpan(maxLineSpan) }) {
                                SectionTitle(stringResource(R.string.tools_search_result_pets, uiState.results.pets.size))
                            }
                            items(uiState.results.pets.size) { idx ->
                                val pet = uiState.results.pets[idx]
                                SearchResultRow(
                                    typeLabel = stringResource(R.string.tools_search_type_pet),
                                    title = pet.petName,
                                    description = "#${pet.pokedexNo} · ${pet.formName}",
                                    onClick = { go("pets/${pet.id}") },
                                    leading = {
                                        PetSpriteImage(
                                            pinyin = pet.spritePinyin,
                                            petName = pet.petName,
                                            type = pet.primaryType,
                                            size = 48.dp,
                                        )
                                    },
                                    typeIndicator = { PetTypeIndicator(pet) },
                                )
                            }
                        }
                        if (uiState.results.skills.isNotEmpty()) {
                            item(span = { GridItemSpan(maxLineSpan) }) {
                                SectionTitle(stringResource(R.string.tools_search_result_skills, uiState.results.skills.size))
                            }
                            items(uiState.results.skills.size) { idx ->
                                val skill = uiState.results.skills[idx]
                                SearchResultRow(
                                    typeLabel = stringResource(R.string.tools_search_type_skill),
                                    title = skill.name,
                                    description = stringResource(R.string.skill_category_format, categoryZh(skill.category)) + " · " + stringResource(R.string.skill_list_power, skill.power) + " · " + stringResource(R.string.skill_list_cost, skill.cost),
                                    onClick = { detailSkill = skill },
                                    leading = {
                                        SkillIcon(
                                            pinyin = SkillAssetMap.getPinyin(skill.name),
                                            skillName = skill.name,
                                            type = skill.type,
                                            size = 48.dp,
                                        )
                                    },
                                    typeIndicator = { SkillTypeIndicator(skill) },
                                )
                            }
                        }
                        if (uiState.results.traits.isNotEmpty()) {
                            item(span = { GridItemSpan(maxLineSpan) }) {
                                SectionTitle(stringResource(R.string.tools_search_result_traits, uiState.results.traits.size))
                            }
                            items(uiState.results.traits.size) { idx ->
                                val hit = uiState.results.traits[idx]
                                SearchResultRow(
                                    typeLabel = stringResource(R.string.tools_search_type_trait),
                                    title = hit.traitName,
                                    description = hit.traitDescription.ifBlank { hit.pet.petName },
                                    onClick = { go("pets/${hit.pet.id}") },
                                    leading = {
                                        Box {
                                            TraitIcon(
                                                traitName = hit.traitName,
                                                size = 48.dp,
                                            )
                                            TraitOwnersBadge(
                                                owners = hit.owners,
                                                modifier = Modifier.align(Alignment.BottomEnd),
                                            )
                                        }
                                    },
                                    typeIndicator = { PetTypeIndicator(hit.pet) },
                                )
                            }
                        }
                        if (uiState.results.terms.isNotEmpty()) {
                            item(span = { GridItemSpan(maxLineSpan) }) {
                                SectionTitle(stringResource(R.string.tools_search_result_terms, uiState.results.terms.size))
                            }
                            items(uiState.results.terms.size) { idx ->
                                val term = uiState.results.terms[idx]
                                SearchResultRow(
                                    typeLabel = stringResource(R.string.tools_search_type_term),
                                    title = term.term,
                                    description = term.category,
                                    onClick = { go("terms/${term.uid}") },
                                )
                            }
                        }
                    }
                }
            }
        }
        }
    }

    // ── 技能详情浮窗（ADR-382：先看浮窗，再由「查看技能图鉴」进详情页）──
    detailSkill?.let { skill ->
        Popup(
            alignment = Alignment.TopCenter,
            properties = PopupProperties(focusable = false),
        ) {
            SkillDetailOverlay(
                skill = skill,
                onClose = { detailSkill = null },
                fetchSkillEffects = viewModel::fetchSkillEffects,
                onOpenDex = {
                    detailSkill = null
                    go("skill/${skill.id}")
                },
                openDexLabel = stringResource(R.string.skill_detail_open_dex),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            )
        }
    }

    // ── 指认选靶弹层（ADR-129 D5：复用既有全图鉴选择器，与图鉴页同件同用法）──
    // 选中形态 → 提交指认（alias = 当前已提交搜索词，靶 = 选中形态的 petName/formName）。
    if (aliasPickerOpen) {
        PetSelectSheet(
            pets = uiState.allPets,
            onDismiss = { aliasPickerOpen = false },
            title = stringResource(R.string.pet_list_alias_claim_pick_title),
            onSelect = { formUid ->
                val target = uiState.allPets.firstOrNull { it.id == formUid }
                aliasPickerOpen = false
                if (target != null) {
                    viewModel.submitAlias(petName = target.petName, formName = target.formName)
                }
            },
        )
    }
}

/** 工具入口卡片数据（对齐 Flutter _QueryEntryData：icon/title/description/onTap/badge）。 */
private data class ToolsEntryData(
    val icon: ImageVector,
    val title: String,
    val desc: String,
    val route: String?,
    val badge: String? = null,
)

/** 工具入口卡片（对齐 Flutter _QueryEntry：44dp icon 容器 + 标题 + 描述）。
 *
 * 高度策略：`heightIn(min = 112.dp)` 保证同一行卡片高度对齐至最高者（B25 · ADR-238：原注释写 148 与代码 112 漂移，已按实现修正）。
 * LazyVerticalGrid 中每个 cell 独立测量，不设最小高度会导致同行卡片参差不齐。
 * 描述限 2 行 + Ellipsis 截断，与 min 高度配合确保视觉整齐。
 */
@Composable
private fun ToolsEntryCard(
    data: ToolsEntryData,
    onClick: () -> Unit,
) {
    val enabled = data.route != null
    // 卡片壳统一走共享 UtilityCard（令牌化阴影/圆角/按压缩放/禁用态，2026-08-31 对齐检查表 U4）。
    UtilityCard(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 112.dp),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            horizontalAlignment = Alignment.Start,
        ) {
            // icon 容器：44×44 + 11dp 圆角 + 品牌色 12% 底 + 22dp 图标。
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Ico))
                    .background(LoyThemeColors.PrimarySoft),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    data.icon,
                    contentDescription = null,
                    modifier = Modifier.size(22.dp),
                    tint = LoyThemeColors.Primary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 标题 + badge（同行）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = data.title,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.W600,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                data.badge?.let {
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    ToolsBadge(label = it)
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            // 描述限 2 行截断，配合 heightIn(min) 保持同行等高。
            Text(
                text = data.desc,
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** 小徽标（对齐 Flutter _Badge：黑40% 12% 底 + 黑60% 文字 + 6dp 圆角）。 */
@Composable
private fun ToolsBadge(label: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.TextTertiary.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.W600,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
            color = LoyThemeColors.TextSecondary,
        )
    }
}

/**
 * 搜索加载骨架屏：6 卡网格（对齐 Flutter _buildSkeletonGrid）。
 *
 * 卡片结构与真实搜索结果卡一致：顶行「标签 + 标题」+ 底行「左图（含属性标注）+ 右描述」，
 * 网格列数自适应（B25 · ADR-238：min 卡宽统一 160dp，与结果网格同档），同布局避免加载闪现转圈。
 */
@Composable
private fun SearchSkeletonGrid() {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 160.dp),
        contentPadding = PaddingValues(Tokens.Spacing.Lg),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        modifier = Modifier.fillMaxSize(),
    ) {
        items(6) {
            Surface(
                shape = RoundedCornerShape(Tokens.Radius.Md),
                color = MaterialTheme.colorScheme.surface,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
                    // 顶行骨架：类型标签 + 标题。
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Skeleton(width = 36.dp, height = 14.dp)
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Skeleton(height = 12.dp, modifier = Modifier.weight(1f))
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Micro))
                    // 底行骨架：左图（含属性标注）+ 右描述。
                    Row(verticalAlignment = Alignment.Top) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.width(48.dp),
                        ) {
                            Skeleton(width = 48.dp, height = 48.dp)
                            Spacer(Modifier.height(Tokens.Spacing.Micro))
                            Skeleton(width = 40.dp, height = 10.dp)
                        }
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Column {
                            Skeleton(width = 80.dp, height = 10.dp)
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            Skeleton(width = 60.dp, height = 10.dp)
                        }
                    }
                }
            }
        }
    }
}

/**
 * 搜索结果卡片（对齐 Flutter SearchResultCard：左上类型标签 + 左图右文 + 图下属性标注）。
 *
 * 2026-08-31 对齐检查表 U1：原实现仅「36dp 圆角块 + 标题首字母占位」，缺精灵图/技能图标、
 * 类型标签、属性标注与多行描述；现按 Flutter 布局补全：
 * - 顶行：类型标签（精灵/技能/术语）+ 标题（1 行省略）
 * - 底行：左列 = 48×48 图片 + 图下属性标注；右侧 = 描述（最多 3 行）
 * - 术语无图片：仅类型标签 + 标题 + 描述
 */
@Composable
private fun SearchResultRow(
    typeLabel: String,
    title: String,
    description: String,
    onClick: () -> Unit,
    leading: (@Composable () -> Unit)? = null,
    typeIndicator: (@Composable () -> Unit)? = null,
) {
    Card(
        elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
        shape = RoundedCornerShape(Tokens.Radius.Md),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            // B25 · ADR-238：移除自带横向沟槽（与网格 contentPadding Lg 叠三层；纵向 Xs 保留作行距）
            .padding(vertical = Tokens.Spacing.Xs)
            .clickable(onClick = onClick)
            .semantics(mergeDescendants = false) {},
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Md),
        ) {
            // 顶行：类型标签 + 标题（对齐 Flutter _TypeLabel + title）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeLabel(label = typeLabel)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.W600,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Micro))
            // 底行：左列（图片 + 图下属性标注）+ 右列描述（最多 3 行）。
            Row(verticalAlignment = Alignment.Top) {
                leading?.let {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        it()
                        Spacer(Modifier.height(Tokens.Spacing.Micro))
                        typeIndicator?.invoke()
                    }
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = description,
                    style = MaterialTheme.typography.labelSmall,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/** 类型标签已抽取为 core 公共组件 [com.loyshowdown.core.ui.components.TypeLabel]（2026-09-14 去重复实现）。 */

/** 精灵属性标注：TypeIcon + 属性中文名（横向排列，对齐 Flutter _CompactTypeLabel）。 */
@Composable
private fun PetTypeIndicator(pet: PetForm) {
    val types = listOfNotNull(pet.primaryType, pet.secondaryType)
    if (types.isEmpty()) return
    Row(verticalAlignment = Alignment.CenterVertically) {
        types.forEachIndexed { index, type ->
            if (index > 0) Spacer(Modifier.width(Tokens.Spacing.Micro))
            TypeIcon(
                type = type,
                zhName = Tokens.Type.zhNames[type] ?: type,
                size = 10.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = Tokens.Type.zhNames[type] ?: type,
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.W500,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

/** 技能属性标注：TypeIcon + 属性中文名 + 技能分类（对齐 Flutter _SkillTypeIndicator：🔥火 · 物攻）。 */
@Composable
private fun SkillTypeIndicator(skill: Skill) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        TypeIcon(
            type = skill.type,
            zhName = Tokens.Type.zhNames[skill.type] ?: skill.type,
            size = 10.dp,
        )
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        Text(
            text = Tokens.Type.zhNames[skill.type] ?: skill.type,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.W500,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Micro))
        Text(
            text = categoryZh(skill.category),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.W500,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 特性携带者头像叠放（ADR-382）：最多 3 个 + `+N`，贴右下方（与 Web 同口径）。
 * 无头像的携带者不占位。
 */
@Composable
private fun TraitOwnersBadge(
    owners: List<PetForm>,
    modifier: Modifier = Modifier,
) {
    if (owners.isEmpty()) return
    Box(modifier = modifier) {
        Row {
            owners.take(3).forEachIndexed { index, pet ->
                Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.5.dp, MaterialTheme.colorScheme.surface),
                    modifier = Modifier
                        .offset(x = (-6 * index).dp)
                        .size(18.dp),
                ) {
                    PetSpriteImage(
                        pinyin = pet.spritePinyin,
                        petName = pet.petName,
                        type = pet.primaryType,
                        size = 18.dp,
                    )
                }
            }
        }
        if (owners.size > 3) {
            Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.5.dp, MaterialTheme.colorScheme.surface),
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .offset(x = (-6 * 3).dp)
                    .size(18.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(
                        text = "+${owners.size - 3}",
                        fontSize = 8.sp,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }
        }
    }
}
