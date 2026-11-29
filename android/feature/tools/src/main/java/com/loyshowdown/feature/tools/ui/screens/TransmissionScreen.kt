package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.HelpOutline
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.feature.tools.R
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillLearnMethod
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.R as CoreUiR
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkillFilterBar
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.SkillPoolCard
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TransmissionResultTable
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.TransmissionViewModel
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 传动模拟页面。
 *
 * 用户选择精灵（可选）和4个技能后，自动展示前5个自然回合的技能位置变化。
 * 传动值从技能自身数据读取（Skill.transmission），无需手动输入。
 *
 * 视觉复刻（2026-08-22，对齐 Flutter transmission_page）：
 * - 卡片统一 HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 0x1A000000 + 0 elevation）
 * - 分区标题：icon 18dp 品牌色 + 粗体标题（对齐 Flutter）
 * - 精灵选择器：品牌色标题行 + 虚线内框（搜索图标 + 提示文字 / 立绘 + 名称 + 属性 + 清除）
 * - 技能槽位：品牌色边框高亮传动技能、底部「传动X/无传动」标签栏（对齐 Flutter _buildFilledSlot）；
 *   4 槽长按拖拽排序（2026-09-16 接线，对齐 Flutter ReorderableListView）+ 已填充槽 × 清除
 * - 传动值摘要行 + 位置变化表格（icon 标题行 + 稳定提示右对齐）
 * - 顶栏新增「传动机制说明」帮助按钮（对齐 Flutter AppBar actions）
 *
 * ✅ 符合 L1-006（数据驱动 LazyColumn）、L1-007（令牌化）
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TransmissionScreen(
    navController: NavController,
    // 深链形态标识（2026-09-14 新增）：从技能描述内「传动」名词弹窗跳转时携带，
    // 进入即预选该形态。统一传 form_uid；VM 侧对 packetFormId 数值做兜底匹配。
    // 无参进入（如从工具 Hub 打开）时为 null，行为与改造前一致。
    form: String? = null,
    // 来源页稳定 key（2026-09-14 新增）：单参透传，与 Web `?from=` 单参语义一致；
    // 仅用于右下角「返回{页面名}」浮球的文案，返回动作统一 popBackStack()。
    from: String? = null,
    // 修复（2026-08-20）：TransmissionViewModel 为 @HiltViewModel + @Inject
    // 构造器（无无参构造器），必须用 hiltViewModel() 走 Hilt 工厂注入；
    // 原 viewModel() 会找无参构造器 → NoSuchMethodException 崩溃
    // （被 USS 自动采集连续导航触发暴露）。
    viewModel: TransmissionViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    var showPetPicker by remember { mutableStateOf(false) }
    var editingSlotIndex by remember { mutableIntStateOf(-1) }
    var skillSearchQuery by remember { mutableStateOf("") }
    var showPrincipleDialog by remember { mutableStateOf(false) }

    // 来源页中文名（未命中 / 无 from → null，不显示返回浮球）。
    val sourcePageName = TransmissionSourcePages.zhName(from)

    // 深链预选（2026-09-14）：仅当 `?form=` 传入且精灵列表已加载完成时执行一次。
    // - 以 uiState.isLoading 为键：加载中直接返回，加载完成后协程重跑并完成预选；
    // - 用 VM 中的 selectedPet 作幂等守卫：VM 绑定 NavBackStackEntry（跨配置变更存活），
    //   旋转屏幕 / 重组后若已选中则不重复预选，避免清空用户已选的 4 个技能槽。
    LaunchedEffect(form, uiState.isLoading) {
        if (form.isNullOrBlank() || uiState.isLoading) return@LaunchedEffect
        val current = viewModel.uiState.value
        if (current.selectedPet == null && current.allPets.isNotEmpty()) {
            viewModel.selectPetById(form)
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_transmission" },
        // 右下角浮球区：从上到下依次为「返回来源页」浮球（仅带 ?from= 进入时显示）+ 回到顶部。
        // 二者同锚右下角，用 Column 垂直堆叠避免重合（BackToTopFab 隐藏时不发射内容，不占位）。
        floatingActionButton = {
            Column(
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                if (sourcePageName != null) {
                    BackToSourceFab(
                        pageName = sourcePageName,
                        onClick = { navController.popBackStack() },
                    )
                }
                BackToTopFab(listState = listState)
            }
        },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_transmission" },
                title = { Text("传动模拟") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                // 传动机制说明入口（对齐 Flutter AppBar actions IconButton help_outline）。
                actions = {
                    IconButton(onClick = { showPrincipleDialog = true }) {
                        Icon(
                            Icons.Default.HelpOutline,
                            contentDescription = stringResource(R.string.transmission_mechanism_help),
                            tint = LoyThemeColors.TextSecondary,
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        if (uiState.isLoading) {
            SkeletonListRows(modifier = Modifier.fillMaxSize().padding(padding))
        } else if (uiState.error != null) {
            Box(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                Text("加载失败: ${uiState.error}", color = LoyThemeColors.Error)
            }
        } else {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(Tokens.Spacing.Md),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                // ── 精灵选择器 ──
                item {
                    PetSelectorCard(
                        selectedPet = uiState.selectedPet,
                        onClick = { showPetPicker = true },
                        onClear = { viewModel.clearPetSelection() },
                    )
                }

                // ── 技能选择卡片（标题 + 4个技能槽位 + 传动摘要）──
                item {
                    SkillSlotsCard(
                        skills = uiState.selectedSkills,
                        onSlotClick = { index -> editingSlotIndex = index },
                        onSwap = { from, to -> viewModel.swapSkills(from, to) },
                        onClear = viewModel::clearSkill,
                    )
                }

                // ── 传动结果表格 ──
                if (uiState.result != null) {
                    item {
                        TransmissionResultTable(result = uiState.result!!)
                    }
                }
            }

            // ── 精灵选择弹窗（复用公共 PetSelectSheet，对齐 DamageCalc 等页面）──
            if (showPetPicker) {
                PetSelectSheet(
                    pets = uiState.allPets,
                    onSelect = { id ->
                        viewModel.selectPetById(id)
                        showPetPicker = false
                    },
                    onDismiss = { showPetPicker = false },
                )
            }

            // ── 技能选择弹窗 ──
            if (editingSlotIndex >= 0) {
                SkillPickerDialog(
                    skills = if (uiState.selectedPet != null) uiState.petSkillPool else uiState.allSkills,
                    selectedSkills = uiState.selectedSkills.filterNotNull(),
                    searchQuery = skillSearchQuery,
                    onSearchQueryChange = { skillSearchQuery = it },
                    onSelect = { skill ->
                        viewModel.setSkill(editingSlotIndex, skill)
                        editingSlotIndex = -1
                        skillSearchQuery = ""
                    },
                    onDismiss = {
                        editingSlotIndex = -1
                        skillSearchQuery = ""
                    },
                )
            }

            // ── 传动机制说明弹窗（对齐 Flutter _showPrincipleDialog）──
            if (showPrincipleDialog) {
                TransmissionPrincipleDialog(onDismiss = { showPrincipleDialog = false })
            }
        }
    }
}

/**
 * 「返回{页面名}」浮球（2026-09-14 新增）。
 *
 * 仅当从技能描述内「传动」名词弹窗带 `?from=` 跳转进入时显示，点击原路返回来源页。
 * 视觉对齐 Web `TransmissionPage.tsx` 的 `trans_back_fab`：品牌色胶囊（高 56、全圆角）、
 * 左侧返回箭头 + 单行省略页名，宽度自适应但不超过 240dp。
 *
 * 实际实现效果：
 * - 文案 = `返回` + 来源页中文名（来源页 key 经 [TransmissionSourcePages.zhName] 解析）；
 * - 无来源页（`from` 为空 / 未命中映射）时调用方不渲染本组件，因此不会出现「返回 null」；
 * - 与「回到顶部」浮球同处 `Scaffold` 的 FAB 插槽，由外层 `Column` 垂直堆叠。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（复用浮球范式）、L2-014（行为注释）
 */
@Composable
private fun BackToSourceFab(
    pageName: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Full),
        color = LoyThemeColors.Primary,
        contentColor = MaterialTheme.colorScheme.onPrimary, // B25 · ADR-238：语义色替代 Color.White
        // B25 · ADR-238：原令牌算术 MdBlur/2 → 具名常量（4dp，视觉不变）
        shadowElevation = BACK_FAB_ELEVATION,
        modifier = Modifier
            .semantics { testTag = "trans_back_fab" }
            .widthIn(max = BACK_FAB_MAX_WIDTH)
            .height(56.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
        ) {
            Icon(
                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                contentDescription = null,
                modifier = Modifier.size(20.dp),
            )
            Text(
                text = stringResource(R.string.transmission_back_fmt, pageName),
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// ── 精灵选择器卡片 ──

@Composable
private fun PetSelectorCard(
    selectedPet: PetForm?,
    onClick: () -> Unit,
    onClear: () -> Unit,
) {
    // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter Card）。
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 分区标题：icon 18dp 品牌色 + 粗体（对齐 Flutter「选择精灵（可选）」标题行）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Default.Pets,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.transmission_select_pet_optional),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 内框：边框 + 选中时品牌色淡底（对齐 Flutter GestureDetector + BoxDecoration）。
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(
                        if (selectedPet != null) LoyThemeColors.Primary.copy(alpha = 0.04f)
                        else Color.Transparent,
                    )
                    .border(
                        width = 1.dp,
                        color = LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    )
                    .clickable(onClick = onClick)
                    .padding(Tokens.Spacing.Sm),
            ) {
                if (selectedPet != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        // 精灵立绘（对齐 Flutter _buildSelectedPetInfo SizedBox 48）。
                        val pinyin = selectedPet.spritePinyin
                        PetSpriteImage(
                            pinyin = pinyin,
                            petName = selectedPet.petName,
                            type = selectedPet.primaryType,
                            size = 48.dp,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = stringResource(R.string.transmission_pet_with_no, selectedPet.petName, selectedPet.pokedexNo),
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Chip))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TypeIcon(type = selectedPet.primaryType, zhName = Tokens.Type.zhNames[selectedPet.primaryType.lowercase()] ?: selectedPet.primaryType, size = 14.dp)
                                selectedPet.secondaryType?.let {
                                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                                    TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 14.dp)
                                }
                            }
                        }
                        // 清除按钮（B25 · ADR-238：命中区扩到 32dp，原 22dp 视觉即命中区；视觉不变）。
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(Tokens.Radius.Full))
                                .clickable(onClick = onClear),
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(22.dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                                    .background(LoyThemeColors.TextTertiary.copy(alpha = 0.25f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    Icons.Default.Close,
                                    contentDescription = stringResource(R.string.transmission_clear),
                                    tint = MaterialTheme.colorScheme.onPrimary,
                                    modifier = Modifier.size(14.dp),
                                )
                            }
                        }
                    }
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Default.Search,
                            contentDescription = null,
                            tint = LoyThemeColors.Primary,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(
                            text = stringResource(R.string.transmission_pick_pet_hint),
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
            }
        }
    }
}

