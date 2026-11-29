package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.RemoveCircleOutline
import androidx.compose.material.icons.outlined.ListAlt
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillLearnMethod
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.PetCompareViewModel
import java.util.Locale
import com.loyshowdown.core.ui.components.HarmonyTopBar

/**
 * 精灵对比页面 — 多精灵属性/种族值/特性/技能池并排对比（对齐 Flutter PetComparePage）。
 *
 * 功能（2026-08-21 补齐，与 Flutter pet_compare_page.dart 对齐）：
 * - 从导航参数接收已选精灵 ID 列表（逗号分隔），经 [PetCompareViewModel] 维护对比列表
 * - 横向滚动并排展示所有已选精灵（立绘/名称/形态名/移除按钮）
 * - 两个视图开关：「仅展示核心」（隐藏属性/身高/体重）、「隐藏相同」（逐行真实判断）
 * - 属性行 / 身高行（cm→m）/ 体重行（g→kg）
 * - 种族值标题行（总和）+ 六维逐行（仅最大值红色高亮）
 * - 特性行（特性名 + 描述，描述经 PetRepository.traitDescription 懒加载）
 * - 技能池区域：基础技能 / 技能石 / 血脉技能 3 组数量对比（skillsForFormWithMethod 懒加载）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetCompareScreen(
    ids: String,
    navController: NavController,
) {
    val viewModel: PetCompareViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 解析 ID 列表
    val petIds = remember(ids) {
        ids.split(",").map { it.trim() }.filter { it.isNotBlank() }
    }
    // 初始化对比列表（对齐 Flutter petCompareProvider 初始 entries）
    LaunchedEffect(petIds) { viewModel.initCompare(petIds) }

    // 从全量列表中解析对比列（响应 compareIds / columnFormIds 变化）：
    // B4-8 列内形态切换——列身份 = 原始 compareId（移除/切换按它），展示形态 =
    // columnFormIds[原始id] ?: 原始id（对齐 Web PetComparePage columnFormIds）。
    val compareColumns = remember(uiState.pets, uiState.compareIds, uiState.columnFormIds) {
        uiState.compareIds.mapNotNull { columnId ->
            val effectiveId = uiState.columnFormIds[columnId] ?: columnId
            uiState.pets.firstOrNull { it.id == effectiveId }?.let { columnId to it }
        }
    }
    val selectedPets = compareColumns.map { it.second }

    // 懒加载技能池 + 特性描述（对齐 Flutter SkillPool / _buildTraitCell 数据源；
    // 已加载的 key 在 VM 内缓存，切换精灵仅补加载新精灵）
    LaunchedEffect(selectedPets) {
        selectedPets.forEach { pet ->
            viewModel.loadSkillPool(pet.id)
            // ADR-262：按 uid 优先取特性描述（同名不同效果不再互相顶掉）
            viewModel.loadTraitDescription(pet.traitUid, pet.traitName)
        }
    }

    // 视图开关
    var onlyEssential by remember { mutableStateOf(false) }
    var hideSame by remember { mutableStateOf(false) }

    // 对比表纵向滚动状态（提升到页面层，供内容与回到顶部浮球共用）
    val compareScrollState = rememberScrollState()

    Scaffold(
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = compareScrollState) },
        topBar = {
            HarmonyTopBar(
                title = { Text("精灵对比") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 操作栏（对齐 Flutter _buildActionBar：品牌色填充「添加精灵」+ 红色文字「清空列表」）──
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Button(
                    onClick = { navController.navigate("pet_compare_select") },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                    contentPadding = PaddingValues(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Sm,
                    ),
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text("添加精灵")
                }
                Spacer(Modifier.weight(1f))
                TextButton(
                    onClick = {
                        // 清空列表（对齐 Flutter petCompareProvider.notifier.clear()）。
                        uiState.compareIds.toList().forEach { viewModel.removePet(it) }
                    },
                ) {
                    Icon(
                        Icons.Default.DeleteOutline,
                        contentDescription = null,
                        tint = LoyThemeColors.Error,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text("清空列表", color = LoyThemeColors.Error)
                }
            }

            // ── 开关栏（对齐 Flutter _buildSwitchBar：两行，Text 占满 + Switch 右侧）──
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg),
            ) {
                SwitchRow(
                    label = "仅展示种族、特性、技能",
                    value = onlyEssential,
                    onChanged = { onlyEssential = it },
                )
                SwitchRow(
                    label = "隐藏相同属性",
                    value = hideSame,
                    onChanged = { hideSame = it },
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 对比表格 ──
            if (selectedPets.isEmpty()) {
                EmptyState(
                    icon = Icons.Outlined.ListAlt,
                    title = "请添加精灵进行对比",
                    subtitle = "点击「添加精灵」按钮选择",
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                CompareTable(
                    columns = compareColumns,
                    allForms = uiState.pets,
                    onlyEssential = onlyEssential,
                    hideSame = hideSame,
                    skillPools = uiState.skillPools,
                    traitDescriptions = uiState.traitDescriptions,
                    onRemovePet = { viewModel.removePet(it) },
                    onSwitchForm = { originalId, newFormId -> viewModel.switchColumnForm(originalId, newFormId) },
                    verticalScrollState = compareScrollState,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }
}

// ── 对比表格 ──

/** 标签列固定宽度（对齐 Flutter _kLabelColWidth = 56）。 */
private val kLabelColWidth = 56.dp

