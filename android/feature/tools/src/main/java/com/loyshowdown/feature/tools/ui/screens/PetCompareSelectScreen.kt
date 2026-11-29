package com.loyshowdown.feature.tools.ui.screens

import android.util.Log
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonGridCards
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.feature.tools.viewmodel.PetListViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 精灵对比 — 精灵多选页面（对齐 Flutter PetCompareSelectPage）。
 *
 * 用户可搜索并多选精灵形态，确认后导航到对比页面。
 *
 * @param initialPetIds 进入页面时预填的精灵形态 ID（如精灵详情页「精灵对比」
 * 按钮传入当前精灵，对齐 Flutter add(CompareEntry) 后跳转选择页的行为）。
 *
 * 布局：
 * 1. AppBar（标题「选择精灵」）
 * 2. 搜索栏
 * 3. 已选区域（仅在有已选时显示）：Wrap 标签 + 确认/清空按钮（对齐 Flutter _SelectedWrap）
 * 4. 精灵网格（多选，自适应列数；选中态：品牌色边框 + 右上角勾选标记）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PetCompareSelectScreen(
    navController: NavController,
    initialPetIds: List<String> = emptyList(),
) {
    val viewModel: PetListViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 已选精灵 ID 集合（局部状态，多选用）
    val selectedIds = remember { mutableStateMapOf<String, Boolean>() }

    // 详情页「精灵对比」入口：进入时预填当前精灵（一次性，不响应后续变化）
    LaunchedEffect(Unit) {
        initialPetIds.forEach { id -> selectedIds.putIfAbsent(id, true) }
    }

    // 已选精灵（selectedIds → PetForm 映射，供已选区 Wrap 标签展示，对齐 Flutter _SelectedWrap）。
    //
    // 2026-11-03 走查修复（B4-8 轮发现 · 既有缺陷，最后改动见 B25 波2 e36246552）：
    // 原实现 `remember(selectedIds, uiState.pets) { uiState.pets.filter { selectedIds.containsKey(it.id) } }`
    // 的 key 是 mutableStateMapOf 的**恒定引用**，lambda 只在首次组合时执行一次 ⇒ 后续勾选
    // 增删都不会重算 selectedPets，导致「已选区 + 确认选择按钮」在从对比页「添加精灵」进入时
    // 永不出现（只能靠详情页 initial 预填那一条），多选流程实际断掉。
    // 改用 derivedStateOf：其 block 每次读取 map 都会建立快照订阅，勾选变化即重算（L1-003 同义）。
    val selectedPets by remember(uiState.pets) {
        derivedStateOf { uiState.pets.filter { selectedIds.containsKey(it.id) } }
    }

    // 精灵网格滚动状态（提升到页面层，供网格与回到顶部浮球共用）
    val gridState = rememberLazyGridState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_pet_compare_select" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(gridState = gridState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_pet_compare_select" },
                title = { Text("选择精灵") },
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
            // ── 搜索栏（胶囊形，对齐 Flutter _buildSearchBar：pillBR + compBackgroundGray 填充 + 品牌色聚焦边框）──
            var searchQuery by remember { mutableStateOf("") }
            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = { Text("搜索精灵") },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = "搜索") },
                singleLine = true,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = LoyThemeColors.Primary,
                    unfocusedBorderColor = LoyThemeColors.Divider,
                    focusedContainerColor = LoyThemeColors.SurfaceSecondary,
                    unfocusedContainerColor = LoyThemeColors.SurfaceSecondary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            )

            // ── 已选区域（Wrap 标签 + 确认/清空按钮，对齐 Flutter _buildSelectedArea）──
            if (selectedPets.isNotEmpty()) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                ) {
                    // 已选精灵 Wrap 标签（头像 + 名称 + 关闭按钮，对齐 Flutter _SelectedChip）
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        selectedPets.forEach { pet ->
                            SelectedPetChip(
                                pet = pet,
                                onRemove = { selectedIds.remove(pet.id) },
                            )
                        }
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    // 操作按钮行（对齐 Flutter _buildSelectedArea：确认选择 Expanded 全宽 + 清空选择 error 色）。
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Button(
                            onClick = {
                                val ids = selectedIds.keys.joinToString(",")
                                Log.d("LoyShowdown", "[PetCompareSelectScreen] 确认选择: $ids")
                                navController.navigate("pet_compare?ids=$ids")
                            },
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("确认选择 (${selectedIds.size})")
                        }
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        TextButton(onClick = { selectedIds.clear() }) {
                            Text("清空选择", color = LoyThemeColors.Error)
                        }
                    }
                }
            }

            // ── 精灵网格 ──
            when {
                uiState.isLoading -> SkeletonGridCards(modifier = Modifier.fillMaxSize())

                uiState.pets.isEmpty() -> EmptyState(
                    icon = Icons.Filled.Search,
                    title = "未找到匹配精灵", // 对齐 Flutter _buildGrid 空态文案
                    modifier = Modifier.fillMaxSize(),
                )

                else -> {
                    val filtered = remember(searchQuery, uiState.pets) {
                        // 统一搜索核心（ADR-121）：字段=精灵名/形态名，口径与全应用一致（空查询返回原列表）
                        // ADR-129：主字段零命中时才用社区俗称兜底（filterWithAlias 二轮制 → 现有结果一字不变）
                        SearchCore.filterWithAlias(
                            uiState.pets,
                            searchQuery,
                            fieldsOf = { listOf(it.petName, it.formName) },
                            aliasFieldsOf = {
                                PetAliasRepository.aliasesFor(it.pokedexNo.toLong(), it.petName, it.formName)
                            },
                        )
                    }

                    LazyVerticalGrid(
                        // 自适应列数（对齐 Flutter GridView maxCrossAxisExtent: 120）
                        columns = GridCells.Adaptive(minSize = 120.dp),
                        state = gridState,
                        contentPadding = PaddingValues(
                            start = Tokens.Spacing.Md,
                            end = Tokens.Spacing.Md,
                            bottom = Tokens.Spacing.Xl,
                        ),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(filtered, key = { it.id }) { pet ->
                            val isSelected = selectedIds[pet.id] == true
                            PetCompareSelectCard(
                                pet = pet,
                                isSelected = isSelected,
                                onClick = {
                                    if (isSelected) selectedIds.remove(pet.id)
                                    else selectedIds[pet.id] = true
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 已选精灵标签（Chip 样式，对齐 Flutter _SelectedChip）。
 *
 * 展示精灵小头像（圆形裁剪 24dp）+ 显示名称（精灵名 + 形态名）+ 关闭按钮。
 * 点击关闭按钮触发 [onRemove] 回调，移除该条目。
 */
@Composable
private fun SelectedPetChip(
    pet: PetForm,
    onRemove: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Pill),
        color = LoyThemeColors.PrimarySoft,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
        ) {
            // 精灵小头像（圆形裁剪，对齐 Flutter _SelectedChip ClipOval 24）
            Box(
                modifier = Modifier
                    .size(24.dp)
                    .clip(CircleShape),
            ) {
                PetSpriteImage(
                    pinyin = pet.spritePinyin,
                    petName = pet.petName,
                    type = pet.primaryType,
                    size = 24.dp,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = pet.displayName(),
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            // 关闭按钮（对齐 Flutter _SelectedChip 的 GestureDetector + Close 图标）
            Icon(
                Icons.Default.Close,
                contentDescription = "移除",
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier
                    .size(16.dp)
                    .clip(CircleShape)
                    .clickable { onRemove() },
            )
        }
    }
}

/** 显示名称：精灵名 + 形态名（如有），对齐 Flutter CompareEntry.displayName。 */
private fun PetForm.displayName(): String =
    if (formName.isNotBlank()) "$petName（$formName）" else petName

/**
 * 精灵选择卡片（对齐 Flutter pet_compare_select_page._CompareSelectCard）。
 *
 * - HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation
 * - 立绘区域 60dp 高（Flutter SizedBox(height: 60)）
 * - 编号 #001（9sp 弱灰）+ 精灵名（12sp Bold）+ 形态名（10sp 警示色，有形态时显示）
 * - 属性图标行（TypeChip compact）；选中态：品牌色边框 + 右上角 20dp 圆点勾选标记
 */
@Composable
private fun PetCompareSelectCard(
    pet: PetForm,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = if (isSelected) 2.dp else 1.dp,
            color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
    ) {
        Box(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Sm), // 对齐 Flutter HarmonyUtilityCard padding 6
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // 立绘区域（对齐 Flutter SizedBox(height: 60, width: double.infinity)）。
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(60.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    val pinyin = pet.spritePinyin
                    PetSpriteImage(
                        pinyin = pinyin,
                        petName = pet.petName,
                        type = pet.primaryType,
                        size = 48.dp,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 编号 + 名称行（对齐 Flutter：#001 9sp 弱灰 + 名称 12sp Bold）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "#${pet.pokedexNo.toString().padStart(3, '0')}",
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Micro))
                    Text(
                        text = pet.petName,
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                // 形态名标签（仅 formName 非空时显示，对齐 Flutter 10sp 警示色）。
                if (pet.formName.isNotBlank()) {
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        text = pet.formName,
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.Warning,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                // 属性图标行（紧凑模式）。
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip), verticalAlignment = Alignment.CenterVertically) {
                    TypeIcon(type = pet.primaryType, zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType, size = 12.dp)
                    pet.secondaryType?.let { TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 12.dp) }
                }
            }

            // 选中态：右上角圆形勾选标记（对齐 Flutter：20dp 品牌色圆 + 8dp 白色圆点）。
            if (isSelected) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(Tokens.Spacing.Sm)
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Primary),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .background(Color.White, CircleShape),
                    )
                }
            }
        }
    }
}