// ── 技能选择卡片（标题 + 槽位 + 传动摘要）──

@Composable
private fun SkillSlotsCard(
    skills: List<Skill?>,
    onSlotClick: (Int) -> Unit,
    onSwap: (Int, Int) -> Unit,
    onClear: (Int) -> Unit,
) {
    // HarmonyUtilityCard 模式（对齐 Flutter _buildSkillSlots Card）。
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 分区标题：icon 18dp 品牌色 + 粗体（对齐 Flutter「技能选择」标题行）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Default.SwapVert,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.transmission_skill_select_hint),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            SkillSlotsRow(
                skills = skills,
                onSlotClick = onSlotClick,
                onSwap = onSwap,
                onClear = onClear,
            )
            // 传动值摘要（对齐 Flutter _buildTransmissionSummary）。
            if (skills.any { it != null }) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                TransmissionSummary(skills = skills.filterNotNull())
            }
        }
    }
}

/** 传动值摘要行（对齐 Flutter _buildTransmissionSummary）。 */
@Composable
private fun TransmissionSummary(skills: List<Skill>) {
    val hasTransmission = skills.any { it.transmission > 0 }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(
                if (hasTransmission) LoyThemeColors.Primary.copy(alpha = 0.06f)
                else LoyThemeColors.TextTertiary.copy(alpha = 0.04f),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = if (hasTransmission) Icons.Default.SwapVert else Icons.Default.Info,
            contentDescription = null,
            tint = if (hasTransmission) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            modifier = Modifier.size(14.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = if (hasTransmission) {
                "当前组合含传动技能，选择4个技能后自动模拟"
            } else {
                "当前技能均无传动值，位置不会变化"
            },
            fontSize = Tokens.Text.CaptionSize,
            color = if (hasTransmission) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            modifier = Modifier.weight(1f),
        )
    }
}