/** 每个精灵列固定宽度（对齐 Flutter _kPetColWidth）。 */
private val kPetColWidth = 130.dp

@Composable
private fun CompareTable(
    /** 对比列（first = 列身份原始 id，second = 当前展示形态）；B4-8 列内形态切换按列身份操作。 */
    columns: List<Pair<String, PetForm>>,
    allForms: List<PetForm>,
    onlyEssential: Boolean,
    hideSame: Boolean,
    skillPools: Map<String, List<Skill>>,
    traitDescriptions: Map<String, String>,
    onRemovePet: (String) -> Unit,
    onSwitchForm: (String, String) -> Unit,
    verticalScrollState: ScrollState,
    modifier: Modifier = Modifier,
) {
    val scrollState = rememberScrollState()
    val pets = columns.map { it.second }

    Column(modifier = modifier) {
        // ── A. 表头行：立绘 + 名称 + 形态名 + 移除按钮（对齐 Flutter _buildHeaderRow）──
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(scrollState),
        ) {
            // 空标签列
            Box(modifier = Modifier.width(kLabelColWidth))

            columns.forEach { (columnId, pet) ->
                Column(
                    modifier = Modifier.width(kPetColWidth),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    val pinyin = pet.spritePinyin
                    PetSpriteImage(
                        pinyin = pinyin,
                        petName = pet.petName,
                        type = pet.primaryType,
                        size = 72.dp, // 对齐 Flutter 立绘区高度 100vp（SpriteImage 72dp）
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        text = pet.petName,
                        fontSize = Tokens.Text.TitleSmallSize,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (pet.formName.isNotBlank()) {
                        Text(
                            text = pet.formName,
                            fontSize = Tokens.Text.CaptionSize,
                            // 形态名警示色（对齐 Flutter AppColors.warning）。
                            color = LoyThemeColors.Warning,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    // B4-8 列内形态切换（多形态精灵显示，排除首领形态；对齐 Web form_selector）。
                    val familyForms = allForms.filter {
                        (if (it.familyId.isNotEmpty() && pet.familyId.isNotEmpty()) {
                            it.familyId == pet.familyId
                        } else {
                            it.petName == pet.petName
                        }) && it.formType != "leader"
                    }
                    if (familyForms.size > 1) {
                        var formExpanded by remember { mutableStateOf(false) }
                        Box {
                            TextButton(
                                onClick = { formExpanded = true },
                                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Xs),
                            ) {
                                Icon(
                                    Icons.Default.ArrowDropDown,
                                    contentDescription = "切换形态",
                                    tint = LoyThemeColors.TextSecondary,
                                    modifier = Modifier.size(14.dp),
                                )
                                Text(
                                    text = pet.formName.ifEmpty { "默认形态" },
                                    fontSize = Tokens.Text.CaptionSize,
                                    color = LoyThemeColors.TextSecondary,
                                    maxLines = 1,
                                )
                            }
                            DropdownMenu(expanded = formExpanded, onDismissRequest = { formExpanded = false }) {
                                familyForms.forEach { form ->
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                form.formName.ifEmpty { "默认形态" } +
                                                    if (form.id == pet.id) "（当前）" else "",
                                                fontSize = Tokens.Text.CaptionSize,
                                            )
                                        },
                                        onClick = {
                                            formExpanded = false
                                            onSwitchForm(columnId, form.id)
                                        },
                                    )
                                }
                            }
                        }
                    }
                    // 单精灵移除按钮（对齐 Flutter 表头「移除」：remove_circle_outline + 红色文字；
                    // 按列身份原始 id 移除——形态切换后仍移除整列）。
                    TextButton(
                        onClick = { onRemovePet(columnId) },
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Xs),
                    ) {
                        Icon(
                            Icons.Default.RemoveCircleOutline,
                            contentDescription = "移除",
                            tint = LoyThemeColors.Error,
                            modifier = Modifier.size(14.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        Text("移除", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Error)
                    }
                }
            }
        }

        HorizontalDivider(color = LoyThemeColors.Divider)

        // ── 数据区（纵向滚动 + 与表头共享横向滚动）──
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(scrollState)
                .verticalScroll(verticalScrollState),
        ) {
            // ── B/C/D. 属性 / 身高 / 体重（仅展示核心时整组隐藏）──
            if (!onlyEssential) {
                // B. 属性行
                CompareRow(
                    label = "属性",
                    pets = pets,
                    hideSame = hideSame,
                    values = { it.typeKey() },
                ) { pet ->
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip)) {
                        TypeIcon(type = pet.primaryType, zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType, size = 14.dp)
                        pet.secondaryType?.let { TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 14.dp) }
                    }
                }
                // C. 身高行（cm → m，对齐 Flutter _buildHeightRow）
                CompareRow(
                    label = "身高",
                    pets = pets,
                    hideSame = hideSame,
                    values = { formatHeight(it) },
                ) { pet ->
                    Text(formatHeight(pet), fontSize = Tokens.Text.CaptionSecondarySize)
                }
                // D. 体重行（g → kg，对齐 Flutter _buildWeightRow）
                CompareRow(
                    label = "体重",
                    pets = pets,
                    hideSame = hideSame,
                    values = { formatWeight(it) },
                ) { pet ->
                    Text(formatWeight(pet), fontSize = Tokens.Text.CaptionSecondarySize)
                }
            }

            HorizontalDivider(color = LoyThemeColors.Divider)

            // ── F. 种族值区域：标题行（总和）+ 六维逐行 ──
            // 标题行（对齐 Flutter _buildStatTitleRow；不参与「隐藏相同」）
            CompareRow(
                label = "种族值",
                pets = pets,
                hideSame = false,
                values = { 0 },
            ) { pet ->
                val total = pet.hp + pet.attack + pet.magicAttack +
                    pet.defense + pet.magicDefense + pet.speed
                Text(
                    text = "总和: $total",
                    fontSize = Tokens.Text.LabelMediumSize,
                    fontWeight = FontWeight.Bold,
                )
            }
            // 六维逐行（逐维度「隐藏相同」判断，仅最大值红色高亮）
            StatCompareRows(pets = pets, hideSame = hideSame)

            HorizontalDivider(color = LoyThemeColors.Divider)

            // ── H. 特性行：特性名 + 描述（对齐 Flutter _buildTraitRow / _buildTraitCell）──
            CompareRow(
                label = "特性",
                pets = pets,
                hideSame = hideSame,
                values = { it.traitName },
            ) { pet ->
                TraitCell(pet = pet, traitDescriptions = traitDescriptions)
            }

            // 统领特性行（保留 Android 既有能力；真实种子库 leaderTraitName 恒为 null 显示「无」）
            if (!onlyEssential) {
                CompareRow(
                    label = "统领特性",
                    pets = pets,
                    hideSame = hideSame,
                    values = { it.leaderTraitName },
                ) { pet ->
                    Text(
                        text = pet.leaderTraitName ?: "无",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            HorizontalDivider(color = LoyThemeColors.Divider)

            // ── J. 技能池区域：标题 + 3 组数量对比（对齐 Flutter _buildSkillPoolTitleRow /
            //     _buildSkillGroupRows：只显示分组标题与各精灵数量，不展开技能名列表）──
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.Top,
            ) {
                Text(
                    text = "技能池",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.width(kLabelColWidth),
                )
            }
            SkillPoolGroupRow(groupName = "基础技能", pets = pets, skillPools = skillPools)
            SkillPoolGroupRow(groupName = "技能石", pets = pets, skillPools = skillPools)
            SkillPoolGroupRow(groupName = "血脉技能", pets = pets, skillPools = skillPools)
        }
    }
}

/** 单个技能分组的标题行 + 各精灵在该分组的技能数量（对齐 Flutter _buildSkillGroupRows）。 */
@Composable
private fun SkillPoolGroupRow(
    groupName: String,
    pets: List<PetForm>,
    skillPools: Map<String, List<Skill>>,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = groupName,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(kLabelColWidth),
        )
        pets.forEach { pet ->
            val pool = skillPools[pet.id]
            Box(
                modifier = Modifier.width(kPetColWidth),
                contentAlignment = Alignment.TopCenter,
            ) {
                Text(
                    text = when {
                        // 懒加载中（VM 尚未返回）→ 省略号占位
                        pool == null -> "…"
                        else -> "${groupCount(groupName, pool)} 个"
                    },
                    fontSize = Tokens.Text.CaptionSecondarySize,
                )
            }
        }
    }
}

/** 分组技能数量（对齐 Flutter 技能池分组：基础/技能石/血脉 3 组；
 *  2026-08-24 learnMethod 兼容映射见 SkillLearnMethod）。 */
private fun groupCount(groupName: String, skills: List<Skill>): Int = when (groupName) {
    "基础技能" -> skills.count { SkillLearnMethod.isBase(it.learnMethod) }
    "技能石" -> skills.count { SkillLearnMethod.isStone(it.learnMethod) }
    "血脉技能" -> skills.count { SkillLearnMethod.isBloodline(it.learnMethod) }
    else -> 0
}