// ── 4个技能槽位行 ──

/**
 * 4 个技能槽位行（长按拖拽排序，对齐 Flutter transmission_page 的 ReorderableListView）。
 *
 * 实际实现效果（2026-09-16 接线，此前 onSwap 参数层层透传断链不可达）：
 * - 长按任意槽位进入拖拽，卡片抬升（阴影 + 轻微放大，对齐 Flutter proxyDecorator elevation）；
 * - 拖过相邻槽位半宽即触发一次交换（VM swapSkills），偏移量按「槽宽 + 间距」回折，
 *   连续拖动可跨多格；松手/取消复位；
 * - 点击已填充槽位右上角 × 清除该槽（对齐 Flutter 已填充槽 Stack 右上角关闭按钮）。
 */
@Composable
private fun SkillSlotsRow(
    skills: List<Skill?>,
    onSlotClick: (Int) -> Unit,
    onSwap: (Int, Int) -> Unit,
    onClear: (Int) -> Unit,
) {
    // 拖拽状态收在本行内（4 槽共享一个手势会话）。
    var draggingIndex by remember { mutableStateOf<Int?>(null) }
    var dragOffsetX by remember { mutableFloatStateOf(0f) }
    // 槽位像素宽（4 槽等宽 weight(1f)，实测任一即可）与槽间距。
    var slotWidthPx by remember { mutableFloatStateOf(0f) }
    val spacingPx = with(LocalDensity.current) { Tokens.Spacing.Sm.toPx() }

    /** 累计横向位移；越过相邻槽半宽触发一次交换并回折偏移（连续拖动可跨多格）。 */
    fun accumulateDrag(deltaX: Float) {
        val current = draggingIndex ?: return
        if (slotWidthPx <= 0f) return
        val next = dragOffsetX + deltaX
        when {
            next > slotWidthPx / 2 && current < 3 -> {
                onSwap(current, current + 1)
                draggingIndex = current + 1
                dragOffsetX = next - slotWidthPx - spacingPx
            }
            next < -slotWidthPx / 2 && current > 0 -> {
                onSwap(current, current - 1)
                draggingIndex = current - 1
                dragOffsetX = next + slotWidthPx + spacingPx
            }
            else -> dragOffsetX = next
        }
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        modifier = Modifier.fillMaxWidth(),
    ) {
        for (i in 0..3) {
            SkillSlotCard(
                index = i,
                skill = skills.getOrNull(i),
                isDragging = draggingIndex == i,
                dragOffsetX = if (draggingIndex == i) dragOffsetX else 0f,
                onDragStart = {
                    draggingIndex = i
                    dragOffsetX = 0f
                },
                onDrag = { accumulateDrag(it) },
                onDragEnd = {
                    draggingIndex = null
                    dragOffsetX = 0f
                },
                onClick = { onSlotClick(i) },
                onClear = { onClear(i) },
                onWidthChanged = { slotWidthPx = it },
                // USS 统一标识（§4.7）：与 Flutter transmission_skill_slot_$index 同名配对。
                modifier = Modifier
                    .weight(1f)
                    .semantics { testTag = "transmission_skill_slot_$i" },
            )
        }
    }
}