/** 种族值六维对比行（逐维度「隐藏相同」判断；对齐 Flutter _buildStatDimensionRows /
 *  _buildStatRow：高值绿色、低值灰色、全相同不高亮）。 */
@Composable
private fun StatCompareRows(
    pets: List<PetForm>,
    hideSame: Boolean,
) {
    // 六维标签（对齐 Flutter _statLabels：HP/物攻/魔攻/物防/魔防/速度）。
    val statDefs = listOf(
        "HP" to { p: PetForm -> p.hp },
        "物攻" to { p: PetForm -> p.attack },
        "魔攻" to { p: PetForm -> p.magicAttack },
        "物防" to { p: PetForm -> p.defense },
        "魔防" to { p: PetForm -> p.magicDefense },
        "速度" to { p: PetForm -> p.speed },
    )

    statDefs.forEach { (label, getter) ->
        val values = pets.map(getter)
        val maxVal = values.maxOrNull() ?: 0
        val minVal = values.minOrNull() ?: 0
        val allSame = values.size < 2 || maxVal == minVal

        CompareRow(
            label = label,
            pets = pets,
            hideSame = hideSame,
            values = getter,
        ) { pet ->
            val value = getter(pet)
            // 对齐 Flutter _buildStatRow 高亮规则：最大值 → 绿（success），
            // 最小值 → 灰（tertiary），中间值/全相同 → 默认色。
            val color = when {
                allSame -> MaterialTheme.colorScheme.onSurface
                value == maxVal -> LoyThemeColors.Success
                value == minVal -> LoyThemeColors.TextTertiary
                else -> MaterialTheme.colorScheme.onSurface
            }
            Text(
                text = "$value",
                fontSize = Tokens.Text.CaptionSize,
                color = color,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** 单行开关（对齐 Flutter _buildSwitchRow：Text 占满剩余宽度 + Switch）。 */
@Composable
private fun SwitchRow(
    label: String,
    value: Boolean,
    onChanged: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.BodySmallSize,
            color = LoyThemeColors.TextPrimary,
            modifier = Modifier.weight(1f),
        )
        Switch(checked = value, onCheckedChange = onChanged)
    }
}

/**
 * 单行对比组件。
 *
 * 「隐藏相同」真实判断（对齐 Flutter _isAllSame）：hideSame 开启时，
 * 逐行比较各精灵 [values] 提取值，全部相同则整行不渲染；少于 2 个精灵视为相同。
 * 技能池分组不参与此逻辑（按 Flutter spec 要求，不传入本组件）。
 */
@Composable
private fun CompareRow(
    label: String,
    pets: List<PetForm>,
    hideSame: Boolean,
    values: (PetForm) -> Any?,
    cellContent: @Composable (PetForm) -> Unit,
) {
    val allSame = if (hideSame) {
        pets.size < 2 || pets.drop(1).all { values(it) == values(pets.first()) }
    } else false
    if (allSame) return

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.Top,
    ) {
        // 标签列
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(kLabelColWidth),
        )

        // 精灵列
        pets.forEach { pet ->
            Box(
                modifier = Modifier.width(kPetColWidth),
                contentAlignment = Alignment.TopCenter,
            ) {
                cellContent(pet)
            }
        }
    }
}