@Composable
private fun SkillSlotCard(
    index: Int,
    skill: Skill?,
    isDragging: Boolean,
    dragOffsetX: Float,
    onDragStart: () -> Unit,
    onDrag: (Float) -> Unit,
    onDragEnd: () -> Unit,
    onClick: () -> Unit,
    onClear: () -> Unit,
    onWidthChanged: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    val isFilled = skill != null
    val hasTransmission = isFilled && skill!!.transmission > 0

    // 边框/底色（对齐 Flutter _buildSkillSlot）：
    // - 有传动：品牌色 1.5dp 边框 + 品牌 6% 底
    // - 无传动已填充：透明边框 + 表面底色
    // - 空槽：灰 50% 边框 + 灰 4% 底
    val borderColor = when {
        hasTransmission -> LoyThemeColors.Primary
        isFilled -> Color.Transparent
        else -> LoyThemeColors.TextTertiary.copy(alpha = 0.5f)
    }
    val borderWidth = if (hasTransmission) 1.5.dp else 1.dp
    val bgColor = when {
        hasTransmission -> LoyThemeColors.Primary.copy(alpha = 0.06f)
        isFilled -> MaterialTheme.colorScheme.surface
        else -> LoyThemeColors.TextTertiary.copy(alpha = 0.04f)
    }

    Box(
        modifier = modifier
            .onSizeChanged { onWidthChanged(it.width.toFloat()) }
            .zIndex(if (isDragging) 1f else 0f)
            // 拖拽视觉反馈：跟随位移 + 轻微放大（对齐 Flutter proxyDecorator 抬升）。
            .graphicsLayer {
                translationX = dragOffsetX
                scaleX = if (isDragging) 1.04f else 1f
                scaleY = if (isDragging) 1.04f else 1f
            }
            .then(if (isDragging) Modifier.shadow(8.dp, RoundedCornerShape(Tokens.Radius.Md)) else Modifier)
            // 长按拖拽（对齐 Flutter ReorderableDragStartListener）：长按触发后消费移动事件，
            // 点击（Surface onClick）与拖拽经手势竞技场互斥，互不误触。
            .pointerInput(Unit) {
                detectDragGesturesAfterLongPress(
                    onDragStart = { onDragStart() },
                    onDrag = { change, dragAmount ->
                        change.consume()
                        onDrag(dragAmount.x)
                    },
                    onDragEnd = { onDragEnd() },
                    onDragCancel = { onDragEnd() },
                )
            },
    ) {
        Surface(
            onClick = onClick,
            shape = RoundedCornerShape(Tokens.Radius.Md),
            color = bgColor,
            border = androidx.compose.foundation.BorderStroke(borderWidth, borderColor),
            modifier = Modifier
                .fillMaxWidth()
                .height(SKILL_SLOT_HEIGHT),
        ) {
            if (isFilled) {
                FilledSkillSlotContent(skill = skill!!)
            } else {
                Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(
                            Icons.Default.Add,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(24.dp),
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Chip))
                        Text(
                            text = stringResource(CoreUiR.string.transmission_slot_no_fmt, index + 1),
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
            }
        }
        // × 清除按钮（对齐 Flutter 已填充槽右上角关闭：清除该槽、空位保留）。
        // B25 · ADR-238：命中区扩到 32dp（原 16dp 视觉即命中区，几乎点不中）；视觉不变。
        if (isFilled) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .size(32.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onClear),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    modifier = Modifier
                        .padding(Tokens.Spacing.Micro)
                        .size(16.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.TextFourth.copy(alpha = 0.6f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Default.Close,
                        contentDescription = stringResource(R.string.transmission_remove_skill),
                        tint = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.size(10.dp),
                    )
                }
            }
        }
    }
}