/** 单个精灵的特性单元格：特性名（主色加粗）+ 描述（懒加载，最多 3 行），对齐 Flutter _buildTraitCell。 */
@Composable
private fun TraitCell(
    pet: PetForm,
    traitDescriptions: Map<String, String>,
) {
    val traitName = pet.traitName
    if (traitName.isNullOrBlank()) {
        // trait 为 null → 「无特性」（对齐 Flutter 三级文本色）
        Text(
            text = "无特性",
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
        )
        return
    }
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = traitName,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.Primary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            // 懒加载中显示「…」，加载完成后展示描述（无描述则空）。
            // ADR-262：缓存键与加载侧一致 —— uid 优先（同名不同效果靠它区分）。
            text = traitDescriptions[pet.traitUid?.takeIf { it.isNotBlank() } ?: traitName] ?: "…",
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextSecondary,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}

// ── 私有辅助方法 ──

/** 属性组合键（主属性|副属性），供「隐藏相同」比较（对齐 Flutter _isAllSameTypes）。 */
private fun PetForm.typeKey(): String =
    if (secondaryType.isNullOrBlank()) primaryType else "$primaryType|$secondaryType"

/**
 * 格式化身高（厘米 → 米），对齐 Flutter _formatHeight。
 *
 * 规则：均为 null → '未知'；min==max → 'X.XX m'；否则 'X.XX-X.XX m'。
 * 单边 null 的异常数据兜底为单值展示。
 */
private fun formatHeight(pet: PetForm): String {
    val min = pet.heightMin
    val max = pet.heightMax
    if (min == null && max == null) return "未知"
    if (min == max) {
        val v = (min ?: max!!) / 100.0 // 厘米 → 米
        return "${String.format(Locale.US, "%.2f", v)} m"
    }
    val lo = (min ?: max!!) / 100.0
    val hi = (max ?: min!!) / 100.0
    return "${String.format(Locale.US, "%.2f", lo)}-${String.format(Locale.US, "%.2f", hi)} m"
}

/**
 * 格式化体重（克 → 千克），对齐 Flutter _formatWeight。
 *
 * 规则：均为 null → '未知'；min==max → 'X.XX kg'；否则 'X.XX-X.XX kg'。
 * 单边 null 的异常数据兜底为单值展示。
 */
private fun formatWeight(pet: PetForm): String {
    val min = pet.weightMin
    val max = pet.weightMax
    if (min == null && max == null) return "未知"
    if (min == max) {
        val v = (min ?: max!!) / 1000.0 // 克 → 千克
        return "${String.format(Locale.US, "%.2f", v)} kg"
    }
    val lo = (min ?: max!!) / 1000.0
    val hi = (max ?: min!!) / 1000.0
    return "${String.format(Locale.US, "%.2f", lo)}-${String.format(Locale.US, "%.2f", hi)} kg"
}