/** 已填充槽位内容（对齐 Flutter _buildFilledSlot：图标 + 技能名栏 + 传动状态标签栏）。 */
@Composable
private fun FilledSkillSlotContent(skill: Skill) {
    val hasTransmission = skill.transmission > 0
    Column(modifier = Modifier.fillMaxSize()) {
        // 图标区（自适应剩余高度）。
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentAlignment = Alignment.Center,
        ) {
            val skillPinyin = SkillAssetMap.getPinyin(skill.name)
            SkillIcon(
                pinyin = skillPinyin,
                skillName = skill.name,
                type = skill.type,
                size = 40.dp,
            )
        }
        // 技能名栏（对齐 Flutter：10sp w600，传动时品牌 12% 底）。
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    if (hasTransmission) LoyThemeColors.Primary.copy(alpha = 0.12f)
                    else LoyThemeColors.TextTertiary.copy(alpha = 0.08f),
                ),
        ) {
            Text(
                text = skill.name,
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Chip, vertical = Tokens.Spacing.Micro),
            )
        }
        // 传动状态标签栏（对齐 Flutter：有传动品牌色底白字，无传动灰底）。
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    if (hasTransmission) LoyThemeColors.Primary
                    else LoyThemeColors.TextTertiary.copy(alpha = 0.5f),
                ),
        ) {
            Text(
                text = stringResource(
                    if (hasTransmission) CoreUiR.string.transmission_has_fmt else R.string.transmission_none,
                    skill.transmission,
                ),
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                color = if (hasTransmission) MaterialTheme.colorScheme.onPrimary else LoyThemeColors.TextPrimary,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Chip, vertical = Tokens.Spacing.Chip),
            )
        }
    }
}

// ── 传动结果表格 ──

// 2026-11-25 · ADR-408 AD-1：逐回合表格已抽为 core/ui 共享组件 TransmissionResultTable，
// 工具页与配队编辑技能 tab 两处消费（同一组件渲染，禁复制粘贴；L2-011）。

// ── 传动机制说明弹窗（对齐 Flutter _showPrincipleDialog 静态文案）──

@Composable
private fun TransmissionPrincipleDialog(onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("传动计算原理") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.Start,
            ) {
                PrincipleText("核心规则：", bold = true)
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                PrincipleText("1. 每回合开始时，传动值重置为初始值（传动是技能固有属性）")
                PrincipleText("2. 回合开始前完整执行一次传动：最左侧传动块反复下移1格，直到传动值耗尽")
                PrincipleText("3. 相邻的传动技能视为一个整体块进行移动")
                PrincipleText("4. 传动块只能与传动值为0的技能交换位置")
                PrincipleText("5. 位置跨回合滚动继承（下一回合从上一回合传动后的位置开始）")
                PrincipleText("6. 精灵特性可能给特定位置的技能额外增加传动次数")
                Spacer(Modifier.height(Tokens.Spacing.Md))
                PrincipleText("示例：", bold = true)
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                PrincipleText("A1 B1 C0 D0（A和B各有传动1）")
                PrincipleText("→ 回合1：A和B形成传动块下移1格 → C0 A1 B1 D0")
                PrincipleText("→ 回合2：传动块再下移1格 → C0 D0 A1 B1")
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                PrincipleText("A2 B0 C0 D0（A有传动2）")
                PrincipleText("→ 回合1：A完整下移2格 → B0 C0 A2 D0")
                PrincipleText("→ 回合2：A继续下移并环绕回1号位 → A2 C0 D0 B0")
                Spacer(Modifier.height(Tokens.Spacing.Md))
                PrincipleText("参考来源：", bold = true)
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                PrincipleText("• TapTap攻略「一期学会机械转动原理」")
                PrincipleText("• rocopvp.tzrain.wiki/transmission")
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("知道了") }
        },
    )
}

@Composable
private fun PrincipleText(text: String, bold: Boolean = false) {
    Text(
        text = text,
        fontSize = Tokens.Text.BodySecondarySize,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
        modifier = Modifier.padding(vertical = Tokens.Spacing.Chip),
    )
}

// ── 技能选择弹窗（对齐 Flutter transmission_page 技能浮层：筛选标签 + 网格卡片） ──

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SkillPickerDialog(
    skills: List<Skill>,
    selectedSkills: List<Skill>,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSelect: (Skill) -> Unit,
    onDismiss: () -> Unit,
) {
    // 筛选标签索引（0=全部, 1=基础, 2=技能石, 3=血脉, 4=传动；
    // 对齐 Flutter transmission _skillFilterLabels：[全部, 基础, 技能石, 血脉, 传动]）。
    var filterIndex by remember { mutableIntStateOf(0) }
    val selectedIds = selectedSkills.map { it.id }.toSet()

    // 按学习途径分组（对齐 Flutter SkillPool 收集；learnMethod 兼容映射见 SkillLearnMethod）。
    val baseSkills = skills.filter { SkillLearnMethod.isBase(it.learnMethod) }
    val stoneSkills = skills.filter { SkillLearnMethod.isStone(it.learnMethod) }
    val bloodlineSkills = skills.filter { SkillLearnMethod.isBloodline(it.learnMethod) }
    val filtered = remember(skills, filterIndex, searchQuery) {
        val byMethod = when (filterIndex) {
            1 -> baseSkills
            2 -> stoneSkills
            3 -> bloodlineSkills
            4 -> skills.filter { it.transmission > 0 }
            else -> skills
        }
        // 统一搜索核心（ADR-121）：字段=技能名，口径与全应用一致（空查询返回原列表）
        SearchCore.filter(byMethod, searchQuery) { listOf(it.name) }
            // 保持原语义：已选技能不可重复选（与 Flutter 连续编辑模型不同，Android 选中即关）。
            .filter { s -> s !in selectedSkills }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择技能") },
        text = {
            Column {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = onSearchQueryChange,
                    placeholder = { Text("搜索技能…") },
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                    singleLine = true,
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 分类筛选标签栏（全部/基础/技能石/血脉/传动；关闭即关闭弹窗，对齐 Flutter）
                SkillFilterBar(
                    filterLabels = listOf("全部", "基础", "技能石", "血脉", "传动"),
                    selectedIndex = filterIndex,
                    onChanged = { filterIndex = it },
                    onClose = onDismiss,
                )
                if (filtered.isEmpty()) {
                    Text(
                        text = stringResource(R.string.transmission_category_empty),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(Tokens.Spacing.Xl),
                    )
                }
                // 自适应列数技能网格（复用公共 SkillPoolCard，含传动徽标；对齐 Flutter 网格卡片）
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 180.dp),
                    contentPadding = PaddingValues(Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    modifier = Modifier.heightIn(max = 360.dp),
                ) {
                    items(filtered, key = { it.id }) { skill ->
                        SkillPoolCard(
                            skill = skill,
                            selected = skill.id in selectedIds,
                            onClick = { onSelect(skill) },
                            showTransmissionBadge = true,
                        )
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

// ── B25 · ADR-238 具名常量（原裸值提名；值不变） ──

/** 「返回来源页」浮球阴影高度（原写令牌算术 Shadows.MdBlur/2，等值提名）。 */
private val BACK_FAB_ELEVATION = 4.dp

/** 「返回来源页」浮球最大宽（长页面名截断上限）。 */
private val BACK_FAB_MAX_WIDTH = 240.dp

/** 技能槽高度（对齐 Flutter 槽高 100）。 */
private val SKILL_SLOT_HEIGHT = 100.dp
